**Mesh Messenger 0.4.1** — a free, open-source Android messaging app for Meshtastic radios. It stays connected in the background, so messages pop up like texts even when the app is closed.

## Install

1. On your Android phone, download the **.apk** below (under Assets) and open it. Android asks once to allow installs from your browser or Files app.
2. Close or disconnect the Meshtastic app first: a radio talks to one app at a time.
3. Open Mesh Messenger, tap **Connect**, and pick your radio (a radio without a screen uses PIN 123456 unless you changed it).
4. Allow notifications, then tap **Allow** when it asks to run in the background.

Updates install over the old version, and chats stay. You can also add this page's address to the Obtainium app to get updates automatically.

## Known issue

On some phones the maker's battery manager ends the app while it is connected, and it can't start itself again until you open it. Seen on a Motorola razr 2024 (Android 16) several times a day. If messages stop arriving, open the app and it fetches what the radio kept; a radio holds only a limited number of messages. Reports from other phones help: Radio, Diagnostics, Share log, then open an issue here.

This is an early version. Full details are in [CHANGELOG.md](https://github.com/comfortablychuffed/Mesh-messenger/blob/main/CHANGELOG.md).
