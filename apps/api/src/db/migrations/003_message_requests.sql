-- Permission to exchange direct messages (ADR-008). One row per pair of people: who asked, and the answer.
-- No message text, counts or conversation times are stored. `pair_low`/`pair_high` are the two ids in
-- order, written by the application, so two crossing requests cannot create two rows.

CREATE TABLE message_requests (
  pair_low     CHAR(36)    NOT NULL,
  pair_high    CHAR(36)    NOT NULL,
  requester_id CHAR(36)    NOT NULL,
  recipient_id CHAR(36)    NOT NULL,
  status       ENUM('pending', 'accepted', 'declined') NOT NULL,
  created_at   DATETIME(3) NOT NULL,
  answered_at  DATETIME(3) NULL,
  PRIMARY KEY (pair_low, pair_high),
  KEY ix_message_requests_requester (requester_id),
  KEY ix_message_requests_recipient (recipient_id),
  CONSTRAINT fk_message_requests_requester FOREIGN KEY (requester_id) REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT fk_message_requests_recipient FOREIGN KEY (recipient_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
