CREATE TABLE commercial_documents_new (
  id TEXT PRIMARY KEY,
  number TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL CHECK (type IN ('quotation','proforma','payment_voucher','delivery_note','customer_statement')),
  order_id TEXT REFERENCES orders(id),
  revision_id TEXT REFERENCES order_revisions(id),
  transaction_id TEXT REFERENCES transactions(id),
  delivery_id TEXT REFERENCES order_deliveries(id),
  customer_id TEXT REFERENCES contacts(id),
  statement_date TEXT,
  issued_date TEXT NOT NULL,
  template_version INTEGER NOT NULL CHECK (template_version>0),
  data TEXT NOT NULL,
  logo_id TEXT REFERENCES studio_assets(id),
  voided_at TEXT,
  void_reason TEXT,
  CHECK (
    (type IN ('quotation','proforma') AND order_id IS NOT NULL AND revision_id IS NOT NULL AND transaction_id IS NULL AND delivery_id IS NULL)
    OR (type='payment_voucher' AND revision_id IS NULL AND transaction_id IS NOT NULL AND delivery_id IS NULL)
    OR (type='delivery_note' AND order_id IS NOT NULL AND revision_id IS NULL AND transaction_id IS NULL AND delivery_id IS NOT NULL)
    OR (type='customer_statement' AND order_id IS NULL AND revision_id IS NULL AND transaction_id IS NULL AND delivery_id IS NULL)
  ),
  CHECK (
    (type='customer_statement' AND customer_id IS NOT NULL AND statement_date IS NOT NULL)
    OR (type<>'customer_statement' AND customer_id IS NULL AND statement_date IS NULL)
  )
) STRICT;

INSERT INTO commercial_documents_new
  (id,number,type,order_id,revision_id,transaction_id,delivery_id,issued_date,template_version,data,logo_id,voided_at,void_reason)
SELECT id,number,type,order_id,revision_id,transaction_id,delivery_id,issued_date,template_version,data,logo_id,voided_at,void_reason
FROM commercial_documents ORDER BY rowid;
DROP TABLE commercial_documents;
ALTER TABLE commercial_documents_new RENAME TO commercial_documents;

CREATE UNIQUE INDEX commercial_document_active ON commercial_documents(type,revision_id) WHERE voided_at IS NULL AND revision_id IS NOT NULL;
CREATE UNIQUE INDEX commercial_document_payment ON commercial_documents(transaction_id) WHERE voided_at IS NULL AND transaction_id IS NOT NULL;
CREATE UNIQUE INDEX commercial_document_delivery ON commercial_documents(delivery_id) WHERE voided_at IS NULL AND delivery_id IS NOT NULL;
CREATE INDEX commercial_document_order ON commercial_documents(order_id,issued_date);
CREATE UNIQUE INDEX commercial_document_statement ON commercial_documents(customer_id,statement_date) WHERE voided_at IS NULL AND customer_id IS NOT NULL;
