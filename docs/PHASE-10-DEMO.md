# Phase 10 · Deployment, recovery and final demonstration

## Demo with one phone and a laptop

1. Use the jan branch, Node.js 22.13 or newer, and a trusted Wi-Fi network. From the project folder run `npm.cmd ci` for the first installation, then `npm.cmd start`. SQLite is the default. When opening an existing installation, use its original database and uploads configuration. Start only one writer.
2. Open the printed HTTP address on the laptop and phone. Use two separate demo accounts. Open **Online devices**, select the other user and send a DM with a uniquely named text attachment. Verify the contents on the receiving device. If the phone cannot reach the laptop, use the [LAN troubleshooting guide](PHASE-4-LAN.md).
3. Leave the authenticated phone tab open, turn Wi-Fi off, and send two distinct texts. Reconnect to the same address. Show that each arrives once. Open a signed-out browser window and confirm that the copied private attachment URL cannot download the file.
4. Stop and restart the laptop server. Show that the DM and attachment persist. For a separate-network demonstration use [private internet mode](PHASE-9-INTERNET.md) and test accounts on that browser origin.
5. Present the automated recovery and Android results alongside the [physical test record](PHYSICAL-TESTS.md). Mark any unperformed two-phone call as pending. No second phone is needed for the first four steps.

## Android installation and two-phone demonstration

Download the [v0.4 APK](../android-direct/demo/chatterbox-direct.apk) on each compatible Android 6+ phone. Open the downloaded APK and, if Android prompts, permit the downloading app to install it. Revoke that install permission afterward if it was enabled for the demo. If v0.1 causes a signing conflict, uninstall that earlier Android demo before installing v0.4. Windows can compare the download with the checked build using `Get-FileHash .\chatterbox-direct.apk -Algorithm SHA256`.

**APK SHA-256:** `feacc41e552eb5afcbce965f29a716b97fd9e4d5aba39b2ccafa7d853bf88e34`

Use [Wi-Fi Direct pairing](PHASE-7-DIRECT.md), then exchange texts and place a voice call. Grant the microphone permission when calling or accepting. For the final cross-network call, enable Internet via Tailscale on both phones. Record microphone, speaker, disconnect and reconnect behavior. The native app supports one-to-one voice. Its chat transcript is temporary.

## SQLite backup and recovery on Windows

1. Stop the server with Ctrl+C. Record the exact SQLite path, upload directory and app version. Run `npm.cmd run db:backup` from the app folder with the same database settings. The command prints the verified snapshot filename. It backs up SQLite only.
2. Keep that snapshot and the complete upload directory together in a private backup folder. Preserve the UUID filenames. If using Windows, restrict this folder to the intended OS accounts. A backup includes account and private chat data.
3. Create a fresh rehearsal folder. Copy the **backup** into it as `chatterbox.sqlite` and copy the matching uploads as its `uploads` subfolder. In a new PowerShell window, from the project directory, substitute the actual rehearsal paths:

   ```powershell
   $env:CHATTERBOX_STORAGE = 'sqlite'
   $env:CHATTERBOX_DB_PATH = 'C:\Chatterbox-Rehearsal\chatterbox.sqlite'
   $env:CHATTERBOX_FILES_DIR = 'C:\Chatterbox-Rehearsal\uploads'
   $env:CHATTERBOX_HOST = '127.0.0.1'
   $env:STUN_PORT = '0'
   $env:PORT = '3100'
   npm.cmd start
   ```

4. Open `http://127.0.0.1:3100`. Confirm a test account can sign in, read a known DM and download the matching attachment. Verify that a different nonmember cannot download it. Stop the rehearsal and close that PowerShell window. Return to the original terminal to run the regular installation with its original settings.
5. For a MySQL installation, use the [separate-schema dump and restore procedure](mysql/PHASE-3.md#back-up-or-return-to-sqlite). Pair each dump with its matching uploads. The SQLite backup command does not back up MySQL.

## Review and automated evidence

| Area | What was checked |
| --- | --- |
| Accounts and sessions | Password hashing, session expiry and logout, origin and CSRF checks, authenticated event streams, rate limits and account ownership. |
| Conversation access | DM and group membership, private exports, message mutations, call signaling and account-scoped offline retries. General and public rooms are shared by signed-in users. |
| Attachments | Upload size limits, server-generated storage names, recognized inline image signatures, download disposition, private access and deletion. New upload files request owner-only filesystem permissions on POSIX. |
| Storage | SQLite integrity and foreign-key checks, verified database snapshots and recovery with independent attachment bytes. New verified backups request owner-only permissions on POSIX. The MySQL CI suite uses a disposable schema and restores a dump into a second schema. |
| Android | Verified the shipped APK signature and package version. JVM checks covered bidirectional sample frames, pairing-code rejection, invitation acceptance, decline, timeout transitions, hangup and reconnection. |
| Deployment boundary | Web registration and chat use HTTP. Use trusted LAN Wi-Fi or the private VPN mode with test credentials. Keep the database, uploads and backups outside the public asset directory and limit OS access. Browser microphone access on the phone's plain HTTP LAN origin remains restricted. |

Run `npm run check` and `npm test` from the project folder. These use temporary SQLite data. The local recovery drill boots the restored installation and exercises the regular authenticated HTTP interface. Latest cross-platform results are on the [branch CI page](https://github.com/chuajanice/Chatterbox/actions?query=branch%3Ajan). Hardware results belong in the physical test record.
