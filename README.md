# Mesh Messenger

An open-source messaging app for Meshtastic radios, free and never sold.

**Version 0.3 is an Android app.** It connects to a Meshtastic radio over Bluetooth and works
like WhatsApp or Signal: one chat list for groups and direct messages, notifications that pop
up like a text, saved contacts with nicknames, profiles with a map, and details for every
message (hops, route, signal, times). Relays and trackers are marked so nobody mistakes them
for people. Radio setup (region, channels, keys) stays in the Meshtastic app; this app changes
only what belongs to messaging: max hops, mutes and favourites.

The same app also runs in Chrome as a web page, without background notifications. Version 1
supports Meshtastic only; MeshCore support is planned for later, and the code is laid out for it.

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

To update, install the newer APK over the old one; chats and contacts stay. Every release is
signed with the same key. To check a download, compare the signing certificate's SHA-256
fingerprint (Android's package installer, or `apksigner verify --print-certs`):

```
37:4F:42:F1:FA:9D:67:58:A0:12:04:66:B2:90:A1:71:D4:40:0A:4C:C0:EC:2A:0C:FD:9B:57:FE:57:81:2F:7D
```

If messages stop arriving with the screen off for a long time, set the app's battery use to
**Unrestricted** in Android settings (Apps, Mesh Messenger, Battery). Some phones stop
background apps to save power.

## Or use the web version

Drop `mesh-messenger-<version>-web.zip` on [app.netlify.com/drop](https://app.netlify.com/drop)
(signed in, or Netlify deletes the site), then open the address in Chrome on Android. iPhone
browsers can't use Bluetooth. The web version can't stay connected in the background, so it
has no system notifications.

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
  privacy settings; this app's settings and Diagnostics (radio details, size test, log).
  **Map** shows every radio you've heard: where they are, or where you heard them.

Relays (routers and repeaters) have square avatars with a tower and a **Relay** tag; trackers
and sensors are square too, with their own tag. People have round avatars with initials.

## Notifications

In the Android app, a new message pops up like a text, with **Reply** and **Mark read**. Sound,
vibration and Do Not Disturb follow your phone's settings; Android lists two notification types,
**Direct messages** and **Group messages**, so each can sound different. Muted chats stay
silent, and a reaction alerts only when it is to something you wrote. While the app keeps the
radio connected in the background, Android shows one quiet **Connected to your radio**
notification; Android requires it for an app that stays connected.

## Permissions

- **Nearby devices** (Bluetooth): to connect to the radio. Scan results are never used to work
  out where you are.
- **Notifications**: for new messages.
- **Location** (approximate, optional): only if you turn on **Note where I hear radios**. The app
  takes a rough fix when a packet arrives, at most every few minutes, and keeps it on the phone.
- **Internet**: only for map tiles.

## Test checklist

On a real radio, then send the log (Radio, Diagnostics, **Download log**).

1. **Install and connect.** Did Android ask for nearby devices and the PIN? Did it reach
   Connected? Note "Settings loaded" and "Node list loaded" in Diagnostics.
2. **Notifications.** Lock the phone and have someone message you directly and in a group. Does
   each pop up, with your phone's usual sound? Reply from the notification: does it send?
3. **Mute.** Mute a group. Does it stay silent, and does the radio stop beeping for it?
4. **Background.** Leave the app in the background for an hour. Is the "Connected" notification
   still there, and do messages still arrive? Check the app's battery use in Android settings.
5. **Contacts.** Save someone and give them a nickname. Later, in the Meshtastic app, are they
   a favourite?
6. **Maps.** Open a profile and the Radio map with internet, then in airplane mode. Do the areas
   you viewed still show?
7. **Where you heard them.** Turn on "Note where I hear radios", allow approximate location,
   and move around. Do places show up on the Radio map ("Where I heard them")?
8. **Max hops.** Set 4, check it in the Meshtastic app later, set it back.
9. **Size test** (Diagnostics): 232 bytes sends; 233 fails with TOO_LARGE; 234 gets no reply.
10. **Keyboard.** In a chat, does the keyboard leave the message box visible?
11. **Range.** Walk out of Bluetooth range and back. Does it reconnect by itself?

## Build from source

Needs Node.js 20 or newer.

```sh
npm ci
npm test              # unit tests, against a simulated radio
npm run build         # web: dist/ and release/mesh-messenger-<version>-web.zip
npm run sim           # the app with a simulated radio at http://localhost:8080
npm run android:sync  # Android: dist-android/, copied into android/ by Capacitor
```

The APK is built by GitHub Actions (`.github/workflows/android.yml`) on every push to `main` and
on every tag such as `v0.3.0`, which also makes a GitHub Release. To build it yourself you also
need JDK 21 and the Android SDK: run `npm run android:sync`, then `./gradlew assembleRelease` in
`android/`. Set `SOURCE_DATE_EPOCH` (seconds) for builds that come out the same each time.

### Releases and the signing key

Android installs an update only if it is signed with the same key as the app on the phone.
The key is in `android/keystore/release.p12.enc`, encrypted with the password in the repository
secret `MM_KEYSTORE_PASSWORD`; the workflow refuses to build without it. Keep that password in a
password manager. Losing it means a new key, and everyone would have to uninstall the app,
losing their chats, to install the next version.

To release: change `version` in `package.json`, add the changes to `CHANGELOG.md`, run `npm test`,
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
    ble.js                          Web Bluetooth link (Chrome)
    ble-native.js                   Android Bluetooth link (the Capacitor Bluetooth plugin)
    adapter.js                      handshake, frames, sending, delivery, settings, trace route
    proto.js, text.js, regions.js   protocol helpers, airtime, plain-language text, regions
    schema.gen.js                   generated from the pinned .proto files; never edit by hand
  platform/                         web or Android: Bluetooth, notifications, location, background
  lib/                              protobuf codec, map maths, map tile cache, helpers
  pwa/                              web version: service worker, manifest, icons
android/                            the Android app (Capacitor 8), built by GitHub Actions
scripts/                            build, schema generator, protobuf updater, simulator, zip
test/                               unit tests and the simulated radio
vendor/meshtastic-protobufs/        pinned Meshtastic definitions (GPL-3.0)
```

Rules the code follows:

- Screens talk only to the adapter contract. A MeshCore adapter will implement the same
  contract later; nothing outside `src/meshtastic/` knows Meshtastic details.
- The web version has no runtime dependencies: plain JavaScript, about 60 KB compressed. The
  Android version adds Capacitor and five plugins, about 10 KB more, left out of the web build.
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
