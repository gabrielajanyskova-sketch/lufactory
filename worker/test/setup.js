import { applyD1Migrations } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { beforeEach } from 'vitest';

await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);

// Každý test začíná s prázdnou databází (kromě řádku nastavení dopravy).
const TABLES = ['products', 'discount_codes', 'orders', 'order_items', 'withdrawal_requests', 'reviews',
  'stock_notifications', 'login_attempts', 'login_codes', 'admin_sessions', 'rate_limits'];

beforeEach(async () => {
  await env.DB.batch([
    ...TABLES.map((t) => env.DB.prepare(`DELETE FROM ${t}`)),
    env.DB.prepare("DELETE FROM sqlite_sequence WHERE name IN ('orders', 'order_items')"),
    env.DB.prepare('UPDATE shipping_settings SET active = 0, threshold = 0 WHERE id = 1')
  ]);
});
