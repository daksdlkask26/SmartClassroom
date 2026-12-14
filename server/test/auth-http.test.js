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
import { createWsServer, WS_CLOSE_AUTH_EXPIRED } from '../src/ws/server.js';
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

test('AUTH_ENABLED=true, không đặt TELEGRAM_ADMIN_TOKEN: chỉ phiên admin thật vào được /api/telegram/*; cấp/hạ quyền có hiệu lực ngay', async (t) => {
  const config = loadConfig({
    env: {
      PORT: '0',
      MODE: 'sim',
      AUTH_ENABLED: 'true',
      TELEGRAM_BOT_TOKEN: '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw0',
      TELEGRAM_BOT_USERNAME: 'SmartClassroomTestBot',
      DATA_DIR: path.join(root, 'tg-admin-role-data'),
    },
    contract,
  });
  const authService = createAuthService({ file: path.join(root, 'tg-admin-role.sqlite'), ttlS: 3600 });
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
  const origin = `http://127.0.0.1:${port}`;

  const login = async (username, password) => {
    const res = await reqJson(port, 'POST', '/api/auth/login', { body: { username, password }, origin });
    assert.equal(res.status, 200);
    return { cookie: cookiePairFrom(res), user: res.json.user };
  };
  const tg = (cookie) => reqJson(port, 'GET', '/api/telegram/subscribers', { cookie });

  await authService.register('gv_user', 'MatKhauUser2026');
  await authService.createAdmin('gv_admin', 'MatKhauAdmin2026');

  // Không đăng nhập (kể cả gọi từ chính máy chủ) và user thường đều 403
  assert.equal((await tg(null)).status, 403);
  const userSession = await login('gv_user', 'MatKhauUser2026');
  assert.equal(userSession.user.role, 'user');
  const asUser = await tg(userSession.cookie);
  assert.equal(asUser.status, 403);
  assert.equal(asUser.json.error.code, 'FORBIDDEN');

  // Admin tạo bằng CLI: /api/session báo role admin và vào được API quản lý
  const adminSession = await login('GV_ADMIN', 'MatKhauAdmin2026');
  assert.equal(adminSession.user.role, 'admin');
  const ss = await reqJson(port, 'GET', '/api/session', { cookie: adminSession.cookie });
  assert.equal(ss.json.user.role, 'admin');
  const asAdmin = await tg(adminSession.cookie);
  assert.equal(asAdmin.status, 200);
  assert.deepEqual(asAdmin.json, { ok: true });

  // Cấp quyền cho user đang đăng nhập: yêu cầu kế tiếp cùng cookie được vào, không cần đăng nhập lại
  authService.setRole('gv_user', 'admin');
  assert.equal((await tg(userSession.cookie)).status, 200);
  // Hạ quyền: bị chặn lại ngay
  authService.setRole('gv_user', 'user');
  assert.equal((await tg(userSession.cookie)).status, 403);
});

/** Mở WebSocket, thu thập tin nhắn nhận được và trả promise đợi đóng (code, reason). */
function openTrackedWs(port, { cookie, origin }) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, {
      headers: {
        Origin: origin,
        ...(cookie ? { Cookie: cookie } : {}),
      },
    });
    const messages = [];
    let resolved = false;
    const closed = new Promise((resClose) => {
      ws.once('close', (code, reasonBuf) => resClose({ code, reason: reasonBuf.toString('utf8') }));
    });
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString('utf8'));
      messages.push(msg);
      if (!resolved && msg.type === 'hello') {
        resolved = true;
        resolve({ ws, messages, closed });
      }
    });
    ws.once('unexpected-response', (_req, res) => {
      if (!resolved) {
        resolved = true;
        reject(new Error(`HTTP_${res.statusCode}`));
      }
    });
    ws.once('error', (err) => {
      if (!resolved) {
        resolved = true;
        reject(err);
      }
    });
  });
}

function sampleReading(seq) {
  return {
    seq,
    ts: new Date().toISOString(),
    temperature: 26.5,
    humidity: 58,
    co2: 620,
    co2Status: 'ok',
    levels: { temperature: 'normal', humidity: 'normal', co2: 'normal' },
    levelsSource: 'server',
  };
}

test('U3-WS: AUTH_SESSION_TTL_S ngắn — socket đóng đúng hạn với mã 4401 và không nhận thêm reading', async (t) => {
  const dataDir = path.join(root, 'run-ws-ttl');
  const broker = await startBroker({ port: 0, log: () => {} });
  t.after(() => broker.close());

  const config = loadConfig({
    env: {
      PORT: '0',
      MODE: 'sim',
      MQTT_URL: `mqtt://127.0.0.1:${broker.port}`,
      DATA_DIR: dataDir,
      AUTH_ENABLED: 'true',
      AUTH_SESSION_TTL_S: '2',
      AUTH_COOKIE_SECURE: 'false',
      PLUGINS_DISABLED: 'firestore,telegram',
    },
    contract,
  });
  const app = await startServer({ config, log: quiet, host: '127.0.0.1', pluginsDir: emptyPlugins });
  t.after(() => app.close());

  const origin = `http://127.0.0.1:${app.port}`;
  await reqJson(app.port, 'POST', '/api/auth/register', { body: { username: 'gv_ttl', password: 'MatKhau2026!' }, origin });
  const login = await reqJson(app.port, 'POST', '/api/auth/login', { body: { username: 'gv_ttl', password: 'MatKhau2026!' }, origin });
  assert.equal(login.status, 200);
  const cookie = cookiePairFrom(login);

  const client = await openTrackedWs(app.port, { cookie, origin });
  t.after(() => client.ws.terminate());

  // Còn hạn → nhận reading bình thường
  const firstReading = new Promise((resolve) => {
    client.ws.on('message', (raw) => {
      const m = JSON.parse(raw.toString('utf8'));
      if (m.type === 'reading' && m.data.seq === 1) resolve(m);
    });
  });
  app.bus.emit('reading', sampleReading(1));
  await firstReading;

  // Chờ hết TTL 2s → đóng với mã 4401 ("phiên hết hạn")
  const closeInfo = await Promise.race([
    client.closed,
    new Promise((_, rej) => setTimeout(() => rej(new Error('WS không đóng đúng hạn 4401')), 5000)),
  ]);
  assert.equal(closeInfo.code, WS_CLOSE_AUTH_EXPIRED);
  assert.equal(closeInfo.code, 4401);
  assert.equal(closeInfo.reason, 'phiên hết hạn');

  // Phát thêm reading sau khi hết hạn → không nhận thêm
  app.bus.emit('reading', sampleReading(2));
  await new Promise((r) => setTimeout(r, 120));
  const readings = client.messages.filter((m) => m.type === 'reading');
  assert.equal(readings.length, 1);
  assert.equal(readings[0].data.seq, 1);

  // REST và WS upgrade mới đều bị 401
  assert.equal((await reqJson(app.port, 'GET', '/api/state', { cookie })).status, 401);
  await assert.rejects(() => openTrackedWs(app.port, { cookie, origin }), /HTTP_401/);
});

test('U3-WS: kiểm tra hạn trước mỗi lần broadcast — hết hạn theo đồng hồ thì đóng 4401, không gửi reading', async (t) => {
  let clock = 1_700_000_000_000;
  const config = loadConfig({ env: { PORT: '0', MODE: 'sim', AUTH_ENABLED: 'true' }, contract });
  const bus = createBus(quiet);
  const state = createState({ bus });
  const httpServer = http.createServer((_req, res) => res.end());
  const wsServer = createWsServer({
    server: httpServer,
    state,
    bus,
    config,
    log: quiet,
    now: () => clock,
    authorize: (req) => {
      req.auth = { user: { id: 1, username: 'gv_clock', role: 'user' }, expiresAt: clock + 60_000, tokenHash: 'hash_clock_1' };
      return true;
    },
  });
  await new Promise((r) => httpServer.listen(0, '127.0.0.1', r));
  t.after(async () => {
    await wsServer.close();
    await new Promise((r) => httpServer.close(r));
  });

  const port = httpServer.address().port;
  const origin = `http://127.0.0.1:${port}`;
  const client = await openTrackedWs(port, { origin });
  t.after(() => client.ws.terminate());

  // Đẩy đồng hồ vượt expiresAt trước khi setTimeout 60s nổ
  clock += 60_000;
  bus.emit('reading', sampleReading(99));

  const closeInfo = await client.closed;
  assert.equal(closeInfo.code, 4401);
  assert.equal(closeInfo.reason, 'phiên hết hạn');
  assert.equal(client.messages.filter((m) => m.type === 'reading').length, 0);
});

test('U3-WS: logout đóng mọi socket cùng phiên (nhiều tab), phiên khác vẫn chạy; restart không hồi sinh phiên đã logout', async (t) => {
  const dataDir = path.join(root, 'run-ws-logout-restart');
  const broker = await startBroker({ port: 0, log: () => {} });
  t.after(() => broker.close());

  const makeCfg = () => loadConfig({
    env: {
      PORT: '0',
      MODE: 'sim',
      MQTT_URL: `mqtt://127.0.0.1:${broker.port}`,
      DATA_DIR: dataDir,
      AUTH_ENABLED: 'true',
      AUTH_SESSION_TTL_S: '30',
      AUTH_COOKIE_SECURE: 'false',
      PLUGINS_DISABLED: 'firestore,telegram',
    },
    contract,
  });

  let app1 = await startServer({ config: makeCfg(), log: quiet, host: '127.0.0.1', pluginsDir: emptyPlugins });
  t.after(() => app1?.close());
  const origin1 = `http://127.0.0.1:${app1.port}`;

  await reqJson(app1.port, 'POST', '/api/auth/register', { body: { username: 'gv_tabs', password: 'MatKhau2026!' }, origin: origin1 });
  const loginA = await reqJson(app1.port, 'POST', '/api/auth/login', { body: { username: 'gv_tabs', password: 'MatKhau2026!' }, origin: origin1 });
  const loginB = await reqJson(app1.port, 'POST', '/api/auth/login', { body: { username: 'gv_tabs', password: 'MatKhau2026!' }, origin: origin1 });
  const cookieA = cookiePairFrom(loginA);
  const cookieB = cookiePairFrom(loginB);
  assert.notEqual(cookieA, cookieB);

  // 2 tab dùng phiên A, 1 tab dùng phiên B
  const tabA1 = await openTrackedWs(app1.port, { cookie: cookieA, origin: origin1 });
  const tabA2 = await openTrackedWs(app1.port, { cookie: cookieA, origin: origin1 });
  const tabB = await openTrackedWs(app1.port, { cookie: cookieB, origin: origin1 });
  t.after(() => { tabA1.ws.terminate(); tabA2.ws.terminate(); tabB.ws.terminate(); });

  // Logout phiên A → cả 2 socket phiên A đóng 4401
  const out = await reqJson(app1.port, 'POST', '/api/auth/logout', { cookie: cookieA, origin: origin1 });
  assert.equal(out.status, 204);

  const [closeA1, closeA2] = await Promise.all([tabA1.closed, tabA2.closed]);
  assert.equal(closeA1.code, 4401);
  assert.equal(closeA2.code, 4401);
  assert.equal(closeA1.reason, 'phiên hết hạn');

  // Phiên B vẫn mở và nhận được reading mới; phiên A không nhận
  const gotB = new Promise((resolve) => {
    tabB.ws.on('message', (raw) => {
      const m = JSON.parse(raw.toString('utf8'));
      if (m.type === 'reading' && m.data.seq === 7) resolve(m);
    });
  });
  app1.bus.emit('reading', sampleReading(7));
  await gotB;
  assert.equal(tabB.ws.readyState, WebSocket.OPEN);
  assert.equal(tabA1.messages.filter((m) => m.type === 'reading').length, 0);
  assert.equal(tabA2.messages.filter((m) => m.type === 'reading').length, 0);

  // Tắt server khi tabB vẫn đang mở (xác nhận dọn timer & socket gọn) rồi bật lại cùng DATA_DIR
  await app1.close();
  app1 = null;
  const app2 = await startServer({ config: makeCfg(), log: quiet, host: '127.0.0.1', pluginsDir: emptyPlugins });
  t.after(() => app2.close());
  const origin2 = `http://127.0.0.1:${app2.port}`;

  // Phiên A đã logout không dùng lại được cho cả REST lẫn WS
  assert.equal((await reqJson(app2.port, 'GET', '/api/state', { cookie: cookieA })).status, 401);
  await assert.rejects(() => openTrackedWs(app2.port, { cookie: cookieA, origin: origin2 }), /HTTP_401/);

  // Phiên B còn hạn vẫn dùng lại bình thường
  assert.equal((await reqJson(app2.port, 'GET', '/api/state', { cookie: cookieB })).status, 200);
  const tabBReconnected = await openTrackedWs(app2.port, { cookie: cookieB, origin: origin2 });
  tabBReconnected.ws.terminate();
  assert.equal(tabBReconnected.messages[0].type, 'hello');
});

test('POST /api/auth/password: 401/403/422, đổi mật khẩu đóng WS phiên khác (4401), giữ phiên hiện tại & dùng chung limiter 429', async (t) => {
  const dataDir = path.join(root, 'run-change-pw');
  const broker = await startBroker({ port: 0, log: () => {} });
  t.after(() => broker.close());

  const config = loadConfig({
    env: {
      PORT: '0',
      MODE: 'sim',
      MQTT_URL: `mqtt://127.0.0.1:${broker.port}`,
      DATA_DIR: dataDir,
      AUTH_ENABLED: 'true',
      AUTH_SESSION_TTL_S: '60',
      AUTH_COOKIE_SECURE: 'false',
      PLUGINS_DISABLED: 'firestore,telegram',
    },
    contract,
  });
  const app = await startServer({ config, log: quiet, host: '127.0.0.1', pluginsDir: emptyPlugins });
  t.after(() => app.close());

  const origin = `http://127.0.0.1:${app.port}`;
  const evilOrigin = 'https://evil.example';
  await reqJson(app.port, 'POST', '/api/auth/register', { body: { username: 'gv_cpw', password: 'MatKhauCu2026!' }, origin });

  const loginA = await reqJson(app.port, 'POST', '/api/auth/login', { body: { username: 'gv_cpw', password: 'MatKhauCu2026!' }, origin });
  const loginB = await reqJson(app.port, 'POST', '/api/auth/login', { body: { username: 'gv_cpw', password: 'MatKhauCu2026!' }, origin });
  const cookieA = cookiePairFrom(loginA);
  const cookieB = cookiePairFrom(loginB);

  // 1. Chưa đăng nhập → 401 UNAUTHORIZED; khác Origin → 403 FORBIDDEN
  const unauth = await reqJson(app.port, 'POST', '/api/auth/password', {
    body: { currentPassword: 'MatKhauCu2026!', newPassword: 'MatKhauMoi2026!' }, origin,
  });
  assert.equal(unauth.status, 401);
  assert.equal(unauth.json.error.code, 'UNAUTHORIZED');

  const crossOrigin = await reqJson(app.port, 'POST', '/api/auth/password', {
    body: { currentPassword: 'MatKhauCu2026!', newPassword: 'MatKhauMoi2026!' }, cookie: cookieA, origin: evilOrigin,
  });
  assert.equal(crossOrigin.status, 403);

  // Mở WS cho phiên A (hiện tại) và 2 WS cho phiên B (thiết bị khác)
  const wsA = await openTrackedWs(app.port, { cookie: cookieA, origin });
  const wsB1 = await openTrackedWs(app.port, { cookie: cookieB, origin });
  const wsB2 = await openTrackedWs(app.port, { cookie: cookieB, origin });
  t.after(() => { wsA.ws.terminate(); wsB1.ws.terminate(); wsB2.ws.terminate(); });

  // 2. Sai mật khẩu hiện tại → 401 INVALID_CREDENTIALS; sai quy tắc / trùng mật khẩu cũ → 422 VALIDATION_ERROR
  const wrongCur = await reqJson(app.port, 'POST', '/api/auth/password', {
    body: { currentPassword: 'SaiMatKhau99!', newPassword: 'MatKhauMoi2026!' }, cookie: cookieA, origin,
  });
  assert.equal(wrongCur.status, 401);
  assert.equal(wrongCur.json.error.code, 'INVALID_CREDENTIALS');

  const weakNew = await reqJson(app.port, 'POST', '/api/auth/password', {
    body: { currentPassword: 'MatKhauCu2026!', newPassword: 'ngan' }, cookie: cookieA, origin,
  });
  assert.equal(weakNew.status, 422);
  assert.equal(weakNew.json.error.code, 'VALIDATION_ERROR');

  const sameNew = await reqJson(app.port, 'POST', '/api/auth/password', {
    body: { currentPassword: 'MatKhauCu2026!', newPassword: 'MatKhauCu2026!' }, cookie: cookieA, origin,
  });
  assert.equal(sameNew.status, 422);
  assert.equal(sameNew.json.error.code, 'VALIDATION_ERROR');

  // 3. Đổi mật khẩu hợp lệ → 204; wsB1 & wsB2 đóng mã 4401; cookieB 401; cookieA + wsA vẫn sống
  const ok = await reqJson(app.port, 'POST', '/api/auth/password', {
    body: { currentPassword: 'MatKhauCu2026!', newPassword: 'MatKhauMoi2026!' }, cookie: cookieA, origin,
  });
  assert.equal(ok.status, 204);

  const [closeB1, closeB2] = await Promise.all([wsB1.closed, wsB2.closed]);
  assert.equal(closeB1.code, 4401);
  assert.equal(closeB2.code, 4401);
  assert.equal(closeB1.reason, 'phiên hết hạn');
  assert.equal((await reqJson(app.port, 'GET', '/api/state', { cookie: cookieB })).status, 401);
  assert.equal((await reqJson(app.port, 'GET', '/api/state', { cookie: cookieA })).status, 200);

  const gotA = new Promise((resolve) => {
    wsA.ws.on('message', (raw) => {
      const m = JSON.parse(raw.toString('utf8'));
      if (m.type === 'reading' && m.data.seq === 15) resolve(m);
    });
  });
  app.bus.emit('reading', sampleReading(15));
  await gotA;
  assert.equal(wsA.ws.readyState, WebSocket.OPEN);
  assert.equal(wsB1.messages.filter((m) => m.type === 'reading').length, 0);

  // 4. Đăng nhập lại: mật khẩu cũ bị 401, mật khẩu mới 200
  const oldLogin = await reqJson(app.port, 'POST', '/api/auth/login', {
    body: { username: 'gv_cpw', password: 'MatKhauCu2026!' }, origin,
  });
  assert.equal(oldLogin.status, 401);

  const newLogin = await reqJson(app.port, 'POST', '/api/auth/login', {
    body: { username: 'gv_cpw', password: 'MatKhauMoi2026!' }, origin,
  });
  assert.equal(newLogin.status, 200);

  // 5. Dùng chung limiter đăng nhập sai: sai 5 lần ở /api/auth/password → khóa 429 cả /password lẫn /login
  for (let i = 0; i < 5; i++) {
    const bad = await reqJson(app.port, 'POST', '/api/auth/password', {
      body: { currentPassword: 'KhongDung123!', newPassword: 'MatKhauThu32026!' }, cookie: cookieA, origin,
    });
    assert.equal(bad.status, 401);
  }
  const ratePw = await reqJson(app.port, 'POST', '/api/auth/password', {
    body: { currentPassword: 'MatKhauMoi2026!', newPassword: 'MatKhauThu32026!' }, cookie: cookieA, origin,
  });
  assert.equal(ratePw.status, 429);
  assert.equal(ratePw.json.error.code, 'RATE_LIMITED');
  assert.ok(Number(ratePw.headers['retry-after']) > 0);

  const rateLogin = await reqJson(app.port, 'POST', '/api/auth/login', {
    body: { username: 'gv_cpw', password: 'MatKhauMoi2026!' }, origin,
  });
  assert.equal(rateLogin.status, 429);
});
