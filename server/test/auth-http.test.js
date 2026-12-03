// Kiểm thử tích hợp HTTP + Cookie + WebSocket + khởi động lại server cho U3 bước C (AUTH_ENABLED=true).
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Router } from 'express';
import WebSocket from 'ws';
import { loadConfig, readContract } from '../src/config.js';
import { createBus } from '../src/core/bus.js';
import { createState } from '../src/core/state.js';
import { createApp } from '../src/http/app.js';
import { telegramAdminGuard } from '../src/http/middleware/telegram-admin.js';
import { createAuthService } from '../src/auth/service.js';
import { startServer } from '../src/server.js';
import { startBroker } from '../scripts/dev-broker.js';

const quiet = { error() {}, warn() {}, info() {}, debug() {}, child() { return quiet; } };
const contract = readContract();
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-auth-http-'));
const emptyPlugins = path.join(root, 'empty-plugins');
fs.mkdirSync(emptyPlugins, { recursive: true });

after(() => {
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
});

/** Gọi HTTP thô để đặt/đọc được Cookie, Origin và kiểm tra Set-Cookie đầy đủ. */
function reqJson(port, method, urlPath, { body, cookie, origin, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const r = http.request({
      host: '127.0.0.1',
      port,
      path: urlPath,
      method,
      headers: {
        host: `127.0.0.1:${port}`,
        ...(cookie ? { cookie } : {}),
        ...(origin ? { origin } : {}),
        ...(payload !== undefined ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) } : {}),
        ...headers,
      },
    }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(data); } catch { /* thân rỗng (204) */ }
        resolve({ status: res.statusCode, headers: res.headers, json });
      });
    });
    r.on('error', reject);
    if (payload !== undefined) r.write(payload);
    r.end();
  });
}

function cookiePairFrom(res) {
  const raw = res.headers['set-cookie'];
  const first = Array.isArray(raw) ? raw[0] : raw;
  return first ? first.split(';')[0] : null;
}

test('AUTH_ENABLED=true: register, login cookie thật, chặn 401 REST & WS, chặn POST khác Origin, limiter 429, logout', async (t) => {
  const dataDir = path.join(root, 'run-main');
  const broker = await startBroker({ port: 0, log: () => {} });
  t.after(() => broker.close());

  const config = loadConfig({
    env: {
      PORT: '0',
      MODE: 'sim',
      MQTT_URL: `mqtt://127.0.0.1:${broker.port}`,
      DATA_DIR: dataDir,
      AUTH_ENABLED: 'true',
      AUTH_SESSION_TTL_S: '3600',
      AUTH_COOKIE_SECURE: 'false',
      PLUGINS_DISABLED: 'firestore,telegram',
    },
    contract,
  });
  const app = await startServer({ config, log: quiet, host: '127.0.0.1', pluginsDir: emptyPlugins });
  t.after(() => app.close());

  const port = app.port;
  const sameOrigin = `http://127.0.0.1:${port}`;
  const evilOrigin = 'https://evil.example';

  // 1. Chưa đăng nhập → /api/session trả user=null; state/history/led trả 401; WS bị từ chối 401
  const ss0 = await reqJson(port, 'GET', '/api/session');
  assert.equal(ss0.status, 200);
  assert.deepEqual(ss0.json, { authEnabled: true, user: null, expiresAt: null });

  assert.equal((await reqJson(port, 'GET', '/api/state')).status, 401);
  assert.equal((await reqJson(port, 'GET', '/api/history?metric=humidity&bucket=hour')).status, 401);
  assert.equal((await reqJson(port, 'POST', '/api/led/test', { body: { mode: 'auto' } })).status, 401);
  assert.equal((await reqJson(port, 'POST', '/api/led/palette', { body: {} })).status, 401);

  const ws401 = await new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { Origin: sameOrigin } });
    ws.once('unexpected-response', (_req, res) => resolve(res.statusCode));
    ws.once('open', () => { ws.terminate(); resolve(200); });
  });
  assert.equal(ws401, 401);

  // 2. Đăng ký hợp lệ (201), sai quy tắc (422), trùng tên (409), POST khác Origin (403)
  assert.equal((await reqJson(port, 'POST', '/api/auth/register', {
    body: { username: 'gv_01', password: 'MatKhau2026!' }, origin: evilOrigin,
  })).status, 403);

  assert.equal((await reqJson(port, 'POST', '/api/auth/register', {
    body: { username: 'gv_01', password: 'ngan' }, origin: sameOrigin,
  })).status, 422);

  const reg = await reqJson(port, 'POST', '/api/auth/register', {
    body: { username: 'GV_01', password: 'MatKhau2026!', role: 'admin' }, origin: sameOrigin,
  });
  assert.equal(reg.status, 201);
  assert.deepEqual(reg.json, { user: { id: 1, username: 'gv_01', role: 'user' } });

  const regB = await reqJson(port, 'POST', '/api/auth/register', {
    body: { username: 'gv_02', password: 'MatKhauUserB2026!' }, origin: sameOrigin,
  });
  assert.equal(regB.status, 201);

  const dup = await reqJson(port, 'POST', '/api/auth/register', {
    body: { username: 'gv_01', password: 'MatKhauKhac2026!' }, origin: sameOrigin,
  });
  assert.equal(dup.status, 409);
  assert.equal(dup.json.error.code, 'USERNAME_TAKEN');

  // 3. Sai 5 lần với user A (kể cả khác hoa/thường) → user A bị 429 (khóa 5 phút), còn user B cùng IP vẫn đăng nhập được
  for (let i = 0; i < 5; i++) {
    const bad = await reqJson(port, 'POST', '/api/auth/login', {
      body: { username: i % 2 === 0 ? 'gv_01' : '  GV_01 ', password: 'SaiMatKhau99!' }, origin: sameOrigin,
    });
    assert.equal(bad.status, 401);
    assert.equal(bad.json.error.message, 'Thông tin đăng nhập chưa đúng.');
  }
  const limited = await reqJson(port, 'POST', '/api/auth/login', {
    body: { username: 'gv_01', password: 'MatKhau2026!' }, origin: sameOrigin,
  });
  assert.equal(limited.status, 429);
  assert.equal(limited.json.error.code, 'RATE_LIMITED');
  const retryAfter = Number(limited.headers['retry-after']);
  assert.ok(retryAfter > 0 && retryAfter <= 300, `Retry-After phải trong cửa sổ 5 phút, nhận ${retryAfter}`);

  const loginB = await reqJson(port, 'POST', '/api/auth/login', {
    body: { username: 'gv_02', password: 'MatKhauUserB2026!' }, origin: sameOrigin,
  });
  assert.equal(loginB.status, 200);
  assert.equal(loginB.json.user?.username, 'gv_02');
  assert.ok(cookiePairFrom(loginB)?.startsWith('sc_session='));
});

test('AUTH_ENABLED=true: cookie thật mở REST & WS, chặn POST LED khác Origin, bền vững qua restart & dọn phiên hết hạn', async (t) => {
  const dataDir = path.join(root, 'run-persist');
  const broker = await startBroker({ port: 0, log: () => {} });
  t.after(() => broker.close());

  const makeCfg = () => loadConfig({
    env: {
      PORT: '0',
      MODE: 'sim',
      MQTT_URL: `mqtt://127.0.0.1:${broker.port}`,
      DATA_DIR: dataDir,
      AUTH_ENABLED: 'true',
      AUTH_SESSION_TTL_S: '3600',
      AUTH_COOKIE_SECURE: 'false',
      PLUGINS_DISABLED: 'firestore,telegram',
    },
    contract,
  });

  // Khởi động lần 1
  const app1 = await startServer({ config: makeCfg(), log: quiet, host: '127.0.0.1', pluginsDir: emptyPlugins });
  const p1 = app1.port;
  const origin1 = `http://127.0.0.1:${p1}`;

  await reqJson(p1, 'POST', '/api/auth/register', { body: { username: 'giangvien01', password: 'MatKhau2026!' }, origin: origin1 });

  const login1 = await reqJson(p1, 'POST', '/api/auth/login', { body: { username: 'giangvien01', password: 'MatKhau2026!' }, origin: origin1 });
  assert.equal(login1.status, 200);
  const rawSetCookie = Array.isArray(login1.headers['set-cookie']) ? login1.headers['set-cookie'][0] : login1.headers['set-cookie'];
  assert.match(rawSetCookie, /^sc_session=/);
  assert.match(rawSetCookie, /HttpOnly/);
  assert.match(rawSetCookie, /SameSite=Lax/);
  assert.match(rawSetCookie, /Path=\//);
  assert.doesNotMatch(rawSetCookie, /;\s*Secure\b/);
  const cookieKept = cookiePairFrom(login1);

  // Đăng nhập thêm phiên thứ 2 rồi logout phiên đó
  const login2 = await reqJson(p1, 'POST', '/api/auth/login', { body: { username: 'giangvien01', password: 'MatKhau2026!' }, origin: origin1 });
  const cookieRevoked = cookiePairFrom(login2);
  assert.notEqual(cookieKept, cookieRevoked);

  const out = await reqJson(p1, 'POST', '/api/auth/logout', { cookie: cookieRevoked, origin: origin1 });
  assert.equal(out.status, 204);
  const clearHdr = Array.isArray(out.headers['set-cookie']) ? out.headers['set-cookie'][0] : out.headers['set-cookie'];
  assert.match(clearHdr, /Max-Age=0/);

  // Phiên còn hạn mở được /api/state, /api/history, /ws; POST khác Origin bị 403
  assert.equal((await reqJson(p1, 'GET', '/api/state', { cookie: cookieKept })).status, 200);
  assert.equal((await reqJson(p1, 'GET', '/api/history?metric=humidity&bucket=hour', { cookie: cookieKept })).status, 200);
  assert.equal((await reqJson(p1, 'POST', '/api/led/test', { body: { mode: 'auto' }, cookie: cookieKept, origin: 'https://evil.example' })).status, 403);
  // POST cùng Origin vượt qua requireAuth (nhận 409 DEVICE_OFFLINE do không có thiết bị, không phải 401)
  assert.equal((await reqJson(p1, 'POST', '/api/led/test', { body: { mode: 'auto' }, cookie: cookieKept, origin: origin1 })).status, 409);

  // WebSocket có cookie hợp lệ → mở thành công và nhận hello
  const wsHello = await new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${p1}/ws`, { headers: { Origin: origin1, Cookie: cookieKept } });
    ws.once('message', (raw) => { ws.terminate(); resolve(JSON.parse(raw.toString())); });
    ws.once('error', reject);
  });
  assert.equal(wsHello.type, 'hello');

  // Chèn 1 phiên đã hết hạn vào DB để kiểm tra login xóa phiên hết hạn
  const dbPath = path.join(dataDir, 'auth-sim.sqlite');
  assert.ok(fs.existsSync(dbPath));
  const rawDb = new DatabaseSync(dbPath);
  rawDb.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)').run('expired_dummy_hash', 1, 1);
  rawDb.close();

  // Tắt server rồi bật lại trên cùng DATA_DIR
  await app1.close();
  const app2 = await startServer({ config: makeCfg(), log: quiet, host: '127.0.0.1', pluginsDir: emptyPlugins });
  t.after(() => app2.close());
  const p2 = app2.port;
  const origin2 = `http://127.0.0.1:${p2}`;

  // Cookie còn hạn vẫn dùng được; cookie đã logout bị 401
  const ssKept = await reqJson(p2, 'GET', '/api/session', { cookie: cookieKept });
  assert.equal(ssKept.json.user?.username, 'giangvien01');
  assert.equal((await reqJson(p2, 'GET', '/api/state', { cookie: cookieKept })).status, 200);
  assert.equal((await reqJson(p2, 'GET', '/api/state', { cookie: cookieRevoked })).status, 401);

  // Đăng nhập lại bằng tài khoản cũ → thành công và dọn luôn bản ghi hết hạn trong DB
  const relogin = await reqJson(p2, 'POST', '/api/auth/login', { body: { username: 'giangvien01', password: 'MatKhau2026!' }, origin: origin2 });
  assert.equal(relogin.status, 200);

  const checkDb = new DatabaseSync(dbPath);
  try {
    const expiredRow = checkDb.prepare('SELECT 1 FROM sessions WHERE token_hash = ?').get('expired_dummy_hash');
    assert.equal(expiredRow, undefined);
  } finally {
    checkDb.close();
  }
});

test('AUTH_ENABLED=true: mở DB lỗi phải dừng khởi động, không âm thầm cho qua', async () => {
  const blockedPath = path.join(root, 'not-a-dir');
  fs.writeFileSync(blockedPath, 'file-chặn-thư-mục');
  const config = loadConfig({
    env: {
      PORT: '0',
      MODE: 'sim',
      DATA_DIR: blockedPath,
      AUTH_ENABLED: 'true',
      PLUGINS_DISABLED: 'firestore,telegram',
    },
    contract,
  });
  await assert.rejects(() => startServer({ config, log: quiet, host: '127.0.0.1', pluginsDir: emptyPlugins }));
});

test('AUTH_ENABLED=true: pluginRoutes đứng trước requireAuth — /api/telegram/* trả 403 (không bật nhầm 401) và Bearer token hoạt động không cần cookie', async (t) => {
  const adminToken = 'k9Zq-auth-http-admin-token-1234';
  const dbFile = path.join(root, 'tg-guard-auth.sqlite');
  const config = loadConfig({
    env: {
      PORT: '0',
      MODE: 'sim',
      AUTH_ENABLED: 'true',
      TELEGRAM_BOT_TOKEN: '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw0',
      TELEGRAM_BOT_USERNAME: 'SmartClassroomTestBot',
      TELEGRAM_ADMIN_TOKEN: adminToken,
      DATA_DIR: path.join(root, 'tg-guard-data'),
    },
    contract,
  });
  const authService = createAuthService({ file: dbFile, ttlS: 3600 });
  t.after(() => authService.close());
  const bus = createBus(quiet);
  const state = createState({ bus });
  const app = createApp({ config, log: quiet, state, authService });
  const tgRouter = Router();
  tgRouter.use(telegramAdminGuard({ config, log: quiet }));
  tgRouter.get('/subscribers', (_req, res) => res.json({ ok: true }));
  app.mountPlugin('telegram', tgRouter);

  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise((r) => server.close(r)));
  const port = server.address().port;

  // Chưa đăng nhập → 403 FORBIDDEN từ telegramAdminGuard (không bị requireAuth chặn 401)
  const noAuth = await reqJson(port, 'GET', '/api/telegram/subscribers');
  assert.equal(noAuth.status, 403);
  assert.equal(noAuth.json.error.code, 'FORBIDDEN');

  // Bearer token đúng → 200 kể cả không có cookie phiên
  const withToken = await reqJson(port, 'GET', '/api/telegram/subscribers', {
    headers: { authorization: `Bearer ${adminToken}` },
  });
  assert.equal(withToken.status, 200);
  assert.deepEqual(withToken.json, { ok: true });
});
