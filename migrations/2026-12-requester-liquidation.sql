-- BAC Portal upgrade (December 2026): requester liquidation, JO Total Budget / Budget Balance, activity date, 30-day aging.
-- Run it AFTER migrations/2026-12-approvals-liquidation.sql (a database that already runs the approvals update has it).
-- Safe to run more than once. Back up the database first. `npm run migrate` does the same thing.

DROP PROCEDURE IF EXISTS bac_add_column;
DROP PROCEDURE IF EXISTS bac_add_index;
DELIMITER //
CREATE PROCEDURE bac_add_column(IN t VARCHAR(64), IN c VARCHAR(64), IN def TEXT)
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = t AND column_name = c) THEN
    SET @s = CONCAT('ALTER TABLE `', t, '` ADD COLUMN `', c, '` ', def);
    PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;
  END IF;
END //
CREATE PROCEDURE bac_add_index(IN t VARCHAR(64), IN i VARCHAR(64), IN def TEXT)
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = t AND index_name = i) THEN
    SET @s = CONCAT('ALTER TABLE `', t, '` ADD KEY `', i, '` ', def);
    PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;
  END IF;
END //
DELIMITER ;

-- 1. Statuses: every old and new one for now (PENDING_AE is removed in step 5)
ALTER TABLE requests MODIFY status ENUM('PENDING_AE','PENDING_APPROVAL','PENDING_GM','PENDING_FINANCE','PENDING_RELEASE','RELEASED','PENDING_AMOUNT_REVIEW','PENDING_LIQ_REVIEW','LIQUIDATED','PENDING_TOPUP','PENDING_RECEIPT','PENDING_RETURN','PENDING_CONFIRM','RETURNED','CLOSED') NOT NULL DEFAULT 'PENDING_APPROVAL';

-- 2. Account Manager and General Manager requests have no first-level approver; the hourly aging check writes history as the system
ALTER TABLE requests MODIFY approver_id INT UNSIGNED NULL;
ALTER TABLE request_history MODIFY actor_id INT UNSIGNED NULL;

-- 3. New columns: activity date, amount approved by the AM, aging, JO Total Budget Amount
CALL bac_add_column('requests', 'activity_date', 'DATE NULL AFTER liquidator_id');
CALL bac_add_column('requests', 'liq_approved_amount', 'DECIMAL(14,2) NULL AFTER liq_submitted_at');
CALL bac_add_column('requests', 'liq_approved_at', 'TIMESTAMP NULL AFTER liq_approved_amount');
CALL bac_add_column('requests', 'aging_from', 'DATETIME NULL AFTER liq_approved_at');
CALL bac_add_column('requests', 'aging_warned', 'TINYINT(1) NOT NULL DEFAULT 0 AFTER aging_from');
CALL bac_add_index('requests', 'idx_requests_aging', '(status, aging_from)');
CALL bac_add_column('projects', 'total_budget', 'DECIMAL(14,2) NULL AFTER ag_no');

-- 4. The AE review step is gone: requests waiting for an AE move to their Account Manager (with a history line)
INSERT INTO request_history (request_id, actor_id, action, remarks)
  SELECT id, NULL, 'AE_MOVED', 'The Account Executive review step was removed. The request moved to its Account Manager.' FROM requests WHERE status = 'PENDING_AE';
UPDATE requests SET status = 'PENDING_APPROVAL', ae_reviewer_id = NULL, updated_at = updated_at WHERE status = 'PENDING_AE';

-- 5. Final list of statuses
ALTER TABLE requests MODIFY status ENUM('PENDING_APPROVAL','PENDING_GM','PENDING_FINANCE','PENDING_RELEASE','RELEASED','PENDING_AMOUNT_REVIEW','PENDING_LIQ_REVIEW','LIQUIDATED','PENDING_TOPUP','PENDING_RECEIPT','PENDING_RETURN','PENDING_CONFIRM','RETURNED','CLOSED') NOT NULL DEFAULT 'PENDING_APPROVAL';

-- 6. Every request is liquidated by its requester
UPDATE requests SET liquidator_id = requester_id, updated_at = updated_at WHERE liquidator_id IS NULL OR liquidator_id <> requester_id;

-- 7. Budget Balance: liquidated (and settling) requests count at their final amount; amounts waiting for Finance count as if the AM approved them
UPDATE requests SET liq_approved_amount = liquidated_amount, liq_approved_at = COALESCE(liq_approved_at, updated_at), updated_at = updated_at
  WHERE liquidated_amount IS NOT NULL AND liq_approved_amount IS NULL;
UPDATE requests SET liq_approved_amount = liq_submitted_amount, liq_approved_at = COALESCE(liq_approved_at, NOW()), updated_at = updated_at
  WHERE status = 'PENDING_LIQ_REVIEW' AND liq_approved_amount IS NULL AND liq_submitted_amount IS NOT NULL;

-- 8. Aging: requests already Released get a fresh 30 days from today
UPDATE requests SET aging_from = NOW(), aging_warned = 0, updated_at = updated_at WHERE status = 'RELEASED' AND aging_from IS NULL;

DROP PROCEDURE IF EXISTS bac_add_column;
DROP PROCEDURE IF EXISTS bac_add_index;
