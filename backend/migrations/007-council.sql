CREATE TABLE IF NOT EXISTS transaction_origins (
  transaction_id INT UNSIGNED PRIMARY KEY,
  original_category VARCHAR(40) NOT NULL,
  author_role VARCHAR(24) NULL,
  FOREIGN KEY (transaction_id) REFERENCES transactions(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS audit_scopes (
  audit_id INT UNSIGNED NOT NULL,
  scope VARCHAR(24) NOT NULL,
  PRIMARY KEY(scope,audit_id),
  FOREIGN KEY(audit_id) REFERENCES audit_log(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS news_posts (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  title VARCHAR(160) NOT NULL,
  body TEXT NOT NULL,
  kind ENUM('news','notice') NOT NULL,
  created_by INT UNSIGNED NOT NULL,
  updated_by INT UNSIGNED NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  revision INT UNSIGNED NOT NULL DEFAULT 1,
  request_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL UNIQUE,
  payload_hash CHAR(64) CHARACTER SET ascii NOT NULL,
  deleted_at TIMESTAMP NULL DEFAULT NULL,
  INDEX news_date(deleted_at,id),
  FOREIGN KEY (created_by) REFERENCES users(id),
  FOREIGN KEY (updated_by) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS news_images (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  post_id INT UNSIGNED NOT NULL,
  position_no TINYINT UNSIGNED NOT NULL,
  jpeg MEDIUMTEXT CHARACTER SET ascii NOT NULL,
  UNIQUE KEY gallery(post_id,position_no),
  FOREIGN KEY(post_id) REFERENCES news_posts(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
