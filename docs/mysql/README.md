# Chatterbox MySQL 8.0 design proposal

This design covers the behavior on `jan` after SQLite stabilization at commit `984bac3`. The Phase 3 implementation supports this schema as an optional backend. SQLite remains the default. See the [setup and rehearsal guide](PHASE-3.md). The proposal can run on the same Windows laptop as Chatterbox, using MySQL Community Edition and the existing uploads directory. It needs no paid hosting or new LAN infrastructure.

[MySQL schema](schema.sql) · [Disposable schema test](schema-smoke.sql) · [SQLite backup and recovery](../../COPY_INTO_VSCODE.md#backup-and-recovery)

## Entity relationships

### Accounts and access

```mermaid
erDiagram
    USERS ||--o{ USER_SESSIONS : authenticates
    USERS ||--o{ FRIENDSHIPS : "forms each side"
    USERS o|--o{ CONVERSATIONS : creates
    CONVERSATIONS ||--o| DIRECT_PAIRS : "has one pair if DM"
    USERS ||--o{ DIRECT_PAIRS : "forms each side"
    CONVERSATIONS ||--o{ GROUP_MEMBERS : "lists members if group"
    USERS ||--o{ GROUP_MEMBERS : joins
```

### Messaging

```mermaid
erDiagram
    CONVERSATIONS ||--o{ MESSAGES : contains
    USERS ||--o{ MESSAGES : sends
    MESSAGES ||--o| MESSAGE_REPLIES : quotes
    MESSAGES o|--o{ MESSAGE_REPLIES : "is the quote target"
    MESSAGES ||--o| ATTACHMENTS : "references a file"
    MESSAGES ||--o{ MESSAGE_MENTIONS : mentions
    MESSAGES ||--o{ MESSAGE_REACTIONS : receives
    MESSAGES ||--o{ MESSAGE_READS : "records readers"
    MESSAGES ||--o| MESSAGE_PINS : "can be pinned"
```

Each mention, reaction, read, and pin identifies the user involved.

### Calls

```mermaid
erDiagram
    CONVERSATIONS ||--o{ CALLS : contains
    USERS ||--o{ CALLS : starts
    CALLS ||--o{ CALL_PARTICIPANTS : records
    USERS ||--o{ CALL_PARTICIPANTS : participates
    CALLS ||--o| CALL_MESSAGES : "has a chat summary"
    MESSAGES ||--o| CALL_MESSAGES : "represents a call"
```

## Tables, keys, and indexes

| Table | Columns and relationships | Key or lookup |
| --- | --- | --- |
| `users` | Stable account ID, display name, optional login credentials for legacy users, creation and disable times | Case-insensitive unique username. The application keeps the current lowercase ASCII username rules. |
| `user_sessions` | Account, SHA-256 token hash, creation and expiry times | 32-byte hash is the primary key. Expiry and account/expiry indexes support cleanup and revocation. |
| `friendships` | One unordered account pair and creation time | Identifiers stored in ascending binary order. Composite key and an index on the second account support lookups from both sides. |
| `conversations` | Internal ID, type, public room/group key and title where applicable, creator, creation and archive times | Unique type/key for named conversations. A generated unique slot allows one General room. Display titles can repeat. |
| `direct_pairs` | One ordered pair attached to a DM conversation | The pair is unique across conversations. The reverse index supports looking up either participant. |
| `group_members` | One row per active group member, with join time when known | Composite key prevents duplicate membership. User-first index supports conversation discovery. |
| `messages` | Conversation, client-visible ID, sender, historical sender name, message type, body, UTC timestamps and revision | Unique conversation/message ID for retries. Timeline index supports stable ordering by time and internal ID. |
| `message_replies` | The reply message, optional target, and the sender ID, display name and text quoted when it was sent | Composite foreign keys keep the reply and any known target in the same conversation. An unresolved target ID preserves the link when the source has already been trimmed. |
| `attachments` | One attachment per file message, safe disk key, filename, MIME type, byte count and availability | Message key identifies the attachment. Unique disk key identifies the blob. |
| `message_mentions`, `message_reads` | User/message pairs and an optional read time | Composite keys prevent duplicate entries. Unknown imported read times can stay null. |
| `message_reactions`, `message_pins` | One row per user/message/emoji and one pin per message | Reaction key permits several emoji by one user. Pin row records who pinned it and when. |
| `calls`, `call_participants` | Conversation, starter, media type, status and timestamps. Participant rows record known joins, departures and cumulative duration. | Unique conversation/call ID and timeline index. Participant index supports per-user history. |
| `call_messages` | Associates one call summary message with its call | Both foreign keys include the conversation ID. A call has at most one chat summary. |

InnoDB enforces foreign keys and uniqueness. MySQL 8.0.16 or newer is required for enforced `CHECK` constraints. Timestamps use UTC `DATETIME(3)`, converted from SQLite epoch milliseconds by the importer. Opaque account identifiers preserve binary comparisons. Human-readable values use `utf8mb4` for Unicode input and emoji. Historical sender names and reply quotations preserve what the chat displayed at the time.

## Feature and behavior review

| Current feature | Phase 3 mapping and acceptance check |
| --- | --- |
| Registration, password verification and sessions | Preserve recognized scrypt hashes and verify sign-in with an existing account. Hash session tokens at rest and require re-login at the cutover. |
| Public General, named public rooms, private DMs and groups | The service checks conversation type, pair membership and current group membership before listing, reading, searching, exporting, writing, downloading, or signaling. A group leave removes access. Group/DM subtype rules, authorization and per-kind message details are application invariants. Their write transactions must be tested. |
| Messaging, edits, unsending and replies | Preserve external IDs, timeline order, tombstones and reply snapshots. Use indexed per-conversation reads and keep the current 300-message visible history while a retention policy is decided. Archive records and retain tombstones when needed for synchronization. |
| Search and export | Use authorized conversation IDs first. A bounded case-insensitive substring search preserves the current behavior for short terms and emoji. Preserve existing HTML/JSON exports. |
| Files and image previews | Store file metadata in MySQL. Keep bytes under the configured upload directory. Resolve disk paths from validated storage keys after the same conversation authorization check. Preserve MIME sniffing, safe download headers and upload limits. |
| Friends, mentions, reactions, read receipts and pins | Join relational rows back into the existing response shapes. Preserve the present mutual favorites behavior and each message’s per-user reactions and receipts. |
| Calls, presence, typing and live events | Store durable call records and participant facts. Media, signaling payloads, connection ownership, typing, presence and active peer state remain with the live service. Use the existing SSE and WebRTC paths. |
| Browser drafts, settings and per-device UI | Existing local storage continues to hold browser-only state. Each mobile device can later hold its own offline SQLite cache. |

Use transactions for DM creation with its pair, group creation with its members, writes involving messages and their child rows, and call completion. MySQL rejects an out-of-scope reply or call summary even if the application passes the wrong conversation. The application must also reject invalid roles, cross-type associations, unauthorized users, and missing or invalid storage keys.

### Deletion and attachment consistency

User disablement preserves historical authorship. Revoking sessions removes session rows. Messages are unsent by setting a tombstone and clearing the body and relevant child metadata within the same transaction. Hard deletion of a message cascades to its dependent details and is blocked when an existing reply points to it. Conversation deletion is restricted while messages or calls still reference it. Archive a group when the last member leaves and revoke access immediately. A separately approved retention policy can later purge archived content.

A file write should finish in the configured uploads volume before committing its database record. If the database write fails, remove the staged file. A filesystem cleanup failure is reported for retry. When deleting an attachment, commit access removal first, then remove the disk file. A reconciliation check reports missing or orphaned blobs before any cleanup. The SQLite source and upload backup remain separate and untouched during migration rehearsal.

### Future offline synchronization

A client-generated message ID can be reused on retry under `UNIQUE (conversation_id, public_id)`. A matching sender and payload can receive the original acknowledgement. Reuse with a different sender or payload is a conflict. Increment the message revision conditionally on edits and deletes to detect stale writes. Preserve server-issued timestamps and tombstones. The internal auto-increment keys support joins and deterministic timeline tie-breaking. A later phase will design a commit-ordered change feed, device cursors, and membership revocation rules before enabling offline sync. MySQL remains the authority for shared data. Local queues and cached conversations live on the device.

## Migration and recovery strategy for Phase 3

1. **Identify and verify the source.** Record the app commit, schema version, actual `CHATTERBOX_DB_PATH`, and `CHATTERBOX_FILES_DIR`. Stop Chatterbox. Use `npm.cmd run db:backup` with the verified source path. Copy the uploads directory independently. Record source row counts, a manifest of referenced UUID filenames and sizes, and checksums of database and upload backups. Keep copies private.
2. **Rehearse against an empty development database.** Use a separate schema and least-privilege application user. Run `schema.sql` as the schema owner. The SQL assumes the operator has already selected the target and contains no drop commands. The importer reads a SQLite backup in read-only mode. Keep test fixtures, trace logs, and account hashes out of Git.
3. **Map accounts and conversations.** Import recognized usernames with their existing password hashes. Preserve stable IDs when they fit the target. Preserve name-only legacy identities without credentials for authorship. Report malformed or duplicate account data, identifier collisions, and dangling references for review before import. Deduplicate symmetric friendship rows into ordered pairs. Parse `app_state.chat_state_v1` and verify each room, group and DM. Derive DM pairs from conversation keys and import active group membership.
4. **Import message and call history.** Insert messages first, then resolve reply targets, tags, receipts, reactions, pins and call links. Use null for unknown legacy timestamps. Record unavailable attachment metadata separately from verified blobs and report missing or size-mismatched sources. Use the retained SQLite chat snapshot as the active source of truth. Inspect any older legacy chat tables separately to avoid double-importing or silently discarding data. Import direct-call records and recorded group call summaries. Group participants and timing can only be imported when available. Recovered live calls should be marked interrupted, with the cutover time recorded as the administrative closure when the true ending time is unknown.
5. **Reconcile and prove recovery.** Compare source and destination counts by account, conversation, message kind and attachment availability. Explain every difference caused by deduplication, dangling references, storage gaps and retained history limits. Check exact content and timestamps on a sample, verify relationships and storage manifest totals, and smoke-test registration, old-account login, private messaging, file access, calls, and restart. Rehearse restoring the SQLite backup and matching uploads before scheduling a cutover.
6. **Cut over only after approval.** Stop writes and take a final verified snapshot. Import again into a clean target or use an explicitly tested idempotent import. Keep the original SQLite database and upload set intact. Require users to sign in again. Preserve the MySQL database and upload copy before any rollback. Restore the Phase 1 application and verified SQLite/upload pair during the maintenance window. If users have written to MySQL since cutover, reconcile those writes before reopening the SQLite instance.

## Approval decisions

Confirm the use of one mutual friendship per pair, a fresh login at cutover, and the policy for missing attachment files and legacy account exceptions. Decide how long to retain message tombstones before the offline synchronization phase. Phase 3 starts after approval of this design and a separate review of the actual source data and backup plan.

### References

- [MySQL 8.0 check constraints](https://dev.mysql.com/doc/refman/8.0/en/create-table-check-constraints.html)
- [MySQL 8.0 foreign key constraints](https://dev.mysql.com/doc/refman/8.0/en/constraint-foreign-key.html)
