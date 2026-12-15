-- BAC Portal upgrade: new roles, ₱50,000 rules, AE review, assigned liquidator, receipts, reimbursement, JO No. history.
-- Safe to run on an existing database, and safe to run more than once. It only adds things; nothing is deleted.
-- Run it on the portal's database (for Railway: connect to the MySQL service and run it there, or use `npm run migrate`).
-- Back up the database first.

DROP PROCEDURE IF EXISTS bac_add_column;
DROP PROCEDURE IF EXISTS bac_add_fk;
DELIMITER //
CREATE PROCEDURE bac_add_column(IN t VARCHAR(64), IN c VARCHAR(64), IN def TEXT)
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = t AND column_name = c) THEN
    SET @s = CONCAT('ALTER TABLE `', t, '` ADD COLUMN `', c, '` ', def);
    PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;
  END IF;
END //
CREATE PROCEDURE bac_add_fk(IN t VARCHAR(64), IN fk VARCHAR(64), IN def TEXT)
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.table_constraints WHERE table_schema = DATABASE() AND table_name = t AND constraint_name = fk) THEN
    SET @s = CONCAT('ALTER TABLE `', t, '` ADD CONSTRAINT `', fk, '` ', def);
    PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;
  END IF;
END //
DELIMITER ;

-- 1. New roles: Logistics, Purchasing, Project Supervisor, Base Leader
ALTER TABLE users MODIFY role ENUM('AE','LOG','PUR','PS','BL','AM','GM','FIN','ADMIN','WEBADMIN') NOT NULL DEFAULT 'AE';

-- 2. New statuses: PENDING_AE (AE reviews Project Supervisor / Base Leader requests) and PENDING_LIQ_REVIEW (Finance confirms a submitted liquidation)
ALTER TABLE requests MODIFY status ENUM('PENDING_AE','PENDING_APPROVAL','PENDING_GM','PENDING_FINANCE','PENDING_RELEASE','RELEASED','PENDING_LIQ_REVIEW','LIQUIDATED','PENDING_TOPUP','PENDING_RECEIPT','PENDING_RETURN','PENDING_CONFIRM','RETURNED') NOT NULL DEFAULT 'PENDING_APPROVAL';

-- 3. Columns used by earlier updates, in case an older database never got them
CALL bac_add_column('requests', 'liquidated_amount', 'DECIMAL(14,2) NULL AFTER return_remarks');
CALL bac_add_column('requests', 'balance', 'DECIMAL(14,2) NULL AFTER liquidated_amount');

-- 4. New request columns: reviewing AE, assigned liquidator, the liquidator's submitted amount
CALL bac_add_column('requests', 'ae_reviewer_id', 'INT UNSIGNED NULL AFTER approver_id');
CALL bac_add_column('requests', 'liquidator_id', 'INT UNSIGNED NULL AFTER ae_reviewer_id');
CALL bac_add_column('requests', 'liq_submitted_amount', 'DECIMAL(14,2) NULL AFTER return_remarks');
CALL bac_add_column('requests', 'liq_submitted_at', 'TIMESTAMP NULL AFTER liq_submitted_amount');
CALL bac_add_fk('requests', 'fk_requests_ae_reviewer', 'FOREIGN KEY (ae_reviewer_id) REFERENCES users (id)');
CALL bac_add_fk('requests', 'fk_requests_liquidator', 'FOREIGN KEY (liquidator_id) REFERENCES users (id)');

-- Existing requests: the requester is their liquidator (keeps updated_at as it was)
UPDATE requests SET liquidator_id = requester_id, updated_at = updated_at WHERE liquidator_id IS NULL;

-- 5. Liquidation receipts
CREATE TABLE IF NOT EXISTS liquidation_receipts (
  id             INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  request_id     INT UNSIGNED NOT NULL,
  stored_name    VARCHAR(64)  NOT NULL,
  original_name  VARCHAR(100) NOT NULL,
  size_bytes     INT UNSIGNED NOT NULL DEFAULT 0,
  uploaded_by    INT UNSIGNED NOT NULL,
  created_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_receipts_request (request_id),
  KEY idx_receipts_file (stored_name),
  CONSTRAINT fk_receipts_request FOREIGN KEY (request_id) REFERENCES requests (id) ON DELETE CASCADE,
  CONSTRAINT fk_receipts_user    FOREIGN KEY (uploaded_by) REFERENCES users (id)
) ENGINE=InnoDB;

-- 6. JO No. history (used by the JV update's project editing; it was missing from schema.sql)
CREATE TABLE IF NOT EXISTS jo_history (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  old_jo      VARCHAR(30)  NOT NULL,
  new_jo      VARCHAR(30)  NOT NULL,
  actor_id    INT UNSIGNED NOT NULL,
  created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_jo_history_actor (actor_id),
  CONSTRAINT fk_jo_history_actor FOREIGN KEY (actor_id) REFERENCES users (id)
) ENGINE=InnoDB;

-- 7. JV reference numbers (same as scripts/rename-jv.js)
UPDATE requests SET ref_no = CONCAT('JV', SUBSTRING(ref_no, 3)), updated_at = updated_at WHERE ref_no LIKE 'JB %' OR ref_no LIKE 'BR-%';

DROP PROCEDURE IF EXISTS bac_add_column;
DROP PROCEDURE IF EXISTS bac_add_fk;
