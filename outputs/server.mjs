import { createServer } from 'node:http';
import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeLocation, validateAnalyzeInput } from './map.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));
const usersFile = process.env.BIZSCOPE_USER_STORE || path.join(root, 'data', 'users.json');
const sessionsFile = usersFile + '.sessions.json';
const sessions = new Map(loadSessions());
const attempts = new Map();
const sessionMs = 8 * 60 * 60 * 1000;
const passwordOptions = { N: 1 << 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 };

function loadSessions() {
  try { return JSON.parse(readFileSync(sessionsFile, 'utf8')).filter(([, session]) => session.expires > Date.now()); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
}

function saveSessions() {
  mkdirSync(path.dirname(sessionsFile), { recursive: true });
  const temporary = sessionsFile + '.tmp';
  writeFileSync(temporary, JSON.stringify([...sessions]), { mode: 0o600 });
  renameSync(temporary, sessionsFile);
}

function reply(res, status, body, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers });
  res.end(JSON.stringify(body));
}

function users() {
  try { return JSON.parse(readFileSync(usersFile, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
}

function saveUsers(rows) {
  mkdirSync(path.dirname(usersFile), { recursive: true });
  const temporary = usersFile + '.tmp';
  writeFileSync(temporary, JSON.stringify(rows), { mode: 0o600 });
  renameSync(temporary, usersFile);
}

async function body(req) {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 4096) throw Object.assign(new Error('Request is too large.'), { status: 413 });
  }
  try { return JSON.parse(raw); }
  catch { throw Object.assign(new Error('Invalid request.'), { status: 400 }); }
}

function limited(req) {
  const now = Date.now(), key = req.socket.remoteAddress || 'unknown';
  const recent = (attempts.get(key) || []).filter(time => now - time < 15 * 60 * 1000);
  if (recent.length >= 10) return true;
  recent.push(now); attempts.set(key, recent); return false;
}

function cookie(req) {
  return (req.headers.cookie || '').split(';').map(x => x.trim()).find(x => x.startsWith('bizscope_session='))?.slice('bizscope_session='.length) || '';
}

function sessionFor(req) {
  const token = cookie(req), key = createHash('sha256').update(token).digest('hex'), session = sessions.get(key);
  if (!session || session.expires < Date.now()) { if (token && sessions.delete(key)) saveSessions(); return null; }
  return { token, ...session };
}

function setSession(res, req, email) {
  const token = randomBytes(32).toString('hex');
  sessions.set(createHash('sha256').update(token).digest('hex'), { email, expires: Date.now() + sessionMs });
  saveSessions();
  const secure = req.socket.encrypted ? '; Secure' : '';
  res.setHeader('Set-Cookie', `bizscope_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${sessionMs / 1000}${secure}`);
}

function clearSession(res, req, token) {
  if (token && sessions.delete(createHash('sha256').update(token).digest('hex'))) saveSessions();
  const secure = req.socket.encrypted ? '; Secure' : '';
  res.setHeader('Set-Cookie', `bizscope_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure}`);
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
      const html = readFileSync(path.join(root, 'index.html'));
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin' });
      return res.end(html);
    }
    if (req.method === 'GET' && url.pathname === '/map-client.js') {
      const script = readFileSync(path.join(root, 'map-client.js'));
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      return res.end(script);
    }
    if (url.pathname === '/api/analyze' || url.pathname === '/analyze') {
      if (req.method !== 'POST') return reply(res, 405, { error: 'Method not allowed.' }, { Allow: 'POST' });
      if (req.headers.origin && req.headers.origin !== `http://${req.headers.host}` && req.headers.origin !== `https://${req.headers.host}`) return reply(res, 403, { error: 'Request origin not allowed.' });
      if (!sessionFor(req)) return reply(res, 401, { error: 'Sign in required.' });
      const data = await body(req), error = validateAnalyzeInput(data);
      if (error) return reply(res, 400, { error });
      return reply(res, 200, await analyzeLocation(data));
    }
    if (!url.pathname.startsWith('/api/auth/')) return reply(res, 404, { error: 'Not found.' });
    if (req.method !== 'GET' && req.method !== 'POST') return reply(res, 405, { error: 'Method not allowed.' }, { Allow: 'GET, POST' });
    if (req.method === 'POST' && req.headers.origin && req.headers.origin !== `http://${req.headers.host}` && req.headers.origin !== `https://${req.headers.host}`) return reply(res, 403, { error: 'Request origin not allowed.' });

    if (req.method === 'GET' && url.pathname === '/api/auth/session') {
      const session = sessionFor(req);
      return session ? reply(res, 200, { email: session.email }) : reply(res, 401, { error: 'Sign in required.' });
    }
    if (req.method === 'POST' && url.pathname === '/api/auth/logout') {
      const session = sessionFor(req); clearSession(res, req, session?.token);
      return reply(res, 200, { ok: true });
    }
    if (req.method !== 'POST' || !['/api/auth/register', '/api/auth/login'].includes(url.pathname)) return reply(res, 404, { error: 'Not found.' });
    if (limited(req)) return reply(res, 429, { error: 'Too many attempts. Try again in 15 minutes.' });

    const data = await body(req);
    const email = typeof data.email === 'string' ? data.email.trim().toLowerCase() : '';
    const password = typeof data.password === 'string' ? data.password : '';
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return reply(res, 400, { error: 'Enter a valid email address.' });
    if (password.length > 1024) return reply(res, 400, { error: 'Password is too long.' });

    const rows = users(), existing = rows.find(user => user.email === email);
    if (url.pathname === '/api/auth/register') {
      if (password.length < 12) return reply(res, 400, { error: 'Use a password with at least 12 characters.' });
      if (existing) return reply(res, 409, { error: 'An account with that email already exists.' });
      const salt = randomBytes(16).toString('hex');
      const hash = scryptSync(password, salt, 32, passwordOptions).toString('hex');
      saveUsers([...rows, { email, salt, hash }]);
      setSession(res, req, email);
      return reply(res, 201, { email });
    }

    const salt = existing?.salt || '00'.repeat(16);
    const candidate = scryptSync(password, salt, 32, passwordOptions);
    const expected = Buffer.from(existing?.hash || '00'.repeat(32), 'hex');
    if (!existing || !timingSafeEqual(candidate, expected)) return reply(res, 401, { error: 'Email or password is incorrect.' });
    setSession(res, req, email);
    return reply(res, 200, { email });
  } catch (error) {
    if (!res.headersSent) reply(res, error.status || 500, { error: error.status ? error.message : 'Authentication service error.' });
    else res.destroy();
  }
});

const port = Number(process.env.PORT || 4173);
server.listen(port, '127.0.0.1', () => console.log(`BizScope AI is available at http://127.0.0.1:${port}`));
