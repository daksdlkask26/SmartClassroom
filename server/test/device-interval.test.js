// Kiểm thử đổi chu kỳ gửi telemetry tạm trên RAM (contract 0.5.0: config/cmd, POST /api/device/interval, sim-esp32.js).
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mqtt from 'mqtt';
import { loadConfig, readContract } from '../src/config.js';
import { createBus } from '../src/core/bus.js';
import { createState } from '../src/core/state.js';
import { createApp } from '../src/http/app.js';
import { parseIntervalBody } from '../src/http/routes/device.js';
import { startServer } from '../src/server.js';
import { startBroker } from '../scripts/dev-broker.js';
import { effectiveStaleAfterS } from '../../frontend/js/core/connection.js';

const SERVER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const quiet = { error() {}, warn() {}, info() {}, debug() {}, child() { return quiet; } };
const contract = readContract();
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-interval-test-'));
const emptyPlugins = path.join(root, 'empty-plugins');
fs.mkdirSync(emptyPlugins, { recursive: true });

after(() => {
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
});

function reqJson(port, method, urlPath, { body, cookie, origin } = {}) {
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
      },
    }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(data); } catch { /* rỗng */ }
        resolve({ status: res.statusCode, headers: res.headers, json });
      });
    });
    r.on('error', reject);
    if (payload !== undefined) r.write(payload);
    r.end();
  });
}

test('parseIntervalBody chỉ nhận số nguyên trong danh sách timing.intervalOptionsS và fastIntervalMaxS = 900', () => {
  const allowed = contract.timing.intervalOptionsS;
  assert.deepEqual(allowed, [5, 10, 15, 20, 30, 60]);
  assert.equal(contract.timing.fastIntervalMaxS, 900);
  for (const n of allowed) {
    assert.deepEqual(parseIntervalBody({ intervalS: n }, allowed), {
      ok: true,
      intervalS: n,
      cmd: { v: 1, intervalS: n },
    });
  }
  for (const bad of [undefined, null, {}, { intervalS: 0 }, { intervalS: -5 }, { intervalS: 7 }, { intervalS: 5.5 }, { intervalS: '10' }, { intervalS: true }]) {
    const r = parseIntervalBody(bad, allowed);
    assert.equal(r.ok, false);
    assert.equal(r.status, 422);
    assert.equal(r.code, 'INVALID_INTERVAL');
  }
});

test('effectiveStaleAfterS giữ tối thiểu 90s cho 5–30s và nâng thành 180s khi chọn 60s', () => {
  assert.equal(effectiveStaleAfterS(5, 90), 90);
  assert.equal(effectiveStaleAfterS(10, 90), 90);
  assert.equal(effectiveStaleAfterS(30, 90), 90);
  assert.equal(effectiveStaleAfterS(60, 90), 180);
  assert.equal(effectiveStaleAfterS(null, 90), 90);
  assert.equal(effectiveStaleAfterS(undefined, 90), 90);
  assert.equal(effectiveStaleAfterS(NaN, 120), 120);
  assert.equal(effectiveStaleAfterS(60, 120), 180);
});

test('POST /api/device/interval: 503 MQTT_DOWN khi publishConfigCmd lỗi', async (t) => {
  const config = loadConfig({ env: { PORT: '0', MODE: 'sim', AUTH_ENABLED: 'false' }, contract });
  const bus = createBus(quiet);
  const state = createState({ bus });
  state.applyStatus({ v: 1, online: true, intervalS: 30 });
  const app = createApp({
    config,
    log: quiet,
    state,
    publishConfigCmd: async () => { throw new Error('MQTT_DOWN'); },
  });
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise((r) => server.close(r)));

  const res = await reqJson(server.address().port, 'POST', '/api/device/interval', { body: { intervalS: 10 } });
  assert.equal(res.status, 503);
  assert.equal(res.json.error.code, 'MQTT_DOWN');
});

test('POST /api/device/interval: 401/403/409/422/202, gửi đúng topic config/cmd không retained và không tự giả state.device.intervalS', async (t) => {
  const dataDir = path.join(root, 'run-interval-auth');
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
      PLUGINS_DISABLED: 'firestore,telegram',
    },
    contract,
  });
  assert.equal(config.topics.configCmd, 'smartclassroom/sc-01/config/cmd');

  const app = await startServer({ config, log: quiet, host: '127.0.0.1', pluginsDir: emptyPlugins });
  t.after(() => app.close());

  const origin = `http://127.0.0.1:${app.port}`;
  await reqJson(app.port, 'POST', '/api/auth/register', { body: { username: 'gv_iv', password: 'MatKhau2026!' }, origin });
  const login = await reqJson(app.port, 'POST', '/api/auth/login', { body: { username: 'gv_iv', password: 'MatKhau2026!' }, origin });
  const cookie = (Array.isArray(login.headers['set-cookie']) ? login.headers['set-cookie'][0] : login.headers['set-cookie']).split(';')[0];

  // Chưa đăng nhập → 401; khác Origin → 403; sai giá trị → 422; thiết bị offline → 409
  assert.equal((await reqJson(app.port, 'POST', '/api/device/interval', { body: { intervalS: 10 }, origin })).status, 401);
  assert.equal((await reqJson(app.port, 'POST', '/api/device/interval', { body: { intervalS: 10 }, cookie, origin: 'https://evil.example' })).status, 403);
  assert.equal((await reqJson(app.port, 'POST', '/api/device/interval', { body: { intervalS: 7 }, cookie, origin })).status, 422);
  assert.equal((await reqJson(app.port, 'POST', '/api/device/interval', { body: { intervalS: 10 }, cookie, origin })).status, 409);

  // Giả lập ESP32 nối MQTT, báo online intervalS=30 và subscribe config/cmd
  const esp = await mqtt.connectAsync(`mqtt://127.0.0.1:${broker.port}`, { clientId: 'sc-01-test-esp' });
  t.after(() => esp.endAsync());
  await esp.subscribeAsync(config.topics.configCmd, { qos: 1 });
  const receivedCmd = new Promise((resolve) => {
    esp.once('message', (topic, payload, packet) => {
      resolve({ topic, json: JSON.parse(payload.toString('utf8')), retain: packet.retain });
    });
  });

  await esp.publishAsync(config.topics.status, JSON.stringify({ v: 1, online: true, intervalS: 30, ledMode: 'auto' }), { qos: 0, retain: true });
  await new Promise((r) => setTimeout(r, 120));

  const ok = await reqJson(app.port, 'POST', '/api/device/interval', { body: { intervalS: 10 }, cookie, origin });
  assert.equal(ok.status, 202);
  assert.equal(ok.json.intervalS, 10);
  assert.ok(typeof ok.json.sentAt === 'string');

  const msg = await receivedCmd;
  assert.equal(msg.topic, 'smartclassroom/sc-01/config/cmd');
  assert.deepEqual(msg.json, { v: 1, intervalS: 10 });
  assert.equal(msg.retain, false);

  // Trước khi thiết bị gửi status mới, state.device().intervalS vẫn giữ 30 (không tự giả đã đổi)
  assert.equal(app.state.device().intervalS, 30);

  // Thiết bị xác nhận qua status → state cập nhật thành 10
  await esp.publishAsync(config.topics.status, JSON.stringify({ v: 1, online: true, intervalS: 10, ledMode: 'auto' }), { qos: 0, retain: true });
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(app.state.device().intervalS, 10);
});

test('sim-esp32.js nhận config/cmd hợp lệ, phát lại status.intervalS mới và bỏ qua lệnh sai', async (t) => {
  const broker = await startBroker({ port: 0, log: () => {} });
  t.after(() => broker.close());

  const statuses = [];
  const sub = await mqtt.connectAsync(`mqtt://127.0.0.1:${broker.port}`, { clientId: 'sc-iv-observer' });
  t.after(() => sub.endAsync());
  await sub.subscribeAsync('smartclassroom/sc-iv/status', { qos: 1 });
  sub.on('message', (_topic, payload) => {
    statuses.push(JSON.parse(payload.toString('utf8')));
  });

  const sim = spawn(process.execPath, [
    'scripts/sim-esp32.js', '--url', `mqtt://127.0.0.1:${broker.port}`, '--device', 'sc-iv', '--interval', '30',
  ], { cwd: SERVER_DIR, stdio: ['ignore', 'ignore', 'ignore'], windowsHide: true });
  t.after(() => { if (sim.exitCode === null) sim.kill(); });

  const waitFor = async (pred, label, ms = 5000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (pred()) return;
      await new Promise((r) => setTimeout(r, 40));
    }
    throw new Error(`Hết giờ chờ: ${label}`);
  };

  await waitFor(() => statuses.some((s) => s.online === true && s.intervalS === 30), 'status ban đầu intervalS=30');
  await new Promise((r) => setTimeout(r, 120));

  // Gửi lệnh sai (JSON hỏng, v=2, ngoài danh sách) → bỏ qua, không đổi
  await sub.publishAsync('smartclassroom/sc-iv/config/cmd', '{bad', { qos: 1, retain: false });
  await sub.publishAsync('smartclassroom/sc-iv/config/cmd', JSON.stringify({ v: 2, intervalS: 5 }), { qos: 1, retain: false });
  await sub.publishAsync('smartclassroom/sc-iv/config/cmd', JSON.stringify({ v: 1, intervalS: 999 }), { qos: 1, retain: false });
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(statuses.at(-1).intervalS, 30);

  // Gửi lệnh hợp lệ → phát lại status với intervalS=5
  await sub.publishAsync('smartclassroom/sc-iv/config/cmd', JSON.stringify({ v: 1, intervalS: 5 }), { qos: 1, retain: false });
  await waitFor(() => statuses.some((s) => s.online === true && s.intervalS === 5), 'status mới intervalS=5');
});

test('sim-esp32.js tự quay về 30s sau --fast-max-s khi chọn chu kỳ < 30s; chu kỳ ≥ 30s (60s) không tự đổi', async (t) => {
  const broker = await startBroker({ port: 0, log: () => {} });
  t.after(() => broker.close());

  const statuses = [];
  const sub = await mqtt.connectAsync(`mqtt://127.0.0.1:${broker.port}`, { clientId: 'sc-iv-revert-obs' });
  t.after(() => sub.endAsync());
  await sub.subscribeAsync('smartclassroom/sc-rv/status', { qos: 1 });
  sub.on('message', (_topic, payload) => {
    statuses.push(JSON.parse(payload.toString('utf8')));
  });

  const sim = spawn(process.execPath, [
    'scripts/sim-esp32.js', '--url', `mqtt://127.0.0.1:${broker.port}`,
    '--device', 'sc-rv', '--interval', '30', '--fast-max-s', '1',
  ], { cwd: SERVER_DIR, stdio: ['ignore', 'ignore', 'ignore'], windowsHide: true });
  t.after(() => { if (sim.exitCode === null) sim.kill(); });

  const waitFor = async (pred, label, ms = 5000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (pred()) return;
      await new Promise((r) => setTimeout(r, 40));
    }
    throw new Error(`Hết giờ chờ: ${label}`);
  };

  await waitFor(() => statuses.some((s) => s.online === true && s.intervalS === 30), 'status ban đầu 30s');
  await new Promise((r) => setTimeout(r, 100));

  // Chọn 5s (< 30s) → lên 5s rồi sau ~1s tự quay về 30s
  await sub.publishAsync('smartclassroom/sc-rv/config/cmd', JSON.stringify({ v: 1, intervalS: 5 }), { qos: 1, retain: false });
  await waitFor(() => statuses.at(-1)?.intervalS === 5, 'đã chuyển sang 5s');
  await waitFor(() => statuses.at(-1)?.intervalS === 30, 'tự quay về 30s sau fast-max-s=1s', 4000);

  // Chọn 60s (≥ 30s) → giữ nguyên 60s, không tự quay về 30s sau 1,3s
  await sub.publishAsync('smartclassroom/sc-rv/config/cmd', JSON.stringify({ v: 1, intervalS: 60 }), { qos: 1, retain: false });
  await waitFor(() => statuses.at(-1)?.intervalS === 60, 'đã chuyển sang 60s');
  await new Promise((r) => setTimeout(r, 1300));
  assert.equal(statuses.at(-1)?.intervalS, 60);
});
