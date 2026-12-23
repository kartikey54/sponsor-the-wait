-- Shared campaign ledger (Cloudflare D1). A gift counts only once its gateway callback says it is paid.
CREATE TABLE IF NOT EXISTS payments (
  id TEXT PRIMARY KEY,           -- our payment id
  campaign TEXT NOT NULL,        -- campaign id from the signed link
  amount_sen INTEGER NOT NULL,   -- RM x 100
  monthly INTEGER NOT NULL DEFAULT 0,
  mode TEXT NOT NULL,            -- 'test' or 'live'
  gateway_ref TEXT UNIQUE,       -- gateway bill id
  status TEXT NOT NULL DEFAULT 'pending', -- pending | paid | failed
  created_at TEXT NOT NULL,
  paid_at TEXT
);
CREATE INDEX IF NOT EXISTS payments_campaign ON payments (campaign, status);
