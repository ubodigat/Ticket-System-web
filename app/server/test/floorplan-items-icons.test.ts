import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { registerFloorPlanRoutes } from '../src/http/routes/floorPlans.js';
import { registerAssetIconRoutes } from '../src/http/routes/assets/icons.js';
import { memoryDb } from './helpers/memoryDb.js';

const superadmin = { uid: '11111111-1111-4111-8111-111111111111', role: 'superadmin', username: 'root' };
const reader = { uid: '22222222-2222-4222-8222-222222222222', role: 'admin', username: 'reader' };
const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]).toString('base64');

async function fixture() {
  const tables: Record<string, any[]> = {
    app_settings: [{ id: 1, config_json: JSON.stringify({ modules: { devices: true } }) }],
    users: [{ id: superadmin.uid, role: 'superadmin', username: 'root', permissions_json: null },
      { id: reader.uid, role: 'admin', username: 'reader', permissions_json: JSON.stringify({}) }],
    locations: [{ id: 'floor', name: 'EG', parent_id: null, archived: false, plan_width: 1200, plan_height: 800 },
      { id: 'noplan', name: 'Keller', parent_id: null, archived: false, plan_width: null, plan_height: null }],
    location_plan_items: [], asset_icons: [], devices: [{ id: 'dev', icon: null }], global_audit_log: []
  };
  const app = Fastify();
  app.decorate('db', memoryDb(tables) as any);
  let session: any = superadmin;
  app.addHook('onRequest', async req => { (req as any).ticketSession = session; });
  registerFloorPlanRoutes(app, { env: { INSTALLATION_ID: 'test' } as any, keyProvider: {} as any });
  registerAssetIconRoutes(app);
  return { app, tables, as: (value: any) => { session = value; } };
}

describe('floor plan objects', () => {
  it('creates, changes and removes furniture inside the plan', async () => {
    const { app, tables, as } = await fixture();
    const created = await app.inject({ method: 'POST', url: '/api/v2/floor-plans/floor/items', payload: { kind: 'desk', x: 1190, y: 10, w: 70, h: 35, label: 'Platz 3' } });
    expect(created.statusCode).toBe(200);
    const item = created.json();
    expect(item.rect).toEqual({ x: 1130, y: 10, w: 70, h: 35 });
    const changed = await app.inject({ method: 'PUT', url: `/api/v2/floor-plans/floor/items/${item.id}`, payload: { rotation: 90, label: '' } });
    expect(changed.json()).toMatchObject({ rotation: 90, label: null, kind: 'desk' });
    expect((await app.inject({ method: 'PUT', url: `/api/v2/floor-plans/noplan/items/${item.id}`, payload: { rotation: 1 } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: '/api/v2/floor-plans/noplan/items', payload: { kind: 'desk', x: 0, y: 0, w: 5, h: 5 } })).statusCode).toBe(409);
    expect((await app.inject({ method: 'POST', url: '/api/v2/floor-plans/floor/items', payload: { kind: 'desk', x: 0, y: 0, w: 5, h: 5, icon: 'img:0b9c5c1e-6a5f-4c47-9d0e-2f7f3c1a8b42' } })).json())
      .toEqual({ error: 'invalid_icon' });

    as(reader);
    expect((await app.inject({ method: 'DELETE', url: `/api/v2/floor-plans/floor/items/${item.id}` })).statusCode).toBe(403);
    as(superadmin);
    expect((await app.inject({ method: 'DELETE', url: `/api/v2/floor-plans/floor/items/${item.id}` })).statusCode).toBe(200);
    expect(tables.location_plan_items).toHaveLength(0);
  });
});

describe('custom icons', () => {
  it('accepts only raster images and clears references on delete', async () => {
    const { app, tables, as } = await fixture();
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>').toString('base64');
    expect((await app.inject({ method: 'POST', url: '/api/v2/asset-icons', payload: { name: 'Bad', data: svg } })).statusCode).toBe(415);
    as(reader);
    expect((await app.inject({ method: 'POST', url: '/api/v2/asset-icons', payload: { name: 'Logo', data: png } })).statusCode).toBe(403);
    as(superadmin);
    const uploaded = await app.inject({ method: 'POST', url: '/api/v2/asset-icons', payload: { name: 'Logo', data: png } });
    expect(uploaded.statusCode).toBe(200);
    const { id } = uploaded.json();
    const image = await app.inject({ method: 'GET', url: `/api/v2/asset-icons/${id}/image` });
    expect(image.headers['content-type']).toBe('image/png');
    expect(image.headers['content-security-policy']).toBe("default-src 'none'");

    const item = (await app.inject({ method: 'POST', url: '/api/v2/floor-plans/floor/items', payload: { kind: 'printer', x: 0, y: 0, w: 20, h: 20, icon: `img:${id}` } })).json();
    expect(item.icon).toBe(`img:${id}`);
    tables.devices![0].icon = `img:${id}`;
    expect((await app.inject({ method: 'DELETE', url: `/api/v2/asset-icons/${id}` })).statusCode).toBe(200);
    expect(tables.asset_icons).toHaveLength(0);
    expect(tables.devices![0].icon).toBeNull();
    expect(tables.location_plan_items![0].icon).toBeNull();
    expect((await app.inject({ method: 'GET', url: '/api/v2/asset-icons/../../etc/image' })).statusCode).toBe(404);
  });
});
