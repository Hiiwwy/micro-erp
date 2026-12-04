CREATE TABLE exchange_rates (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  currency TEXT NOT NULL REFERENCES currencies(code) CHECK (currency <> 'CNY'),
  effective_date TEXT NOT NULL,
  rate TEXT NOT NULL,
  note TEXT NOT NULL
) STRICT;
CREATE INDEX exchange_rates_lookup ON exchange_rates(currency,effective_date DESC,seq DESC);
