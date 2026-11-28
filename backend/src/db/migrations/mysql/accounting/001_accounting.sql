-- OHADA accounting module for MySQL 8.0.23+ / MariaDB 10.11+ (same tables and rules as accounting/001_accounting.sql).
-- Applied only when ACCOUNTING_ENABLED=true. Intangibility of posted entries: triggers with SIGNAL.

CREATE TABLE accounting_settings (
  name  VARCHAR(60) PRIMARY KEY,
  value TEXT
);

CREATE TABLE accounting_accounts (
  id               INT AUTO_INCREMENT PRIMARY KEY,
  code             VARCHAR(12) NOT NULL UNIQUE,
  label            TEXT NOT NULL,
  label_en         TEXT,
  class            SMALLINT NOT NULL,
  third_party_kind VARCHAR(10),
  is_custom        BOOLEAN NOT NULL DEFAULT false,
  is_active        BOOLEAN NOT NULL DEFAULT true,
  created_at       DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT accounting_accounts_code_check CHECK (code REGEXP '^[1-9][0-9]{1,11}$'),
  CONSTRAINT accounting_accounts_class_check CHECK (class BETWEEN 1 AND 9),
  CONSTRAINT accounting_accounts_third_party_kind_check CHECK (third_party_kind IN ('student','supplier','employee','other'))
);

CREATE TABLE accounting_journals (
  code      VARCHAR(4) PRIMARY KEY,
  label     TEXT NOT NULL,
  label_en  TEXT,
  kind      VARCHAR(12) NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT true,
  CONSTRAINT accounting_journals_kind_check CHECK (kind IN ('sales','purchases','cash','bank','mobile_money','payroll','misc','opening'))
);

CREATE TABLE accounting_fiscal_years (
  id         INT AUTO_INCREMENT PRIMARY KEY,
  code       VARCHAR(10) NOT NULL UNIQUE,
  start_date DATE NOT NULL,
  end_date   DATE NOT NULL,
  status     VARCHAR(8) NOT NULL DEFAULT 'open',
  result     INT,
  closed_at  DATETIME(3),
  closed_by  TEXT,
  CONSTRAINT accounting_fiscal_years_check CHECK (end_date > start_date),
  CONSTRAINT accounting_fiscal_years_status_check CHECK (status IN ('open','closed'))
);

CREATE TABLE accounting_period_locks (
  period    CHAR(7) PRIMARY KEY,
  locked_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  locked_by TEXT,
  CONSTRAINT accounting_period_locks_period_check CHECK (period REGEXP '^[0-9]{4}-[0-9]{2}$')
);

CREATE TABLE accounting_counters (
  name  VARCHAR(40) PRIMARY KEY,
  value INT NOT NULL DEFAULT 0
);

CREATE TABLE accounting_state (
  id           SMALLINT PRIMARY KEY,
  posted_seq   INT NOT NULL DEFAULT 0,
  last_hash    CHAR(64),
  last_sync_at DATETIME(3),
  CONSTRAINT accounting_state_id_check CHECK (id = 1)
);
INSERT INTO accounting_state (id) VALUES (1);

CREATE TABLE accounting_suppliers (
  id               INT AUTO_INCREMENT PRIMARY KEY,
  code             VARCHAR(20) NOT NULL UNIQUE,
  name             VARCHAR(200) NOT NULL,
  niu              VARCHAR(30),
  rccm             VARCHAR(40),
  phone            VARCHAR(30),
  email            VARCHAR(150),
  address          TEXT,
  account_code     VARCHAR(12) NOT NULL DEFAULT '4011',
  expense_account  VARCHAR(12),
  withholding_rate DECIMAL(6,3) NOT NULL DEFAULT 0,
  is_active        BOOLEAN NOT NULL DEFAULT true,
  created_at       DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT accounting_suppliers_withholding_rate_check CHECK (withholding_rate BETWEEN 0 AND 100)
);

CREATE TABLE accounting_employees (
  id                  INT AUTO_INCREMENT PRIMARY KEY,
  matricule           VARCHAR(20) NOT NULL UNIQUE,
  first_name          VARCHAR(100) NOT NULL,
  last_name           VARCHAR(100) NOT NULL,
  teacher_id          INT UNIQUE,
  position            VARCHAR(100),
  contract            VARCHAR(12) NOT NULL DEFAULT 'permanent',
  base_salary         INT NOT NULL DEFAULT 0,
  hourly_rate         INT NOT NULL DEFAULT 0,
  housing_allowance   INT NOT NULL DEFAULT 0,
  transport_allowance INT NOT NULL DEFAULT 0,
  other_allowance     INT NOT NULL DEFAULT 0,
  children            SMALLINT NOT NULL DEFAULT 0,
  is_married          BOOLEAN NOT NULL DEFAULT false,
  social_number       VARCHAR(30),
  niu                 VARCHAR(30),
  payment_method      VARCHAR(16) NOT NULL DEFAULT 'bank_transfer',
  bank_account        VARCHAR(60),
  hire_date           DATE,
  is_active           BOOLEAN NOT NULL DEFAULT true,
  created_at          DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT accounting_employees_contract_check CHECK (contract IN ('permanent','fixed_term','vacataire')),
  CONSTRAINT accounting_employees_payment_method_check CHECK (payment_method IN ('cash','mobile_money','bank_transfer','cheque')),
  CONSTRAINT accounting_employees_amounts_check CHECK (base_salary >= 0 AND hourly_rate >= 0 AND housing_allowance >= 0 AND transport_allowance >= 0 AND other_allowance >= 0 AND children >= 0),
  CONSTRAINT accounting_employees_teacher_id_fkey FOREIGN KEY (teacher_id) REFERENCES teachers(id) ON DELETE SET NULL
);

CREATE TABLE accounting_third_parties (
  id           INT AUTO_INCREMENT PRIMARY KEY,
  kind         VARCHAR(10) NOT NULL,
  code         VARCHAR(30) NOT NULL UNIQUE,
  name         VARCHAR(250) NOT NULL,
  account_code VARCHAR(12) NOT NULL,
  student_id   INT UNIQUE,
  supplier_id  INT UNIQUE,
  employee_id  INT UNIQUE,
  created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT accounting_third_parties_kind_check CHECK (kind IN ('student','supplier','employee','other')),
  CONSTRAINT accounting_third_parties_student_id_fkey FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE RESTRICT,
  CONSTRAINT accounting_third_parties_supplier_id_fkey FOREIGN KEY (supplier_id) REFERENCES accounting_suppliers(id) ON DELETE RESTRICT,
  CONSTRAINT accounting_third_parties_employee_id_fkey FOREIGN KEY (employee_id) REFERENCES accounting_employees(id) ON DELETE RESTRICT
);

CREATE TABLE accounting_entries (
  id             INT AUTO_INCREMENT PRIMARY KEY,
  journal_code   VARCHAR(4) NOT NULL,
  fiscal_year_id INT NOT NULL,
  number         VARCHAR(30) UNIQUE,
  entry_date     DATE NOT NULL,
  label          TEXT NOT NULL,
  reference      VARCHAR(60),
  status         VARCHAR(8) NOT NULL DEFAULT 'draft',
  total          INT NOT NULL DEFAULT 0,
  source_type    VARCHAR(24),
  source_id      INT,
  source_amount  INT NOT NULL DEFAULT 0,
  reversal_of    INT,
  reversed_by    INT,
  posted_seq     INT UNIQUE,
  hash           CHAR(64),
  created_by     TEXT,
  created_at     DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  posted_by      TEXT,
  posted_at      DATETIME(3),
  KEY idx_acc_entries_source (source_type, source_id),
  KEY idx_acc_entries_date (entry_date),
  KEY idx_acc_entries_journal (journal_code, entry_date),
  CONSTRAINT accounting_entries_status_check CHECK (status IN ('draft','posted')),
  CONSTRAINT accounting_entries_journal_code_fkey FOREIGN KEY (journal_code) REFERENCES accounting_journals(code),
  CONSTRAINT accounting_entries_fiscal_year_id_fkey FOREIGN KEY (fiscal_year_id) REFERENCES accounting_fiscal_years(id),
  CONSTRAINT accounting_entries_reversal_of_fkey FOREIGN KEY (reversal_of) REFERENCES accounting_entries(id),
  CONSTRAINT accounting_entries_reversed_by_fkey FOREIGN KEY (reversed_by) REFERENCES accounting_entries(id)
);

CREATE TABLE accounting_lines (
  id              INT AUTO_INCREMENT PRIMARY KEY,
  entry_id        INT NOT NULL,
  line_no         SMALLINT NOT NULL,
  account_code    VARCHAR(12) NOT NULL,
  third_party_id  INT,
  label           TEXT,
  debit           INT NOT NULL DEFAULT 0,
  credit          INT NOT NULL DEFAULT 0,
  due_date        DATE,
  currency        CHAR(3),
  currency_amount DECIMAL(15,2),
  KEY idx_acc_lines_entry (entry_id),
  KEY idx_acc_lines_account (account_code),
  KEY idx_acc_lines_third (third_party_id),
  CONSTRAINT accounting_lines_debit_check CHECK (debit >= 0),
  CONSTRAINT accounting_lines_credit_check CHECK (credit >= 0),
  CONSTRAINT accounting_lines_check CHECK (debit = 0 OR credit = 0),
  CONSTRAINT accounting_lines_check1 CHECK (debit + credit > 0),
  CONSTRAINT accounting_lines_entry_id_fkey FOREIGN KEY (entry_id) REFERENCES accounting_entries(id) ON DELETE CASCADE,
  CONSTRAINT accounting_lines_account_code_fkey FOREIGN KEY (account_code) REFERENCES accounting_accounts(code),
  CONSTRAINT accounting_lines_third_party_id_fkey FOREIGN KEY (third_party_id) REFERENCES accounting_third_parties(id)
);

-- Intangibility of posted entries (foreign-key cascades don't fire MySQL triggers: deleting a draft still removes its lines)
CREATE TRIGGER accounting_entries_no_delete BEFORE DELETE ON accounting_entries FOR EACH ROW
BEGIN
  IF OLD.status = 'posted' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'A posted entry cannot be deleted: reverse it instead';
  END IF;
END;

CREATE TRIGGER accounting_entries_no_update BEFORE UPDATE ON accounting_entries FOR EACH ROW
BEGIN
  IF OLD.status = 'posted' AND NOT (NEW.journal_code <=> OLD.journal_code AND NEW.fiscal_year_id <=> OLD.fiscal_year_id
      AND NEW.number <=> OLD.number AND NEW.entry_date <=> OLD.entry_date AND NEW.label <=> OLD.label
      AND NEW.reference <=> OLD.reference AND NEW.status <=> OLD.status AND NEW.total <=> OLD.total
      AND NEW.source_type <=> OLD.source_type AND NEW.source_id <=> OLD.source_id AND NEW.source_amount <=> OLD.source_amount
      AND NEW.reversal_of <=> OLD.reversal_of AND NEW.posted_seq <=> OLD.posted_seq AND NEW.hash <=> OLD.hash
      AND NEW.posted_by <=> OLD.posted_by AND NEW.posted_at <=> OLD.posted_at) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'A posted entry cannot be changed: reverse it instead';
  END IF;
END;

CREATE TRIGGER accounting_lines_no_insert BEFORE INSERT ON accounting_lines FOR EACH ROW
BEGIN
  IF (SELECT status FROM accounting_entries WHERE id = NEW.entry_id) = 'posted' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'The lines of a posted entry cannot be changed';
  END IF;
END;

CREATE TRIGGER accounting_lines_no_update BEFORE UPDATE ON accounting_lines FOR EACH ROW
BEGIN
  IF (SELECT status FROM accounting_entries WHERE id = OLD.entry_id) = 'posted'
     OR (SELECT status FROM accounting_entries WHERE id = NEW.entry_id) = 'posted' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'The lines of a posted entry cannot be changed';
  END IF;
END;

CREATE TRIGGER accounting_lines_no_delete BEFORE DELETE ON accounting_lines FOR EACH ROW
BEGIN
  IF (SELECT status FROM accounting_entries WHERE id = OLD.entry_id) = 'posted' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'The lines of a posted entry cannot be changed';
  END IF;
END;

CREATE TABLE accounting_audit_log (
  id        INT AUTO_INCREMENT PRIMARY KEY,
  at        DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  user_id   INT,
  user_name TEXT,
  action    VARCHAR(40) NOT NULL,
  entity    VARCHAR(40),
  entity_id INT,
  details   JSON,
  ip        VARCHAR(45),
  KEY idx_acc_audit_at (at)
);

CREATE TABLE accounting_fee_items (
  id            INT AUTO_INCREMENT PRIMARY KEY,
  code          VARCHAR(20) NOT NULL UNIQUE,
  label         TEXT NOT NULL,
  kind          VARCHAR(12) NOT NULL DEFAULT 'other',
  amount        INT NOT NULL,
  account_code  VARCHAR(12) NOT NULL,
  level         VARCHAR(20),
  academic_year VARCHAR(9),
  is_active     BOOLEAN NOT NULL DEFAULT true,
  created_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT accounting_fee_items_kind_check CHECK (kind IN ('registration','exam','uniform','transport','canteen','activity','insurance','other')),
  CONSTRAINT accounting_fee_items_amount_check CHECK (amount >= 0),
  CONSTRAINT accounting_fee_items_account_code_fkey FOREIGN KEY (account_code) REFERENCES accounting_accounts(code)
);

CREATE TABLE accounting_discounts (
  id              INT AUTO_INCREMENT PRIMARY KEY,
  registration_id INT NOT NULL,
  kind            VARCHAR(12) NOT NULL,
  amount          INT NOT NULL,
  reason          TEXT,
  created_by      TEXT,
  created_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_acc_discounts_reg (registration_id),
  CONSTRAINT accounting_discounts_kind_check CHECK (kind IN ('scholarship','sibling','staff','merit','other')),
  CONSTRAINT accounting_discounts_amount_check CHECK (amount > 0),
  CONSTRAINT accounting_discounts_registration_id_fkey FOREIGN KEY (registration_id) REFERENCES registrations(id) ON DELETE CASCADE
);

CREATE TABLE accounting_invoices (
  id              INT AUTO_INCREMENT PRIMARY KEY,
  number          VARCHAR(30) NOT NULL UNIQUE,
  student_id      INT NOT NULL,
  academic_year   VARCHAR(9),
  issue_date      DATE NOT NULL,
  due_date        DATE NOT NULL,
  label           TEXT,
  total           INT NOT NULL,
  discount        INT NOT NULL DEFAULT 0,
  net             INT NOT NULL,
  status          VARCHAR(10) NOT NULL DEFAULT 'issued',
  entry_id        INT,
  cancel_entry_id INT,
  created_by      TEXT,
  created_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_acc_invoices_student (student_id),
  CONSTRAINT accounting_invoices_status_check CHECK (status IN ('issued','cancelled')),
  CONSTRAINT accounting_invoices_student_id_fkey FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE RESTRICT,
  CONSTRAINT accounting_invoices_entry_id_fkey FOREIGN KEY (entry_id) REFERENCES accounting_entries(id),
  CONSTRAINT accounting_invoices_cancel_entry_id_fkey FOREIGN KEY (cancel_entry_id) REFERENCES accounting_entries(id)
);

CREATE TABLE accounting_invoice_lines (
  id           INT AUTO_INCREMENT PRIMARY KEY,
  invoice_id   INT NOT NULL,
  fee_item_id  INT,
  label        TEXT NOT NULL,
  account_code VARCHAR(12) NOT NULL,
  quantity     INT NOT NULL DEFAULT 1,
  unit_price   INT NOT NULL,
  discount     INT NOT NULL DEFAULT 0,
  amount       INT NOT NULL,
  CONSTRAINT accounting_invoice_lines_quantity_check CHECK (quantity > 0),
  CONSTRAINT accounting_invoice_lines_unit_price_check CHECK (unit_price >= 0),
  CONSTRAINT accounting_invoice_lines_discount_check CHECK (discount >= 0),
  CONSTRAINT accounting_invoice_lines_invoice_id_fkey FOREIGN KEY (invoice_id) REFERENCES accounting_invoices(id) ON DELETE CASCADE,
  CONSTRAINT accounting_invoice_lines_fee_item_id_fkey FOREIGN KEY (fee_item_id) REFERENCES accounting_fee_items(id) ON DELETE SET NULL
);

CREATE TABLE accounting_receipts (
  id               INT AUTO_INCREMENT PRIMARY KEY,
  number           VARCHAR(30) NOT NULL UNIQUE,
  student_id       INT NOT NULL,
  received_at      DATE NOT NULL,
  amount           INT NOT NULL,
  treasury_account VARCHAR(12) NOT NULL,
  method           VARCHAR(16) NOT NULL,
  reference        VARCHAR(60),
  label            TEXT,
  entry_id         INT,
  created_by       TEXT,
  created_at       DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT accounting_receipts_amount_check CHECK (amount > 0),
  CONSTRAINT accounting_receipts_student_id_fkey FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE RESTRICT,
  CONSTRAINT accounting_receipts_entry_id_fkey FOREIGN KEY (entry_id) REFERENCES accounting_entries(id)
);

CREATE TABLE accounting_dunning_letters (
  id         INT AUTO_INCREMENT PRIMARY KEY,
  student_id INT NOT NULL,
  level      SMALLINT NOT NULL,
  balance    INT NOT NULL,
  overdue    INT NOT NULL,
  sent_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  created_by TEXT,
  KEY idx_acc_dunning_student (student_id),
  CONSTRAINT accounting_dunning_letters_level_check CHECK (level BETWEEN 1 AND 3),
  CONSTRAINT accounting_dunning_letters_student_id_fkey FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE
);

CREATE TABLE accounting_treasury_accounts (
  id           INT AUTO_INCREMENT PRIMARY KEY,
  kind         VARCHAR(12) NOT NULL,
  name         VARCHAR(200) NOT NULL,
  account_code VARCHAR(12) NOT NULL UNIQUE,
  journal_code VARCHAR(4) NOT NULL,
  operator     VARCHAR(30),
  number       VARCHAR(40),
  currency     CHAR(3) NOT NULL DEFAULT 'XAF',
  is_active    BOOLEAN NOT NULL DEFAULT true,
  created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT accounting_treasury_accounts_kind_check CHECK (kind IN ('cash','bank','mobile_money')),
  CONSTRAINT accounting_treasury_accounts_account_code_fkey FOREIGN KEY (account_code) REFERENCES accounting_accounts(code),
  CONSTRAINT accounting_treasury_accounts_journal_code_fkey FOREIGN KEY (journal_code) REFERENCES accounting_journals(code)
);

CREATE TABLE accounting_cash_sessions (
  id                  INT AUTO_INCREMENT PRIMARY KEY,
  treasury_account_id INT NOT NULL,
  status              VARCHAR(8) NOT NULL DEFAULT 'open',
  opened_at           DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  opened_by           TEXT,
  opening_balance     INT NOT NULL,
  closed_at           DATETIME(3),
  closed_by           TEXT,
  expected            INT,
  counted             INT,
  difference          INT,
  denominations       JSON,
  notes               TEXT,
  entry_id            INT,
  open_flag           INT GENERATED ALWAYS AS (IF(status = 'open', treasury_account_id, NULL)) STORED INVISIBLE,
  UNIQUE KEY uq_acc_one_open_session (open_flag),
  CONSTRAINT accounting_cash_sessions_status_check CHECK (status IN ('open','closed')),
  CONSTRAINT accounting_cash_sessions_treasury_account_id_fkey FOREIGN KEY (treasury_account_id) REFERENCES accounting_treasury_accounts(id),
  CONSTRAINT accounting_cash_sessions_entry_id_fkey FOREIGN KEY (entry_id) REFERENCES accounting_entries(id)
);

CREATE TABLE accounting_bank_statements (
  id                  INT AUTO_INCREMENT PRIMARY KEY,
  treasury_account_id INT NOT NULL,
  statement_date      DATE NOT NULL,
  opening_balance     INT NOT NULL,
  closing_balance     INT NOT NULL,
  reference           VARCHAR(60),
  created_by          TEXT,
  created_at          DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT accounting_bank_statements_treasury_account_id_fkey FOREIGN KEY (treasury_account_id) REFERENCES accounting_treasury_accounts(id)
);

CREATE TABLE accounting_statement_lines (
  id           INT AUTO_INCREMENT PRIMARY KEY,
  statement_id INT NOT NULL,
  op_date      DATE NOT NULL,
  label        TEXT NOT NULL,
  amount       INT NOT NULL,
  reference    VARCHAR(60),
  line_id      INT UNIQUE,
  CONSTRAINT accounting_statement_lines_amount_check CHECK (amount <> 0),
  CONSTRAINT accounting_statement_lines_statement_id_fkey FOREIGN KEY (statement_id) REFERENCES accounting_bank_statements(id) ON DELETE CASCADE,
  CONSTRAINT accounting_statement_lines_line_id_fkey FOREIGN KEY (line_id) REFERENCES accounting_lines(id)
);

CREATE TABLE accounting_purchase_orders (
  id              INT AUTO_INCREMENT PRIMARY KEY,
  number          VARCHAR(30) NOT NULL UNIQUE,
  supplier_id     INT NOT NULL,
  order_date      DATE NOT NULL,
  expected_date   DATE,
  description     TEXT,
  total           INT NOT NULL DEFAULT 0,
  status          VARCHAR(10) NOT NULL DEFAULT 'draft',
  requested_by    TEXT,
  requested_by_id INT,
  approved_by     TEXT,
  approved_at     DATETIME(3),
  created_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT accounting_purchase_orders_status_check CHECK (status IN ('draft','approved','received','cancelled')),
  CONSTRAINT accounting_purchase_orders_supplier_id_fkey FOREIGN KEY (supplier_id) REFERENCES accounting_suppliers(id)
);

CREATE TABLE accounting_po_lines (
  id           INT AUTO_INCREMENT PRIMARY KEY,
  po_id        INT NOT NULL,
  description  TEXT NOT NULL,
  account_code VARCHAR(12),
  quantity     INT NOT NULL,
  unit_price   INT NOT NULL,
  amount       INT GENERATED ALWAYS AS (quantity * unit_price) STORED,
  CONSTRAINT accounting_po_lines_quantity_check CHECK (quantity > 0),
  CONSTRAINT accounting_po_lines_unit_price_check CHECK (unit_price >= 0),
  CONSTRAINT accounting_po_lines_po_id_fkey FOREIGN KEY (po_id) REFERENCES accounting_purchase_orders(id) ON DELETE CASCADE
);

CREATE TABLE accounting_supplier_invoices (
  id               INT AUTO_INCREMENT PRIMARY KEY,
  number           VARCHAR(30) NOT NULL UNIQUE,
  supplier_id      INT NOT NULL,
  po_id            INT,
  supplier_ref     VARCHAR(60),
  invoice_date     DATE NOT NULL,
  due_date         DATE NOT NULL,
  description      TEXT NOT NULL,
  account_code     VARCHAR(12) NOT NULL,
  amount_ht        INT NOT NULL,
  vat_rate         DECIMAL(6,3) NOT NULL DEFAULT 0,
  vat              INT NOT NULL DEFAULT 0,
  amount_ttc       INT NOT NULL,
  withholding_rate DECIMAL(6,3) NOT NULL DEFAULT 0,
  withholding      INT NOT NULL DEFAULT 0,
  currency         CHAR(3) NOT NULL DEFAULT 'XAF',
  currency_amount  DECIMAL(15,2),
  exchange_rate    DECIMAL(15,6),
  status           VARCHAR(10) NOT NULL DEFAULT 'requested',
  paid             INT NOT NULL DEFAULT 0,
  requested_by     TEXT,
  requested_by_id  INT,
  approved_by      TEXT,
  approved_by_id   INT,
  approved_at      DATETIME(3),
  reject_reason    TEXT,
  entry_id         INT,
  created_at       DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT accounting_supplier_invoices_amount_ht_check CHECK (amount_ht > 0),
  CONSTRAINT accounting_supplier_invoices_status_check CHECK (status IN ('requested','approved','rejected','paid')),
  CONSTRAINT accounting_supplier_invoices_supplier_id_fkey FOREIGN KEY (supplier_id) REFERENCES accounting_suppliers(id),
  CONSTRAINT accounting_supplier_invoices_po_id_fkey FOREIGN KEY (po_id) REFERENCES accounting_purchase_orders(id),
  CONSTRAINT accounting_supplier_invoices_account_code_fkey FOREIGN KEY (account_code) REFERENCES accounting_accounts(code),
  CONSTRAINT accounting_supplier_invoices_entry_id_fkey FOREIGN KEY (entry_id) REFERENCES accounting_entries(id)
);

CREATE TABLE accounting_supplier_payments (
  id               INT AUTO_INCREMENT PRIMARY KEY,
  invoice_id       INT NOT NULL,
  paid_at          DATE NOT NULL,
  amount           INT NOT NULL,
  treasury_account VARCHAR(12) NOT NULL,
  method           VARCHAR(16) NOT NULL,
  reference        VARCHAR(60),
  entry_id         INT,
  created_by       TEXT,
  created_at       DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT accounting_supplier_payments_amount_check CHECK (amount > 0),
  CONSTRAINT accounting_supplier_payments_invoice_id_fkey FOREIGN KEY (invoice_id) REFERENCES accounting_supplier_invoices(id),
  CONSTRAINT accounting_supplier_payments_entry_id_fkey FOREIGN KEY (entry_id) REFERENCES accounting_entries(id)
);

CREATE TABLE accounting_payroll_runs (
  id               INT AUTO_INCREMENT PRIMARY KEY,
  period           CHAR(7) NOT NULL UNIQUE,
  country          CHAR(2) NOT NULL,
  status           VARCHAR(10) NOT NULL DEFAULT 'draft',
  gross            INT NOT NULL DEFAULT 0,
  net              INT NOT NULL DEFAULT 0,
  employer_cost    INT NOT NULL DEFAULT 0,
  entry_id         INT,
  payment_entry_id INT,
  created_by       TEXT,
  validated_by     TEXT,
  validated_at     DATETIME(3),
  paid_at          DATE,
  created_at       DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT accounting_payroll_runs_status_check CHECK (status IN ('draft','validated','paid')),
  CONSTRAINT accounting_payroll_runs_entry_id_fkey FOREIGN KEY (entry_id) REFERENCES accounting_entries(id),
  CONSTRAINT accounting_payroll_runs_payment_entry_id_fkey FOREIGN KEY (payment_entry_id) REFERENCES accounting_entries(id)
);

CREATE TABLE accounting_payslips (
  id                  INT AUTO_INCREMENT PRIMARY KEY,
  run_id              INT NOT NULL,
  employee_id         INT NOT NULL,
  hours               DECIMAL(7,2) NOT NULL DEFAULT 0,
  gross               INT NOT NULL,
  taxable             INT NOT NULL,
  employee_deductions INT NOT NULL,
  employer_charges    INT NOT NULL,
  net                 INT NOT NULL,
  details             JSON NOT NULL,
  UNIQUE KEY accounting_payslips_run_id_employee_id_key (run_id, employee_id),
  CONSTRAINT accounting_payslips_run_id_fkey FOREIGN KEY (run_id) REFERENCES accounting_payroll_runs(id) ON DELETE CASCADE,
  CONSTRAINT accounting_payslips_employee_id_fkey FOREIGN KEY (employee_id) REFERENCES accounting_employees(id)
);

CREATE TABLE accounting_assets (
  id                   INT AUTO_INCREMENT PRIMARY KEY,
  code                 VARCHAR(20) NOT NULL UNIQUE,
  label                TEXT NOT NULL,
  account_code         VARCHAR(12) NOT NULL,
  depreciation_account VARCHAR(12) NOT NULL,
  expense_account      VARCHAR(12) NOT NULL,
  acquisition_date     DATE NOT NULL,
  in_service_date      DATE NOT NULL,
  cost                 INT NOT NULL,
  residual_value       INT NOT NULL DEFAULT 0,
  useful_life          SMALLINT NOT NULL,
  method               VARCHAR(10) NOT NULL DEFAULT 'linear',
  location             TEXT,
  supplier             TEXT,
  source_line_id       INT UNIQUE,
  acquisition_entry_id INT,
  prior_depreciation   INT NOT NULL DEFAULT 0,
  status               VARCHAR(10) NOT NULL DEFAULT 'active',
  disposed_at          DATE,
  disposal_price       INT,
  disposal_entry_id    INT,
  created_at           DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT accounting_assets_cost_check CHECK (cost > 0),
  CONSTRAINT accounting_assets_residual_value_check CHECK (residual_value >= 0),
  CONSTRAINT accounting_assets_useful_life_check CHECK (useful_life BETWEEN 1 AND 100),
  CONSTRAINT accounting_assets_prior_depreciation_check CHECK (prior_depreciation >= 0),
  CONSTRAINT accounting_assets_method_check CHECK (method IN ('linear','declining')),
  CONSTRAINT accounting_assets_status_check CHECK (status IN ('active','disposed')),
  CONSTRAINT accounting_assets_account_code_fkey FOREIGN KEY (account_code) REFERENCES accounting_accounts(code),
  CONSTRAINT accounting_assets_depreciation_account_fkey FOREIGN KEY (depreciation_account) REFERENCES accounting_accounts(code),
  CONSTRAINT accounting_assets_expense_account_fkey FOREIGN KEY (expense_account) REFERENCES accounting_accounts(code),
  CONSTRAINT accounting_assets_source_line_id_fkey FOREIGN KEY (source_line_id) REFERENCES accounting_lines(id),
  CONSTRAINT accounting_assets_acquisition_entry_id_fkey FOREIGN KEY (acquisition_entry_id) REFERENCES accounting_entries(id),
  CONSTRAINT accounting_assets_disposal_entry_id_fkey FOREIGN KEY (disposal_entry_id) REFERENCES accounting_entries(id)
);

CREATE TABLE accounting_depreciations (
  id             INT AUTO_INCREMENT PRIMARY KEY,
  asset_id       INT NOT NULL,
  fiscal_year_id INT NOT NULL,
  amount         INT NOT NULL,
  entry_id       INT,
  UNIQUE KEY accounting_depreciations_asset_id_fiscal_year_id_key (asset_id, fiscal_year_id),
  CONSTRAINT accounting_depreciations_amount_check CHECK (amount >= 0),
  CONSTRAINT accounting_depreciations_asset_id_fkey FOREIGN KEY (asset_id) REFERENCES accounting_assets(id),
  CONSTRAINT accounting_depreciations_fiscal_year_id_fkey FOREIGN KEY (fiscal_year_id) REFERENCES accounting_fiscal_years(id),
  CONSTRAINT accounting_depreciations_entry_id_fkey FOREIGN KEY (entry_id) REFERENCES accounting_entries(id)
);

CREATE TABLE accounting_budgets (
  id          INT AUTO_INCREMENT PRIMARY KEY,
  name        VARCHAR(200) NOT NULL,
  start_date  DATE NOT NULL,
  end_date    DATE NOT NULL,
  status      VARCHAR(10) NOT NULL DEFAULT 'draft',
  approved_by TEXT,
  approved_at DATETIME(3),
  created_by  TEXT,
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT accounting_budgets_check CHECK (end_date > start_date),
  CONSTRAINT accounting_budgets_status_check CHECK (status IN ('draft','approved'))
);

CREATE TABLE accounting_budget_lines (
  id             INT AUTO_INCREMENT PRIMARY KEY,
  budget_id      INT NOT NULL,
  account_prefix VARCHAR(12) NOT NULL,
  label          TEXT,
  amount         INT NOT NULL,
  alert_pct      SMALLINT NOT NULL DEFAULT 90,
  UNIQUE KEY accounting_budget_lines_budget_id_account_prefix_key (budget_id, account_prefix),
  CONSTRAINT accounting_budget_lines_amount_check CHECK (amount >= 0),
  CONSTRAINT accounting_budget_lines_alert_pct_check CHECK (alert_pct BETWEEN 1 AND 200),
  CONSTRAINT accounting_budget_lines_budget_id_fkey FOREIGN KEY (budget_id) REFERENCES accounting_budgets(id) ON DELETE CASCADE
);

CREATE TABLE accounting_tax_declarations (
  id               INT AUTO_INCREMENT PRIMARY KEY,
  kind             VARCHAR(12) NOT NULL,
  period           VARCHAR(7) NOT NULL,
  due_date         DATE,
  base             INT NOT NULL DEFAULT 0,
  amount           INT NOT NULL DEFAULT 0,
  status           VARCHAR(10) NOT NULL DEFAULT 'declared',
  details          JSON,
  entry_id         INT,
  payment_entry_id INT,
  reference        VARCHAR(60),
  created_by       TEXT,
  created_at       DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY accounting_tax_declarations_kind_period_key (kind, period),
  CONSTRAINT accounting_tax_declarations_kind_check CHECK (kind IN ('vat','withholding','payroll','social','patente','other')),
  CONSTRAINT accounting_tax_declarations_status_check CHECK (status IN ('declared','paid')),
  CONSTRAINT accounting_tax_declarations_entry_id_fkey FOREIGN KEY (entry_id) REFERENCES accounting_entries(id),
  CONSTRAINT accounting_tax_declarations_payment_entry_id_fkey FOREIGN KEY (payment_entry_id) REFERENCES accounting_entries(id)
);
