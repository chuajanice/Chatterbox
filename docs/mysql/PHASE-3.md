# Run and rehearse Chatterbox with MySQL 8.0

SQLite stays the default. MySQL is selected with `CHATTERBOX_STORAGE=mysql` and runs through Node.js. Use MySQL 8.0.19 or newer with strict SQL mode. The bundled Windows executable continues to use SQLite.

## Prepare a separate development database

In MySQL Workbench, connect as a local MySQL administrator. Create a fresh schema such as `chatterbox_dev`, select it, and execute [schema.sql](schema.sql) in that schema. Create a local application account with a password of your choice and grant it only `SELECT, INSERT, UPDATE, DELETE` on the selected schema. Keep MySQL bound to the laptop. This does not change how other devices connect to Chatterbox.

In PowerShell, from the project root, configure this terminal session:

```powershell
npm.cmd ci
$env:CHATTERBOX_MYSQL_HOST = '127.0.0.1'
$env:CHATTERBOX_MYSQL_PORT = '3306'
$env:CHATTERBOX_MYSQL_DATABASE = 'chatterbox_dev'
$env:CHATTERBOX_MYSQL_USER = 'chatterbox_app'
$env:CHATTERBOX_MYSQL_SERVER_PUBLIC_KEY = 'C:\path\to\mysql\data\public_key.pem'
$dbPassword = Read-Host 'MySQL password for chatterbox_app' -AsSecureString
$env:CHATTERBOX_MYSQL_PASSWORD = [System.Net.NetworkCredential]::new('', $dbPassword).Password
```

Use the MySQL server’s trusted RSA **public** authentication key. In a default installation it is named `public_key.pem` in the MySQL data directory. In Workbench, `SHOW VARIABLES LIKE 'datadir';` reports that directory. For a connection outside loopback, set `CHATTERBOX_MYSQL_CA` to the trusted CA and use the hostname on the server certificate. The app verifies that certificate and hostname. Run a single Chatterbox writer for each MySQL database. The importer acquires the same database lock, so stop any Chatterbox process using the target before importing. Only the schema owner needs permission to run the DDL.

## Rehearse with a SQLite backup and copied uploads

1. Identify the SQLite path and upload directory used by your existing installation. Stop the SQLite server to keep the database and file backups in sync. With the intended SQLite path selected, run `npm.cmd run db:backup` and record its printed filename. Copy the matching upload directory to a private rehearsal folder. Create an empty copy directory if the installation has never had an upload.
2. Replace the example paths below. Use the copied upload folder during MySQL testing, so actions such as deleting an attachment never affect your original files.

   ```powershell
   $sqliteBackup = 'C:\ChatterboxBackup\chatterbox.backup.sqlite'
   $uploadCopy = 'C:\ChatterboxBackup\uploads-rehearsal'
   $env:CHATTERBOX_FILES_DIR = $uploadCopy
   npm.cmd run db:import:mysql -- --sqlite "$sqliteBackup" --uploads "$uploadCopy" --target "$env:CHATTERBOX_MYSQL_DATABASE"
   ```

3. Check the dry-run counts for accounts, friendships, conversations, messages, attachments and calls. A dry run opens SQLite read-only, verifies the imported rows inside a MySQL transaction, then rolls it back. MySQL can consume internal sequence IDs during this test. An unavailable file stays in chat as unavailable. Existing login sessions are excluded, so users sign in again after cutover. Additional legacy tables require review. Use `--archive-legacy` only after deciding to keep those tables exclusively in the untouched SQLite backup.
4. When the dry run matches the expected records, repeat with `--apply` to commit **to the development schema**. Import refuses a target with existing accounts or chat data.

   ```powershell
   npm.cmd run db:import:mysql -- --sqlite "$sqliteBackup" --uploads "$uploadCopy" --target "$env:CHATTERBOX_MYSQL_DATABASE" --apply
   $env:CHATTERBOX_STORAGE = 'mysql'
   $env:HTTPS = '0'
   npm.cmd start
   ```

5. Open `http://localhost:3000`. Sign in with a migrated account, check chat history and private attachment access, then restart and repeat. The existing local-network and HTTPS behavior remains in place.

Use a separate verified snapshot and an approved cutover window before selecting a live MySQL schema. The application has no automatic import at startup.

## Back up or return to SQLite

Create a MySQL dump with `mysqldump --single-transaction --no-tablespaces --result-file`, supplying the database account, host, port and database name. Copy its matching uploads with writes stopped if the dump and file copy must represent the same moment. Restore into a separate schema before relying on any dump. [SQLite rollback instructions](../../COPY_INTO_VSCODE.md#backup-and-recovery) describe preparing the source copy.

To switch a terminal back to SQLite, stop Chatterbox, set `CHATTERBOX_STORAGE=sqlite`, and use the original verified SQLite path and its matching uploads. Keep the MySQL database and upload directory separately. If MySQL has accepted new writes, reconcile those changes before reopening the old SQLite copy for shared use.

## Verification and operating limits

GitHub Actions creates a separate MySQL 8.0 service. It exercises the schema constraints, imports disposable SQLite data, checks original backup and file hashes, drives the web application through registration and login, verifies history and files after restart, and restores a MySQL dump in another disposable schema. The SQLite suites run independently. View the current run on the [repository Actions page](https://github.com/chuajanice/Chatterbox/actions).

The application still holds its live chat projection in memory and writes durable changes to the normalized MySQL tables. A failed chat transaction stops the MySQL process before it can acknowledge the write as saved. Active calls and connected clients must reconnect after a restart. The database change does not implement Android sync, alter HTTPS, or verify physical LAN performance.
