# Changelog

## 0.4.1 (2026-12-10)

Fixes some causes of the radio connection stopping and not coming back until the app was opened.
One cause is not fixed: on some phones the maker's battery manager ends the whole app while it
runs (see "Known issue" in the README).

**Staying connected**

- The app's screens run in a separate WebView process. If you leave the app with Home instead
  of swiping it away, Android can end that process to free memory. The app didn't handle that,
  so Android ended the whole app, the radio connection with it. Now only the screens close; the
  radio service carries on, and the screens open fresh next time.
- The log now records why Android ended the app each time. On a Motorola razr 2024 it showed
  "Foreground kill" while the radio service was running, several times a day. That is the phone's
  own battery manager, not something the app can prevent.
- After Android ends the app for any reason, the radio service starts again by itself, if
  Android allows it. Android 12 and later allow that only when the app's battery setting is
  **Unrestricted**. The app now asks once, after connecting ("Let it run in the background?"),
  and the Radio tab's new **Staying connected** section shows the setting, and Android's
  "Manage app if unused" setting, with a tap to change each.
- A quiet check about every 15 minutes starts the radio service again if Android ended it.
  When Android doesn't allow that, a **Not connected** notification says so, and its
  **Reconnect** button starts it.
- A radio the app has connected to before is no longer mistaken for "not a Meshtastic radio"
  after Android ended the app, which stopped it from reconnecting.
- A mistake in the radio service's own code is logged and the connection carries on, instead
  of ending the app.
- Pairing or a missing permission that stops the radio service in the background now shows a
  **Can't connect** notification that says why.

**Opening the app**

- When the radio service kept the link while the app was closed, the app is connected the
  moment it opens. It reads the radio's settings again quietly instead of showing "Connecting"
  and "Loading your radio's settings". Messages you write in those few seconds wait and send
  right after.
- While the radio's settings load, the chat list shows the radio as it was last saved, so
  groups don't flicker.

**Diagnostics**

- The radio service's log is kept in a file. It survives Android ending the app, so a stop
  that happened while nobody watched still shows, each line once.
- Each time the app starts, the log says why its last run ended, as Android recorded it (for
  example "Android ended it to free memory"), and a crash is written to the log first.
- **Share log** and **Share previous log** open Android's share sheet. The Download buttons did
  nothing in the Android app. The shared file is the same text as Copy log.
- The log text marks each new day, and "saved by the radio service" notes say which day when
  it wasn't today. The header says when the log was taken.
- The log header shows the app's real version (it said MeshMessenger/0.3).

**Other**

- A message sent while the node list loads gets the usual time for its receipt after the list
  is done, instead of sometimes being marked "no answer from your radio" just before it came.

## 0.4.0 (2026-12-08)

The app now stays connected like a texting app: messages notify whether or not it's open.

**Always connected**

- A radio service of the app's own, in Android code (Java), holds the Bluetooth link to the
  radio. It keeps running when the app is swiped away, with the screen off, and when Android
  ends the app, and it starts again by itself after the phone restarts or the app is updated.
  It stops only when you tap Disconnect, in the app or on its notification.
- When the radio goes out of range or is turned off, it waits for it with Android's low-power
  background connect and reconnects by itself, however long it takes. It no longer gives up
  after ten tries.
- Every packet is saved on the phone until the screens have shown it. When you open the app,
  messages that arrived while it was closed are in their chats at the times they arrived, each
  once.
- It keeps the phone awake only while packets are moving. Version 0.3's background service held
  the phone awake the whole time it was connected.

**Notifications**

- Messages notify the moment they arrive. In 0.3 the notification only appeared when you opened
  the app again (the notifications plugin was waiting for an "Alarms & reminders" screen that
  Android wouldn't show in the background), and on some phones that screen opened by itself.
  The plugin is gone; the radio service posts the notifications.
- Reply and Mark read work from the notification without opening the app. The reply goes out
  through the radio service; the chat shows it next time, with its delivery receipt.
- Notifications look like a texting app's: the last few messages of the chat, with names, and
  a group's name as the title. Nicknames and mutes from the app apply.
- The Radio tab's **Notifications** row opens Android's notification settings for the app.

**Other changes**

- The Chrome (web) version stays at 0.3. Releases have the APK only.
- The "Reconnect by itself" setting is gone from the Android app; it always does.
- Diagnostics shows the radio service's own log lines ("Radio service: …").
- Tests: a stand-in for the radio service runs the screens' side against the simulated radio
  (saved packets, replies from a notification, a link that drops and returns, disconnecting),
  and plain-Java tests check the service's protobuf reading and writing byte for byte against
  the screens' encoder.

## 0.3.0 (2026-12-07)

The Android app. Radio setup now stays in the Meshtastic app; this app is for messaging.

**Android app**

- Installs from an APK, with its own icon. No browser, works offline, and uses Android's own
  Bluetooth. It connects to the last radio by itself when it starts.
- Stays connected in the background. Android shows one quiet "Connected to your radio"
  notification while it does.
- New messages pop up like a text, with Reply and Mark read. Sound, vibration and Do Not
  Disturb follow the phone's settings; "Direct messages" and "Group messages" are separate
  notification types in Android settings. Muted chats stay silent.
- Built and signed by GitHub Actions; each version tag makes a GitHub Release with the APK and
  the web zip.

**Contacts and profiles**

- Contacts are grouped: saved contacts first, then people, then relays and devices.
- Saving a contact also marks it as a favourite on the radio (firmware 2.3 and later), so the
  radio keeps it, and its key for encrypted messages, when the node list is full. Radios
  starred in the Meshtastic app show as saved.
- Nicknames, kept on the phone. The radio's own name still shows beside them.
- A profile for every radio: model, role, battery, voltage, uptime and channel use when it
  shares them, its key, when you last heard it and how (hops, signal, internet), trace route,
  and the chat's mute and hops. Its firmware version isn't shared over the mesh, so the profile
  says so instead of guessing.
- Relays (routers and repeaters) have square avatars with a tower icon and a Relay tag;
  trackers and sensors get their own icon and tag. People keep round avatars with initials.

**Maps**

- Each profile has a map: where the radio said it is, with a circle for its channel's
  precision, and the places you were when you heard it.
- The Radio tab has a Map view of every radio you've heard: where they are, or where you heard
  them, for the last 24 hours, 7 days, or all.
- "Note where I hear radios" (off until you turn it on): a rough phone location, taken only
  when a packet arrives over the air, kept on the phone.
- OpenStreetMap tiles, kept on the phone as you view them (up to about 4000), so maps you've
  looked at work without internet. Markers still show on a plain grid where there are no tiles.

**Other**

- A message that arrives in another chat pops up at the top of the app.
- The region picker is gone. The Radio tab shows the region, its band, power limit and airtime
  limit, and says to change it in the Meshtastic app. A radio with no region set says so.
- The Android back button closes the message menu and goes back a screen; on the chat list it
  puts the app in the background instead of closing it.

## 0.2.0 (2026-12-06)

The messaging app, built on the 0.1 Bluetooth connection. Three tabs: Chats, Contacts and Radio.

**Chats**

- One list for groups and direct messages, like WhatsApp or Signal: newest first, unread
  counts, search, and filters for All, Unread, Groups and Direct.
- Every chat is labelled **Public** or **Private**. Public: anyone with Meshtastic nearby can
  read it (a channel on the default or another well-known key, or a direct message that isn't
  end-to-end encrypted). Private: a channel with its own key, or an end-to-end encrypted
  direct message.
- Groups are the radio's channels. Messages show who sent them, how many hops they took,
  whether they came over the internet (MQTT), and how long the radio held them while the
  app was closed.
- Ticks for messages you send: waiting, taken by your radio, relayed (another radio repeated
  it), delivered (direct messages only, when the other radio confirms), or not delivered,
  with the reason and Retry.
- The byte counter knows the limit for each chat: 232 bytes in a group, 220 in an encrypted
  direct message, 5 fewer for a reply.
- Hold a message to react (👍 ❤️ 😂 😮 😢 🙏), reply, copy it or see its details. Replies
  and reactions use Meshtastic's own fields, so the official apps show them too.
- Mute a group or a person from its info screen. On firmware 2.7 and later the mute is saved
  on the radio, so the radio's own buzzer and vibration stay quiet too. On older firmware it
  is saved in the app only.
- Messages written while the radio is away wait in an outbox and send in order once it is
  connected and ready.
- History and drafts are kept on the phone for each radio, up to 300 messages per chat.

**Message details** (tap a message)

- Messages you sent: each delivery step with its time, the hop limit, size, time on air and
  encryption. For direct messages, the confirmation's hops and signal and the round-trip time.
  Meshtastic has no read receipts for groups, so a group message shows the signs it got
  through instead.
- Messages you received: the sender, hops used out of the hops allowed, the likely last
  relay (the radio records only the last byte of its ID, so the name is a best guess),
  signal on the last hop, size, time on air and encryption.
- Trace route, from a direct message or a contact: the path to that radio and back, with the
  signal on each hop. It runs only when you tap it, because it uses airtime.

**Radio settings**

- Region picker: choose your country on a map, then the band if Meshtastic lists more than
  one for it. The app suggests a country from the phone's time zone, without asking for your
  location. Before anything is written it shows the frequencies, power limit and airtime
  limit, with a note that the list is a guide, not legal advice. The radio restarts to apply a
  new region and the app reconnects by itself.
  - Countries come from Meshtastic's region-by-country table (61 countries, checked against
    the table on 2026-12-06). Region details come from the firmware 2.7.26 region table (26
    regions, checked value by value).
  - Regions that the protobufs define but firmware 2.7.26 doesn't have (EU_866, EU_874,
    EU_917, EU_N_868 and the ITU 2 m regions) aren't offered: the radio would stop
    transmitting. A country the table doesn't list gets no guess; pick from all 26 regions.
- Max hops, 1 to 7, on the Radio tab. Saved on the radio, so it also applies to the radio's
  own position and status updates. Warns about anyone you've messaged who is probably out of
  reach.
- Hops per chat: a chat can use the radio's setting or its own number for what you send there.
- The Radio tab shows battery, firmware, preset and region, and privacy: where your exact
  position is shared, internet upload, and the Bluetooth PIN. The 0.1 screens (radio details,
  size test and log) are under Radio, then Diagnostics.

**Other**

- Contacts lists every radio your node knows, with hops, last heard and whether direct
  messages to it are end-to-end encrypted. Tap one to message it.
- Works offline: chats and the last known radio details show without a connection.
- The Android back button goes back one screen instead of closing the app. Pulling down no
  longer reloads the page.
- The app script is about 60 KB compressed (0.1.1: about 30 KB).

## 0.1.1 (2026-12-06)

Fixes from the first real-node test (T1000-E, firmware 2.7.26).

- Connects in two steps, like the official apps: settings first, then the node list in the
  background. On a node that knows 80 others, the app is usable after about 4 s instead
  of 13 s. Older firmware that sends everything at once still works.
- Packets the node held while no app was connected (up to 32, handed over after setup)
  no longer push a node's last-heard time, signal or hop count backwards. This made the
  first session show 10 nodes heard in 2 hours where there were 25.
- Messages that waited on the node show how long they waited and when the radio received them.
- "Direct" counts only neighbours heard in the last 2 hours.
- A channel without a name shows the preset name, as the firmware names it.
- Warns when a channel shares your exact position, and shows whether your packets may be
  uploaded to the internet (OK to MQTT).
- Low battery (20% or less) is highlighted.
- Packets the node couldn't decrypt show "channel hash", not a channel number.
- The log is kept on the phone and survives a reload or Chrome closing the page; the
  previous session's log can be downloaded from the Log tab.

## 0.1.0 (2026-12-06)

First test build: the Bluetooth connection test for Meshtastic.

- Connects from Chrome on Android through the Meshtastic Bluetooth client API. Android's own
  dialog handles the PIN.
- Loads the node's settings and node list. Shows hardware, firmware, region, preset, hop
  limit, channels with their key type and position precision, battery and pairing mode, and
  warns about the default PIN.
- Sends and receives text on channels and as direct messages, with delivery status: queued,
  relayed, delivered, or failed with the reason.
- Byte counter uses the firmware's real limits: 232 bytes on a channel, 220 for an encrypted
  direct message. A size test fills exact sizes.
- Reconnects by itself, with backoff, when the link drops.
- Logs every frame; copy or download the log. The log hides keys, PINs, passwords, exact
  positions and message text.
- Works offline once loaded, and offers a reload when a new version is ready.
- Protocol code generated from Meshtastic protobufs v2.7.26. Checked against a simulated node
  that follows firmware 2.6.11; not yet tested on a real node.
