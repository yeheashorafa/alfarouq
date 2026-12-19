CREATE TABLE IF NOT EXISTS remembered_sessions (
 token_hash BINARY(32) PRIMARY KEY,
 user_id INT UNSIGNED NOT NULL,
 session_version INT UNSIGNED NOT NULL,
 expires_at DATETIME NOT NULL,
 INDEX (expires_at),
 FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
