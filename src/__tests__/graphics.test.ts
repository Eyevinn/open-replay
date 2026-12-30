import { describe, expect, it } from 'vitest';
import { graphicAddressError, graphicRenderAddress, MAX_GRAPHIC_ADDRESS } from '../lib/graphic-address.js';
import { buildServer } from '../server.js';
import { fakeDb } from './fake-db.js';

const base = { apiKey: undefined, corsOrigin: undefined, logLevel: 'silent' };
const PNG = 'data:image/png;base64,iVBORw0KGgo=';

describe('the address of a graphic', () => {
  it('accepts http(s) addresses and PNG, JPEG, GIF and WebP data: images', () => {
    for (const address of ['https://graphics.example.com/ograf/renderer?id=1', 'http://graphics.example.com:8080/score', PNG, 'data:image/jpeg;base64,AA', 'data:image/gif,x', 'data:image/webp;base64,AA']) {
      expect(graphicAddressError(address), address).toBeNull();
    }
  });

  it('refuses what Open Live refuses, with a reason', () => {
    for (const address of [
      'http://localhost/x', 'http://localhost:3000', 'http://127.0.0.1/', 'http://10.0.0.1/', 'http://192.168.1.2/', 'http://172.16.0.1/', 'http://169.254.169.254/latest',
      'http://[::1]/', 'http://[fe80::1]/', 'http://[::ffff:127.0.0.1]/', 'http://2130706433/', 'http://metadata.google.internal/',
      'file:///etc/passwd', 'javascript:alert(1)', 'ftp://example.com/a.png', 'data:text/html,<script></script>', 'data:image/svg+xml,<svg/>', 'example.com/logo.png', '',
    ]) {
      expect(graphicAddressError(address), address).toEqual(expect.any(String));
    }
  });

  it('limits a data: image to 512 KB', () => {
    const prefix = 'data:image/png;base64,';
    expect(graphicAddressError(prefix + 'A'.repeat(MAX_GRAPHIC_ADDRESS - prefix.length))).toBeNull();
    expect(graphicAddressError(prefix + 'A'.repeat(MAX_GRAPHIC_ADDRESS - prefix.length + 1))).toMatch(/512 KB/);
  });

  it('wraps a raster image in a transparent page and leaves an HTML graphic as it is', () => {
    const html = 'https://graphics.example.com/renderer';
    expect(graphicRenderAddress(html, 1280, 720)).toBe(html);
    for (const image of [PNG, 'https://graphics.example.com/Logo.PNG?v=2']) {
      const rendered = graphicRenderAddress(image, 1280, 720);
      expect(rendered.startsWith('data:text/html;charset=utf-8;base64,')).toBe(true);
      const page = Buffer.from(rendered.split(',')[1]!, 'base64').toString('utf8');
      expect(page).toContain('background:transparent');
      expect(page).toContain(`<img src="${image}"`);
      expect(page).toContain('var W=1280,H=720');
    }
  });
});

describe('the graphics list', () => {
  const add = (app: Awaited<ReturnType<typeof buildServer>>, payload: object) => app.inject({ method: 'POST', url: '/api/v1/graphics', payload });

  it('creates, lists, changes and deletes a graphic, and keeps it in the database', async () => {
    const db = fakeDb();
    const app = await buildServer(base, db, {});
    const made = await add(app, { name: 'Logo', address: PNG });
    expect(made.statusCode).toBe(201);
    const { id } = made.json();
    // A new app on the same database, as after a restart.
    const again = await buildServer(base, db, {});
    expect((await again.inject('/api/v1/graphics')).json()).toEqual([expect.objectContaining({ id, name: 'Logo', address: PNG })]);
    expect((await again.inject(`/api/v1/graphics/${id}`)).json()).toMatchObject({ id, name: 'Logo' });
    const changed = await again.inject({ method: 'PATCH', url: `/api/v1/graphics/${id}`, payload: { name: 'Score', address: 'https://graphics.example.com/score' } });
    expect(changed.json()).toMatchObject({ name: 'Score', address: 'https://graphics.example.com/score' });
    expect((await again.inject({ method: 'DELETE', url: `/api/v1/graphics/${id}` })).statusCode).toBe(204);
    expect((await again.inject('/api/v1/graphics')).json()).toEqual([]);
    expect((await again.inject(`/api/v1/graphics/${id}`)).statusCode).toBe(404);
  });

  it('refuses a bad address on create and on change, with a readable error', async () => {
    const app = await buildServer(base, fakeDb(), {});
    const refused = await add(app, { name: 'x', address: 'http://127.0.0.1/' });
    expect(refused.statusCode).toBe(400);
    expect(refused.json().error).toMatch(/localhost and private/);
    const { id } = (await add(app, { name: 'x', address: PNG })).json();
    const patched = await app.inject({ method: 'PATCH', url: `/api/v1/graphics/${id}`, payload: { address: 'file:///x' } });
    expect(patched.statusCode).toBe(400);
    expect(patched.json().error).toEqual(expect.any(String));
  });

  it('takes a deleted graphic off the layers of the sets that used it, and refuses an unknown one on a set', async () => {
    const db = fakeDb();
    db.seed({ _id: 'rs-1', type: 'replay-set', name: 'Cup', gateway: 'g', selector: { kind: 'tags', tags: ['a=b'] }, cameras: {}, createdAt: 'x', updatedAt: 'x' });
    const app = await buildServer(base, db, {});
    const one = (await add(app, { name: 'one', address: PNG })).json().id;
    const two = (await add(app, { name: 'two', address: PNG })).json().id;
    const set = await app.inject({ method: 'PATCH', url: '/api/v1/replay-sets/rs-1', payload: { dsk1: one, dsk2: two } });
    expect(set.json()).toMatchObject({ dsk1: one, dsk2: two });
    expect((await app.inject({ method: 'DELETE', url: `/api/v1/graphics/${one}` })).statusCode).toBe(204);
    expect((await app.inject('/api/v1/replay-sets/rs-1')).json()).toMatchObject({ dsk1: null, dsk2: two });
    const unknown = await app.inject({ method: 'PATCH', url: '/api/v1/replay-sets/rs-1', payload: { dsk1: one } });
    expect(unknown.statusCode).toBe(400);
    expect((await app.inject({ method: 'PATCH', url: '/api/v1/replay-sets/rs-1', payload: { dsk2: null } })).json()).toMatchObject({ dsk1: null, dsk2: null });
  });
});
