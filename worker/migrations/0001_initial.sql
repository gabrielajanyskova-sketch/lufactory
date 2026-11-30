-- Výchozí struktura databáze lufactory-orders (D1).
--
-- Sepsaná podle dotazů ve workeru pro databázi, která už běží. Všechno je
-- IF NOT EXISTS, takže na ostré databázi se nic nezmění a na nové (testy,
-- obnova ze zálohy) vznikne stejná struktura. Další změny struktury patří do
-- nových souborů 0002_…, 0003_… — tenhle se už neupravuje.
-- Použití: npx wrangler d1 migrations apply lufactory-orders --remote

CREATE TABLE IF NOT EXISTS products (
  product_id   TEXT PRIMARY KEY,
  title        TEXT NOT NULL,
  price        INTEGER NOT NULL,
  stock_qty    INTEGER NOT NULL DEFAULT 0,
  description  TEXT,
  teaser       TEXT,
  image_url    TEXT,
  gallery_urls TEXT  -- JSON pole
);

CREATE TABLE IF NOT EXISTS discount_codes (
  code   TEXT PRIMARY KEY,           -- vždy velkými písmeny
  type   TEXT NOT NULL,              -- 'percent' | 'fixed'
  value  INTEGER NOT NULL,
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS shipping_settings (
  id        INTEGER PRIMARY KEY CHECK (id = 1),
  active    INTEGER NOT NULL DEFAULT 0,
  threshold INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO shipping_settings (id, active, threshold) VALUES (1, 0, 0);

CREATE TABLE IF NOT EXISTS orders (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  order_number        TEXT NOT NULL,
  variable_symbol     TEXT,
  status              TEXT NOT NULL DEFAULT 'nova',
  customer_name       TEXT NOT NULL,
  customer_email      TEXT NOT NULL,
  customer_phone      TEXT,
  customer_street     TEXT,
  customer_zip        TEXT,
  customer_city       TEXT,
  delivery_method     TEXT NOT NULL,
  delivery_detail     TEXT,
  pickup_point_id     TEXT,
  payment_method      TEXT NOT NULL,
  discount_code       TEXT,
  note                TEXT,
  subtotal            INTEGER NOT NULL,
  discount_amount     INTEGER NOT NULL DEFAULT 0,
  shipping_price      INTEGER NOT NULL DEFAULT 0,
  total               INTEGER NOT NULL,
  created_at          TEXT NOT NULL DEFAULT (datetime('now')),  -- UTC bez 'Z'
  review_token        TEXT,
  review_submitted_at TEXT,
  ppl_shipment_number TEXT,
  ppl_label_base64    TEXT,
  ppl_error           TEXT
);

CREATE TABLE IF NOT EXISTS order_items (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id   INTEGER NOT NULL,
  product_id TEXT NOT NULL,
  title      TEXT NOT NULL,
  price      INTEGER NOT NULL,
  qty        INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS order_items_order_id ON order_items (order_id);

CREATE TABLE IF NOT EXISTS withdrawal_requests (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_name    TEXT NOT NULL,
  customer_email   TEXT NOT NULL,
  customer_address TEXT,
  order_number     TEXT,
  received_date    TEXT,
  goods            TEXT,
  created_at       TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS reviews (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id    TEXT NOT NULL,
  order_id      INTEGER,
  customer_name TEXT,
  rating        INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment       TEXT,
  status        TEXT NOT NULL DEFAULT 'pending',  -- 'pending' | 'approved' | 'hidden'
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS stock_notifications (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id TEXT NOT NULL,
  email      TEXT NOT NULL,
  notified   INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS login_attempts (
  ip            TEXT PRIMARY KEY,
  attempt_count INTEGER NOT NULL,
  window_start  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS login_codes (
  login_id   TEXT PRIMARY KEY,
  code       TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  attempts   INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS admin_sessions (
  token      TEXT PRIMARY KEY,
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS rate_limits (
  key          TEXT PRIMARY KEY,
  count        INTEGER NOT NULL,
  window_start INTEGER NOT NULL
);
