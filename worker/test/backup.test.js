import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { BACKUP_TABLES, backupDatabase } from '../src/lib/backup.js';
import { call, orderBody, seedProducts } from './helpers.js';

describe('záloha databáze', () => {
  it('uloží všechny tabulky do R2 jako JSON', async () => {
    await seedProducts();
    await call('/api/orders', { method: 'POST', body: orderBody() });
    const key = await backupDatabase(env, new Date('2026-11-30T03:17:00Z'));
    expect(key).toBe('d1/lufactory-orders-2026-11-30.json');
    const backup = await (await env.BACKUPS.get(key)).json();
    expect(Object.keys(backup.tables)).toEqual(BACKUP_TABLES);
    expect(backup.tables.orders).toHaveLength(1);
    expect(backup.tables.products).toHaveLength(2);
  });
});

