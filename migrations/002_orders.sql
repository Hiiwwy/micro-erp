CREATE TABLE contacts (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, person TEXT NOT NULL, phone TEXT NOT NULL, email TEXT NOT NULL,
  region TEXT NOT NULL, address TEXT NOT NULL, currency TEXT NOT NULL REFERENCES currencies(code),
  terms TEXT NOT NULL, note TEXT NOT NULL, archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0,1))
) STRICT;
CREATE TABLE contact_roles (
  contact_id TEXT NOT NULL REFERENCES contacts(id), role TEXT NOT NULL CHECK (role IN ('customer','supplier')),
  PRIMARY KEY (contact_id, role)
) STRICT;

CREATE TABLE orders (
  id TEXT PRIMARY KEY, number TEXT NOT NULL UNIQUE, customer_id TEXT NOT NULL REFERENCES contacts(id),
  name TEXT NOT NULL, currency TEXT NOT NULL REFERENCES currencies(code), business_date TEXT NOT NULL,
  expected_date TEXT NOT NULL, confirmed_date TEXT, status TEXT NOT NULL CHECK (status IN
    ('draft','pending','confirmed','purchasing','production','ready','delivered','completed','cancelled')),
  estimated_remaining_minor INTEGER CHECK (estimated_remaining_minor >= 0), note TEXT NOT NULL
) STRICT;
CREATE INDEX orders_customer ON orders(customer_id,business_date);
CREATE TABLE order_revisions (
  seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, order_id TEXT NOT NULL REFERENCES orders(id),
  business_date TEXT NOT NULL, total_minor INTEGER NOT NULL CHECK (total_minor >= 0), reason TEXT NOT NULL
) STRICT;
CREATE INDEX order_revisions_order ON order_revisions(order_id,seq);
CREATE TABLE order_items (
  revision_id TEXT NOT NULL REFERENCES order_revisions(id), position INTEGER NOT NULL, description TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0), unit_minor INTEGER NOT NULL, total_minor INTEGER NOT NULL,
  PRIMARY KEY (revision_id,position)
) STRICT;
CREATE TABLE payment_schedules (
  id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES orders(id), position INTEGER NOT NULL,
  label TEXT NOT NULL, due_date TEXT NOT NULL, UNIQUE (order_id,position)
) STRICT;
CREATE INDEX schedules_due ON payment_schedules(due_date,order_id);
CREATE TABLE order_plan_amounts (
  revision_id TEXT NOT NULL REFERENCES order_revisions(id), schedule_id TEXT NOT NULL REFERENCES payment_schedules(id),
  amount_minor INTEGER NOT NULL CHECK (amount_minor >= 0), PRIMARY KEY (revision_id,schedule_id)
) STRICT;
CREATE TABLE order_payments (
  transaction_id TEXT PRIMARY KEY REFERENCES transactions(id), order_id TEXT NOT NULL REFERENCES orders(id),
  method TEXT NOT NULL, original_payment_id TEXT REFERENCES order_payments(transaction_id)
) STRICT;
CREATE INDEX order_payments_order ON order_payments(order_id);
CREATE INDEX order_refunds_origin ON order_payments(original_payment_id) WHERE original_payment_id IS NOT NULL;
CREATE TABLE order_allocations (
  seq INTEGER PRIMARY KEY, receipt_id TEXT NOT NULL REFERENCES order_payments(transaction_id),
  event_payment_id TEXT REFERENCES order_payments(transaction_id), event_revision_id TEXT REFERENCES order_revisions(id),
  schedule_id TEXT REFERENCES payment_schedules(id), amount_minor INTEGER NOT NULL CHECK (amount_minor <> 0),
  CHECK ((event_payment_id IS NULL) <> (event_revision_id IS NULL))
) STRICT;
CREATE INDEX allocations_receipt ON order_allocations(receipt_id,seq);

CREATE TABLE order_deliveries (
  id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES orders(id), business_date TEXT NOT NULL, detail TEXT NOT NULL
) STRICT;
CREATE INDEX deliveries_order ON order_deliveries(order_id,business_date);
CREATE TABLE project_costs (
  id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES orders(id), business_date TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('pcb','smt','logistics','other')), amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  detail TEXT NOT NULL
) STRICT;
CREATE INDEX project_costs_order ON project_costs(order_id,business_date);
CREATE TABLE project_cost_payments (
  transaction_id TEXT PRIMARY KEY REFERENCES transactions(id), cost_id TEXT NOT NULL REFERENCES project_costs(id)
) STRICT;
CREATE INDEX cost_payments_cost ON project_cost_payments(cost_id);
