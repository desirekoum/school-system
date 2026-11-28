-- OHADA accounting module (SYSCOHADA révisé). Applied only when ACCOUNTING_ENABLED=true (or EDITION=ohada).
-- Amounts are whole FCFA (XAF has no sub-unit) in INT columns, like the rest of the app.
-- Golden rules enforced here:
--   * double entry: every line is a debit OR a credit; the engine refuses an unbalanced entry
--   * intangibility (Acte uniforme, art. 19): a posted entry and its lines can never be changed or deleted
--     (triggers below); a mistake is corrected with a reversal entry (contre-passation)
--   * continuous numbering per journal and fiscal year, and a SHA-256 hash chain over posted entries

CREATE TABLE IF NOT EXISTS accounting_settings (
  name  VARCHAR(60) PRIMARY KEY,
  value TEXT
);

-- Plan comptable: classes 1-9, pre-seeded by the app, customizable (sub-accounts)
CREATE TABLE IF NOT EXISTS accounting_accounts (
  id               SERIAL PRIMARY KEY,
  code             VARCHAR(12) NOT NULL UNIQUE CHECK (code ~ '^[1-9][0-9]{1,11}$'),
  label            TEXT NOT NULL,
  label_en         TEXT,
  class            SMALLINT NOT NULL CHECK (class BETWEEN 1 AND 9),
  third_party_kind VARCHAR(10) CHECK (third_party_kind IN ('student', 'supplier', 'employee', 'other')),
  is_custom        BOOLEAN NOT NULL DEFAULT false,
  is_active        BOOLEAN NOT NULL DEFAULT true,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS accounting_journals (
  code      VARCHAR(4) PRIMARY KEY,
  label     TEXT NOT NULL,
  label_en  TEXT,
  kind      VARCHAR(12) NOT NULL CHECK (kind IN ('sales', 'purchases', 'cash', 'bank', 'mobile_money', 'payroll', 'misc', 'opening')),
  is_active BOOLEAN NOT NULL DEFAULT true
);

-- Exercice comptable: 12 months, normally the calendar year (Acte uniforme, art. 7)
CREATE TABLE IF NOT EXISTS accounting_fiscal_years (
  id         SERIAL PRIMARY KEY,
  code       VARCHAR(10) NOT NULL UNIQUE,
  start_date DATE NOT NULL,
  end_date   DATE NOT NULL,
  status     VARCHAR(8) NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  result     INT,
  closed_at  TIMESTAMPTZ,
  closed_by  TEXT,
  CHECK (end_date > start_date)
);

-- A locked month refuses any new entry dated in it
CREATE TABLE IF NOT EXISTS accounting_period_locks (
  period     CHAR(7) PRIMARY KEY CHECK (period ~ '^[0-9]{4}-[0-9]{2}$'),
  locked_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  locked_by  TEXT
);

CREATE TABLE IF NOT EXISTS accounting_counters (
  name  VARCHAR(40) PRIMARY KEY,
  value INT NOT NULL DEFAULT 0
);

-- One row: the posting lock (SELECT … FOR UPDATE serializes posting), the chain head and the last sync
CREATE TABLE IF NOT EXISTS accounting_state (
  id           SMALLINT PRIMARY KEY CHECK (id = 1),
  posted_seq   INT NOT NULL DEFAULT 0,
  last_hash    CHAR(64),
  last_sync_at TIMESTAMPTZ
);
INSERT INTO accounting_state (id) VALUES (1) ON CONFLICT DO NOTHING;

-- ---------- Suppliers and staff (their sub-ledger accounts are third parties) ----------

CREATE TABLE IF NOT EXISTS accounting_suppliers (
  id               SERIAL PRIMARY KEY,
  code             VARCHAR(20) NOT NULL UNIQUE,
  name             TEXT NOT NULL,
  niu              VARCHAR(30),           -- tax id (Numéro d'Identifiant Unique)
  rccm             VARCHAR(40),
  phone            VARCHAR(30),
  email            VARCHAR(150),
  address          TEXT,
  account_code     VARCHAR(12) NOT NULL DEFAULT '4011',
  expense_account  VARCHAR(12),
  withholding_rate NUMERIC(6,3) NOT NULL DEFAULT 0 CHECK (withholding_rate BETWEEN 0 AND 100),
  is_active        BOOLEAN NOT NULL DEFAULT true,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS accounting_employees (
  id                  SERIAL PRIMARY KEY,
  matricule           VARCHAR(20) NOT NULL UNIQUE,
  first_name          VARCHAR(100) NOT NULL,
  last_name           VARCHAR(100) NOT NULL,
  teacher_id          INT UNIQUE REFERENCES teachers(id) ON DELETE SET NULL,
  position            VARCHAR(100),
  contract            VARCHAR(12) NOT NULL DEFAULT 'permanent' CHECK (contract IN ('permanent', 'fixed_term', 'vacataire')),
  base_salary         INT NOT NULL DEFAULT 0 CHECK (base_salary >= 0),
  hourly_rate         INT NOT NULL DEFAULT 0 CHECK (hourly_rate >= 0),
  housing_allowance   INT NOT NULL DEFAULT 0 CHECK (housing_allowance >= 0),
  transport_allowance INT NOT NULL DEFAULT 0 CHECK (transport_allowance >= 0),
  other_allowance     INT NOT NULL DEFAULT 0 CHECK (other_allowance >= 0),
  children            SMALLINT NOT NULL DEFAULT 0 CHECK (children >= 0),
  is_married          BOOLEAN NOT NULL DEFAULT false,
  social_number       VARCHAR(30),        -- CNPS / CNSS number
  niu                 VARCHAR(30),
  payment_method      VARCHAR(16) NOT NULL DEFAULT 'bank_transfer' CHECK (payment_method IN ('cash', 'mobile_money', 'bank_transfer', 'cheque')),
  bank_account        VARCHAR(60),
  hire_date           DATE,
  is_active           BOOLEAN NOT NULL DEFAULT true,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Comptes de tiers: one sub-ledger account per student (411), supplier (401) or employee (422)
CREATE TABLE IF NOT EXISTS accounting_third_parties (
  id           SERIAL PRIMARY KEY,
  kind         VARCHAR(10) NOT NULL CHECK (kind IN ('student', 'supplier', 'employee', 'other')),
  code         VARCHAR(30) NOT NULL UNIQUE,
  name         TEXT NOT NULL,
  account_code VARCHAR(12) NOT NULL,
  student_id   INT UNIQUE REFERENCES students(id) ON DELETE RESTRICT,
  supplier_id  INT UNIQUE REFERENCES accounting_suppliers(id) ON DELETE RESTRICT,
  employee_id  INT UNIQUE REFERENCES accounting_employees(id) ON DELETE RESTRICT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------- Journal entries ----------

CREATE TABLE IF NOT EXISTS accounting_entries (
  id             SERIAL PRIMARY KEY,
  journal_code   VARCHAR(4) NOT NULL REFERENCES accounting_journals(code),
  fiscal_year_id INT NOT NULL REFERENCES accounting_fiscal_years(id),
  number         VARCHAR(30) UNIQUE,                 -- given when posted: VT-2026-000123
  entry_date     DATE NOT NULL,
  label          TEXT NOT NULL,
  reference      VARCHAR(60),                        -- supporting document (pièce justificative)
  status         VARCHAR(8) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'posted')),
  total          INT NOT NULL DEFAULT 0,
  source_type    VARCHAR(24),                        -- business event that produced it (payment, sale…)
  source_id      INT,
  source_amount  INT NOT NULL DEFAULT 0,             -- signed amount of the event this entry accounts for
  reversal_of    INT REFERENCES accounting_entries(id),
  reversed_by    INT REFERENCES accounting_entries(id),
  posted_seq     INT UNIQUE,
  hash           CHAR(64),
  created_by     TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  posted_by      TEXT,
  posted_at      TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_acc_entries_source ON accounting_entries(source_type, source_id);
CREATE INDEX IF NOT EXISTS idx_acc_entries_date ON accounting_entries(entry_date);
CREATE INDEX IF NOT EXISTS idx_acc_entries_journal ON accounting_entries(journal_code, entry_date);

CREATE TABLE IF NOT EXISTS accounting_lines (
  id              SERIAL PRIMARY KEY,
  entry_id        INT NOT NULL REFERENCES accounting_entries(id) ON DELETE CASCADE,
  line_no         SMALLINT NOT NULL,
  account_code    VARCHAR(12) NOT NULL REFERENCES accounting_accounts(code),
  third_party_id  INT REFERENCES accounting_third_parties(id),
  label           TEXT,
  debit           INT NOT NULL DEFAULT 0 CHECK (debit >= 0),
  credit          INT NOT NULL DEFAULT 0 CHECK (credit >= 0),
  due_date        DATE,
  currency        CHAR(3),
  currency_amount NUMERIC(15,2),
  CHECK (debit = 0 OR credit = 0),
  CHECK (debit + credit > 0)
);
CREATE INDEX IF NOT EXISTS idx_acc_lines_entry ON accounting_lines(entry_id);
CREATE INDEX IF NOT EXISTS idx_acc_lines_account ON accounting_lines(account_code);
CREATE INDEX IF NOT EXISTS idx_acc_lines_third ON accounting_lines(third_party_id);

-- Intangibility: a posted entry can only receive its "reversed_by" link
CREATE OR REPLACE FUNCTION accounting_entries_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'posted' THEN
      RAISE EXCEPTION 'Posted entry % cannot be deleted: reverse it instead', OLD.number USING ERRCODE = 'P0001';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.status = 'posted' AND (to_jsonb(NEW) - 'reversed_by') IS DISTINCT FROM (to_jsonb(OLD) - 'reversed_by') THEN
    RAISE EXCEPTION 'Posted entry % cannot be changed: reverse it instead', OLD.number USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS accounting_entries_guard ON accounting_entries;
CREATE TRIGGER accounting_entries_guard BEFORE UPDATE OR DELETE ON accounting_entries
  FOR EACH ROW EXECUTE FUNCTION accounting_entries_guard();

CREATE OR REPLACE FUNCTION accounting_lines_guard() RETURNS trigger AS $$
DECLARE st TEXT;
BEGIN
  SELECT status INTO st FROM accounting_entries WHERE id = CASE WHEN TG_OP = 'DELETE' THEN OLD.entry_id ELSE NEW.entry_id END;
  IF st = 'posted' THEN
    RAISE EXCEPTION 'The lines of a posted entry cannot be changed' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    SELECT status INTO st FROM accounting_entries WHERE id = OLD.entry_id;
    IF st = 'posted' THEN RAISE EXCEPTION 'The lines of a posted entry cannot be changed' USING ERRCODE = 'P0001'; END IF;
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS accounting_lines_guard ON accounting_lines;
CREATE TRIGGER accounting_lines_guard BEFORE INSERT OR UPDATE OR DELETE ON accounting_lines
  FOR EACH ROW EXECUTE FUNCTION accounting_lines_guard();

-- Audit trail: who did what, when, from where
CREATE TABLE IF NOT EXISTS accounting_audit_log (
  id        SERIAL PRIMARY KEY,
  at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  user_id   INT,
  user_name TEXT,
  action    VARCHAR(40) NOT NULL,
  entity    VARCHAR(40),
  entity_id INT,
  details   JSONB,
  ip        VARCHAR(45)
);
CREATE INDEX IF NOT EXISTS idx_acc_audit_at ON accounting_audit_log(at);

-- ---------- Student billing and receivables ----------

CREATE TABLE IF NOT EXISTS accounting_fee_items (
  id            SERIAL PRIMARY KEY,
  code          VARCHAR(20) NOT NULL UNIQUE,
  label         TEXT NOT NULL,
  kind          VARCHAR(12) NOT NULL DEFAULT 'other'
                CHECK (kind IN ('registration', 'exam', 'uniform', 'transport', 'canteen', 'activity', 'insurance', 'other')),
  amount        INT NOT NULL CHECK (amount >= 0),
  account_code  VARCHAR(12) NOT NULL REFERENCES accounting_accounts(code),
  level         VARCHAR(20),          -- only for classes of this level (6e, Tle…), NULL = all
  academic_year VARCHAR(9),
  is_active     BOOLEAN NOT NULL DEFAULT true,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Discounts and scholarships on tuition: they lower the registration fee; the entry shows the gross fee and the discount
CREATE TABLE IF NOT EXISTS accounting_discounts (
  id              SERIAL PRIMARY KEY,
  registration_id INT NOT NULL REFERENCES registrations(id) ON DELETE CASCADE,
  kind            VARCHAR(12) NOT NULL CHECK (kind IN ('scholarship', 'sibling', 'staff', 'merit', 'other')),
  amount          INT NOT NULL CHECK (amount > 0),
  reason          TEXT,
  created_by      TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_acc_discounts_reg ON accounting_discounts(registration_id);

-- Bills for fees other than tuition (exam, canteen, transport…)
CREATE TABLE IF NOT EXISTS accounting_invoices (
  id              SERIAL PRIMARY KEY,
  number          VARCHAR(30) NOT NULL UNIQUE,
  student_id      INT NOT NULL REFERENCES students(id) ON DELETE RESTRICT,
  academic_year   VARCHAR(9),
  issue_date      DATE NOT NULL,
  due_date        DATE NOT NULL,
  label           TEXT,
  total           INT NOT NULL,
  discount        INT NOT NULL DEFAULT 0,
  net             INT NOT NULL,
  status          VARCHAR(10) NOT NULL DEFAULT 'issued' CHECK (status IN ('issued', 'cancelled')),
  entry_id        INT REFERENCES accounting_entries(id),
  cancel_entry_id INT REFERENCES accounting_entries(id),
  created_by      TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_acc_invoices_student ON accounting_invoices(student_id);

CREATE TABLE IF NOT EXISTS accounting_invoice_lines (
  id           SERIAL PRIMARY KEY,
  invoice_id   INT NOT NULL REFERENCES accounting_invoices(id) ON DELETE CASCADE,
  fee_item_id  INT REFERENCES accounting_fee_items(id) ON DELETE SET NULL,
  label        TEXT NOT NULL,
  account_code VARCHAR(12) NOT NULL,
  quantity     INT NOT NULL DEFAULT 1 CHECK (quantity > 0),
  unit_price   INT NOT NULL CHECK (unit_price >= 0),
  discount     INT NOT NULL DEFAULT 0 CHECK (discount >= 0),
  amount       INT NOT NULL
);

-- Money received on a student account for those bills (tuition payments stay in the Finances module)
CREATE TABLE IF NOT EXISTS accounting_receipts (
  id               SERIAL PRIMARY KEY,
  number           VARCHAR(30) NOT NULL UNIQUE,
  student_id       INT NOT NULL REFERENCES students(id) ON DELETE RESTRICT,
  received_at      DATE NOT NULL,
  amount           INT NOT NULL CHECK (amount > 0),
  treasury_account VARCHAR(12) NOT NULL,
  method           VARCHAR(16) NOT NULL,
  reference        VARCHAR(60),
  label            TEXT,
  entry_id         INT REFERENCES accounting_entries(id),
  created_by       TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS accounting_dunning_letters (
  id         SERIAL PRIMARY KEY,
  student_id INT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  level      SMALLINT NOT NULL CHECK (level BETWEEN 1 AND 3),
  balance    INT NOT NULL,
  overdue    INT NOT NULL,
  sent_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by TEXT
);
CREATE INDEX IF NOT EXISTS idx_acc_dunning_student ON accounting_dunning_letters(student_id);

-- ---------- Treasury: cash registers, banks, Mobile Money ----------

CREATE TABLE IF NOT EXISTS accounting_treasury_accounts (
  id           SERIAL PRIMARY KEY,
  kind         VARCHAR(12) NOT NULL CHECK (kind IN ('cash', 'bank', 'mobile_money')),
  name         TEXT NOT NULL,
  account_code VARCHAR(12) NOT NULL UNIQUE REFERENCES accounting_accounts(code),
  journal_code VARCHAR(4) NOT NULL REFERENCES accounting_journals(code),
  operator     VARCHAR(30),     -- bank name, or MTN / Orange / Airtel / Moov
  number       VARCHAR(40),     -- account number, merchant phone number
  currency     CHAR(3) NOT NULL DEFAULT 'XAF',
  is_active    BOOLEAN NOT NULL DEFAULT true,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Brouillard de caisse: a cash register session, from opening to the counted closing
CREATE TABLE IF NOT EXISTS accounting_cash_sessions (
  id                  SERIAL PRIMARY KEY,
  treasury_account_id INT NOT NULL REFERENCES accounting_treasury_accounts(id),
  status              VARCHAR(8) NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  opened_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  opened_by           TEXT,
  opening_balance     INT NOT NULL,
  closed_at           TIMESTAMPTZ,
  closed_by           TEXT,
  expected            INT,
  counted             INT,
  difference          INT,
  denominations       JSONB,
  notes               TEXT,
  entry_id            INT REFERENCES accounting_entries(id)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_acc_one_open_session ON accounting_cash_sessions(treasury_account_id) WHERE status = 'open';

CREATE TABLE IF NOT EXISTS accounting_bank_statements (
  id                  SERIAL PRIMARY KEY,
  treasury_account_id INT NOT NULL REFERENCES accounting_treasury_accounts(id),
  statement_date      DATE NOT NULL,
  opening_balance     INT NOT NULL,
  closing_balance     INT NOT NULL,
  reference           VARCHAR(60),
  created_by          TEXT,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS accounting_statement_lines (
  id           SERIAL PRIMARY KEY,
  statement_id INT NOT NULL REFERENCES accounting_bank_statements(id) ON DELETE CASCADE,
  op_date      DATE NOT NULL,
  label        TEXT NOT NULL,
  amount       INT NOT NULL CHECK (amount <> 0),      -- + money in, - money out (bank's point of view reversed)
  reference    VARCHAR(60),
  line_id      INT UNIQUE REFERENCES accounting_lines(id)   -- matched ledger line
);

-- ---------- Purchases: orders, supplier invoices (requested → approved → paid) ----------

CREATE TABLE IF NOT EXISTS accounting_purchase_orders (
  id            SERIAL PRIMARY KEY,
  number        VARCHAR(30) NOT NULL UNIQUE,
  supplier_id   INT NOT NULL REFERENCES accounting_suppliers(id),
  order_date    DATE NOT NULL,
  expected_date DATE,
  description   TEXT,
  total         INT NOT NULL DEFAULT 0,
  status        VARCHAR(10) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'received', 'cancelled')),
  requested_by  TEXT,
  requested_by_id INT,
  approved_by   TEXT,
  approved_at   TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS accounting_po_lines (
  id           SERIAL PRIMARY KEY,
  po_id        INT NOT NULL REFERENCES accounting_purchase_orders(id) ON DELETE CASCADE,
  description  TEXT NOT NULL,
  account_code VARCHAR(12),
  quantity     INT NOT NULL CHECK (quantity > 0),
  unit_price   INT NOT NULL CHECK (unit_price >= 0),
  amount       INT GENERATED ALWAYS AS (quantity * unit_price) STORED
);

CREATE TABLE IF NOT EXISTS accounting_supplier_invoices (
  id               SERIAL PRIMARY KEY,
  number           VARCHAR(30) NOT NULL UNIQUE,
  supplier_id      INT NOT NULL REFERENCES accounting_suppliers(id),
  po_id            INT REFERENCES accounting_purchase_orders(id),
  supplier_ref     VARCHAR(60),
  invoice_date     DATE NOT NULL,
  due_date         DATE NOT NULL,
  description      TEXT NOT NULL,
  account_code     VARCHAR(12) NOT NULL REFERENCES accounting_accounts(code),
  amount_ht        INT NOT NULL CHECK (amount_ht > 0),
  vat_rate         NUMERIC(6,3) NOT NULL DEFAULT 0,
  vat              INT NOT NULL DEFAULT 0,
  amount_ttc       INT NOT NULL,
  withholding_rate NUMERIC(6,3) NOT NULL DEFAULT 0,
  withholding      INT NOT NULL DEFAULT 0,
  currency         CHAR(3) NOT NULL DEFAULT 'XAF',
  currency_amount  NUMERIC(15,2),
  exchange_rate    NUMERIC(15,6),
  status           VARCHAR(10) NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'approved', 'rejected', 'paid')),
  paid             INT NOT NULL DEFAULT 0,
  requested_by     TEXT,
  requested_by_id  INT,
  approved_by      TEXT,
  approved_by_id   INT,
  approved_at      TIMESTAMPTZ,
  reject_reason    TEXT,
  entry_id         INT REFERENCES accounting_entries(id),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS accounting_supplier_payments (
  id               SERIAL PRIMARY KEY,
  invoice_id       INT NOT NULL REFERENCES accounting_supplier_invoices(id),
  paid_at          DATE NOT NULL,
  amount           INT NOT NULL CHECK (amount > 0),
  treasury_account VARCHAR(12) NOT NULL,
  method           VARCHAR(16) NOT NULL,
  reference        VARCHAR(60),
  entry_id         INT REFERENCES accounting_entries(id),
  created_by       TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------- Payroll ----------

CREATE TABLE IF NOT EXISTS accounting_payroll_runs (
  id               SERIAL PRIMARY KEY,
  period           CHAR(7) NOT NULL UNIQUE,     -- YYYY-MM
  country          CHAR(2) NOT NULL,
  status           VARCHAR(10) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'validated', 'paid')),
  gross            INT NOT NULL DEFAULT 0,
  net              INT NOT NULL DEFAULT 0,
  employer_cost    INT NOT NULL DEFAULT 0,
  entry_id         INT REFERENCES accounting_entries(id),
  payment_entry_id INT REFERENCES accounting_entries(id),
  created_by       TEXT,
  validated_by     TEXT,
  validated_at     TIMESTAMPTZ,
  paid_at          DATE,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS accounting_payslips (
  id                  SERIAL PRIMARY KEY,
  run_id              INT NOT NULL REFERENCES accounting_payroll_runs(id) ON DELETE CASCADE,
  employee_id         INT NOT NULL REFERENCES accounting_employees(id),
  hours               NUMERIC(7,2) NOT NULL DEFAULT 0,
  gross               INT NOT NULL,
  taxable             INT NOT NULL,
  employee_deductions INT NOT NULL,
  employer_charges    INT NOT NULL,
  net                 INT NOT NULL,
  details             JSONB NOT NULL,
  UNIQUE (run_id, employee_id)
);

-- ---------- Fixed assets ----------

CREATE TABLE IF NOT EXISTS accounting_assets (
  id                   SERIAL PRIMARY KEY,
  code                 VARCHAR(20) NOT NULL UNIQUE,
  label                TEXT NOT NULL,
  account_code         VARCHAR(12) NOT NULL REFERENCES accounting_accounts(code),
  depreciation_account VARCHAR(12) NOT NULL REFERENCES accounting_accounts(code),
  expense_account      VARCHAR(12) NOT NULL REFERENCES accounting_accounts(code),
  acquisition_date     DATE NOT NULL,
  in_service_date      DATE NOT NULL,
  cost                 INT NOT NULL CHECK (cost > 0),
  residual_value       INT NOT NULL DEFAULT 0 CHECK (residual_value >= 0),
  useful_life          SMALLINT NOT NULL CHECK (useful_life BETWEEN 1 AND 100),
  method               VARCHAR(10) NOT NULL DEFAULT 'linear' CHECK (method IN ('linear', 'declining')),
  location             TEXT,
  supplier             TEXT,
  source_line_id       INT UNIQUE REFERENCES accounting_lines(id),
  acquisition_entry_id INT REFERENCES accounting_entries(id),
  prior_depreciation   INT NOT NULL DEFAULT 0 CHECK (prior_depreciation >= 0),
  status               VARCHAR(10) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disposed')),
  disposed_at          DATE,
  disposal_price       INT,
  disposal_entry_id    INT REFERENCES accounting_entries(id),
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS accounting_depreciations (
  id             SERIAL PRIMARY KEY,
  asset_id       INT NOT NULL REFERENCES accounting_assets(id),
  fiscal_year_id INT NOT NULL REFERENCES accounting_fiscal_years(id),
  amount         INT NOT NULL CHECK (amount >= 0),
  entry_id       INT REFERENCES accounting_entries(id),
  UNIQUE (asset_id, fiscal_year_id)
);

-- ---------- Budget ----------

CREATE TABLE IF NOT EXISTS accounting_budgets (
  id          SERIAL PRIMARY KEY,
  name        TEXT NOT NULL,
  start_date  DATE NOT NULL,
  end_date    DATE NOT NULL,
  status      VARCHAR(10) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved')),
  approved_by TEXT,
  approved_at TIMESTAMPTZ,
  created_by  TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (end_date > start_date)
);

CREATE TABLE IF NOT EXISTS accounting_budget_lines (
  id             SERIAL PRIMARY KEY,
  budget_id      INT NOT NULL REFERENCES accounting_budgets(id) ON DELETE CASCADE,
  account_prefix VARCHAR(12) NOT NULL,     -- '6052' or a whole group such as '66'
  label          TEXT,
  amount         INT NOT NULL CHECK (amount >= 0),
  alert_pct      SMALLINT NOT NULL DEFAULT 90 CHECK (alert_pct BETWEEN 1 AND 200),
  UNIQUE (budget_id, account_prefix)
);

-- ---------- Taxes ----------

CREATE TABLE IF NOT EXISTS accounting_tax_declarations (
  id               SERIAL PRIMARY KEY,
  kind             VARCHAR(12) NOT NULL CHECK (kind IN ('vat', 'withholding', 'payroll', 'social', 'patente', 'other')),
  period           VARCHAR(7) NOT NULL,      -- YYYY-MM (or YYYY for the patente)
  due_date         DATE,
  base             INT NOT NULL DEFAULT 0,
  amount           INT NOT NULL DEFAULT 0,
  status           VARCHAR(10) NOT NULL DEFAULT 'declared' CHECK (status IN ('declared', 'paid')),
  details          JSONB,
  entry_id         INT REFERENCES accounting_entries(id),
  payment_entry_id INT REFERENCES accounting_entries(id),
  reference        VARCHAR(60),
  created_by       TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (kind, period)
);
