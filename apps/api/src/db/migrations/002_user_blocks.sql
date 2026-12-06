-- Blocks between users (ADR-008): who blocked whom, and when. Nothing else is stored about the relationship.
-- Not blocking oneself is enforced by the application: MySQL does not allow a CHECK constraint on columns
-- that have cascading foreign keys.

CREATE TABLE user_blocks (
  blocker_id  CHAR(36)    NOT NULL,
  blocked_id  CHAR(36)    NOT NULL,
  created_at  DATETIME(3) NOT NULL,
  PRIMARY KEY (blocker_id, blocked_id),
  KEY ix_user_blocks_blocked (blocked_id),
  CONSTRAINT fk_user_blocks_blocker FOREIGN KEY (blocker_id) REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT fk_user_blocks_blocked FOREIGN KEY (blocked_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
