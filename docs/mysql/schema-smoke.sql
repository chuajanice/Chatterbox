-- Run only against a disposable database initialized by schema.sql.
SET NAMES utf8mb4;

DELIMITER //
CREATE PROCEDURE expect_schema_error(IN query_text TEXT, IN expected_errno INT)
BEGIN
  DECLARE actual_errno INT DEFAULT 0;
  DECLARE error_text VARCHAR(128);
  SET @schema_probe = query_text;
  PREPARE schema_probe FROM @schema_probe;
  BEGIN
    DECLARE CONTINUE HANDLER FOR SQLEXCEPTION
      GET DIAGNOSTICS CONDITION 1 actual_errno = MYSQL_ERRNO;
    EXECUTE schema_probe;
  END;
  DEALLOCATE PREPARE schema_probe;
  IF actual_errno <> expected_errno THEN
    SET error_text = CONCAT('Expected error ', expected_errno, ', got ', actual_errno, ': ', LEFT(query_text, 75));
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = error_text;
  END IF;
END//
CREATE PROCEDURE assert_schema(IN result_ok BOOLEAN, IN failure_text VARCHAR(128))
BEGIN
  IF result_ok IS NULL OR result_ok = FALSE THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = failure_text;
  END IF;
END//
DELIMITER ;

START TRANSACTION;

INSERT INTO users VALUES
  ('alice', 'alice', 'Alice', 'fixture-hash-alice', '2026-01-01', NULL),
  ('bob', 'bob', 'Bob', 'fixture-hash-bob', '2026-01-01', NULL),
  ('retired', NULL, 'Legacy account', NULL, NULL, NULL);
CALL expect_schema_error(
  'INSERT INTO users VALUES (''duplicate'', ''ALICE'', ''Duplicate'', ''fixture-hash'', NULL, NULL)', 1062);
CALL expect_schema_error(
  'INSERT INTO users VALUES (''partial'', ''partial'', ''Partial'', NULL, NULL, NULL)', 3819);

INSERT INTO user_sessions VALUES
  (UNHEX(REPEAT('12', 32)), 'alice', '2026-01-01', '2026-01-08');
CALL expect_schema_error(
  'INSERT INTO user_sessions VALUES (UNHEX(REPEAT(''22'', 32)), ''absent'', ''2026-01-01'', ''2026-01-08'')', 1452);
CALL assert_schema((SELECT COUNT(*) FROM user_sessions WHERE user_id = 'alice') = 1, 'session lookup failed');

INSERT INTO friendships VALUES ('alice', 'bob', '2026-01-01');
CALL expect_schema_error('INSERT INTO friendships VALUES (''bob'', ''alice'', NULL)', 3819);
CALL expect_schema_error('INSERT INTO friendships VALUES (''alice'', ''bob'', NULL)', 1062);

SET @general_id = (SELECT conversation_id FROM conversations WHERE kind = 'general');
CALL assert_schema(@general_id IS NOT NULL, 'General was not seeded');
CALL expect_schema_error('INSERT INTO conversations (kind, public_key, title) VALUES (''general'', ''extra'', ''Extra'')', 1062);
INSERT INTO conversations (kind, public_key, title, created_by) VALUES
  ('room', 'room-one', 'Room One', 'alice');
SET @room_id = LAST_INSERT_ID();
INSERT INTO conversations (kind, public_key, title, created_by) VALUES
  ('group', 'group-one', 'Group One', 'alice');
SET @group_id = LAST_INSERT_ID();
INSERT INTO group_members (conversation_id, user_id) VALUES (@group_id, 'alice'), (@group_id, 'bob');
CALL assert_schema((SELECT COUNT(*) FROM group_members WHERE user_id = 'bob' AND conversation_id = @group_id) = 1,
  'group membership lookup failed');
INSERT INTO conversations (kind) VALUES ('dm');
SET @dm_id = LAST_INSERT_ID();
INSERT INTO direct_pairs VALUES (@dm_id, 'alice', 'bob');
CALL expect_schema_error('INSERT INTO direct_pairs VALUES (@room_id, ''alice'', ''bob'')', 1062);

INSERT INTO messages (conversation_id, public_id, sender_id, sender_name_at_send, kind, body, created_at)
VALUES (@dm_id, 'm1', 'alice', 'Alice', 'text', 'Hello 🌏', '2026-01-01 12:03:04.567');
SET @text_message = LAST_INSERT_ID();
INSERT INTO messages (conversation_id, public_id, sender_id, sender_name_at_send, kind, body, created_at)
VALUES (@dm_id, 'm2', 'bob', 'Bob', 'file', 'Notes', '2026-01-01 12:03:05.100');
SET @file_message = LAST_INSERT_ID();
INSERT INTO messages (conversation_id, public_id, sender_id, sender_name_at_send, kind, body, created_at)
VALUES (@room_id, 'm1', 'alice', 'Alice', 'text', 'room message', '2026-01-01');
SET @room_message = LAST_INSERT_ID();
CALL expect_schema_error(
  'INSERT INTO messages (conversation_id, public_id, sender_id, sender_name_at_send, kind, body, created_at) VALUES (@dm_id, ''m1'', ''alice'', ''Alice'', ''text'', ''duplicate'', ''2026-01-01'')',
  1062);
INSERT INTO message_replies VALUES (@dm_id, @file_message, @text_message, NULL, 'alice', 'Alice', 'Hello 🌏');
CALL expect_schema_error(
  'INSERT INTO message_replies VALUES (@room_id, @room_message, @text_message, NULL, ''alice'', ''Alice'', ''other scope'')', 1452);

INSERT INTO attachments VALUES (@file_message, '00000000-0000-4000-8000-000000000001', 'Notes.txt',
  'application/octet-stream', 12, 'available');
INSERT INTO message_mentions VALUES (@text_message, 'bob');
INSERT INTO message_reactions VALUES (@text_message, 'bob', '👍'), (@text_message, 'bob', '❤️');
INSERT INTO message_reads VALUES (@text_message, 'bob', NULL);
INSERT INTO message_pins VALUES (@text_message, 'bob', '2026-01-01 12:04:00');
CALL assert_schema((SELECT COUNT(*) FROM attachments a JOIN messages m USING (message_pk)
  WHERE m.conversation_id = @dm_id AND a.display_filename = 'Notes.txt') = 1, 'attachment lookup failed');
CALL assert_schema((SELECT COUNT(*) FROM message_reactions WHERE message_pk = @text_message) = 2,
  'multi-emoji reactions failed');

INSERT INTO calls (conversation_id, public_id, started_by, media_kind, state, created_at, answered_at, ended_at)
VALUES (@dm_id, 'call-one', 'alice', 'voice', 'ended', '2026-01-01 12:00:00', '2026-01-01 12:00:01', '2026-01-01 12:00:03');
SET @call_id = LAST_INSERT_ID();
INSERT INTO call_participants VALUES (@call_id, 'alice', '2026-01-01 12:00:01', '2026-01-01 12:00:03', 2);
INSERT INTO messages (conversation_id, public_id, sender_id, sender_name_at_send, kind, body, created_at)
VALUES (@dm_id, 'm3', 'alice', 'Alice', 'call', 'Voice call', '2026-01-01 12:00:03');
SET @call_message = LAST_INSERT_ID();
INSERT INTO call_messages VALUES (@dm_id, @call_message, @call_id);
CALL expect_schema_error('INSERT INTO call_messages VALUES (@room_id, @room_message, @call_id)', 1452);
CALL expect_schema_error('DELETE FROM conversations WHERE conversation_id = @dm_id', 1451);

UPDATE messages
SET body = 'Edited', edited_at = '2026-01-01 12:04:03', revision = revision + 1
WHERE message_pk = @text_message AND revision = 1;
CALL assert_schema((SELECT revision FROM messages WHERE message_pk = @text_message) = 2, 'revision update failed');
CALL assert_schema((SELECT quoted_text FROM message_replies WHERE message_pk = @file_message) = 'Hello 🌏',
  'editing a message changed its historical quote');
DELETE FROM attachments WHERE message_pk = @file_message;
UPDATE messages SET kind = 'deleted', body = '', deleted_at = '2026-01-01 12:05:00', revision = revision + 1
WHERE message_pk = @file_message;
CALL assert_schema((SELECT kind FROM messages WHERE message_pk = @file_message) = 'deleted',
  'message tombstone missing');
CALL assert_schema((SELECT COUNT(*) FROM attachments WHERE message_pk = @file_message) = 0,
  'attachment metadata remains');
DELETE FROM messages WHERE message_pk = @file_message;
CALL assert_schema((SELECT COUNT(*) FROM message_replies WHERE message_pk = @file_message) = 0,
  'dependent reply did not cascade');

ROLLBACK;
DROP PROCEDURE assert_schema;
DROP PROCEDURE expect_schema_error;
SELECT VERSION() AS mysql_version, 'Chatterbox schema checks passed' AS result;
