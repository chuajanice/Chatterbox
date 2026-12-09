-- Chatterbox Phase 2 proposal. Run once in a new, explicitly selected schema.
-- MySQL 8.0.16 or later, with strict SQL mode. DATETIME values are UTC.

CREATE TABLE users (
  user_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
  username VARCHAR(24) CHARACTER SET ascii COLLATE ascii_general_ci NULL,
  display_name VARCHAR(24) NOT NULL,
  password_hash VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin NULL,
  created_at DATETIME(3) NULL,
  disabled_at DATETIME(3) NULL,
  UNIQUE KEY uq_users_username (username),
  CONSTRAINT chk_users_credentials CHECK (
    (username IS NULL AND password_hash IS NULL)
    OR (username IS NOT NULL AND password_hash IS NOT NULL)
  )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;

CREATE TABLE user_sessions (
  token_hash BINARY(32) PRIMARY KEY,
  user_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  created_at DATETIME(3) NOT NULL,
  expires_at DATETIME(3) NOT NULL,
  KEY ix_sessions_user_expiry (user_id, expires_at),
  KEY ix_sessions_expiry (expires_at),
  CONSTRAINT fk_sessions_user FOREIGN KEY (user_id) REFERENCES users (user_id) ON DELETE CASCADE,
  CONSTRAINT chk_sessions_expiry CHECK (expires_at > created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;

CREATE TABLE friendships (
  user_low_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  user_high_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  created_at DATETIME(3) NULL,
  PRIMARY KEY (user_low_id, user_high_id),
  KEY ix_friendships_high (user_high_id),
  CONSTRAINT fk_friendships_low FOREIGN KEY (user_low_id) REFERENCES users (user_id),
  CONSTRAINT fk_friendships_high FOREIGN KEY (user_high_id) REFERENCES users (user_id),
  CONSTRAINT chk_friendships_order CHECK (user_low_id < user_high_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;

CREATE TABLE conversations (
  conversation_id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  kind ENUM('general', 'room', 'dm', 'group') NOT NULL,
  public_key VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
  title VARCHAR(40) NULL,
  created_by VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
  created_at DATETIME(3) NULL,
  archived_at DATETIME(3) NULL,
  general_slot TINYINT GENERATED ALWAYS AS (IF(kind = 'general', 1, NULL)) STORED,
  UNIQUE KEY uq_conversation_key (kind, public_key),
  UNIQUE KEY uq_conversation_general (general_slot),
  CONSTRAINT fk_conversation_creator FOREIGN KEY (created_by) REFERENCES users (user_id),
  CONSTRAINT chk_conversation_title CHECK (
    (kind = 'dm' AND public_key IS NULL AND title IS NULL)
    OR (kind <> 'dm' AND public_key IS NOT NULL AND title IS NOT NULL)
  )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;

CREATE TABLE direct_pairs (
  conversation_id BIGINT UNSIGNED PRIMARY KEY,
  user_low_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  user_high_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  UNIQUE KEY uq_direct_pair (user_low_id, user_high_id),
  KEY ix_direct_pair_high (user_high_id),
  CONSTRAINT fk_direct_conversation FOREIGN KEY (conversation_id)
    REFERENCES conversations (conversation_id) ON DELETE CASCADE,
  CONSTRAINT fk_direct_low FOREIGN KEY (user_low_id) REFERENCES users (user_id),
  CONSTRAINT fk_direct_high FOREIGN KEY (user_high_id) REFERENCES users (user_id),
  CONSTRAINT chk_direct_order CHECK (user_low_id < user_high_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;

CREATE TABLE group_members (
  conversation_id BIGINT UNSIGNED NOT NULL,
  user_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  joined_at DATETIME(3) NULL,
  PRIMARY KEY (conversation_id, user_id),
  KEY ix_group_member_user (user_id, conversation_id),
  CONSTRAINT fk_group_member_conversation FOREIGN KEY (conversation_id)
    REFERENCES conversations (conversation_id) ON DELETE CASCADE,
  CONSTRAINT fk_group_member_user FOREIGN KEY (user_id) REFERENCES users (user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;

CREATE TABLE messages (
  message_pk BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  conversation_id BIGINT UNSIGNED NOT NULL,
  public_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  sender_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  sender_name_at_send VARCHAR(24) NOT NULL,
  kind ENUM('text', 'file', 'call', 'deleted') NOT NULL,
  body VARCHAR(4000) NOT NULL,
  created_at DATETIME(3) NOT NULL,
  edited_at DATETIME(3) NULL,
  deleted_at DATETIME(3) NULL,
  revision BIGINT UNSIGNED NOT NULL DEFAULT 1,
  UNIQUE KEY uq_message_public_id (conversation_id, public_id),
  UNIQUE KEY uq_message_scope (conversation_id, message_pk),
  KEY ix_message_timeline (conversation_id, created_at, message_pk),
  CONSTRAINT fk_message_conversation FOREIGN KEY (conversation_id) REFERENCES conversations (conversation_id),
  CONSTRAINT fk_message_sender FOREIGN KEY (sender_id) REFERENCES users (user_id),
  CONSTRAINT chk_message_revision CHECK (revision > 0),
  CONSTRAINT chk_message_tombstone CHECK (
    (kind = 'deleted' AND deleted_at IS NOT NULL AND body = '')
    OR (kind <> 'deleted' AND deleted_at IS NULL)
  )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;

CREATE TABLE message_replies (
  conversation_id BIGINT UNSIGNED NOT NULL,
  message_pk BIGINT UNSIGNED NOT NULL,
  target_message_pk BIGINT UNSIGNED NULL,
  unresolved_target_public_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
  quoted_user_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
  quoted_sender_name VARCHAR(24) NOT NULL,
  quoted_text VARCHAR(4000) NOT NULL,
  PRIMARY KEY (conversation_id, message_pk),
  KEY ix_reply_target (conversation_id, target_message_pk),
  CONSTRAINT fk_reply_author FOREIGN KEY (quoted_user_id) REFERENCES users (user_id),
  CONSTRAINT fk_reply_message FOREIGN KEY (conversation_id, message_pk)
    REFERENCES messages (conversation_id, message_pk) ON DELETE CASCADE,
  CONSTRAINT fk_reply_target FOREIGN KEY (conversation_id, target_message_pk)
    REFERENCES messages (conversation_id, message_pk)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;

CREATE TABLE attachments (
  message_pk BIGINT UNSIGNED PRIMARY KEY,
  storage_key CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  display_filename VARCHAR(140) NOT NULL,
  mime_type VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  byte_size INT UNSIGNED NOT NULL,
  availability ENUM('available', 'missing') NOT NULL DEFAULT 'available',
  UNIQUE KEY uq_attachment_storage_key (storage_key),
  CONSTRAINT fk_attachment_message FOREIGN KEY (message_pk) REFERENCES messages (message_pk) ON DELETE CASCADE,
  CONSTRAINT chk_attachment_size CHECK (byte_size > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;

CREATE TABLE message_mentions (
  message_pk BIGINT UNSIGNED NOT NULL,
  user_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  PRIMARY KEY (message_pk, user_id),
  KEY ix_mention_user (user_id, message_pk),
  CONSTRAINT fk_mention_message FOREIGN KEY (message_pk) REFERENCES messages (message_pk) ON DELETE CASCADE,
  CONSTRAINT fk_mention_user FOREIGN KEY (user_id) REFERENCES users (user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;

CREATE TABLE message_reactions (
  message_pk BIGINT UNSIGNED NOT NULL,
  user_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  emoji VARCHAR(24) COLLATE utf8mb4_bin NOT NULL,
  PRIMARY KEY (message_pk, user_id, emoji),
  CONSTRAINT fk_reaction_message FOREIGN KEY (message_pk) REFERENCES messages (message_pk) ON DELETE CASCADE,
  CONSTRAINT fk_reaction_user FOREIGN KEY (user_id) REFERENCES users (user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;

CREATE TABLE message_reads (
  message_pk BIGINT UNSIGNED NOT NULL,
  user_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  read_at DATETIME(3) NULL,
  PRIMARY KEY (message_pk, user_id),
  CONSTRAINT fk_read_message FOREIGN KEY (message_pk) REFERENCES messages (message_pk) ON DELETE CASCADE,
  CONSTRAINT fk_read_user FOREIGN KEY (user_id) REFERENCES users (user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;

CREATE TABLE message_pins (
  message_pk BIGINT UNSIGNED PRIMARY KEY,
  pinned_by VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  pinned_at DATETIME(3) NOT NULL,
  CONSTRAINT fk_pin_message FOREIGN KEY (message_pk) REFERENCES messages (message_pk) ON DELETE CASCADE,
  CONSTRAINT fk_pin_user FOREIGN KEY (pinned_by) REFERENCES users (user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;

CREATE TABLE calls (
  call_pk BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  conversation_id BIGINT UNSIGNED NOT NULL,
  public_id VARCHAR(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  started_by VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  media_kind ENUM('voice', 'video') NOT NULL,
  state ENUM('ringing', 'active', 'ended', 'missed', 'declined', 'busy', 'interrupted') NOT NULL,
  created_at DATETIME(3) NOT NULL,
  answered_at DATETIME(3) NULL,
  ended_at DATETIME(3) NULL,
  duration_seconds INT UNSIGNED NOT NULL DEFAULT 0,
  UNIQUE KEY uq_call_public_id (conversation_id, public_id),
  UNIQUE KEY uq_call_scope (conversation_id, call_pk),
  KEY ix_call_timeline (conversation_id, created_at, call_pk),
  CONSTRAINT fk_call_conversation FOREIGN KEY (conversation_id) REFERENCES conversations (conversation_id),
  CONSTRAINT fk_call_starter FOREIGN KEY (started_by) REFERENCES users (user_id),
  CONSTRAINT chk_call_times CHECK (
    (answered_at IS NULL OR answered_at >= created_at)
    AND (ended_at IS NULL OR ended_at >= created_at)
    AND (answered_at IS NULL OR ended_at IS NULL OR ended_at >= answered_at)
  )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;

CREATE TABLE call_participants (
  call_pk BIGINT UNSIGNED NOT NULL,
  user_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  joined_at DATETIME(3) NULL,
  left_at DATETIME(3) NULL,
  duration_seconds INT UNSIGNED NOT NULL DEFAULT 0,
  PRIMARY KEY (call_pk, user_id),
  KEY ix_call_participant_user (user_id, call_pk),
  CONSTRAINT fk_call_participant_call FOREIGN KEY (call_pk) REFERENCES calls (call_pk) ON DELETE CASCADE,
  CONSTRAINT fk_call_participant_user FOREIGN KEY (user_id) REFERENCES users (user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;

CREATE TABLE call_messages (
  conversation_id BIGINT UNSIGNED NOT NULL,
  message_pk BIGINT UNSIGNED NOT NULL,
  call_pk BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (conversation_id, message_pk),
  UNIQUE KEY uq_call_message_summary (conversation_id, call_pk),
  CONSTRAINT fk_call_message_message FOREIGN KEY (conversation_id, message_pk)
    REFERENCES messages (conversation_id, message_pk) ON DELETE CASCADE,
  CONSTRAINT fk_call_message_call FOREIGN KEY (conversation_id, call_pk)
    REFERENCES calls (conversation_id, call_pk)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;

INSERT INTO conversations (kind, public_key, title) VALUES ('general', 'general', 'General');
