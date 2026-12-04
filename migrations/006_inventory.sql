CREATE TABLE materials (
  id TEXT PRIMARY KEY, sku TEXT NOT NULL UNIQUE, name TEXT NOT NULL, unit TEXT NOT NULL,
  quantity_digits INTEGER NOT NULL CHECK (quantity_digits BETWEEN 0 AND 6), safety_micro INTEGER NOT NULL CHECK (safety_micro>=0),
  model TEXT NOT NULL, manufacturer TEXT NOT NULL, package TEXT NOT NULL, specs TEXT NOT NULL, category TEXT NOT NULL,
  location TEXT NOT NULL, supplier_id TEXT REFERENCES contacts(id), datasheet TEXT NOT NULL, note TEXT NOT NULL,
  archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0,1))
) STRICT;

ALTER TABLE purchase_items ADD COLUMN material_id TEXT REFERENCES materials(id);
ALTER TABLE purchase_items ADD COLUMN unit_price_micro TEXT;
ALTER TABLE purchase_orders ADD COLUMN confirmed_date TEXT;
ALTER TABLE purchase_orders ADD COLUMN due_date TEXT NOT NULL DEFAULT '';
ALTER TABLE purchase_orders ADD COLUMN cancelled_date TEXT;
CREATE TABLE purchase_item_extras (
  item_id TEXT PRIMARY KEY REFERENCES purchase_items(id), amount_minor INTEGER NOT NULL CHECK (amount_minor>=0)
) STRICT;

CREATE TABLE purchase_receipts (
  seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, item_id TEXT NOT NULL REFERENCES purchase_items(id), business_date TEXT NOT NULL,
  quantity_micro INTEGER NOT NULL CHECK (quantity_micro>0), amount_minor INTEGER NOT NULL CHECK (amount_minor>=0), note TEXT NOT NULL
) STRICT;
CREATE INDEX purchase_receipts_item ON purchase_receipts(item_id,business_date,seq);
CREATE TABLE purchase_price_changes (
  seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, item_id TEXT NOT NULL REFERENCES purchase_items(id), business_date TEXT NOT NULL,
  unit_price_micro TEXT NOT NULL, open_delta_minor INTEGER NOT NULL,
  received_delta_minor INTEGER NOT NULL, variance_minor INTEGER NOT NULL, note TEXT NOT NULL
) STRICT;
CREATE INDEX purchase_price_item ON purchase_price_changes(item_id,business_date,seq);
CREATE TABLE purchase_receipt_adjustments (
  change_id TEXT NOT NULL REFERENCES purchase_price_changes(id), receipt_id TEXT NOT NULL REFERENCES purchase_receipts(id),
  amount_minor INTEGER NOT NULL CHECK (amount_minor<>0), PRIMARY KEY (change_id,receipt_id)
) STRICT;

CREATE TABLE inventory_movements (
  seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, material_id TEXT NOT NULL REFERENCES materials(id), business_date TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('opening','purchase_in','issue','return','supplier_return','count','loss','adjust')),
  quantity_micro INTEGER NOT NULL, value_minor INTEGER NOT NULL, previous_quantity_micro INTEGER NOT NULL CHECK (previous_quantity_micro>=0),
  previous_value_minor INTEGER NOT NULL CHECK (previous_value_minor>=0), order_id TEXT REFERENCES orders(id),
  receipt_id TEXT REFERENCES purchase_receipts(id), original_id TEXT REFERENCES inventory_movements(id), note TEXT NOT NULL,
  CHECK (quantity_micro<>0 OR value_minor<>0), CHECK (quantity_micro=0 OR value_minor=0 OR (quantity_micro>0)=(value_minor>0))
) STRICT;
CREATE INDEX inventory_material_date ON inventory_movements(material_id,business_date,seq);
CREATE INDEX inventory_receipt ON inventory_movements(receipt_id,kind);
CREATE INDEX inventory_order ON inventory_movements(order_id,kind);
CREATE INDEX inventory_original ON inventory_movements(original_id,kind);
CREATE UNIQUE INDEX inventory_opening ON inventory_movements(material_id) WHERE kind='opening';

CREATE TABLE inventory_reservations (
  seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, material_id TEXT NOT NULL REFERENCES materials(id), order_id TEXT NOT NULL REFERENCES orders(id),
  business_date TEXT NOT NULL, quantity_micro INTEGER NOT NULL CHECK (quantity_micro<>0),
  kind TEXT NOT NULL CHECK (kind IN ('reserve','release','consume')), movement_id TEXT UNIQUE REFERENCES inventory_movements(id), note TEXT NOT NULL
) STRICT;
CREATE INDEX inventory_reservation_material ON inventory_reservations(material_id,order_id,business_date,seq);

CREATE TABLE inventory_counts (
  id TEXT PRIMARY KEY, material_id TEXT NOT NULL REFERENCES materials(id), business_date TEXT NOT NULL,
  before_micro INTEGER NOT NULL CHECK (before_micro>=0), counted_micro INTEGER NOT NULL CHECK (counted_micro>=0),
  movement_id TEXT UNIQUE REFERENCES inventory_movements(id), note TEXT NOT NULL
) STRICT;
CREATE INDEX inventory_counts_material ON inventory_counts(material_id,business_date);

CREATE TABLE purchase_credit_notes (
  id TEXT PRIMARY KEY, movement_id TEXT NOT NULL UNIQUE REFERENCES inventory_movements(id), business_date TEXT NOT NULL,
  amount_minor INTEGER NOT NULL CHECK (amount_minor>=0), refundable_minor INTEGER NOT NULL CHECK (refundable_minor BETWEEN 0 AND amount_minor),
  variance_minor INTEGER NOT NULL, note TEXT NOT NULL
) STRICT;
CREATE TABLE purchase_payments (
  transaction_id TEXT PRIMARY KEY REFERENCES transactions(id), purchase_id TEXT NOT NULL REFERENCES purchase_orders(id),
  kind TEXT NOT NULL CHECK (kind IN ('payment','refund','reversal')), original_id TEXT REFERENCES purchase_payments(transaction_id),
  CHECK ((kind='payment')=(original_id IS NULL))
) STRICT;
CREATE INDEX purchase_payments_purchase ON purchase_payments(purchase_id);
CREATE INDEX purchase_payments_original ON purchase_payments(original_id);

CREATE TABLE purchase_attachments (
  id TEXT PRIMARY KEY, purchase_id TEXT NOT NULL REFERENCES purchase_orders(id), asset_id TEXT NOT NULL REFERENCES studio_assets(id),
  name TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE(purchase_id,asset_id,name)
) STRICT;

ALTER TABLE project_costs ADD COLUMN inventory_issue_id TEXT REFERENCES inventory_movements(id);
CREATE UNIQUE INDEX project_cost_inventory_source ON project_costs(inventory_issue_id) WHERE inventory_issue_id IS NOT NULL;
