// Týdenní záloha databáze do R2 (binding BACKUPS, bucket lufactory-backups).
// Spouští ji Cron Trigger z wrangler.toml; vedle toho má D1 vlastní Time
// Travel (obnova do libovolného bodu za posledních 30 dní).
// Obnova: stáhnout JSON z R2 a vložit řádky zpět (worker/README.md).
import { reportError } from './alerts.js';

export const BACKUP_TABLES = ['products', 'discount_codes', 'shipping_settings', 'orders', 'order_items',
  'withdrawal_requests', 'reviews', 'stock_notifications'];
// Zálohy obsahují osobní údaje — starší než tohle se mažou.
const BACKUP_RETENTION_DAYS = 90;

export async function backupDatabase(env, now = new Date()) {
  if (!env.BACKUPS) {
    console.warn('backupDatabase: chybí binding BACKUPS, záloha se přeskakuje');
    return null;
  }
  const tables = {};
  for (const table of BACKUP_TABLES) {
    tables[table] = (await env.DB.prepare(`SELECT * FROM ${table}`).all()).results;
  }
  const key = `d1/lufactory-orders-${now.toISOString().slice(0, 10)}.json`;
  await env.BACKUPS.put(key, JSON.stringify({ createdAt: now.toISOString(), tables }), {
    httpMetadata: { contentType: 'application/json' }
  });

  const cutoff = now.getTime() - BACKUP_RETENTION_DAYS * 24 * 60 * 60 * 1000;
  const listed = await env.BACKUPS.list({ prefix: 'd1/' });
  const old = listed.objects.filter((o) => o.uploaded.getTime() < cutoff).map((o) => o.key);
  if (old.length) await env.BACKUPS.delete(old);
  return key;
}

export async function runScheduledBackup(env) {
  try {
    await backupDatabase(env);
  } catch (err) {
    await reportError(env, 'Týdenní záloha databáze se nepovedla', err);
  }
}
