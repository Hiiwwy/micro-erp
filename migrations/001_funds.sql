CREATE TABLE currencies (
  code TEXT PRIMARY KEY, name TEXT NOT NULL, minor_digits INTEGER NOT NULL CHECK (minor_digits BETWEEN 0 AND 6)
) STRICT;
INSERT INTO currencies VALUES ('CNY','人民币',2),('USD','美元',2),('EUR','欧元',2),('JPY','日元',0),('HKD','港元',2);

CREATE TABLE users (
  id INTEGER PRIMARY KEY CHECK (id = 1), password_hash TEXT NOT NULL
) STRICT;
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), expires_at INTEGER NOT NULL
) STRICT;
CREATE INDEX sessions_expires_at ON sessions(expires_at);
CREATE TABLE login_attempts (
  id INTEGER PRIMARY KEY, tried_at INTEGER NOT NULL
) STRICT;

CREATE TABLE accounts (
  id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, type TEXT NOT NULL,
  currency TEXT NOT NULL REFERENCES currencies(code), opening_date TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active','archived')), note TEXT NOT NULL
) STRICT;
CREATE TABLE categories (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, direction TEXT NOT NULL CHECK (direction IN ('in','out')),
  status TEXT NOT NULL CHECK (status IN ('active','archived')), UNIQUE(name, direction)
) STRICT;
INSERT INTO categories VALUES
 ('business-income','其他经营收入','in','active'),('other-in','其他入金','in','active'),
 ('daily','日常运营','out','active'),('processing','加工费用','out','active'),
 ('logistics','物流费用','out','active'),('other-out','其他出金','out','active');

CREATE TABLE transactions (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, number TEXT NOT NULL UNIQUE,
  business_date TEXT NOT NULL, created_at TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN
    ('opening','income','expense','other_in','other_out','transfer','owner_in','owner_out','adjustment','reversal')),
  original_currency TEXT NOT NULL REFERENCES currencies(code), original_minor INTEGER NOT NULL CHECK (original_minor > 0 OR kind = 'opening'),
  category_id TEXT REFERENCES categories(id), original_id TEXT UNIQUE REFERENCES transactions(id), note TEXT NOT NULL,
  CHECK ((kind = 'reversal') = (original_id IS NOT NULL))
) STRICT;
CREATE INDEX transactions_date ON transactions(business_date, seq);
CREATE TABLE transaction_entries (
  transaction_id TEXT NOT NULL REFERENCES transactions(id), line_no INTEGER NOT NULL CHECK (line_no > 0),
  account_id TEXT NOT NULL REFERENCES accounts(id), currency TEXT NOT NULL REFERENCES currencies(code),
  amount_minor INTEGER NOT NULL, base_amount_minor INTEGER NOT NULL, rate TEXT NOT NULL,
  economic_kind TEXT NOT NULL CHECK (economic_kind IN ('opening','income','expense','other','principal','fee','owner','adjustment')),
  PRIMARY KEY (transaction_id, line_no), CHECK (amount_minor <> 0 OR economic_kind = 'opening')
) STRICT;
CREATE INDEX entries_account ON transaction_entries(account_id, transaction_id);
CREATE UNIQUE INDEX account_opening ON transaction_entries(account_id) WHERE economic_kind = 'opening';
CREATE TABLE reconciliations (
  id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id), business_date TEXT NOT NULL,
  book_minor INTEGER NOT NULL, actual_minor INTEGER NOT NULL, note TEXT NOT NULL,
  adjustment_id TEXT UNIQUE REFERENCES transactions(id), created_at TEXT NOT NULL
) STRICT;
CREATE INDEX reconciliations_account ON reconciliations(account_id, business_date);
CREATE TABLE command_requests (
  key TEXT PRIMARY KEY, digest TEXT NOT NULL, result TEXT NOT NULL, created_at TEXT NOT NULL
) STRICT;
CREATE TABLE audit_logs (
  id INTEGER PRIMARY KEY, action TEXT NOT NULL, subject_id TEXT NOT NULL, created_at TEXT NOT NULL, detail TEXT NOT NULL
) STRICT;
CREATE TABLE number_sequences (
  day TEXT PRIMARY KEY, next_value INTEGER NOT NULL CHECK (next_value > 0)
) STRICT;
