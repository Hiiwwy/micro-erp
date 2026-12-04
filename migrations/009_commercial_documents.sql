CREATE TABLE commercial_documents (
  id TEXT PRIMARY KEY,
  number TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL CHECK (type IN ('quotation','proforma')),
  order_id TEXT NOT NULL REFERENCES orders(id),
  revision_id TEXT NOT NULL REFERENCES order_revisions(id),
  issued_date TEXT NOT NULL,
  template_version INTEGER NOT NULL CHECK (template_version>0),
  data TEXT NOT NULL,
  logo_id TEXT REFERENCES studio_assets(id),
  voided_at TEXT,
  void_reason TEXT
) STRICT;
CREATE UNIQUE INDEX commercial_document_active ON commercial_documents(type,revision_id) WHERE voided_at IS NULL;
CREATE INDEX commercial_document_order ON commercial_documents(order_id,issued_date);
