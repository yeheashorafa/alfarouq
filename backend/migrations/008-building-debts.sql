CREATE TABLE IF NOT EXISTS building_debts (
 id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 name VARCHAR(120) NOT NULL,
 amount DECIMAL(14,2) NOT NULL,
 reason VARCHAR(300) NOT NULL,
 paid_on DATE NOT NULL,
 created_by INT UNSIGNED NOT NULL,
 request_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL UNIQUE,
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CHECK (amount > 0),
 FOREIGN KEY (created_by) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS building_debt_deductions (
 id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 debt_id INT UNSIGNED NOT NULL,
 amount DECIMAL(14,2) NOT NULL,
 category ENUM('water','services') NOT NULL,
 reason VARCHAR(300) NOT NULL DEFAULT '',
 deducted_on DATE NOT NULL,
 created_by INT UNSIGNED NOT NULL,
 request_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL UNIQUE,
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CHECK (amount > 0),
 FOREIGN KEY (debt_id) REFERENCES building_debts(id),
 FOREIGN KEY (created_by) REFERENCES users(id),
 INDEX debt_history (debt_id,id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
