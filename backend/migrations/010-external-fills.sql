-- The first meter pair remains on the original weekly charge.
CREATE TABLE IF NOT EXISTS building_external_fills (
  charge_id INT UNSIGNED NOT NULL,
  fill_no INT UNSIGNED NOT NULL,
  previous_reading DECIMAL(14,3) NOT NULL,
  current_reading DECIMAL(14,3) NOT NULL,
  PRIMARY KEY (charge_id, fill_no),
  FOREIGN KEY (charge_id) REFERENCES building_charges(id) ON DELETE CASCADE,
  CHECK (fill_no >= 2 AND previous_reading >= 0 AND current_reading >= previous_reading AND current_reading <= 10000000000)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
