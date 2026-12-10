import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Harness } from '../helpers/harness';

/** Single-server deployment: the API also serves the built web app (STATIC_DIR). */
describe('Static web app hosting', () => {
  let h: Harness;
  beforeAll(async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'bms-static-'));
    writeFileSync(path.join(dir, 'index.html'), '<!doctype html><div id="root"></div>');
    mkdirSync(path.join(dir, 'assets'));
    writeFileSync(path.join(dir, 'assets', 'app.js'), 'console.log(1)');
    h = await Harness.start({ STATIC_DIR: dir });
  });
  afterAll(() => h.stop());

  const get = (url: string) => h.app.getHttpAdapter().getInstance().inject({ method: 'GET', url });

  it('serves index.html, assets and client-side routes', async () => {
    const root = await get('/');
    expect(root.statusCode).toBe(200);
    expect(root.body).toContain('id="root"');
    const asset = await get('/assets/app.js');
    expect(asset.statusCode).toBe(200);
    expect(asset.headers['content-type']).toMatch(/javascript/);
    const deep = await get('/transfers?open=abc');
    expect(deep.statusCode).toBe(200);
    expect(deep.headers['content-type']).toMatch(/text\/html/);
  });

  it('keeps API routes working and unknown API paths as JSON 404', async () => {
    expect((await get('/api/health')).statusCode).toBe(200);
    const missing = await get('/api/nope');
    expect(missing.statusCode).toBe(404);
    expect(JSON.parse(missing.body).error.code).toBe('NOT_FOUND');
    expect((await get('/api/sales')).statusCode).toBe(401);
  });

  it('sends security headers on the web app too', async () => {
    const r = await get('/');
    expect(r.headers['content-security-policy']).toContain("default-src 'self'");
    expect(r.headers['x-content-type-options']).toBe('nosniff');
  });
});
