-- Číslo objednávky a variabilní symbol musí být jedinečné (párování plateb).
-- Pokud by v databázi už nějaký duplikát byl, migrace selže a nic se nezmění;
-- duplikáty najde:
--   SELECT variable_symbol, COUNT(*) FROM orders GROUP BY variable_symbol HAVING COUNT(*) > 1;
CREATE UNIQUE INDEX IF NOT EXISTS orders_order_number ON orders (order_number);
CREATE UNIQUE INDEX IF NOT EXISTS orders_variable_symbol ON orders (variable_symbol);
CREATE INDEX IF NOT EXISTS orders_review_token ON orders (review_token);
CREATE INDEX IF NOT EXISTS reviews_product_status ON reviews (product_id, status);
