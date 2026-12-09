# Chatterbox

A local web chat for devices on the same network. Accounts, sessions, and chat history use SQLite via Node.js built-in `node:sqlite`. An opt-in MySQL backend is available through `mysql2`. **Node.js 22.13+ required.**

## Run it

```powershell
npm.cmd start
```

If PowerShell blocks `npm.ps1` ("running scripts is disabled on this system"), use `npm.cmd start` or `node server.js`.

Open `http://localhost:3000` on the laptop. On another device connected to the same Wi-Fi, open the printed LAN address and select **No account? Create one**. HTTP sends credentials and sessions unencrypted. Use a trusted private network and a unique test password.

## Features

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
- **PWA** - install Chatterbox from the browser on a secure origin. Notifications open the exact conversation and message.
- **Sounds, desktop alerts, light/dark themes** - all remembered on the device. Pick from presets or build a custom color palette with the **Colors** button.

Run `npm test` to verify registration, login, authentication, and SQLite persistence. Set a different port with `PORT=4000 npm start`. Files are capped at 100 MB by default; change that with `MAX_FILE_MB=250 npm start`.

The initial session check (`GET /api/auth/session`) returns a successful signed-out response when there is no session. Protected endpoints still return 401 without a login. Connection failures and timeouts appear inside the account form. Usernames use 3–24 letters, numbers, dots or underscores, and passwords use 8–128 characters.

## Cross-origin/mobile deployment

The old `?server=` cross-origin server override is disabled in this authenticated version. Cookie sessions, CSRF protection and the browser frontend currently require the same origin for the app and API. To add native app clients later, design a separately authenticated mobile client interface instead of exposing cross-origin cookies.

## How it works

- `server.js` - Node HTTP server. Serves the static app, authenticated endpoints, and SSE (`GET /events`).
- `auth-db.mjs` - SQLite auto-migration, salted password hashing, sessions, credential verification.
- `public/` - the dependency-free UI, service worker, manifest, and icons.
- Messages are posted to `POST /api/messages` with a channel (`general`, `dm:<a>:<b>`, `group:<id>`, or `room:<id>`).
- Conversations and actions:
  - `POST /api/groups`, `POST /api/groups/leave`, `POST /api/rooms`
  - `POST /api/messages/edit`, `POST /api/messages/delete`, `POST /api/messages/pin`
  - `POST /api/reactions`, `POST /api/read-receipt`, `POST /api/typing`
- Favorites (friends API):
  - `GET /api/friends` lists your favorites with live online status
  - `POST /api/friends` with `{ friendId }` adds a mutual favorite
  - `POST /api/friends/remove` with `{ friendId }` removes one
- Discovery and history:
  - `GET /api/search?id=<user>&q=<query>` (optional `channel`)
  - `GET /api/export?id=<user>&channel=<channel>&format=json|html`
  - `GET /api/calls?id=<user>`
- Calls use `POST /api/signal` for SDP and ICE signalling. The server records ended/declined/busy call history for the two participants.
- Files stream to `POST /api/files` and download from `GET /api/files/:id` (add `?inline=1` for inline previews). Every message is delivered only to the conversation's participants.

SQLite stores accounts, sessions, rooms, groups, call history, and the last 300 messages per conversation. Attachments are stored in `uploads/` by default, or in the folder set by `CHATTERBOX_FILES_DIR`. On startup the server rebuilds its file index from saved messages and the files still on disk. Keep both the database and the upload folder when moving or backing up an installation.

## Notes

- If other devices cannot connect, allow Node through the firewall on the web port and UDP `3478` (private networks on Windows, for example) and make sure the network does not isolate clients from each other. The built-in STUN responder on UDP `3478` helps calls find each other; set `STUN_PORT=0` to disable it, or `STUN_PORT=<port>` to change it.
- Chatterbox requires registration or login for chat API access. No email or password-reset service is included.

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

### Offline text messaging (Phase 6)

Sign in and open a conversation while connected. If Wi-Fi or the server drops, keep the tab open and send text normally. Each outgoing text stays on this browser with a **Queued for delivery** label until the server acknowledges it. Reopen the same server address in the same browser to resume. On an HTTP LAN address, opening the site from scratch can require connectivity. Files, calls and edits require a live connection.

The browser retains the signed-in profile and up to 20 messages from each of the 30 most recently active conversations, subject to available local storage. Sign out to erase the cached view. If the session expires, sign back into the same account to deliver pending texts. Explicit logout asks before discarding them.

The server assigns delivery order and checks conversation membership again when a text arrives. A retry with the same account, conversation and client message ID returns the existing message, including later edits or deletion. If history has rotated beyond the point where the text was queued and delivery cannot be confirmed, the app preserves the text with an explanation for manual review. Clearing browser site data removes pending texts.

### Direct Android chat (Phase 7)

Two nearby Android phones can try an independent Wi-Fi Direct text session using the [demo APK](android-direct/demo/chatterbox-direct.apk). See the [two-phone test guide](docs/PHASE-7-DIRECT.md) for pairing, expected results and test coverage.

### Offline voice on Android (Phase 8)

Install [Chatterbox Direct v0.4](android-direct/demo/chatterbox-direct.apk) on both phones, pair them and open direct chat. Tap **Voice call**, allow microphone access and have the other person tap **Accept**. Either phone can end the call. Keep both apps in the foreground. Voice uses 16 kHz mono PCM over the paired Wi-Fi Direct socket and requires no central server. The app ends unanswered invitations after 30 seconds and ends an active call after roughly eight seconds without incoming audio.

Both phones need v0.2 or newer because the wire protocol now distinguishes chat, call controls and audio. This demo uses a different signing key from v0.1. If Android refuses the update, uninstall the earlier **Chatterbox Direct** demo, then install the current APK. The web app and laptop data are separate from the Android demo.

The local automated checks cover call transitions, stale invitations and bidirectional sample transport. Real-device checks are tracked in the [physical-test checklist](docs/PHYSICAL-TESTS.md).

### Private internet mode (Phase 9)

For web chat across different networks, connect the laptop and phone to the same Tailscale network and run `npm run start:private` on the laptop. Android v0.4 also offers **Internet via Tailscale** for two-phone text and voice. [Setup, costs and test steps](docs/PHASE-9-INTERNET.md)

### Final demonstration and physical tests

Use the [Phase 10 demo and recovery guide](docs/PHASE-10-DEMO.md) for Windows LAN setup, Android installation and a demonstration with one phone. The [final physical checklist](docs/PHYSICAL-TESTS.md) tracks the remaining hardware tests through Phase 10.
