-- Run this once in MySQL Workbench (or phpMyAdmin) before starting the app.
CREATE DATABASE IF NOT EXISTS ba_portal CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE ba_portal;

CREATE TABLE IF NOT EXISTS users (
  id                INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  full_name         VARCHAR(80)  NOT NULL,
  username          VARCHAR(30)  NOT NULL,                 -- case-insensitive (utf8mb4_unicode_ci)
  email             VARCHAR(254) NOT NULL,                 -- Gmail address as typed (lowercase)
  email_canonical   VARCHAR(254) NOT NULL,                 -- dots and +tags removed: blocks duplicate Gmails
  password_hash     VARCHAR(100) NOT NULL,                 -- bcrypt hash, never the password
  role              ENUM('AE','LOG','PUR','PS','BL','AM','GM','FIN','ADMIN','WEBADMIN') NOT NULL DEFAULT 'AE',
  email_verified    TINYINT(1)   NOT NULL DEFAULT 0,
  approved          TINYINT(1)   NOT NULL DEFAULT 1,
  frozen            TINYINT(1)   NOT NULL DEFAULT 0,       -- 1 = cannot log in; set by the Web Admin
  ag_no             TINYINT UNSIGNED NULL,                -- account group 3, 4, 5 or 6; set by the Web Admin
  otp_hash          CHAR(64)     NULL,                     -- HMAC of the code, not the code itself
  otp_expires_at    BIGINT       NULL,                     -- unix time in milliseconds
  otp_attempts      TINYINT UNSIGNED NOT NULL DEFAULT 0,   -- wrong guesses on the current code
  otp_last_sent_at  BIGINT       NULL,
  otp_send_count    TINYINT UNSIGNED NOT NULL DEFAULT 0,   -- codes sent in the last hour
  failed_logins     TINYINT UNSIGNED NOT NULL DEFAULT 0,
  locked_until      BIGINT       NULL,
  created_at        TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at        TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_users_username (username),
  UNIQUE KEY uq_users_email_canonical (email_canonical)
) ENGINE=InnoDB;
-- The login sessions table ("sessions") is created automatically by the app on first start.

CREATE TABLE IF NOT EXISTS trusted_devices (
  id            INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  user_id       INT UNSIGNED NOT NULL,
  token_hash    CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  user_agent    VARCHAR(512) NULL,
  ip_address    VARCHAR(45) NULL,
  expires_at    DATETIME NOT NULL,
  last_used_at  DATETIME NULL,
  created_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_trusted_devices_token_hash (token_hash),
  KEY idx_trusted_devices_user_expiry (user_id, expires_at),
  CONSTRAINT fk_trusted_devices_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- ---------- Requests (safe to run again on an existing database) ----------
CREATE TABLE IF NOT EXISTS requests (
  id              INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  request_type    ENUM('Budget Request','Payment Request') NOT NULL,
  jo_no           VARCHAR(30)  NOT NULL DEFAULT '',        -- the number only, e.g. 3000
  project_name    VARCHAR(150) NOT NULL DEFAULT '',        -- copied from projects when the request is saved
  ref_seq         SMALLINT UNSIGNED NULL,                  -- running number under the JO No.
  ref_no          VARCHAR(40)  NULL,                       -- JB 3000-01
  requester_id    INT UNSIGNED NOT NULL,
  approver_id     INT UNSIGNED NULL,                      -- first-level approver (Account Manager); NULL for Account Manager and General Manager requests
  ae_reviewer_id  INT UNSIGNED NULL,                      -- older requests only: Account Executive who reviewed a Project Supervisor / Base Leader request
  liquidator_id   INT UNSIGNED NULL,                      -- always the requester now (kept for older requests)
  activity_date   DATE NULL,                              -- required on the form; aging starts from it when it is after the release
  purpose         VARCHAR(1000) NOT NULL,
  total           DECIMAL(14,2) NOT NULL,
  status          ENUM('PENDING_APPROVAL','PENDING_GM','PENDING_FINANCE','PENDING_RELEASE','RELEASED','PENDING_AMOUNT_REVIEW','PENDING_LIQ_REVIEW','LIQUIDATED','PENDING_TOPUP','PENDING_RECEIPT','PENDING_RETURN','PENDING_CONFIRM','RETURNED','CLOSED') NOT NULL DEFAULT 'PENDING_APPROVAL',
  return_remarks  VARCHAR(500) NULL,
  liq_submitted_amount DECIMAL(14,2) NULL,                 -- amount spent, submitted by the requester with the receipts
  liq_submitted_at TIMESTAMP NULL,                         -- set once an amount was submitted: the request no longer ages
  liq_approved_amount DECIMAL(14,2) NULL,                  -- amount approved by the AM (GM; Finance for a GM requester): counts in the JO's Budget Balance
  liq_approved_at TIMESTAMP NULL,
  aging_from      DATETIME NULL,                           -- set at release: the later of the release and the activity date
  aging_warned    TINYINT(1) NOT NULL DEFAULT 0,           -- the day-15 warning was sent
  liquidated_amount DECIMAL(14,2) NULL,                    -- confirmed by Finance when liquidating
  balance         DECIMAL(14,2) NULL,                      -- released budget - liquidated amount (negative = overspent)
  created_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_requests_status (status),
  KEY idx_requests_aging (status, aging_from),
  UNIQUE KEY uq_requests_ref (jo_no, ref_seq),
  KEY idx_requests_requester (requester_id),
  KEY idx_requests_approver (approver_id),
  KEY idx_requests_ae_reviewer (ae_reviewer_id),
  KEY idx_requests_liquidator (liquidator_id),
  CONSTRAINT fk_requests_requester FOREIGN KEY (requester_id) REFERENCES users (id),
  CONSTRAINT fk_requests_approver  FOREIGN KEY (approver_id)  REFERENCES users (id),
  CONSTRAINT fk_requests_ae_reviewer FOREIGN KEY (ae_reviewer_id) REFERENCES users (id),
  CONSTRAINT fk_requests_liquidator  FOREIGN KEY (liquidator_id)  REFERENCES users (id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS request_items (
  id            INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  request_id    INT UNSIGNED NOT NULL,
  line_no       TINYINT UNSIGNED NOT NULL,
  category      VARCHAR(30)  NOT NULL,
  particular    VARCHAR(200) NOT NULL,
  quantity      INT UNSIGNED NOT NULL,
  unit_cost     DECIMAL(14,2) NOT NULL,
  line_total    DECIMAL(14,2) NOT NULL,
  account_no    VARCHAR(40)  NOT NULL DEFAULT '',
  account_name  VARCHAR(80)  NOT NULL DEFAULT '',
  designation   VARCHAR(80)  NOT NULL DEFAULT '',
  photo_file    VARCHAR(64)  NULL,                        -- random file name in the uploads folder
  KEY idx_items_request (request_id),
  KEY idx_items_photo (photo_file),
  CONSTRAINT fk_items_request FOREIGN KEY (request_id) REFERENCES requests (id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS request_history (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  request_id  INT UNSIGNED NOT NULL,
  actor_id    INT UNSIGNED NULL,                          -- NULL = done by the system (for example CLOSED by the aging check)
  action      VARCHAR(20)  NOT NULL,                      -- SUBMITTED, APPROVED, GM_APPROVED, FINANCE_APPROVED, RETURNED, RESUBMITTED, RELEASED, LIQ_SUBMITTED, AMOUNT_APPROVED, LIQUIDATED, CLOSED ...
  remarks     VARCHAR(500) NULL,
  created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_history_request (request_id),
  CONSTRAINT fk_history_request FOREIGN KEY (request_id) REFERENCES requests (id) ON DELETE CASCADE,
  CONSTRAINT fk_history_actor   FOREIGN KEY (actor_id)   REFERENCES users (id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS request_attachments (
  id             INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  request_id     INT UNSIGNED NOT NULL,
  stored_name    VARCHAR(64)  NOT NULL,                   -- random file name in the uploads folder
  original_name  VARCHAR(100) NOT NULL,                   -- name shown to people
  size_bytes     INT UNSIGNED NOT NULL DEFAULT 0,
  created_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_att_request (request_id),
  KEY idx_att_file (stored_name),
  CONSTRAINT fk_att_request FOREIGN KEY (request_id) REFERENCES requests (id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- ---------- Projects (JO No., project name, AG No.) entered by the Web Admin ----------
CREATE TABLE IF NOT EXISTS projects (
  id            INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  jo_no         VARCHAR(30)  NOT NULL,                     -- the number only, e.g. 3000
  project_name  VARCHAR(150) NOT NULL,
  ag_no         TINYINT UNSIGNED NOT NULL,                 -- 3, 4, 5 or 6
  total_budget  DECIMAL(14,2) NULL,                        -- Total Budget Amount (NULL = not set); Budget Balance = this - approved amounts
  created_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_projects_jo (jo_no),
  KEY idx_projects_ag (ag_no)
) ENGINE=InnoDB;

-- ---------- In-portal notifications (the bell) ----------
CREATE TABLE IF NOT EXISTS notifications (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  user_id     INT UNSIGNED NOT NULL,
  request_id  INT UNSIGNED NULL,
  message     VARCHAR(255) NOT NULL,
  is_read     TINYINT(1)   NOT NULL DEFAULT 0,
  created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_notif_user (user_id, is_read),
  CONSTRAINT fk_notif_user    FOREIGN KEY (user_id)    REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT fk_notif_request FOREIGN KEY (request_id) REFERENCES requests (id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- ---------- JO No. changes made by the Web Admin ----------
CREATE TABLE IF NOT EXISTS jo_history (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  old_jo      VARCHAR(30)  NOT NULL,
  new_jo      VARCHAR(30)  NOT NULL,
  actor_id    INT UNSIGNED NOT NULL,
  created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_jo_history_actor (actor_id),
  CONSTRAINT fk_jo_history_actor FOREIGN KEY (actor_id) REFERENCES users (id)
) ENGINE=InnoDB;

-- ---------- Liquidation receipts uploaded by the requester with the amount spent ----------
CREATE TABLE IF NOT EXISTS liquidation_receipts (
  id             INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  request_id     INT UNSIGNED NOT NULL,
  stored_name    VARCHAR(64)  NOT NULL,                   -- random file name in the uploads folder
  original_name  VARCHAR(100) NOT NULL,
  size_bytes     INT UNSIGNED NOT NULL DEFAULT 0,
  uploaded_by    INT UNSIGNED NOT NULL,
  created_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_receipts_request (request_id),
  KEY idx_receipts_file (stored_name),
  CONSTRAINT fk_receipts_request FOREIGN KEY (request_id) REFERENCES requests (id) ON DELETE CASCADE,
  CONSTRAINT fk_receipts_user    FOREIGN KEY (uploaded_by) REFERENCES users (id)
) ENGINE=InnoDB;
