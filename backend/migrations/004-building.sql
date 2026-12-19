CREATE TABLE IF NOT EXISTS building_departments (
 code VARCHAR(24) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
 payer_id INT UNSIGNED NULL,
 FOREIGN KEY(payer_id) REFERENCES payers(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS building_families (
 id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 name VARCHAR(120) NOT NULL,
 location ENUM('internal','external') NOT NULL,
 reference_code VARCHAR(60) NOT NULL DEFAULT '',
 active TINYINT NOT NULL DEFAULT 1,
 UNIQUE KEY family_identity(location,name,reference_code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS building_subscriptions (
 family_id INT UNSIGNED NOT NULL,
 department VARCHAR(24) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 active TINYINT NOT NULL DEFAULT 1,
 initial_reading DECIMAL(14,3) NOT NULL DEFAULT 0,
 opening_due DECIMAL(14,2) NOT NULL DEFAULT 0,
 PRIMARY KEY(family_id,department),
 FOREIGN KEY(family_id) REFERENCES building_families(id),
 FOREIGN KEY(department) REFERENCES building_departments(code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS building_periods (
 id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 department VARCHAR(24) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 starts DATE NOT NULL,
 ends DATE NOT NULL,
 rate DECIMAL(12,2) NOT NULL,
 status ENUM('open','closed') NOT NULL DEFAULT 'open',
 UNIQUE KEY period_start(department,starts),
 FOREIGN KEY(department) REFERENCES building_departments(code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS building_charges (
 id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 period_id INT UNSIGNED NOT NULL,
 family_id INT UNSIGNED NOT NULL,
 family_name VARCHAR(120) NOT NULL,
 previous_reading DECIMAL(14,3) NULL,
 current_reading DECIMAL(14,3) NULL,
 amount DECIMAL(14,2) NOT NULL DEFAULT 0,
 note VARCHAR(300) NOT NULL DEFAULT '',
 UNIQUE KEY period_family(period_id,family_id),
 FOREIGN KEY(period_id) REFERENCES building_periods(id),
 FOREIGN KEY(family_id) REFERENCES building_families(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS building_payments (
 id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 charge_id INT UNSIGNED NOT NULL,
 amount DECIMAL(14,2) NOT NULL,
 request_id CHAR(36) NOT NULL UNIQUE,
 created_by INT UNSIGNED NOT NULL,
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(charge_id) REFERENCES building_charges(id),
 FOREIGN KEY(created_by) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS building_transfers (
 id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 department VARCHAR(24) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 amount DECIMAL(14,2) NOT NULL,
 status ENUM('pending','accepted','rejected') NOT NULL DEFAULT 'pending',
 request_id CHAR(36) NOT NULL UNIQUE,
 transaction_id INT UNSIGNED NULL UNIQUE,
 created_by INT UNSIGNED NOT NULL,
 accepted_by INT UNSIGNED NULL,
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(department) REFERENCES building_departments(code),
 FOREIGN KEY(transaction_id) REFERENCES transactions(id),
 FOREIGN KEY(created_by) REFERENCES users(id),
 FOREIGN KEY(accepted_by) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
