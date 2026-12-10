-- =============================================================================
-- Kestrel HR — Enterprise HRIS Normalized 3NF Relational Database Schema
-- Dialect: MySQL 8.0 / 8.4 LTS (InnoDB, utf8mb4, Strict FKs, ENUM & CHECK)
-- =============================================================================

CREATE DATABASE IF NOT EXISTS kestrel_hr
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE kestrel_hr;

-- 1. Departments (3NF lookup entity)
CREATE TABLE IF NOT EXISTS departments (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  code VARCHAR(20) NOT NULL,
  name VARCHAR(100) NOT NULL,
  cost_center VARCHAR(40) NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_departments_code (code),
  UNIQUE KEY uq_departments_name (name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 2. Employees (Core entity with self-referencing reporting_manager_id FK)
CREATE TABLE IF NOT EXISTS employees (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  employee_code VARCHAR(32) NOT NULL,
  first_name VARCHAR(80) NOT NULL,
  last_name VARCHAR(80) NOT NULL,
  email VARCHAR(150) NOT NULL,
  phone VARCHAR(30) NOT NULL,
  dob DATE NOT NULL,
  gender ENUM('MALE', 'FEMALE', 'NON_BINARY', 'PREFER_NOT_TO_SAY') NOT NULL,
  designation VARCHAR(120) NOT NULL,
  department_id INT UNSIGNED NOT NULL,
  company_level ENUM('L1', 'L2', 'L3', 'L4', 'L5', 'L6') NOT NULL,
  reporting_manager_id INT UNSIGNED NULL,
  date_of_joining DATE NOT NULL,
  employment_status ENUM('ACTIVE', 'ON_NOTICE', 'EXITED') NOT NULL DEFAULT 'ACTIVE',
  rbac_role ENUM('ADMIN', 'HR_MANAGER', 'TEAM_LEAD', 'EMPLOYEE') NOT NULL DEFAULT 'EMPLOYEE',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_employees_code (employee_code),
  UNIQUE KEY uq_employees_email (email),
  KEY idx_employees_department_id (department_id),
  KEY idx_employees_status (employment_status),
  KEY idx_employees_manager_id (reporting_manager_id),
  CONSTRAINT fk_employees_department
    FOREIGN KEY (department_id) REFERENCES departments(id) ON DELETE RESTRICT,
  CONSTRAINT fk_employees_manager
    FOREIGN KEY (reporting_manager_id) REFERENCES employees(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 3. Employee Documents (Compliance metadata & verification status)
CREATE TABLE IF NOT EXISTS employee_documents (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  employee_id INT UNSIGNED NOT NULL,
  doc_type ENUM(
    'BIRTH_CERTIFICATE',
    'GOVERNMENT_ID',
    'TAX_ID',
    'EDUCATIONAL_CERTIFICATE',
    'EXPERIENCE_LETTER',
    'OFFER_LETTER'
  ) NOT NULL,
  document_name VARCHAR(255) NOT NULL,
  file_url VARCHAR(512) NOT NULL,
  stored_filename VARCHAR(255) NULL,
  mime_type VARCHAR(100) NULL,
  file_size INT UNSIGNED NULL,
  verification_status ENUM('PENDING', 'VERIFIED', 'REJECTED') NOT NULL DEFAULT 'PENDING',
  verified_by INT UNSIGNED NULL,
  remarks TEXT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_employee_documents_employee_id (employee_id),
  KEY idx_employee_documents_status (verification_status),
  KEY idx_employee_documents_verifier (verified_by),
  CONSTRAINT fk_documents_employee
    FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE,
  CONSTRAINT fk_documents_verifier
    FOREIGN KEY (verified_by) REFERENCES employees(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 4. Document Binary Blobs Storage (SQL Blob adapter)
CREATE TABLE IF NOT EXISTS document_blobs (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  document_id INT UNSIGNED NOT NULL,
  storage_provider VARCHAR(32) NOT NULL DEFAULT 'SQL_BLOB',
  storage_key VARCHAR(255) NOT NULL,
  mime_type VARCHAR(100) NOT NULL,
  file_size INT UNSIGNED NOT NULL,
  content_base64 LONGTEXT NOT NULL,
  sha256_checksum CHAR(64) NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_document_blobs_document_id (document_id),
  CONSTRAINT fk_document_blobs_doc
    FOREIGN KEY (document_id) REFERENCES employee_documents(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 5. Document Vault Folders (DOB-protected per-employee vault)
CREATE TABLE IF NOT EXISTS document_vault_folders (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  folder_id VARCHAR(64) NOT NULL,
  employee_id INT UNSIGNED NOT NULL,
  encryption_hash VARCHAR(255) NOT NULL,
  is_locked TINYINT(1) NOT NULL DEFAULT 1,
  last_accessed_by VARCHAR(150) NULL,
  last_accessed_at DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_vault_folder_id (folder_id),
  UNIQUE KEY uq_vault_employee_id (employee_id),
  CONSTRAINT fk_vault_employee
    FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 6. Attendance Logs (Daily check-in/out & work mode)
CREATE TABLE IF NOT EXISTS attendance_logs (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  employee_id INT UNSIGNED NOT NULL,
  attendance_date DATE NOT NULL,
  check_in TIME NULL,
  check_out TIME NULL,
  work_mode ENUM('ONSITE', 'REMOTE', 'HYBRID') NOT NULL,
  total_hours DECIMAL(5, 2) NOT NULL DEFAULT 0.00,
  status ENUM('PRESENT', 'ABSENT', 'HALF_DAY', 'LATE') NOT NULL,
  notes TEXT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_attendance_employee_date (employee_id, attendance_date),
  KEY idx_attendance_date (attendance_date),
  KEY idx_attendance_status (status),
  CONSTRAINT chk_attendance_total_hours CHECK (total_hours >= 0),
  CONSTRAINT fk_attendance_employee
    FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 7. Leave Balances (Per-employee leave ledger)
CREATE TABLE IF NOT EXISTS leave_balances (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  employee_id INT UNSIGNED NOT NULL,
  sick_leave DECIMAL(5, 2) NOT NULL DEFAULT 12.00,
  casual_leave DECIMAL(5, 2) NOT NULL DEFAULT 10.00,
  earned_leave DECIMAL(5, 2) NOT NULL DEFAULT 18.00,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_leave_balances_employee_id (employee_id),
  CONSTRAINT chk_leave_balances_non_negative CHECK (
    sick_leave >= 0 AND casual_leave >= 0 AND earned_leave >= 0
  ),
  CONSTRAINT fk_leave_balances_employee
    FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 8. Leave Requests (Approval workflow queue)
CREATE TABLE IF NOT EXISTS leave_requests (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  employee_id INT UNSIGNED NOT NULL,
  leave_type ENUM('SICK', 'CASUAL', 'EARNED') NOT NULL,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  days_count DECIMAL(5, 2) NOT NULL,
  reason TEXT NOT NULL,
  status ENUM('PENDING', 'APPROVED', 'REJECTED') NOT NULL DEFAULT 'PENDING',
  reviewed_by INT UNSIGNED NULL,
  manager_remarks TEXT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_leave_requests_employee_id (employee_id),
  KEY idx_leave_requests_status (status),
  KEY idx_leave_requests_reviewer (reviewed_by),
  CONSTRAINT chk_leave_requests_days CHECK (days_count > 0),
  CONSTRAINT chk_leave_requests_dates CHECK (end_date >= start_date),
  CONSTRAINT fk_leave_requests_employee
    FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE,
  CONSTRAINT fk_leave_requests_reviewer
    FOREIGN KEY (reviewed_by) REFERENCES employees(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 9. Salary Structures (Compensation, AES-256-GCM encrypted banking & payout gateway metadata)
CREATE TABLE IF NOT EXISTS salary_structures (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  employee_id INT UNSIGNED NOT NULL,
  base_salary DECIMAL(12, 2) NOT NULL,
  hra DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  special_allowances DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  pf_deduction DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  tax_deduction DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  net_payable DECIMAL(12, 2) NOT NULL,
  account_holder_name VARCHAR(160) NULL,
  bank_name VARCHAR(120) NOT NULL,
  account_number_encrypted TEXT NOT NULL,
  account_number_masked VARCHAR(32) NOT NULL,
  ifsc_routing_code VARCHAR(32) NOT NULL,
  ifsc_code VARCHAR(32) NULL,
  tax_pan_ssn_encrypted TEXT NOT NULL,
  tax_pan_ssn_masked VARCHAR(32) NOT NULL,
  pan_number VARCHAR(32) NULL,
  uan_number VARCHAR(32) NULL,
  uan_number_encrypted TEXT NULL,
  uan_number_masked VARCHAR(32) NULL,
  gateway_contact_id VARCHAR(100) NULL,
  gateway_fund_account_id VARCHAR(100) NULL,
  bank_verification_status ENUM('UNVERIFIED', 'PENNY_DROP_VERIFIED', 'FAILED') NOT NULL DEFAULT 'UNVERIFIED',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_salary_employee_id (employee_id),
  KEY idx_salary_bank_verification (bank_verification_status),
  CONSTRAINT chk_salary_non_negative CHECK (
    base_salary >= 0 AND hra >= 0 AND special_allowances >= 0
    AND pf_deduction >= 0 AND tax_deduction >= 0 AND net_payable >= 0
  ),
  CONSTRAINT fk_salary_employee
    FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 10. Payslips (Monthly batch payroll ledger + payout disbursement & UTR tracking)
CREATE TABLE IF NOT EXISTS payslips (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  employee_id INT UNSIGNED NOT NULL,
  month TINYINT UNSIGNED NOT NULL,
  year SMALLINT UNSIGNED NOT NULL,
  gross_earnings DECIMAL(12, 2) NOT NULL,
  total_deductions DECIMAL(12, 2) NOT NULL,
  net_payable DECIMAL(12, 2) NOT NULL,
  payment_status ENUM('DRAFT', 'PROCESSED', 'PAID') NOT NULL DEFAULT 'DRAFT',
  paid_at DATETIME NULL,
  account_holder_name VARCHAR(160) NULL,
  bank_name VARCHAR(120) NULL,
  account_number_masked VARCHAR(32) NULL,
  ifsc_routing_code VARCHAR(32) NULL,
  pan_number VARCHAR(32) NULL,
  uan_number VARCHAR(32) NULL,
  payout_mode ENUM('IMPS', 'NEFT', 'RTGS') NOT NULL DEFAULT 'IMPS',
  gateway_payout_id VARCHAR(120) NULL,
  utr_number VARCHAR(64) NULL,
  disbursement_status ENUM('PENDING', 'PROCESSING', 'PROCESSED', 'REVERSED') NOT NULL DEFAULT 'PENDING',
  disbursed_at DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_payslip_employee_period (employee_id, month, year),
  UNIQUE KEY uq_payslips_gateway_payout_id (gateway_payout_id),
  KEY idx_payslips_status (payment_status),
  KEY idx_payslips_period (year, month),
  KEY idx_payslips_disbursement_status (disbursement_status),
  CONSTRAINT chk_payslips_month CHECK (month BETWEEN 1 AND 12),
  CONSTRAINT chk_payslips_year CHECK (year >= 2000),
  CONSTRAINT fk_payslips_employee
    FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 11. Reimbursement Claims
CREATE TABLE IF NOT EXISTS reimbursement_claims (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  employee_id INT UNSIGNED NOT NULL,
  category ENUM('TRAVEL', 'EQUIPMENT', 'MEALS', 'LEARNING', 'INTERNET', 'OTHER') NOT NULL,
  amount DECIMAL(12, 2) NOT NULL,
  claim_date DATE NOT NULL,
  description TEXT NOT NULL,
  status ENUM('PENDING', 'APPROVED', 'PAID', 'REJECTED') NOT NULL DEFAULT 'PENDING',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_reimbursements_employee_id (employee_id),
  KEY idx_reimbursements_status (status),
  CONSTRAINT chk_reimbursement_amount CHECK (amount > 0),
  CONSTRAINT fk_reimbursements_employee
    FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 12. Company Assets (Hardware inventory & allocation)
CREATE TABLE IF NOT EXISTS company_assets (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  asset_tag VARCHAR(40) NOT NULL,
  category ENUM('LAPTOP', 'MONITOR', 'ID_CARD', 'PHONE', 'ACCESSORY') NOT NULL,
  model_name VARCHAR(160) NOT NULL,
  serial_number VARCHAR(100) NOT NULL,
  assigned_to_employee_id INT UNSIGNED NULL,
  assigned_date DATE NULL,
  condition_status ENUM('EXCELLENT', 'GOOD', 'FAIR', 'NEEDS_REPAIR', 'RETIRED') NOT NULL DEFAULT 'EXCELLENT',
  allocation_status ENUM('ASSIGNED', 'AVAILABLE', 'RETURNED', 'MAINTENANCE') NOT NULL DEFAULT 'AVAILABLE',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_assets_tag (asset_tag),
  UNIQUE KEY uq_assets_serial (serial_number),
  KEY idx_assets_assigned_employee (assigned_to_employee_id),
  KEY idx_assets_status (allocation_status),
  CONSTRAINT fk_assets_employee
    FOREIGN KEY (assigned_to_employee_id) REFERENCES employees(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 13. Software Licenses (SaaS seat tracking)
CREATE TABLE IF NOT EXISTS software_licenses (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  software_name VARCHAR(120) NOT NULL,
  vendor VARCHAR(120) NOT NULL,
  license_key_masked VARCHAR(80) NOT NULL,
  monthly_cost DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
  assigned_to_employee_id INT UNSIGNED NULL,
  status ENUM('ACTIVE', 'REVOKED', 'AVAILABLE') NOT NULL DEFAULT 'AVAILABLE',
  assigned_date DATE NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_licenses_employee_id (assigned_to_employee_id),
  KEY idx_licenses_status (status),
  CONSTRAINT chk_licenses_monthly_cost CHECK (monthly_cost >= 0),
  CONSTRAINT fk_licenses_employee
    FOREIGN KEY (assigned_to_employee_id) REFERENCES employees(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 14. Performance Reviews (Appraisal cycles)
CREATE TABLE IF NOT EXISTS performance_reviews (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  employee_id INT UNSIGNED NOT NULL,
  reviewer_id INT UNSIGNED NOT NULL,
  cycle_name VARCHAR(80) NOT NULL,
  cycle_type ENUM('QUARTERLY', 'ANNUAL') NOT NULL,
  kpi_score DECIMAL(3, 2) NOT NULL,
  self_review_notes TEXT NOT NULL,
  manager_feedback TEXT NOT NULL,
  promotion_recommended TINYINT(1) NOT NULL DEFAULT 0,
  status ENUM('DRAFT', 'SUBMITTED', 'FINALIZED') NOT NULL DEFAULT 'SUBMITTED',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_reviews_employee_id (employee_id),
  KEY idx_reviews_reviewer_id (reviewer_id),
  CONSTRAINT chk_reviews_kpi_score CHECK (kpi_score >= 1.00 AND kpi_score <= 5.00),
  CONSTRAINT fk_reviews_employee
    FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE,
  CONSTRAINT fk_reviews_reviewer
    FOREIGN KEY (reviewer_id) REFERENCES employees(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 15. KPIs (Individual goals linked to performance reviews)
CREATE TABLE IF NOT EXISTS kpis (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  review_id INT UNSIGNED NOT NULL,
  employee_id INT UNSIGNED NOT NULL,
  title VARCHAR(180) NOT NULL,
  target_metric VARCHAR(120) NOT NULL,
  achieved_metric VARCHAR(120) NOT NULL,
  weight_pct TINYINT UNSIGNED NOT NULL,
  score DECIMAL(3, 2) NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_kpis_review_id (review_id),
  KEY idx_kpis_employee_id (employee_id),
  CONSTRAINT chk_kpis_weight CHECK (weight_pct > 0 AND weight_pct <= 100),
  CONSTRAINT chk_kpis_score CHECK (score >= 1.00 AND score <= 5.00),
  CONSTRAINT fk_kpis_review
    FOREIGN KEY (review_id) REFERENCES performance_reviews(id) ON DELETE CASCADE,
  CONSTRAINT fk_kpis_employee
    FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 16. Offboarding Records (Exit workflow & multi-department clearances)
CREATE TABLE IF NOT EXISTS offboarding_records (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  employee_id INT UNSIGNED NOT NULL,
  exit_type ENUM('RESIGNATION', 'TERMINATION', 'RETIREMENT') NOT NULL,
  resignation_date DATE NOT NULL,
  last_working_day DATE NOT NULL,
  exit_reason TEXT NOT NULL,
  it_clearance TINYINT(1) NOT NULL DEFAULT 0,
  finance_clearance TINYINT(1) NOT NULL DEFAULT 0,
  admin_clearance TINYINT(1) NOT NULL DEFAULT 0,
  status ENUM('IN_PROGRESS', 'COMPLETED') NOT NULL DEFAULT 'IN_PROGRESS',
  completed_at DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_offboarding_employee_id (employee_id),
  KEY idx_offboarding_status (status),
  CONSTRAINT fk_offboarding_employee
    FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 17. Offer Letters (Pre-joining applicant pipeline)
CREATE TABLE IF NOT EXISTS offer_letters (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  offer_id VARCHAR(40) NOT NULL,
  candidate_name VARCHAR(160) NOT NULL,
  candidate_email VARCHAR(150) NOT NULL,
  phone VARCHAR(30) NOT NULL,
  designation VARCHAR(120) NOT NULL,
  department_id INT UNSIGNED NOT NULL,
  company_level ENUM('L1', 'L2', 'L3', 'L4', 'L5', 'L6') NOT NULL,
  reporting_manager_id INT UNSIGNED NULL,
  proposed_ctc_base DECIMAL(12, 2) NOT NULL,
  hra_allowance DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  joining_date DATE NOT NULL,
  offer_expiry_date DATE NOT NULL,
  offer_status ENUM('DRAFT', 'SENT', 'ACCEPTED', 'DECLINED', 'CONVERTED_TO_EMPLOYEE') NOT NULL DEFAULT 'DRAFT',
  converted_employee_id INT UNSIGNED NULL,
  generated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_offer_letters_offer_id (offer_id),
  KEY idx_offer_letters_status (offer_status),
  KEY idx_offer_letters_department_id (department_id),
  KEY idx_offer_letters_manager_id (reporting_manager_id),
  KEY idx_offer_letters_converted_employee (converted_employee_id),
  CONSTRAINT chk_offer_ctc_non_negative CHECK (proposed_ctc_base >= 0 AND hra_allowance >= 0),
  CONSTRAINT fk_offer_department
    FOREIGN KEY (department_id) REFERENCES departments(id) ON DELETE RESTRICT,
  CONSTRAINT fk_offer_manager
    FOREIGN KEY (reporting_manager_id) REFERENCES employees(id) ON DELETE SET NULL,
  CONSTRAINT fk_offer_converted_employee
    FOREIGN KEY (converted_employee_id) REFERENCES employees(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 18. Leadership Roles & Designated Reviewer Mappings
CREATE TABLE IF NOT EXISTS leadership_roles (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  employee_id INT UNSIGNED NOT NULL,
  department_head TINYINT(1) NOT NULL DEFAULT 0,
  reporting_manager TINYINT(1) NOT NULL DEFAULT 0,
  performance_reviewer TINYINT(1) NOT NULL DEFAULT 0,
  assigned_reviewer_id INT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_leadership_employee_id (employee_id),
  KEY idx_leadership_reviewer_id (assigned_reviewer_id),
  CONSTRAINT fk_leadership_employee
    FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE,
  CONSTRAINT fk_leadership_reviewer
    FOREIGN KEY (assigned_reviewer_id) REFERENCES employees(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 19. Users & Authentication Accounts (RBAC)
CREATE TABLE IF NOT EXISTS users (
  user_id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  employee_id INT UNSIGNED NULL,
  display_name VARCHAR(160) NOT NULL,
  email VARCHAR(150) NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  role ENUM('SUPER_ADMIN', 'HR_MANAGER', 'REPORTING_MANAGER', 'EMPLOYEE') NOT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  last_login DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id),
  UNIQUE KEY uq_users_email (email),
  KEY idx_users_employee_id (employee_id),
  KEY idx_users_role (role),
  CONSTRAINT fk_users_employee
    FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 20. Active Sessions (Stores SHA-256 digest of Bearer token)
CREATE TABLE IF NOT EXISTS sessions (
  session_id VARCHAR(128) NOT NULL,
  user_id INT UNSIGNED NOT NULL,
  ip_address VARCHAR(45) NULL,
  user_agent VARCHAR(512) NULL,
  expires_at DATETIME NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (session_id),
  KEY idx_sessions_user_id (user_id),
  KEY idx_sessions_expires_at (expires_at),
  CONSTRAINT fk_sessions_user
    FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 21. Company Branding & Legal Entity Profile (Singleton row id = 1)
CREATE TABLE IF NOT EXISTS company_settings (
  id TINYINT UNSIGNED NOT NULL,
  company_name VARCHAR(120) NOT NULL,
  legal_entity_name VARCHAR(200) NOT NULL,
  registered_address TEXT NOT NULL,
  gstin VARCHAR(32) NOT NULL,
  tan_number VARCHAR(32) NOT NULL,
  pf_establishment_code VARCHAR(64) NOT NULL,
  brand_accent_color VARCHAR(16) NOT NULL DEFAULT '#1d4ed8',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  CONSTRAINT chk_company_settings_singleton CHECK (id = 1)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 22. Leave Policies & Indian Statutory Payroll Configurations (Singleton row id = 1)
CREATE TABLE IF NOT EXISTS policy_configurations (
  id TINYINT UNSIGNED NOT NULL,
  casual_leave_quota SMALLINT UNSIGNED NOT NULL DEFAULT 12,
  sick_leave_quota SMALLINT UNSIGNED NOT NULL DEFAULT 12,
  earned_leave_quota SMALLINT UNSIGNED NOT NULL DEFAULT 18,
  epf_employee_pct DECIMAL(5, 2) NOT NULL DEFAULT 12.00,
  epf_employer_pct DECIMAL(5, 2) NOT NULL DEFAULT 12.00,
  esi_enabled TINYINT(1) NOT NULL DEFAULT 1,
  esi_wage_threshold DECIMAL(12, 2) NOT NULL DEFAULT 21000.00,
  esi_employee_pct DECIMAL(5, 2) NOT NULL DEFAULT 0.75,
  esi_employer_pct DECIMAL(5, 2) NOT NULL DEFAULT 3.25,
  professional_tax_enabled TINYINT(1) NOT NULL DEFAULT 1,
  professional_tax_monthly DECIMAL(10, 2) NOT NULL DEFAULT 200.00,
  holidays_json JSON NOT NULL DEFAULT (JSON_ARRAY()),
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  CONSTRAINT chk_policy_singleton CHECK (id = 1),
  CONSTRAINT chk_policy_epf_bounds CHECK (
    epf_employee_pct >= 0 AND epf_employee_pct <= 25
    AND epf_employer_pct >= 0 AND epf_employer_pct <= 25
  ),
  CONSTRAINT chk_policy_non_negative CHECK (
    esi_wage_threshold >= 0 AND professional_tax_monthly >= 0
  )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 23. Immutable Security & Compliance Audit Logs
CREATE TABLE IF NOT EXISTS audit_logs (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  actor_user_id INT UNSIGNED NULL,
  actor_name VARCHAR(160) NOT NULL,
  actor_role VARCHAR(40) NOT NULL,
  module VARCHAR(60) NOT NULL,
  action_type VARCHAR(80) NOT NULL,
  target_entity VARCHAR(200) NOT NULL,
  change_summary TEXT NOT NULL,
  ip_address VARCHAR(45) NOT NULL DEFAULT '127.0.0.1',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_audit_logs_actor_user_id (actor_user_id),
  KEY idx_audit_logs_module (module),
  KEY idx_audit_logs_action (action_type),
  KEY idx_audit_logs_created_at (created_at),
  CONSTRAINT fk_audit_logs_actor
    FOREIGN KEY (actor_user_id) REFERENCES users(user_id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
