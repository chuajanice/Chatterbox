# Chatterbox

On the **improvement** branch the website creates accounts and hands off to Android. The **Chatterbox v0.5** app provides sign-in, account messaging, file sharing, calls and direct device pairing. Existing accounts, SQLite data and uploads use the same server as before.

**Start here:** [Step-by-step laptop, phone, Tailscale and pairing setup](docs/MOBILE-SETUP.md) · [Download the account-enabled APK](android-direct/demo/chatterbox-direct.apk)

On Windows, run `npm.cmd ci` and `npm.cmd start` in this project folder with Node.js 22.13 or newer. Open the laptop’s printed HTTP address on your phone. Register once, then tap **Open Android app** or **Download APK**. Enter the same server address and sign in from the app. For an existing account, skip registration.

## Android account features

- **General room** - the public channel every connected device shares.
- **Public rooms** - create additional named rooms from the Rooms section. Everyone on the server can see and join them.
- **Private messages** - click a name under **Online** to open a one-to-one conversation.
- **Favorites** - use the **+** button next to an online user to add them to favorites. Favorites appear in their own section of the side panel with live online/offline status, and the **?** button removes them again.
- **Groups** - create a named group and choose its members. Group messages only reach members. View the member list and leave a group from the chat menu.
- **Chat members** - the side panel shows the full member list in groups and everyone online in public rooms.
- **Mentions** - type `@` to pick an online user. Mentioned messages are highlighted for the recipient, with a notification and a louder alert sound.
- **Pinned messages** - pin or unpin any message in a room, group, or DM. The pin button in the header shows the current count and opens the list.
- **Search all chats** - search messages across public rooms, your groups, and your DMs from the chat menu. Ctrl/Cmd+F still filters the current conversation.
- **Export** - download the current conversation as HTML or JSON from the chat menu.
- **Drafts** - unsent text is saved per conversation in local storage and shown in the sidebar.
- **Files & images** - use the paperclip, paste, or drag files onto the composer. Attach a file and type a message to send both together in one action. Uploads show progress and can be cancelled. Images get an inline preview.
- **Audio & video calls** - open a private message and use the header buttons. Calls are peer-to-peer WebRTC and stay on the LAN.
- **Group voice & video calls** - open a group and use the phone or camera button to start a call. Members receive an invitation, and can join an ongoing call from the group banner. Up to 8 people can join, with a participant grid, microphone mute, camera toggle, screen sharing and a return-to-chat control. Leaving does not end the call for the other members; the last person leaving ends it. Signalling is restricted to authenticated group members and the device that joined. A brief connection loss has a 10-second reconnect grace period. Group calls also appear in call history.
- **Call extras** - screen sharing during video calls, microphone/camera/speaker selection, ring timeout, ICE restart, and a per-device call history.
- **Replies** - quote a message so the thread stays readable.
- **Reactions** - tap the smiley on any message to react. Reactions are live for everyone in the conversation.
- **Edit & delete** - edit or delete your own messages; attachments can be deleted too. Unsent messages leave a visible placeholder in the conversation.
- **Read receipts** - see when the other side has read your message (single/double check).
- **Typing indicators** - scoped to the conversation you are typing in.
- **Unread badges** - per-conversation counts, plus a count in the browser tab title.
- **Mobile gestures** - tap a message to reveal actions, swipe right to reply, and use the slide-over sidebar.
- **Accessibility** - keyboard message navigation, focus trapping in dialogs, live-region announcements, and reduced-motion support.
- **Sounds, message alerts, light/dark themes** - all remembered on the device. Pick from presets or build a custom color palette with the **Colors** button.

## Registration and SQLite migration

The server initializes a new database on first start. To upgrade an existing database, stop Chatterbox and run `npm.cmd run db:migrate`. The command verifies a backup of the existing database before applying the upgrade in a transaction.

Startup, backup, and migration use the same database path. The default is `chatterbox.sqlite` in the app folder. If only the legacy `scripts/chatterbox.sqlite` exists, all three commands use it where it is. If both files exist, set `CHATTERBOX_DB_PATH` to the file you intend to use. Preserve both copies until you have identified which data each contains. See [backup and recovery instructions](COPY_INTO_VSCODE.md#backup-and-recovery).

## Verification and operating limits

`npm.cmd test` runs migration and HTTP integration tests on disposable databases. Physical LAN access, browser accessibility/responsiveness, camera/microphone permissions and real WebRTC media need manual verification.

Group-call tests cover three-person signalling, private membership, CSRF, device ownership, capacity, ICE ordering, deterministic offer/answer roles, late joins, leaving, history, reconnects, screen-track replacement and media cleanup. For browser development, `node scripts/serve-group-call-check.mjs` prints a temporary loopback-only fixture URL. It uses the actual UI with two automatic peers and synthetic audio/video, without using real accounts, microphones or cameras; choose the fixture group and start either call mode. It reports received RTP streams in the console and closes after 15 minutes. This fixture is separate from normal Chatterbox access on port 3000.

Sessions expire after seven days. The server rejects cross-origin requests and requires a CSRF token for authenticated mutations. Message, signalling, upload and connection budgets bound resource use. Rate limits are process-local and reset on restart. Saved attachment counts and disk usage are rebuilt from the file index at startup.

See `IMPLEMENTATION_REPORT.md` for historical registration integration results.

## Optional MySQL storage

SQLite is the default. The [MySQL design](docs/mysql/README.md) documents the normalized schema and ERD. The [Phase 3 setup and rehearsal guide](docs/mysql/PHASE-3.md) covers a separate development database, SQLite import, verification and rollback.


## Improvement branch verification

Run `npm run check` and `npm test`. The packaged account UI talks to the existing authenticated HTTP API and SSE stream through a device-local connection. Android mediates camera, microphone, screen capture, notifications and file selection. The separate paired chat enables temporary text and voice after peer connection.

[Current device checks](docs/PHYSICAL-TESTS.md) · [Historical Phase 10 recovery guide](docs/PHASE-10-DEMO.md#sqlite-backup-and-recovery-on-windows)
