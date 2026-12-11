// SPDX-License-Identifier: GPL-3.0-only
package org.meshmessenger.app.radio;

import android.Manifest;
import android.annotation.SuppressLint;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothGatt;
import android.bluetooth.BluetoothGattCallback;
import android.bluetooth.BluetoothGattCharacteristic;
import android.bluetooth.BluetoothGattDescriptor;
import android.bluetooth.BluetoothGattService;
import android.bluetooth.BluetoothManager;
import android.bluetooth.BluetoothProfile;
import android.bluetooth.BluetoothStatusCodes;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.Looper;
import android.os.Message;
import android.os.PowerManager;
import java.util.ArrayDeque;
import java.util.Locale;
import java.util.UUID;

/**
 * The Bluetooth link to one Meshtastic radio, through Meshtastic's client API over BLE.
 *  - Setup: connect, pair (Android asks for the PIN), MTU 512, notifications on FromNum.
 *  - FromRadio is read until it returns 0 bytes ("drain") after every write and whenever
 *    FromNum notifies. There is no polling, so phone and radio idle between packets.
 *  - One GATT operation at a time, each with a time limit. A stuck one restarts the link.
 *  - The link stays up until close(). When it drops, one quick direct attempt, then Android's
 *    background connect (autoConnect), which waits for the radio at almost no cost.
 * All Bluetooth work runs on one thread. The phone is kept awake only while packets move.
 */
@SuppressLint("MissingPermission") // hasPermission() is checked before Bluetooth is used
final class RadioLink {
    interface Listener {
        /** Called on the link's thread. */
        void onLinkState(int state, String detail);

        /** Notifications are on: the radio is ready for want_config_id. */
        void onLinked();

        /** One FromRadio frame, in order. */
        void onFrame(byte[] frame);
    }

    interface WriteDone {
        void done(boolean ok, String error);
    }

    static final int IDLE = 0;
    static final int CONNECTING = 1;
    static final int PAIRING = 2;
    static final int SETTING_UP = 3;
    static final int LINKED = 4;
    static final int WAITING = 5;
    static final int BLUETOOTH_OFF = 6;
    static final int FAILED = 7;

    static final UUID SERVICE = UUID.fromString("6ba1b218-15a8-461f-9fa8-5dcae273eafd");
    static final UUID TO_RADIO = UUID.fromString("f75c76d2-129e-4dad-a1dd-7866124401e7");
    static final UUID FROM_RADIO = UUID.fromString("2c55e69e-4993-11ed-b878-0242ac120002");
    static final UUID FROM_NUM = UUID.fromString("ed9da18c-a800-4f66-a670-aa7547e34453");
    static final UUID CCCD = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb");

    private static final long OP_TIMEOUT_MS = 15000;
    private static final long CONNECT_TIMEOUT_MS = 30000;
    private static final long BOND_TIMEOUT_MS = 90000;
    private static final long MTU_TIMEOUT_MS = 5000;
    private static final long REARM_MS = 10 * 60000; // re-arm a background connect that waited this long
    private static final int MTU = 512;

    private static final String P_LINKED_ONCE = "linkedOnce";
    private static final int STEP_NONE = 0;
    private static final int STEP_DISCOVER = 1;
    private static final int STEP_BOND = 2;
    private static final int STEP_MTU = 3;
    private static final int STEP_NOTIFY = 4;
    private static final int STEP_DONE = 5;

    private static final class Op {
        final boolean read;
        final byte[] data;
        final WriteDone done;
        boolean retried;

        Op(boolean read, byte[] data, WriteDone done) {
            this.read = read;
            this.data = data;
            this.done = done;
        }
    }

    private final Context ctx;
    private final Listener listener;
    private final Handler handler;
    private final PowerManager.WakeLock wake;
    private final BluetoothAdapter adapter;

    private String address;
    private boolean wanted;
    private BluetoothGatt gatt;
    private BluetoothGattCharacteristic toRadio;
    private BluetoothGattCharacteristic fromRadio;
    private BluetoothGattCharacteristic fromNum;
    private volatile int state = IDLE;
    private String detail = "";
    private int step = STEP_NONE;
    private boolean direct;
    private boolean upThisTime;
    private int directTries;
    private int failures;
    private int dropsInARow;
    private boolean everLinked;
    private int noService;
    private int generation;
    private final ArrayDeque<Op> ops = new ArrayDeque<>();
    private Op current;
    private boolean draining;
    private boolean drainAgain;

    RadioLink(Context context, Listener listener) {
        this.ctx = context.getApplicationContext();
        this.listener = listener;
        HandlerThread thread = new HandlerThread("radio-link");
        thread.start();
        handler = new SafeHandler(thread.getLooper());
        PowerManager pm = (PowerManager) ctx.getSystemService(Context.POWER_SERVICE);
        wake = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "MeshMessenger:radio");
        wake.setReferenceCounted(false);
        BluetoothManager bm = (BluetoothManager) ctx.getSystemService(Context.BLUETOOTH_SERVICE);
        adapter = bm != null ? bm.getAdapter() : null;
        IntentFilter filter = new IntentFilter();
        filter.addAction(BluetoothAdapter.ACTION_STATE_CHANGED);
        filter.addAction(BluetoothDevice.ACTION_BOND_STATE_CHANGED);
        if (Build.VERSION.SDK_INT >= 33) ctx.registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED);
        else ctx.registerReceiver(receiver, filter);
    }

    int state() {
        return state;
    }

    boolean wanted() {
        return wanted;
    }

    /** Connect to this radio and keep the link up until close(). fast: someone is waiting, try a direct connection first. */
    void open(final String addr, final boolean fast) {
        handler.post(() -> {
            boolean same = addr.equalsIgnoreCase(address);
            address = addr.toUpperCase(Locale.US);
            wanted = true;
            if (same && (state == LINKED || state == CONNECTING || state == SETTING_UP || state == PAIRING)) {
                listener.onLinkState(state, detail);
                return;
            }
            if (same && state == WAITING && !fast) {
                listener.onLinkState(state, detail);
                return;
            }
            // Whether this radio ever finished setting up here is kept on the phone: after Android
            // ended the app, a first look that finds no Meshtastic service (Android's stale list
            // of a radio's services) must not make the service give up on a radio it knows.
            if (!same) {
                everLinked = address.equalsIgnoreCase(RadioHub.prefs(ctx).getString(P_LINKED_ONCE, ""));
                noService = 0;
            }
            directTries = 0;
            failures = 0;
            dropsInARow = 0;
            connect(fast);
        });
    }

    /** Drop the link and stop trying. */
    void close() {
        handler.post(() -> {
            wanted = false;
            closeGatt();
            failOps("Disconnected");
            setState(IDLE, "");
        });
    }

    /** Stop for good: the service is going away. */
    void shutdown() {
        handler.post(() -> {
            wanted = false;
            closeGatt();
            failOps("Stopped");
            try {
                ctx.unregisterReceiver(receiver);
            } catch (IllegalArgumentException ignored) {
                // not registered
            }
            if (wake.isHeld()) wake.release();
            handler.getLooper().quitSafely();
        });
    }

    /** Send one ToRadio frame. done (optional) runs on the link's thread when the radio has it. */
    void write(final byte[] bytes, final WriteDone done) {
        handler.post(() -> {
            if (state != LINKED || gatt == null) {
                if (done != null) done.done(false, "Not connected to the radio");
                return;
            }
            wake.acquire(60000);
            ops.add(new Op(false, bytes, done));
            next();
        });
    }

    /** Run something on the link's thread (the service keeps its radio state there too). */
    void post(Runnable r) {
        handler.post(r);
    }

    void postDelayed(Runnable r, long ms) {
        handler.postDelayed(r, ms);
    }

    void cancel(Runnable r) {
        handler.removeCallbacks(r);
    }

    // ---- connecting ----------------------------------------------------------------------

    private void connect(boolean directAttempt) {
        closeGatt();
        if (!wanted || address == null) return;
        if (adapter == null) {
            fail("This phone has no Bluetooth.", true);
            return;
        }
        if (!hasPermission()) {
            fail("Allow Nearby devices for Mesh Messenger in Android settings, then open the app.", false);
            return;
        }
        if (!adapter.isEnabled()) {
            setState(BLUETOOTH_OFF, "Bluetooth is off.");
            return;
        }
        if (!BluetoothAdapter.checkBluetoothAddress(address)) {
            fail("That radio's address isn't valid. Connect again from the app.", true);
            return;
        }
        BluetoothDevice device = adapter.getRemoteDevice(address);
        direct = directAttempt;
        upThisTime = false;
        final int gen = ++generation;
        try {
            if (Build.VERSION.SDK_INT >= 26) {
                gatt = device.connectGatt(ctx, !direct, new Callback(gen), BluetoothDevice.TRANSPORT_LE, BluetoothDevice.PHY_LE_1M_MASK, handler);
            } else {
                gatt = device.connectGatt(ctx, !direct, new Callback(gen), BluetoothDevice.TRANSPORT_LE);
            }
        } catch (SecurityException e) {
            fail("Allow Nearby devices for Mesh Messenger in Android settings, then open the app.", false);
            return;
        }
        if (gatt == null) {
            retryLater("Android couldn't start a Bluetooth connection");
            return;
        }
        if (direct) {
            setState(CONNECTING, "");
            handler.postDelayed(connectTimeout, CONNECT_TIMEOUT_MS);
        } else {
            setState(WAITING, "Out of range or turned off. Reconnects by itself.");
            handler.postDelayed(rearm, REARM_MS);
        }
    }

    private final Runnable connectTimeout = () -> {
        if (state != CONNECTING) return;
        RadioHub.log("The radio didn't answer within 30 s; waiting for it in the background");
        connect(false);
    };

    private final Runnable rearm = () -> {
        if (state == WAITING && wanted) connect(false);
    };

    private final Runnable retry = () -> {
        if (wanted) connect(false);
    };

    private final Runnable directRetry = () -> {
        if (wanted) connect(true);
    };

    private void retryLater(String why) {
        failures++;
        long delay = Math.min(60000L, 5000L << Math.min(failures - 1, 4));
        RadioHub.log(why + "; trying again in " + delay / 1000 + " s");
        setState(WAITING, "Out of range or turned off. Reconnects by itself.");
        handler.postDelayed(retry, delay);
    }

    private void connectionChanged(BluetoothGatt g, int status, int newState) {
        if (g != gatt) {
            closeQuietly(g);
            return;
        }
        if (newState == BluetoothProfile.STATE_CONNECTED && status == BluetoothGatt.GATT_SUCCESS) {
            handler.removeCallbacks(connectTimeout);
            handler.removeCallbacks(rearm);
            upThisTime = true;
            failures = 0;
            setState(SETTING_UP, "");
            step = STEP_DISCOVER;
            boolean bonded = bondState(g) == BluetoothDevice.BOND_BONDED;
            // A paired link spends a moment turning on encryption; discovery right away can fail.
            handler.postDelayed(discover, bonded ? 700 : 150);
            return;
        }
        boolean wasUp = upThisTime;
        boolean wasDirect = direct;
        String why = status == BluetoothGatt.GATT_SUCCESS ? "" : " (status " + status + ")";
        closeGatt();
        failOps("The Bluetooth link dropped");
        if (!wanted) {
            setState(IDLE, "");
            return;
        }
        if (adapter == null || !adapter.isEnabled()) {
            setState(BLUETOOTH_OFF, "Bluetooth is off.");
            return;
        }
        if (wasUp) {
            RadioHub.log("Bluetooth link dropped" + why);
            directTries = 0;
            connect(true);
        } else if (wasDirect && ++directTries < 2) {
            // Status 133 on a first try is common and often clears at once.
            RadioHub.log("Couldn't connect" + why + "; trying once more");
            handler.postDelayed(directRetry, 1000);
        } else if (wasDirect) {
            RadioHub.log("Couldn't connect" + why + "; waiting for the radio in the background");
            connect(false);
        } else {
            retryLater("Background connect ended" + why);
        }
    }

    private final Runnable setupTimeout = () -> drop("The radio didn't finish setting up the link");

    private final Runnable discover = () -> {
        if (gatt == null || step != STEP_DISCOVER) return;
        boolean started;
        try {
            started = gatt.discoverServices();
        } catch (SecurityException e) {
            started = false;
        }
        if (!started) {
            drop("Service discovery didn't start");
            return;
        }
        postDelayed(setupTimeout, OP_TIMEOUT_MS);
    };

    private void servicesFound(int status) {
        if (step != STEP_DISCOVER || gatt == null) return;
        handler.removeCallbacks(setupTimeout);
        if (status != BluetoothGatt.GATT_SUCCESS) {
            drop("Service discovery failed (status " + status + ")");
            return;
        }
        BluetoothGattService s = gatt.getService(SERVICE);
        if (s != null) {
            toRadio = s.getCharacteristic(TO_RADIO);
            fromRadio = s.getCharacteristic(FROM_RADIO);
            fromNum = s.getCharacteristic(FROM_NUM);
        }
        if (s == null || toRadio == null || fromRadio == null || fromNum == null) {
            // Android sometimes holds an old list of a radio's services after a firmware update.
            if (everLinked || ++noService < 3) drop("The radio's Meshtastic service wasn't found this time");
            else fail("This device isn't a Meshtastic radio. Connect again and pick your radio.", true);
            return;
        }
        int bond = bondState(gatt);
        if (bond == BluetoothDevice.BOND_BONDED) {
            requestMtu();
            return;
        }
        step = STEP_BOND;
        setState(PAIRING, "Enter the PIN Android asks for.");
        boolean started = bond == BluetoothDevice.BOND_BONDING;
        if (!started) {
            try {
                started = gatt.getDevice().createBond();
            } catch (SecurityException e) {
                started = false;
            }
        }
        if (!started) {
            // A radio set to "no PIN" may not need pairing; the first read shows if it does.
            RadioHub.log("Pairing didn't start; going on without it");
            requestMtu();
            return;
        }
        RadioHub.log("Pairing. Android asks for the PIN now.");
        handler.postDelayed(bondTimeout, BOND_TIMEOUT_MS);
    }

    private final Runnable bondTimeout = () -> {
        if (step == STEP_BOND) fail("Pairing didn't finish. Connect again and enter the PIN when Android asks.", true);
    };

    private void bondChanged(String addr, int bond, int previous) {
        if (step != STEP_BOND || gatt == null || !addr.equalsIgnoreCase(gatt.getDevice().getAddress())) return;
        if (bond == BluetoothDevice.BOND_BONDED) {
            handler.removeCallbacks(bondTimeout);
            RadioHub.log("Paired");
            setState(SETTING_UP, "");
            requestMtu();
        } else if (bond == BluetoothDevice.BOND_NONE && previous == BluetoothDevice.BOND_BONDING) {
            handler.removeCallbacks(bondTimeout);
            fail("Pairing failed. Check the PIN (123456 on radios without a screen, unless it was changed). If it keeps failing, remove the radio in Android's Bluetooth settings and connect again.", true);
        }
    }

    private void requestMtu() {
        step = STEP_MTU;
        boolean started;
        try {
            started = gatt.requestMtu(MTU);
        } catch (SecurityException e) {
            started = false;
        }
        if (started) handler.postDelayed(mtuTimeout, MTU_TIMEOUT_MS);
        else enableNotifications();
    }

    private final Runnable mtuTimeout = this::enableNotifications;

    private void mtuDone(int mtu, int status) {
        if (step != STEP_MTU) return;
        handler.removeCallbacks(mtuTimeout);
        if (status == BluetoothGatt.GATT_SUCCESS) RadioHub.log("Bluetooth packets up to " + mtu + " bytes");
        enableNotifications();
    }

    @SuppressWarnings("deprecation")
    private void enableNotifications() {
        if (step != STEP_MTU || gatt == null) return;
        handler.removeCallbacks(mtuTimeout);
        step = STEP_NOTIFY;
        try {
            gatt.setCharacteristicNotification(fromNum, true);
            BluetoothGattDescriptor d = fromNum.getDescriptor(CCCD);
            if (d == null) {
                linked();
                return;
            }
            boolean started;
            if (Build.VERSION.SDK_INT >= 33) {
                started = gatt.writeDescriptor(d, BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE) == BluetoothStatusCodes.SUCCESS;
            } else {
                d.setValue(BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE);
                started = gatt.writeDescriptor(d);
            }
            if (!started) {
                drop("Couldn't turn on notifications from the radio");
                return;
            }
        } catch (SecurityException e) {
            drop("Bluetooth permission was taken away");
            return;
        }
        handler.postDelayed(setupTimeout, BOND_TIMEOUT_MS);
    }

    private void notificationsOn(int status) {
        if (step != STEP_NOTIFY) return;
        handler.removeCallbacks(setupTimeout);
        if (status != BluetoothGatt.GATT_SUCCESS) {
            drop("The radio refused notifications (status " + status + ")");
            return;
        }
        linked();
    }

    private void linked() {
        step = STEP_DONE;
        directTries = 0;
        dropsInARow = 0;
        noService = 0;
        if (!everLinked) RadioHub.prefs(ctx).edit().putString(P_LINKED_ONCE, address).apply();
        everLinked = true;
        setState(LINKED, "");
        listener.onLinked();
        drain();
    }

    // ---- reading and writing ---------------------------------------------------------------

    private void drain() {
        if (state != LINKED) return;
        if (draining) {
            drainAgain = true;
            return;
        }
        draining = true;
        wake.acquire(60000);
        ops.add(new Op(true, null, null));
        next();
    }

    @SuppressWarnings("deprecation")
    private void next() {
        if (current != null || ops.isEmpty() || gatt == null) return;
        current = ops.poll();
        boolean started;
        try {
            if (current.read) {
                started = gatt.readCharacteristic(fromRadio);
            } else if (Build.VERSION.SDK_INT >= 33) {
                started = gatt.writeCharacteristic(toRadio, current.data, BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT) == BluetoothStatusCodes.SUCCESS;
            } else {
                toRadio.setWriteType(BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT);
                toRadio.setValue(current.data);
                started = gatt.writeCharacteristic(toRadio);
            }
        } catch (SecurityException e) {
            started = false;
        }
        if (!started) {
            Op op = current;
            current = null;
            if (op.retried) {
                if (!op.read && op.done != null) op.done.done(false, "Bluetooth refused the operation");
                drop("Bluetooth refused an operation twice");
                return;
            }
            // Android is busy with an operation of its own; try again in a moment.
            op.retried = true;
            ops.addFirst(op);
            handler.postDelayed(this::next, 150);
            return;
        }
        handler.postDelayed(opTimeout, OP_TIMEOUT_MS);
    }

    private final Runnable opTimeout = () -> {
        Op op = current;
        current = null;
        if (op == null) return;
        if (!op.read && op.done != null) op.done.done(false, "The radio stopped answering");
        drop("The radio stopped answering; starting the link over");
    };

    private void readDone(byte[] value, int status) {
        handler.removeCallbacks(opTimeout);
        Op op = current;
        current = null;
        if (op == null || !op.read) {
            next();
            return;
        }
        if (status != BluetoothGatt.GATT_SUCCESS) {
            drop("Reading from the radio failed (status " + status + ")");
            return;
        }
        if (value != null && value.length > 0) {
            try {
                listener.onFrame(value);
            } catch (RuntimeException e) {
                RadioHub.log("A frame wasn't handled: " + e);
            }
            ops.addFirst(new Op(true, null, null));
        } else if (drainAgain) {
            drainAgain = false;
            ops.addFirst(new Op(true, null, null));
        } else {
            draining = false;
        }
        next();
        idle();
    }

    private void writeDone(int status) {
        handler.removeCallbacks(opTimeout);
        Op op = current;
        current = null;
        if (op == null || op.read) {
            next();
            return;
        }
        boolean ok = status == BluetoothGatt.GATT_SUCCESS;
        if (op.done != null) op.done.done(ok, ok ? null : "Writing to the radio failed (status " + status + ")");
        if (!ok) {
            drop("Writing to the radio failed (status " + status + ")");
            return;
        }
        drain();
        next();
    }

    private void idle() {
        if (!draining && current == null && ops.isEmpty() && wake.isHeld()) wake.release();
    }

    // ---- ending a link ----------------------------------------------------------------------

    /** Something went wrong on a link that should stay up: start it over. */
    private void drop(String reason) {
        RadioHub.log(reason);
        closeGatt();
        failOps(reason);
        if (!wanted) {
            setState(IDLE, "");
            return;
        }
        // A link that keeps failing during setup waits a little longer each time.
        if (++dropsInARow > 2) {
            retryLater("The link failed " + dropsInARow + " times in a row");
            return;
        }
        directTries = 0;
        connect(true);
    }

    /** A problem a new try won't fix. stop: forget this radio until the app connects again. */
    private void fail(String why, boolean stop) {
        RadioHub.log(why);
        closeGatt();
        failOps(why);
        if (stop) wanted = false;
        setState(FAILED, why);
    }

    private void failOps(String why) {
        Op op = current;
        current = null;
        if (op != null && !op.read && op.done != null) op.done.done(false, why);
        for (Op o : ops) if (!o.read && o.done != null) o.done.done(false, why);
        ops.clear();
        draining = false;
        drainAgain = false;
        idle();
    }

    private void closeGatt() {
        handler.removeCallbacks(discover);
        handler.removeCallbacks(setupTimeout);
        handler.removeCallbacks(mtuTimeout);
        handler.removeCallbacks(bondTimeout);
        handler.removeCallbacks(opTimeout);
        handler.removeCallbacks(connectTimeout);
        handler.removeCallbacks(rearm);
        handler.removeCallbacks(retry);
        handler.removeCallbacks(directRetry);
        handler.removeCallbacks(afterBluetoothOn);
        step = STEP_NONE;
        BluetoothGatt g = gatt;
        gatt = null;
        toRadio = null;
        fromRadio = null;
        fromNum = null;
        closeQuietly(g);
    }

    private static void closeQuietly(BluetoothGatt g) {
        if (g == null) return;
        try {
            g.disconnect();
        } catch (RuntimeException ignored) {
            // already gone
        }
        try {
            g.close();
        } catch (RuntimeException ignored) {
            // already gone
        }
    }

    private void setState(int s, String d) {
        state = s;
        detail = d == null ? "" : d;
        listener.onLinkState(s, detail);
    }

    private boolean hasPermission() {
        if (Build.VERSION.SDK_INT < 31) return true;
        return ctx.checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) == PackageManager.PERMISSION_GRANTED;
    }

    private static int bondState(BluetoothGatt g) {
        try {
            return g.getDevice().getBondState();
        } catch (SecurityException e) {
            return BluetoothDevice.BOND_NONE;
        }
    }

    // ---- Android's callbacks ------------------------------------------------------------------

    private final BroadcastReceiver receiver = new BroadcastReceiver() {
        @Override
        @SuppressWarnings("deprecation")
        public void onReceive(Context context, Intent intent) {
            String action = intent.getAction();
            if (BluetoothAdapter.ACTION_STATE_CHANGED.equals(action)) {
                final int s = intent.getIntExtra(BluetoothAdapter.EXTRA_STATE, BluetoothAdapter.ERROR);
                handler.post(() -> adapterChanged(s));
            } else if (BluetoothDevice.ACTION_BOND_STATE_CHANGED.equals(action)) {
                BluetoothDevice d = intent.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE);
                if (d == null) return;
                final String addr = d.getAddress();
                final int bond = intent.getIntExtra(BluetoothDevice.EXTRA_BOND_STATE, BluetoothDevice.BOND_NONE);
                final int previous = intent.getIntExtra(BluetoothDevice.EXTRA_PREVIOUS_BOND_STATE, BluetoothDevice.BOND_NONE);
                handler.post(() -> bondChanged(addr, bond, previous));
            }
        }
    };

    private void adapterChanged(int s) {
        if (!wanted) return;
        if (s == BluetoothAdapter.STATE_TURNING_OFF || s == BluetoothAdapter.STATE_OFF) {
            if (state == BLUETOOTH_OFF) return;
            closeGatt();
            failOps("Bluetooth is off");
            setState(BLUETOOTH_OFF, "Bluetooth is off.");
        } else if (s == BluetoothAdapter.STATE_ON && state == BLUETOOTH_OFF) {
            RadioHub.log("Bluetooth is on again");
            directTries = 0;
            handler.postDelayed(afterBluetoothOn, 1000);
        }
    }

    private final Runnable afterBluetoothOn = () -> {
        if (wanted && state == BLUETOOTH_OFF) connect(true);
    };

    private final class Callback extends BluetoothGattCallback {
        private final int gen;

        Callback(int gen) {
            this.gen = gen;
        }

        private void run(Runnable r) {
            handler.post(() -> {
                if (gen == generation) r.run();
            });
        }

        @Override
        public void onConnectionStateChange(BluetoothGatt g, int status, int newState) {
            handler.post(() -> {
                if (gen == generation) connectionChanged(g, status, newState);
                else closeQuietly(g);
            });
        }

        @Override
        public void onServicesDiscovered(BluetoothGatt g, int status) {
            run(() -> servicesFound(status));
        }

        @Override
        public void onMtuChanged(BluetoothGatt g, int mtu, int status) {
            run(() -> mtuDone(mtu, status));
        }

        @Override
        public void onDescriptorWrite(BluetoothGatt g, BluetoothGattDescriptor d, int status) {
            run(() -> notificationsOn(status));
        }

        // Android 13 and later hand over the value here; earlier versions keep it in the characteristic.
        @Override
        public void onCharacteristicRead(BluetoothGatt g, BluetoothGattCharacteristic c, byte[] value, int status) {
            final byte[] v = value;
            run(() -> readDone(v, status));
        }

        @Override
        @SuppressWarnings("deprecation")
        public void onCharacteristicRead(BluetoothGatt g, BluetoothGattCharacteristic c, int status) {
            if (Build.VERSION.SDK_INT >= 33) return;
            final byte[] v = c.getValue();
            run(() -> readDone(v, status));
        }

        @Override
        public void onCharacteristicWrite(BluetoothGatt g, BluetoothGattCharacteristic c, int status) {
            run(() -> writeDone(status));
        }

        @Override
        public void onCharacteristicChanged(BluetoothGatt g, BluetoothGattCharacteristic c, byte[] value) {
            run(RadioLink.this::fromNumChanged);
        }

        @Override
        @SuppressWarnings("deprecation")
        public void onCharacteristicChanged(BluetoothGatt g, BluetoothGattCharacteristic c) {
            if (Build.VERSION.SDK_INT >= 33) return;
            run(RadioLink.this::fromNumChanged);
        }
    }

    private void fromNumChanged() {
        if (state == LINKED) drain();
    }

    /**
     * Everything on the link's thread runs through here. A mistake in the app's own code is
     * written to the log and the thread carries on: unhandled, it would end the whole app,
     * and with it the connection. A link left stuck by it is caught by the operation time limits.
     */
    private static final class SafeHandler extends Handler {
        SafeHandler(Looper looper) {
            super(looper);
        }

        @Override
        public void dispatchMessage(Message msg) {
            try {
                super.dispatchMessage(msg);
            } catch (RuntimeException e) {
                RadioHub.problem("Error on the radio link", e);
            }
        }
    }
}
