ALTER TABLE order_deliveries ADD COLUMN is_final INTEGER NOT NULL DEFAULT 0 CHECK (is_final IN (0,1));

UPDATE order_deliveries SET is_final=1 WHERE rowid IN (
  SELECT (SELECT d.rowid FROM order_deliveries d WHERE d.order_id=o.id ORDER BY d.business_date DESC,d.rowid DESC LIMIT 1)
  FROM orders o WHERE o.status IN ('delivered','completed')
);
CREATE UNIQUE INDEX deliveries_final ON order_deliveries(order_id) WHERE is_final=1;

CREATE TABLE recognition_events (
  seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, delivery_id TEXT NOT NULL REFERENCES order_deliveries(id),
  revision_id TEXT NOT NULL REFERENCES order_revisions(id), business_date TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('confirmation','adjustment')), revenue_minor INTEGER NOT NULL, note TEXT NOT NULL,
  CHECK (kind='adjustment' OR revenue_minor>=0)
) STRICT;
CREATE INDEX recognition_date ON recognition_events(business_date,seq);
CREATE INDEX recognition_delivery ON recognition_events(delivery_id,seq);
CREATE UNIQUE INDEX recognition_once ON recognition_events(delivery_id) WHERE kind='confirmation';

CREATE TABLE recognition_costs (
  event_id TEXT NOT NULL REFERENCES recognition_events(id), cost_id TEXT NOT NULL REFERENCES project_costs(id),
  amount_minor INTEGER NOT NULL CHECK (amount_minor<>0), PRIMARY KEY (event_id,cost_id)
) STRICT;
CREATE INDEX recognition_cost_source ON recognition_costs(cost_id,event_id);
