CREATE TABLE order_settlement_terms (
  transaction_id TEXT PRIMARY KEY REFERENCES order_payments(transaction_id),
  order_minor INTEGER NOT NULL CHECK (order_minor > 0)
) STRICT;

ALTER TABLE recognition_events ADD COLUMN original_revenue_minor INTEGER;
ALTER TABLE recognition_events ADD COLUMN exchange_rate TEXT;
