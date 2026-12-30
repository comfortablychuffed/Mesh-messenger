# Mesh Messenger

An open-source messaging app for Meshtastic radios, free and never sold.

**Version 0.4 is an Android app that stays connected like a texting app.** It connects to a
Meshtastic radio over Bluetooth and works like WhatsApp or Signal: one chat list for groups and
direct messages, notifications that pop up like a text even when the app is closed, with Reply
and Mark read right in the notification, saved contacts with nicknames, profiles with a map, and
details for every message (hops, route, signal, times). Relays and trackers are marked so nobody mistakes them
for people. Radio setup (region, channels, keys) stays in the Meshtastic app; this app changes
only what belongs to messaging: max hops, mutes and favourites.

Version 1 supports Meshtastic only; MeshCore support is planned for later, and the code is laid
out for it. The Chrome (web) version stopped at 0.3, because a web page can't stay connected
in the background.

## Install the Android app

1. On the phone, open the project's GitHub page, then **Releases**, and download
   `mesh-messenger-<version>.apk`.
2. Open the downloaded file. The first time, Android asks to allow installs from your browser
   or Files app; allow it for that app.
3. Disconnect the Meshtastic app from your radio, or close it. A radio talks to one app at a time.
4. Open Mesh Messenger and tap **Connect**. Android asks to find nearby devices; allow it. Pick
   your radio. If Android asks for a PIN, enter it: a radio with a screen shows it, and one
   without a screen (such as the T1000-E) uses 123456 unless it was changed.
5. Allow notifications when asked, so new messages pop up like texts.
6. When the app asks "Let it run in the background?", tap **Allow**, then **Allow** again in
   Android's question. Without it, Android may stop the app to save battery and it can't start
   again by itself.

From then on the app stays connected by itself: when you close it or swipe it away, when the
screen is off, and after the phone restarts. Android shows one quiet **Connected to your
radio** notification while it does. To stop, tap **Disconnect** on that notification or in the
app (Radio tab).

To update, install the newer APK over the old one, or add this project's address
(`https://github.com/comfortablychuffed/Mesh-messenger`) to the Obtainium app, which installs
apps from GitHub releases and offers each new one. Chats and contacts stay. Every release is
signed with the same key. To check a download, compare the signing certificate's SHA-256
fingerprint (Android's package installer, or `apksigner verify --print-certs`):

```
37:4F:42:F1:FA:9D:67:58:A0:12:04:66:B2:90:A1:71:D4:40:0A:4C:C0:EC:2A:0C:FD:9B:57:FE:57:81:2F:7D
```

If the **Connected** notification disappears on its own, or messages stop arriving with the
screen off for a long time, check the Radio tab's **Staying connected** section: the battery
setting should be **Unrestricted** (tap it to change). Some phones, Samsung's especially, stop
background apps to save power. If Android stops the app anyway, a **Not connected**
notification says so; tap **Reconnect**. The log (Radio, Diagnostics) then says why the app
was stopped, as Android recorded it.

**Known issue.** On some phones the maker's own battery manager ends the whole app while it is
connected, and the app can't start itself again until you open it. It was seen on a Motorola
razr 2024 (Android 16), several times a day, with the battery setting already on Unrestricted;
Android's record for each said "Foreground kill". The cause isn't confirmed, and the app can't
stop it. When you open the app again it fetches what the radio kept, but a radio holds only a
limited number of messages, so a long gap can lose some. Reports from other phones help: Radio,
Diagnostics, Share log, then open an issue on the project's GitHub page.

## The screens

- **Chats.** Groups (the radio's channels) and direct messages in one list, each labelled
  Public or Private. Tap a chat to open it, hold a message to react, reply or copy, and tap a
  message for its details. A message that arrives in another chat pops up at the top.
- **Profile.** Tap a contact, or a person's avatar or name in a chat. It shows their radio
  (model, role, battery and uptime if shared), when you last heard them and how (hops,
  signal), and a map: where they said they are, and where you were when you heard them. Buttons:
  Message, Save, Nickname, Trace route, and the chat's mute and hops.
- **Contacts.** Saved contacts first, then other people, then relays and devices.
- **Radio.** The connection, battery, firmware and preset; the region (read-only); max hops;
  privacy settings; staying connected (Android's battery and unused-app settings for the app);
  this app's settings and Diagnostics (radio details, size test, log).
  **Map** shows every radio you've heard: where they are, or where you heard them.

Relays (routers and repeaters) have square avatars with a tower and a **Relay** tag; trackers
and sensors are square too, with their own tag. People have round avatars with initials.

## Notifications

A new message pops up like a text, whether the app is open, in the background, swiped away or
not opened since the phone restarted. **Reply** sends straight from the notification and
**Mark read** clears it, without opening the app; the chat shows both the next time you open
it. Sound, vibration and Do Not Disturb follow your phone's settings; Android lists two
notification types, **Direct messages** and **Group messages**, so each can sound different
(Radio tab, **Notifications**). Muted chats stay silent, and a reaction alerts only when it is
to something you wrote. While the app is on screen it shows its own pop-up instead.

This works because the app has its own radio service: Android code that holds the Bluetooth
link, saves every packet on the phone until the screens have shown it, and posts the
notifications. It keeps the phone awake only while packets move. When the radio goes out of
range it waits for it with Android's low-power background connect and reconnects by itself.

If Android ends the app (to free memory, for example), the radio service starts again by
itself when the app's battery setting is **Unrestricted**; Android 12 and later don't allow it
otherwise. A quiet check about every 15 minutes does the same. When it can't, a **Not
connected** notification with a **Reconnect** button says so. When Android ends only the
screens' WebView to free memory, the radio connection carries on.

## Permissions

- **Nearby devices** (Bluetooth): to connect to the radio. Scan results are never used to work
  out where you are.
- **Notifications**: for new messages, and the **Connected** notice Android requires for an app
  that stays connected.
- **Run at startup**: so the radio connection comes back after the phone restarts or the app
  is updated, if you had a radio connected.
- **Run in the background** (asked once, after connecting): so Android lets the radio service
  start again by itself if it ended the app. You can change it in the Radio tab.
- **Location** (approximate, optional): only if you turn on **Note where I hear radios**. The app
  takes a rough fix when a packet arrives, at most every few minutes, and keeps it on the phone.
- **Internet**: only for map tiles.

## Test checklist

On a real radio, then send the log (Radio, Diagnostics, **Share log**, or **Copy log**). Lines
that start with "Radio service:" come from the Android side; they are kept in a file, so lines
from while the app was closed show too, including why Android last ended the app.

1. **Install and connect.** Did Android ask for nearby devices and the PIN? Did it reach
   Connected? Is there a quiet **Connected to …** notification?
2. **App closed.** Swipe the app away from recent apps. Have someone message you directly and
   in a group. Does each pop up within seconds, with your phone's usual sound?
3. **Reply and Mark read.** With the app still closed, reply from a notification. Does the
   other person get it? Mark the other one read. Then open the app: are your reply and both
   messages in the chats, at the times they happened, with nothing doubled?
4. **Restart.** Restart the phone and don't open the app. Does the **Connected** notification
   come back, and do messages still pop up?
5. **Range.** Walk out of Bluetooth range (or turn the radio off) for a few minutes and back.
   Does the notification say **Waiting for …** and then **Connected** again by itself?
6. **Bluetooth off and on.** Does it reconnect by itself after Bluetooth comes back?
7. **Disconnect.** Tap Disconnect on the notification. Does it go away and stay away, also
   after a restart? Connect again from the app.
8. **Mute.** Mute a group. Does it stay silent, with the app closed too?
9. **The second phone.** On the Pixel that showed "Alarms & reminders": does that screen stay
   away now?
10. **Battery setting.** After connecting, did the app ask "Let it run in the background?"
    Tap Allow. Does the Radio tab's **Staying connected** now say **Battery: Unrestricted**?
11. **Home, not swipe.** Open the app, press Home (don't swipe it away), and use the phone
    normally for a few hours. Is the **Connected** notification still there? Open the app: is
    it connected at once, without "Connecting"? If not, share the log.
12. **Battery use.** After a day connected, check the app's battery use in Android settings.
13. **Contacts and maps.** Save someone and give them a nickname; do notifications use the
    nickname? Open a profile and the Radio map with internet, then in airplane mode.
14. **Size test** (Diagnostics): 232 bytes sends; 233 fails with TOO_LARGE; 234 gets no reply.

## Build from source

Needs Node.js 20 or newer.

```sh
npm ci
npm test              # unit tests, against a simulated radio and a stand-in radio service
npm run test:java     # the radio service's plain-Java tests (needs a JDK)
npm run build         # web build, used by the simulator and the screen checks
npm run sim           # the app with a simulated radio at http://localhost:8080
npm run android:sync  # Android: dist-android/, copied into android/ by Capacitor
```

The APK is built by GitHub Actions (`.github/workflows/android.yml`) on every push to `main` and
on every tag such as `v0.4.0`, which also makes a GitHub Release. To build it yourself you also
need JDK 21 and the Android SDK: run `npm run android:sync`, then `./gradlew assembleRelease` in
`android/`. Set `SOURCE_DATE_EPOCH` (seconds) for builds that come out the same each time.

### Releases and the signing key

Android installs an update only if it is signed with the same key as the app on the phone.
The key is in `android/keystore/release.p12.enc`, encrypted with the password in the repository
secret `MM_KEYSTORE_PASSWORD`; the workflow refuses to build without it. Keep that password in a
password manager. Losing it means a new key, and everyone would have to uninstall the app,
losing their chats, to install the next version.

A release's page text comes from `RELEASE_NOTES.md` (the workflow copies it onto the release), so
update that file too. On github.com you can make the release without a computer: Releases, Draft
a new release, type the tag `v<version>` ("Create new tag on publish", target `main`), and
publish. The tag starts the workflow, which attaches the signed APK to that release a few
minutes later.

To release from a computer: change `version` in `package.json`, add the changes to `CHANGELOG.md`, run `npm test`,
commit, then tag `v<version>` and push the tag.

## Keeping up with Meshtastic

The protocol code is generated from Meshtastic's own `.proto` files, pinned to one release in
`meshtastic.json` and kept in `vendor/meshtastic-protobufs/`. To move to a newer release:

```sh
npm run update-protobufs -- v2.7.27
npm test
```

The update lists every message, field and enum value that was added, changed or removed.
Unknown fields from newer firmware are skipped and unknown enum values show as
"Unknown (n)", so an older build keeps working with newer firmware. When Meshtastic adds a
region, add it to `src/meshtastic/regions.js`; a test fails until every region code is listed.

## How it is put together

```
src/
  main.js, index.html, styles.css   app core: routing, chats, contacts, outbox, saving
  ui/                               screens: chats, thread, info, profile, contacts, radio, map, diag
  core/                             network-neutral parts: chats, people, node kinds, adapter contract, log
  meshtastic/                       everything that knows Meshtastic
    ble.js                          Web Bluetooth link (Chrome; the simulator)
    ble-service.js                  Android: the link through the app's radio service, and replay
    adapter.js                      handshake, frames, sending, delivery, settings, trace route
    proto.js, text.js, regions.js   protocol helpers, airtime, plain-language text, regions
    schema.gen.js                   generated from the pinned .proto files; never edit by hand
  platform/                         web or Android: Bluetooth, notifications, location, background
  lib/                              protobuf codec, map maths, map tile cache, helpers
  pwa/                              web version: service worker, manifest, icons
android/                            the Android app (Capacitor 8), built by GitHub Actions
  app/src/main/java/…/radio/        the radio service (Java): Bluetooth link, packet journal,
                                    notifications with Reply and Mark read, restart after reboot,
                                    the restart check, its log file and why the app last ended
scripts/                            build, schema generator, protobuf updater, simulator, zip
test/                               unit tests and the simulated radio
vendor/meshtastic-protobufs/        pinned Meshtastic definitions (GPL-3.0)
```

Rules the code follows:

- Screens talk only to the adapter contract. A MeshCore adapter will implement the same
  contract later; nothing outside `src/meshtastic/` knows Meshtastic details.
- The screens have no runtime dependencies: plain JavaScript, about 70 KB compressed. The
  Android version adds Capacitor, three plugins (Bluetooth device picker, app, location) and the
  app's own radio service in Java.
- The radio service reads only what notifications need (who it's from, which chat, the text);
  the screens decode everything else, so there is one full Meshtastic decoder.
- No polling. The phone reads from the radio only when the radio says it has data, and takes a
  location fix only when a packet arrives.
- Logs never hold keys, PINs, passwords, exact positions or message text.

## Firmware behaviour this build relies on

Checked in the Meshtastic firmware source, 2.6.11 and 2.7.26:

- **Hop limit.** The firmware keeps the hop limit the phone sets on a packet. A packet that asks
  for an acknowledgement with hop limit 0 gets the node's configured limit
  (`ReliableRouter.cpp`). The app sends the chat's hop setting, or the node's configured limit,
  on every message.
- **Text size.** One LoRa packet holds 255 bytes and the header takes 16. Direct messages with
  public-key encryption add 12 bytes, and a text message adds 7 bytes of framing
  (`Router.cpp`, `RadioInterface.h`). That leaves 232 bytes for a channel message and 220 for
  an encrypted direct message. A reply adds 5 bytes. A payload over 233 bytes fails to decode on
  the node, which then sends nothing back.
- **Setup in two steps.** `want_config_id` 69420 returns the settings without the node list,
  and 69421 returns only the node list (`PhoneAPI.cpp`, firmware 2.6 and later).
- **Held packets.** While no app is connected, the node keeps up to 32 packets for the phone
  and hands them over after setup with their original receive time (`mesh-pb-constants.h`).
- **Delivery status.** A broadcast counts as relayed when the node hears another node repeat
  it; the radio doesn't say which one. A direct message is delivered when the destination
  acknowledges it, and the acknowledgement carries its own hops and signal.
- **Settings from the phone.** The phone's own node takes admin messages from the phone
  without a session key, unless the node is in managed mode (`AdminModule.cpp`). Changing the
  hop limit applies at once. Muting a channel (`module_settings.is_muted`) or a node
  (`toggle_muted_node`) is firmware 2.7 and later. Favourites (`set_favorite_node`,
  `remove_favorite_node`, firmware 2.3 and later) are never dropped from the node list when it
  is full; nRF52 radios such as the T1000-E keep 80 nodes (`NodeDB.cpp`, `mesh-pb-constants.h`).
- **What other radios share.** A node's name, model, role and public key (`User`), its
  position at its channel's precision, and battery and uptime if telemetry is on. Its firmware
  version is not shared: asking for it needs an admin key (`AdminModule.cpp`).
- **Last relay and trace route.** A received packet records only the last byte of the relay's
  node ID, so the app names the relay only as a best guess. A full route needs a trace route
  (`TRACEROUTE_APP`), which the app sends only when asked.

## Privacy

- Chats, contacts, nicknames, positions and places you heard radios are stored only on the
  phone. Nothing goes to a server, and the Android app is excluded from cloud backup.
- Map tiles come from OpenStreetMap: the tile server sees which map areas you view, not who or
  what is on them. Viewed tiles are kept on the phone, up to about 4000.
- The log hides keys, PINs and passwords, rounds positions to about 11 km and leaves out
  message text. "Keep raw frames" (off by default) records the frames exactly, for deep
  debugging only.

## License

GPL-3.0-only; see `LICENSE`. Includes the Meshtastic protobuf definitions, also GPL-3.0-only.
The Android app includes Capacitor and the Capacitor plugins for Bluetooth LE, notifications,
geolocation, the app lifecycle and the foreground service, all under the MIT license. Map data
© OpenStreetMap contributors (ODbL).
Not affiliated with or endorsed by Meshtastic LLC. Meshtastic® is a registered trademark of
Meshtastic LLC.
