import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const apiPort = 4187, overpassPort = 4188, base = `http://127.0.0.1:${apiPort}`;
const temp = mkdtempSync(path.join(os.tmpdir(), 'bizscope-auth-map-'));
let overpassCalls = 0, query = '';
const overpass = createServer(async (req, res) => {
  for await (const chunk of req) query += chunk.toString();
  overpassCalls++;
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ elements: [
    { type: 'node', id: 1, lat: 17.451, lon: 78.681, tags: { amenity: 'cafe', name: 'Test Cafe' } },
    { type: 'way', id: 2, center: { lat: 17.452, lon: 78.682 }, tags: { amenity: 'college', name: 'Test College' } },
    { type: 'node', id: 3, lat: 17.4515, lon: 78.6805, tags: { highway: 'bus_stop', name: 'Test Stop' } },
  ] }));
});
await new Promise(resolve => overpass.listen(overpassPort, '127.0.0.1', resolve));
const serverOptions = { cwd: process.cwd(), stdio: 'ignore', env: { ...process.env, PORT: String(apiPort), BIZSCOPE_USER_STORE: path.join(temp, 'users.json'), MAP_CACHE_DIR: path.join(temp, 'cache'), OVERPASS_URL: `http://127.0.0.1:${overpassPort}/interpreter` } };
const startServer = () => spawn(process.execPath, ['outputs/server.mjs'], serverOptions);
let child = startServer();
const waitForServer = async () => {
  let ready = false;
  for (let attempt = 0; attempt < 60 && !ready; attempt++) {
    try { ready = (await fetch(base)).ok; } catch { await new Promise(resolve => setTimeout(resolve, 100)); }
  }
  assert.ok(ready, 'app server should start');
};
const stopServer = async () => {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise(resolve => { child.once('exit', resolve); child.kill(); });
};
try {
  await waitForServer();
  const page = await (await fetch(base)).text();
  assert.match(page, /function enterWorkspace[\s\S]*?initMap\(\);update\(\)/);
  const mapScript = await fetch(base + '/map-client.js');
  assert.equal(mapScript.status, 200);
  assert.match(await mapScript.text(), /function initMap\(\)/);
  assert.equal((await fetch(base + '/api/analyze', { method: 'POST' })).status, 401);
  const auth = await fetch(base + '/api/auth/register', { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'map-check@example.test', password: 'BizScope-Map-Test-2026!' }) });
  assert.equal(auth.status, 201);
  const cookie = auth.headers.get('set-cookie').split(';')[0];
  const request = { lat: 17.45, lon: 78.68, radius_m: 1000, business_type: 'cafe', target: 'students', budget: 500000, setup_cost: 400000 };
  const post = data => fetch(base + '/api/analyze', { method: 'POST', headers: { Origin: base, Cookie: cookie, 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  let response = await post(request), data = await response.json();
  assert.equal(response.status, 200); assert.equal(data.source, 'live'); assert.equal(data.counts.competitors, 1); assert.equal(data.counts.colleges, 1); assert.equal(data.counts.transport, 1);
  response = await post(request); data = await response.json();
  assert.equal(data.source, 'cache'); assert.equal(overpassCalls, 1);
  response = await post({ ...request, business_type: 'tiffin' }); data = await response.json();
  assert.equal(data.source, 'live'); assert.equal(data.counts.competitors, 0); assert.match(decodeURIComponent(query), /fast_food/);
  response = await post({ ...request, radius_m: 750 });
  assert.equal(response.status, 400);
  response = await post({ ...request, budget: 19999 });
  assert.equal(response.status, 400);
  response = await post({ ...request, budget: 20000 });
  assert.equal(response.status, 200);
  await stopServer();
  child = startServer();
  await waitForServer();
  response = await fetch(base + '/api/auth/session', { headers: { Cookie: cookie } });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).email, 'map-check@example.test');
  console.log('map initialization wiring, budget minimum, auth, restart-persistent sessions, live mock, cache, business filter, and validation checks passed');
} finally {
  await stopServer();
  await new Promise(resolve => overpass.close(resolve));
  rmSync(temp, { recursive: true, force: true });
}
