# Chatterbox setup and SQLite recovery

## Run

Use Node.js 22.13 or newer. Open PowerShell in the Chatterbox folder and run `npm.cmd start`. For plain HTTP loopback development, set `$env:HTTPS = '0'` before starting and open `http://localhost:3000`. HTTP on a LAN address can check reachability at `/api/health`. Registration and login from a different device require trusted HTTPS.

The server initializes an absent database. If a database already exists and the server reports that an upgrade is required, stop Chatterbox and run `npm.cmd run db:migrate`. The migration command verifies a backup before applying a versioned transaction.

If both the root and legacy `scripts` copies exist, choose the database you intend to use and keep both copies. For example, to select the root copy after checking that it contains your data:

```powershell
$env:CHATTERBOX_DB_PATH = (Resolve-Path '.\chatterbox.sqlite').Path
```

Run `npm.cmd test` for the migration, authentication, attachment restart, and group-call suites with disposable data. Run `npm.cmd run test:https` for the existing HTTPS suite, which requires OpenSSL.

## Backup and recovery

1. Stop Chatterbox. Run `npm.cmd run db:backup` and save the printed path. The command compares the backup’s rows against the source and checks integrity on both files.
2. Copy the upload folder to a private backup location. The default folder is `uploads` in the app folder. If `CHATTERBOX_FILES_DIR` is set, back up that folder. For the default folder, this creates a separate copy from the project root:

   ```powershell
   Copy-Item -LiteralPath '.\uploads' -Destination (Join-Path $env:USERPROFILE "Chatterbox-uploads-$(Get-Date -Format yyyyMMdd-HHmmss)") -Recurse
   ```

3. To recover, stop Chatterbox, preserve the current SQLite database and its companion WAL/SHM files together, and keep the current uploads separately. Copy the verified backup to a **new** filename and point `CHATTERBOX_DB_PATH` at it. Point `CHATTERBOX_FILES_DIR` at a working copy of the matching upload backup. Start with compatible source code and verify sign-in, chat history, and an attachment download before choosing which copy to keep using.

Keep databases, backups, and uploads out of Git.
