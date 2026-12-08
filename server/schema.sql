-- รันด้วย: mysql -uroot --default-character-set=utf8mb4 < schema.sql (ไม่งั้นข้อความไทยใน SQL ถูกอ่านผิด charset)
SET NAMES utf8mb4;
-- แอปอ่านข้อมูลคลินิกจาก database `trackncd` (dump จาก HOSxP นำเข้าแล้ว และเปลี่ยนชื่อตารางตัด tt_ ออก):
--   patient, clinic, clinic_member, lab_head, lab_order, lab_items, opdscreen, vn_stat, oapp
-- ไฟล์นี้เพิ่มเฉพาะ index สำหรับค้นหา และตารางที่แอปเป็นเจ้าของ (users, hba1c_visit_summaries, audit_log_records)
-- ข้อมูลทั้งหมดต้องเป็นข้อมูลจำลอง (NFR-01) — แอปถือว่าทุกแถวใน trackncd เป็นข้อมูลจำลอง
CREATE DATABASE IF NOT EXISTS trackncd CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci;
USE trackncd;

-- index ของตาราง HOSxP (dump ไม่มี index) — ถ้ารันซ้ำแล้ว index มีอยู่แล้วจะข้าม
ALTER TABLE patient       ADD INDEX IF NOT EXISTS idx_patient_hn (hn);
ALTER TABLE clinic_member ADD INDEX IF NOT EXISTS idx_cm_hn (hn);
ALTER TABLE lab_head      ADD INDEX IF NOT EXISTS idx_lh_hn (hn, order_date);
ALTER TABLE lab_head      ADD INDEX IF NOT EXISTS idx_lh_order (lab_order_number);
ALTER TABLE lab_order     ADD INDEX IF NOT EXISTS idx_lo_order (lab_order_number, lab_items_code);
ALTER TABLE opdscreen     ADD INDEX IF NOT EXISTS idx_opd_hn (hn, vstdate);

-- document ID = Firebase Auth UID; role/is_active เก็บที่นี่เท่านั้น (ไม่ใช้ Custom Claims)
CREATE TABLE IF NOT EXISTS users (
  uid          VARCHAR(128) NOT NULL PRIMARY KEY,
  display_name VARCHAR(255) NOT NULL,
  role         VARCHAR(20) NULL,
  CONSTRAINT chk_users_role CHECK (role IS NULL OR role IN ('แพทย์','พยาบาล','admin')),
  is_active    TINYINT(1) NOT NULL DEFAULT 0,
  created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_users_pending (is_active)
) ENGINE=InnoDB;

-- patient_id = HN (patient.hn)
CREATE TABLE IF NOT EXISTS hba1c_visit_summaries (
  patient_id        VARCHAR(9) NOT NULL,
  fiscal_year       INT NOT NULL,
  visit_count       INT NOT NULL,
  intervals_days    JSON NOT NULL,
  interval_min_days INT NULL,
  interval_avg_days DECIMAL(8,1) NULL,
  interval_max_days INT NULL,
  summary_text      TEXT NULL,
  ai_model          VARCHAR(100) NULL,
  created_at        DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (patient_id, fiscal_year)
) ENGINE=InnoDB;

-- append-only (NFR-06): API ไม่มี endpoint แก้/ลบ
CREATE TABLE IF NOT EXISTS audit_log_records (
  id              BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  user_id         VARCHAR(128) NOT NULL,
  patient_id      VARCHAR(9) NOT NULL,
  action          VARCHAR(100) NOT NULL,
  accessed_at     DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  is_admin_access TINYINT(1) NOT NULL,
  KEY idx_audit_patient (patient_id, accessed_at),
  KEY idx_audit_user (user_id, accessed_at)
) ENGINE=InnoDB;
