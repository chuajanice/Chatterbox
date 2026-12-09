import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import {migrate,verifiedBackup,snapshot,verify,SCHEMA_VERSION} from '../db-migrations.mjs';
const dir=mkdtempSync(path.join(os.tmpdir(),'chatterbox-migration-'));
try {
 const file=path.join(dir,'legacy.sqlite');
 let db=new DatabaseSync(file);
 db.exec("CREATE TABLE schema_info(version INTEGER PRIMARY KEY); INSERT INTO schema_info VALUES(1); CREATE TABLE users(user_id TEXT PRIMARY KEY,name TEXT NOT NULL,full_name TEXT NOT NULL DEFAULT '',ip TEXT NOT NULL DEFAULT '',device TEXT NOT NULL DEFAULT '',credentials TEXT NOT NULL DEFAULT ''); INSERT INTO users(user_id,name) VALUES('legacy-user','Legacy User'); CREATE TABLE messages(message_id TEXT PRIMARY KEY,user_id TEXT REFERENCES users(user_id),text TEXT); INSERT INTO messages VALUES('old-message','legacy-user','Preserve this');");
 const before=snapshot(db);db.close();
 const copy=await verifiedBackup(file); db=new DatabaseSync(copy,{readOnly:true});assert.deepEqual(snapshot(db),before);db.close();
 migrate(file);db=new DatabaseSync(file);verify(db);assert.equal(db.prepare('SELECT text FROM messages').get().text,'Preserve this');assert.equal(db.prepare('SELECT username FROM users').get().username,null);const once=snapshot(db);db.close();migrate(file);db=new DatabaseSync(file);assert.deepEqual(snapshot(db),once);db.exec('PRAGMA foreign_keys=ON');assert.throws(()=>db.prepare('INSERT INTO user_sessions VALUES(?,?,?,?)').run('bad','missing',0,1));db.close();
 const bad=path.join(dir,'failure.sqlite');db=new DatabaseSync(bad);db.exec("CREATE TABLE users(user_id TEXT PRIMARY KEY,name TEXT,username TEXT); INSERT INTO users VALUES('a','A','same'),('b','B','SAME')");const initial=snapshot(db);db.close();assert.throws(()=>migrate(bad));db=new DatabaseSync(bad);assert.deepEqual(snapshot(db),initial);assert.equal(db.prepare("SELECT COUNT(*) AS n FROM pragma_table_info('users') WHERE name='password_hash'").get().n,0);db.close();
 const version2=path.join(dir,'version2.sqlite');migrate(version2);db=new DatabaseSync(version2);
 db.exec("DROP TABLE friendships; DROP TABLE app_state; DELETE FROM schema_info WHERE version > 2; INSERT INTO users(user_id,name,username,password_hash,created_at) VALUES('v2-user','Version Two','version_two','existing-password-hash',123); INSERT INTO user_sessions VALUES('v2-session','v2-user',100,9999999999999)");
 const oldUsers=db.prepare('SELECT * FROM users').all(),oldSessions=db.prepare('SELECT * FROM user_sessions').all();db.close();
 const version2Backup=await verifiedBackup(version2);migrate(version2);db=new DatabaseSync(version2);verify(db);
 assert.equal(db.prepare('SELECT MAX(version) AS version FROM schema_info').get().version,SCHEMA_VERSION);
 assert.deepEqual(db.prepare('SELECT * FROM users').all(),oldUsers,'friends migration preserves existing accounts and password hashes');
 assert.deepEqual(db.prepare('SELECT * FROM user_sessions').all(),oldSessions,'friends migration preserves sessions');
 assert.equal(db.prepare('SELECT COUNT(*) AS n FROM friendships').get().n,0);db.close();
 db=new DatabaseSync(version2Backup,{readOnly:true});assert.equal(db.prepare('SELECT MAX(version) AS version FROM schema_info').get().version,2);db.close();
 const state = JSON.stringify({ generalHistory: [{ id: 'saved-message', text: 'Keep this' }] });
 db = new DatabaseSync(version2);
 db.prepare('INSERT INTO app_state VALUES (?, ?, ?)').run('chat_state_v1', state, 456);
 db.exec('DELETE FROM schema_info WHERE version = 4');
 db.close();
 migrate(version2);
 db = new DatabaseSync(version2);
 assert.equal(db.prepare('SELECT value FROM app_state').get().value, state, 'version 3 chat state survives upgrade');
 verify(db);
 db.close();
 console.log('PASS: verified backup, legacy data, version 2 account/session and version 3 chat preservation, idempotence, foreign keys and rollback');

 const install = path.join(dir, 'install');
 const scripts = path.join(install, 'scripts');
 mkdirSync(scripts, { recursive: true });
 for (const file of ['db-migrations.mjs', 'scripts/migrate-db.mjs', 'scripts/backup-db.mjs']) {
   copyFileSync(new URL('../' + file, import.meta.url), path.join(install, file));
 }
 const env = { ...process.env };
 delete env.CHATTERBOX_DB_PATH;
 const run = (script, envOverrides = {}) => spawnSync(process.execPath, [path.join(scripts, script)], {
   cwd: dir,
   env: { ...env, ...envOverrides },
   encoding: 'utf8',
 });
 const rootDb = path.join(install, 'chatterbox.sqlite');
 const legacyDb = path.join(scripts, 'chatterbox.sqlite');
 const fresh = run('migrate-db.mjs');
 assert.equal(fresh.status, 0, fresh.stderr);
 assert.ok(fresh.stdout.includes(rootDb), 'the migration CLI uses the application root from any cwd');
 copyFileSync(rootDb, legacyDb);
 const ambiguous = run('backup-db.mjs');
 assert.notEqual(ambiguous.status, 0);
 assert.match(ambiguous.stderr, /Two Chatterbox databases found/);
 const selected = run('backup-db.mjs', { CHATTERBOX_DB_PATH: rootDb });
 assert.equal(selected.status, 0, selected.stderr);
 assert.ok(selected.stdout.includes(rootDb + '.backup-'));
 rmSync(rootDb);
 const legacy = run('backup-db.mjs');
 assert.equal(legacy.status, 0, legacy.stderr);
 assert.ok(legacy.stdout.includes(legacyDb + '.backup-'));
 console.log('PASS: shared database location, legacy fallback and explicit selection when both files exist');
} finally {rmSync(dir,{recursive:true,force:true});}
