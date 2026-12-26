import assert from 'node:assert/strict';

const base = 'http://127.0.0.1:4177';
const email = 'auth-check@example.test';
const password = 'BizScope-Test-2026!';
const post = (path, body, cookie) => fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify(body) });
let response = await post('/api/auth/register', { email, password });
assert.equal(response.status, 201);
let cookie = response.headers.get('set-cookie').split(';')[0];
assert.equal((await fetch(base + '/api/auth/session', { headers: { Cookie: cookie } })).status, 200);
assert.equal((await post('/api/auth/logout', {}, cookie)).status, 200);
assert.equal((await fetch(base + '/api/auth/session', { headers: { Cookie: cookie } })).status, 401);
assert.equal((await post('/api/auth/login', { email, password: 'wrong-password' })).status, 401);
response = await post('/api/auth/login', { email, password });
assert.equal(response.status, 200);
cookie = response.headers.get('set-cookie').split(';')[0];
assert.equal((await fetch(base + '/api/auth/session', { headers: { Cookie: cookie } })).status, 200);
console.log('register, session restore, logout, wrong password, and login checks passed');
