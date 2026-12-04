ALTER TABLE contact_roles ADD COLUMN archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0,1));
UPDATE contact_roles SET archived=(SELECT c.archived FROM contacts c WHERE c.id=contact_roles.contact_id);

CREATE TABLE purchase_orders (
  id TEXT PRIMARY KEY, number TEXT NOT NULL UNIQUE, supplier_id TEXT NOT NULL REFERENCES contacts(id),
  order_id TEXT REFERENCES orders(id), business_date TEXT NOT NULL, purpose TEXT NOT NULL CHECK (purpose IN ('stock','project')),
  currency TEXT NOT NULL REFERENCES currencies(code), status TEXT NOT NULL CHECK (status IN ('draft','confirmed','cancelled')),
  freight_minor INTEGER NOT NULL CHECK (freight_minor>=0), extra_minor INTEGER NOT NULL CHECK (extra_minor>=0),
  total_minor INTEGER NOT NULL CHECK (total_minor>0), note TEXT NOT NULL,
  CHECK ((purpose='project') = (order_id IS NOT NULL))
) STRICT;
CREATE INDEX purchases_supplier ON purchase_orders(supplier_id,business_date);
CREATE TABLE purchase_items (
  id TEXT PRIMARY KEY, purchase_id TEXT NOT NULL REFERENCES purchase_orders(id), position INTEGER NOT NULL,
  description TEXT NOT NULL, unit_label TEXT NOT NULL, quantity_micro INTEGER NOT NULL CHECK (quantity_micro>0),
  unit_minor INTEGER NOT NULL CHECK (unit_minor>=0), line_minor INTEGER NOT NULL CHECK (line_minor>=0),
  UNIQUE (purchase_id,position)
) STRICT;
