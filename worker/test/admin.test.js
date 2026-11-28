import { describe, expect, it } from 'vitest';
import { adminToken, call, orderBody, seedProducts } from './helpers.js';

describe('admin', () => {
  it('bez přihlášení nic neukáže', async () => {
    expect((await call('/api/admin/orders')).status).toBe(401);
    expect((await call('/api/admin/orders', { token: 'vymysleny' })).status).toBe(401);
  });

  it('špatné heslo odmítne a po 8 pokusech zablokuje', async () => {
    for (let i = 0; i < 8; i++) {
      const res = await call('/api/admin/login', { method: 'POST', body: { password: 'spatne' } });
      expect(res.status).toBe(401);
    }
    const blocked = await call('/api/admin/login', { method: 'POST', body: { password: 'testovaci-heslo' } });
    expect(blocked.status).toBe(429);
  });

  it('po hesle a kódu vydá token a ukáže objednávky', async () => {
    await seedProducts();
    await call('/api/orders', { method: 'POST', body: orderBody() });
    const token = await adminToken();
    const res = await call('/api/admin/orders', { token });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.pplApi).toBe(false);
    expect(data.orders).toHaveLength(1);
    expect(data.orders[0].items).toHaveLength(1);
  });

  it('PPL zásilku nezaloží, když je API vypnuté', async () => {
    await seedProducts();
    await call('/api/orders', { method: 'POST', body: orderBody({ delivery: { method: 'ppl-pickup', detail: 'Box', pickupPointId: 'KM123' } }) });
    const token = await adminToken();
    const res = await call('/api/admin/orders/1/ppl-shipment', { method: 'POST', token });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe('ppl_api_disabled');
  });
});
