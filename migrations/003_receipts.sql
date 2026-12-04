CREATE TABLE studio_assets (
  id TEXT PRIMARY KEY, mime TEXT NOT NULL CHECK (mime IN ('image/png','image/jpeg','application/pdf')), content BLOB NOT NULL
) STRICT;
CREATE TABLE studio_profile (
  id INTEGER PRIMARY KEY CHECK (id=1), name TEXT NOT NULL, contact TEXT NOT NULL,
  logo_id TEXT REFERENCES studio_assets(id), stamp_id TEXT REFERENCES studio_assets(id)
) STRICT;
CREATE TABLE order_attachments (
  id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES orders(id), asset_id TEXT NOT NULL REFERENCES studio_assets(id),
  name TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE(order_id,asset_id,name)
) STRICT;
CREATE TABLE receipts (
  id TEXT PRIMARY KEY, number TEXT NOT NULL UNIQUE, transaction_id TEXT NOT NULL REFERENCES order_payments(transaction_id),
  issued_date TEXT NOT NULL, template_version INTEGER NOT NULL, language TEXT NOT NULL CHECK (language IN ('zh','en','both')),
  show_totals INTEGER NOT NULL CHECK (show_totals IN (0,1)), show_stamp INTEGER NOT NULL CHECK (show_stamp IN (0,1)),
  data TEXT NOT NULL, logo_id TEXT REFERENCES studio_assets(id), stamp_id TEXT REFERENCES studio_assets(id),
  supersedes_id TEXT REFERENCES receipts(id), voided_at TEXT, void_reason TEXT
) STRICT;
CREATE UNIQUE INDEX receipts_effective ON receipts(transaction_id) WHERE voided_at IS NULL;
CREATE INDEX receipts_tx ON receipts(transaction_id,issued_date);
