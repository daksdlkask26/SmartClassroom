// API quản lý người nhận Telegram (/api/telegram/*): lớp bảo vệ (ai được gọi) và nghiệp vụ (duyệt, từ chối, tạm dừng, xoá).
// Chạy qua ứng dụng Express thật + plugin thật + Telegram giả, gọi bằng http.request để đặt được header Host / Origin.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Router } from 'express';
import { loadConfig, readContract } from '../src/config.js';
import { createBus } from '../src/core/bus.js';
import { createState } from '../src/core/state.js';
import { createApp } from '../src/http/app.js';
import { safeEqual } from '../src/http/middleware/telegram-admin.js';
import { loadPlugins } from '../src/plugins/index.js';
import { register } from '../src/plugins/telegram.js';
import { sleep } from '../src/services/telegram/client.js';
import { createFakeTelegram, until } from './helpers/fake-telegram.js';

const contract = readContract();
const TOKEN = '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw0';
const ADMIN_TOKEN = 'k9Zq-example-admin-token-1234';
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-tg-admin-'));
const logs = [];
const log = {
  error: (...a) => logs.push(['error', a.join(' ')]), warn: (...a) => logs.push(['warn', a.join(' ')]),
  info: (...a) => logs.push(['info', a.join(' ')]), debug() {}, child() { return log; },
};
const open = [];
after(async () => {
  for (const o of open) await o.close();
  fs.rmSync(root, { recursive: true, force: true });
});

let n = 0;
async function boot({ env = {}, contract: c = contract } = {}) {
  const dir = path.join(root, `run-${++n}`);
  const config = loadConfig({
    env: { TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_BOT_USERNAME: 'SmartClassroomTestBot', DATA_DIR: dir, ...env }, contract: c,
  });
  const bus = createBus(log);
  const state = createState({ bus });
  const app = createApp({ config, log, state });
  const router = Router();
  app.mountPlugin('telegram', router);
  const fake = createFakeTelegram();
  const handle = await register({ bus, state, config, log, http: router, createClient: fake.createClient, wait: (ms, s) => sleep(1, s) });
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;

  /** Gọi API; host / origin / headers tuỳ chỉnh để thử các kiểu truy cập khác nhau. */
  const call = (method, p, { body, host = `127.0.0.1:${port}`, origin, headers = {}, raw } = {}) => new Promise((resolve, reject) => {
    const payload = raw ?? (body === undefined ? undefined : JSON.stringify(body));
    const r = http.request({
      host: '127.0.0.1', port, path: p, method,
      headers: {
        host, ...(origin ? { origin } : {}),
        ...(payload !== undefined ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) } : {}),
        ...headers,
      },
    }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(data); } catch { /* không phải JSON */ }
        resolve({ status: res.statusCode, json });
      });
    });
    r.on('error', reject);
    if (payload !== undefined) r.write(payload);
    r.end();
  });

  const ctx = {
    port, fake, handle, call, dir,
    file: () => JSON.parse(fs.readFileSync(path.join(dir, 'telegram-sim-sc-01.json'), 'utf8')),
    /** Người dùng gửi /start và chờ bot trả lời (tức là yêu cầu đã được ghi). */
    async request(chatId, from = { id: chatId, first_name: 'Nguyễn', last_name: 'Văn An', username: 'vanan_21' }) {
      const before = fake.sent.length;
      fake.push({ text: '/start', chatId, extra: { from } });
      await until(() => fake.sent.length > before, `yêu cầu của ${chatId}`);
    },
    async close() { await handle.close(); await new Promise((r) => server.close(r)); },
  };
  open.push(ctx);
  await until(() => fake.count('getUpdates') > 0, 'bắt đầu polling');
  return ctx;
}

const FORBIDDEN = { error: { code: 'FORBIDDEN', message: 'Chỉ quản trị viên được dùng chức năng này' } };

// ---------- Ai được gọi ----------
test('từ chính máy chủ (loopback + Host localhost): xem được danh sách; kiểu dữ liệu đúng, chat ID là chuỗi', async () => {
  const { call, request } = await boot();
  await request(482916037);
  for (const host of [undefined, 'localhost:3000', '[::1]:3000']) {
    const r = await call('GET', '/api/telegram/subscribers', { host });
    assert.equal(r.status, 200, String(host));
  }
  const r = await call('GET', '/api/telegram/subscribers');
  assert.deepEqual(r.json.limits, { pendingMin: 30, pendingMax: 25, subscribersMax: 20 });
  assert.equal(typeof r.json.now, 'string');
  assert.deepEqual(r.json.subscribers, []);
  assert.deepEqual(r.json.pending.map((p) => [p.chatId, p.name, p.username]), [['482916037', 'Nguyễn Văn An', 'vanan_21']]);
  assert.ok(Date.parse(r.json.pending[0].expiresAt) - Date.parse(r.json.pending[0].requestedAt) === 30 * 60_000);
});

test('KHÔNG từ chính máy chủ thì 403 (cùng một kiểu lỗi): Host là IP mạng LAN, qua proxy / tunnel, tên miền lạ (DNS rebinding)', async () => {
  const { call } = await boot();
  const bad = [
    { host: '192.168.1.20:3000' },                                // bạn cùng lớp mở http://<ip-laptop>:3000
    { host: 'evil.example:3000' },                                  // DNS rebinding: tên lạ trỏ về 127.0.0.1
    { headers: { 'x-forwarded-for': '203.0.113.9' } },              // qua proxy / tunnel (VS Code port forwarding, ngrok…)
    { headers: { forwarded: 'for=203.0.113.9' } },
    { headers: { 'x-real-ip': '203.0.113.9' } },
  ];
  for (const opts of bad) {
    const r = await call('GET', '/api/telegram/subscribers', opts);
    assert.equal(r.status, 403, JSON.stringify(opts));
    assert.deepEqual(r.json, FORBIDDEN);
  }
});

test('chống CSRF: yêu cầu ghi phải là POST JSON; Origin (nếu có) phải trùng Host', async () => {
  const { call, port, request } = await boot();
  await request(111);
  const same = `http://127.0.0.1:${port}`;
  assert.equal((await call('GET', '/api/telegram/subscribers', { origin: same })).status, 200);
  assert.equal((await call('GET', '/api/telegram/subscribers', { origin: 'https://evil.example' })).status, 403);
  assert.equal((await call('GET', '/api/telegram/subscribers', { origin: 'not a url' })).status, 403);

  const body = { chatId: '111' };
  assert.equal((await call('POST', '/api/telegram/approve', { body, origin: 'https://evil.example' })).status, 403);
  assert.equal((await call('POST', '/api/telegram/approve', { raw: 'chatId=111', headers: { 'content-type': 'application/x-www-form-urlencoded' } })).status, 403);
  assert.equal((await call('POST', '/api/telegram/approve', { raw: '{"chatId":"111"}', headers: { 'content-type': 'text/plain' } })).status, 403);
  for (const method of ['PUT', 'DELETE', 'PATCH']) assert.equal((await call(method, '/api/telegram/remove', { body })).status, 403, method);
  assert.equal((await call('POST', '/api/telegram/approve', { body, origin: same })).status, 200); // đúng nguồn thì được
});

test('đã đặt TELEGRAM_ADMIN_TOKEN: chỉ token đúng được vào (kể cả từ chính máy chủ); sai quá 5 lần thì khoá tạm (429)', async () => {
  const { call } = await boot({ env: { TELEGRAM_ADMIN_TOKEN: ADMIN_TOKEN } });
  const url = '/api/telegram/subscribers';
  assert.equal((await call('GET', url)).status, 403); // loopback không còn là lối tắt
  assert.equal((await call('GET', url, { headers: { authorization: 'Bearer sai' } })).status, 403);
  assert.equal((await call('GET', url, { headers: { authorization: `Basic ${ADMIN_TOKEN}` } })).status, 403);
  const ok = await call('GET', url, { headers: { authorization: `Bearer ${ADMIN_TOKEN}` } });
  assert.equal(ok.status, 200);
  assert.deepEqual(Object.keys(ok.json).sort(), ['limits', 'now', 'pending', 'subscribers']);
  // token đúng nhưng từ máy khác (Host LAN) vẫn được: đó là mục đích của token
  assert.equal((await call('GET', url, { host: '192.168.1.20:3000', headers: { authorization: `Bearer ${ADMIN_TOKEN}` } })).status, 200);

  const { call: call2 } = await boot({ env: { TELEGRAM_ADMIN_TOKEN: ADMIN_TOKEN } });
  const statuses = [];
  for (let i = 0; i < 7; i++) statuses.push((await call2('GET', url, { headers: { authorization: `Bearer sai-${i}` } })).status);
  assert.deepEqual(statuses, [403, 403, 403, 403, 403, 429, 429]);
  const locked = await call2('GET', url, { headers: { authorization: `Bearer ${ADMIN_TOKEN}` } });
  assert.equal(locked.status, 429); // đang khoá: token đúng cũng chưa vào được, để không dò được token trong lúc bị khoá
  assert.equal(locked.json.error.code, 'TOO_MANY_REQUESTS');
});

test('AUTH_ENABLED=true (ID 8 bật) mà chưa có phiên quản trị: từ chính máy chủ cũng KHÔNG đủ; token vẫn dùng được', async () => {
  const { call } = await boot({ env: { AUTH_ENABLED: 'true' } });
  assert.equal((await call('GET', '/api/telegram/subscribers')).status, 403);
  const withToken = await boot({ env: { AUTH_ENABLED: 'true', TELEGRAM_ADMIN_TOKEN: ADMIN_TOKEN } });
  assert.equal((await withToken.call('GET', '/api/telegram/subscribers', { headers: { authorization: `Bearer ${ADMIN_TOKEN}` } })).status, 200);
});

test('so sánh token thời gian cố định: đúng / sai / khác độ dài / rỗng', () => {
  assert.equal(safeEqual(ADMIN_TOKEN, ADMIN_TOKEN), true);
  assert.equal(safeEqual(ADMIN_TOKEN, `${ADMIN_TOKEN}x`), false);
  assert.equal(safeEqual('', ADMIN_TOKEN), false);
  assert.equal(safeEqual('a', 'b'), false);
});

test('người không phải quản trị không dò được đường dẫn nào có thật: mọi đường dưới /api/telegram đều 403; quản trị gọi đường lạ thì 404 chuẩn', async () => {
  const { call } = await boot();
  for (const p of ['/api/telegram/subscribers', '/api/telegram/khong-co', '/api/telegram/']) {
    assert.deepEqual((await call('GET', p, { host: '192.168.1.20:3000' })).json, FORBIDDEN, p);
  }
  const admin = await call('GET', '/api/telegram/khong-co');
  assert.equal(admin.status, 404);
  assert.equal(admin.json.error.code, 'NOT_FOUND');
});

test('chưa có TELEGRAM_BOT_TOKEN (plugin tắt): /api/telegram/* không tồn tại (404), website coi như bot chưa bật', async () => {
  const dir = path.join(root, 'no-bot');
  const config = loadConfig({ env: { DATA_DIR: dir }, contract });
  const bus = createBus(log);
  const state = createState({ bus });
  const app = createApp({ config, log, state });
  const plugins = await loadPlugins({ bus, state, config, log, mountHttp: app.mountPlugin });
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/telegram/subscribers`);
  assert.equal(res.status, 404);
  assert.equal((await res.json()).error.code, 'NOT_FOUND');
  await plugins.closeAll();
  await new Promise((r) => server.close(r));
});

// ---------- Nghiệp vụ ----------
test('luồng đầy đủ qua API: kiểm tra mã → duyệt (kèm ghi chú) → bot nhắn người dùng → tạm dừng / bật lại → xoá', async () => {
  const { call, fake, request, file } = await boot();
  await request(482916037);
  const sent0 = fake.sent.length;

  const look = await call('GET', '/api/telegram/lookup/482916037');
  assert.equal(look.status, 200);
  assert.equal(look.json.pending.name, 'Nguyễn Văn An');

  const approve = await call('POST', '/api/telegram/approve', { body: { chatId: '482916037', label: '  SV An · 21CNTT1  ' } });
  assert.equal(approve.status, 200);
  assert.equal(approve.json.notified, true);
  assert.deepEqual([approve.json.subscriber.status, approve.json.subscriber.label, approve.json.subscriber.name], ['active', 'SV An · 21CNTT1', 'Nguyễn Văn An']);
  assert.equal(fake.sent.at(-1).chatId, '482916037');
  assert.equal(fake.sent.at(-1).text, '[GIẢ LẬP] Tài khoản của bạn đã đăng ký nhận cảnh báo độ ẩm thành công.');
  assert.equal(fake.sent.length, sent0 + 1);

  const list = (await call('GET', '/api/telegram/subscribers')).json;
  assert.deepEqual(list.pending, []);
  assert.deepEqual(list.subscribers.map((s) => [s.chatId, s.status, s.label]), [['482916037', 'active', 'SV An · 21CNTT1']]);
  assert.equal(file().subscribers['482916037'].label, 'SV An · 21CNTT1'); // đã lưu ra file

  assert.equal((await call('POST', '/api/telegram/pause', { body: { chatId: '482916037' } })).json.subscriber.status, 'paused');
  assert.equal((await call('POST', '/api/telegram/resume', { body: { chatId: '482916037' } })).json.subscriber.status, 'active');
  assert.equal(fake.sent.length, sent0 + 1); // tạm dừng / bật lại không nhắn

  const rm = await call('POST', '/api/telegram/remove', { body: { chatId: '482916037' } });
  assert.deepEqual(rm.json, { notified: true });
  assert.match(fake.sent.at(-1).text, /Bạn đã bị gỡ khỏi danh sách nhận cảnh báo/);
  assert.deepEqual((await call('GET', '/api/telegram/subscribers')).json.subscribers, []);
});

test('từ chối yêu cầu: bot báo người dùng, yêu cầu biến mất; người đó gửi /start lại thì tạo yêu cầu mới', async () => {
  const { call, fake, request } = await boot();
  await request(111);
  const rej = await call('POST', '/api/telegram/reject', { body: { chatId: '111' } });
  assert.deepEqual(rej.json, { notified: true });
  assert.match(fake.sent.at(-1).text, /Yêu cầu đăng ký của bạn đã bị từ chối/);
  assert.deepEqual((await call('GET', '/api/telegram/subscribers')).json.pending, []);
  assert.equal((await call('GET', '/api/telegram/lookup/111')).status, 404);
});

test('mã lỗi: 400 sai định dạng · 404 không có yêu cầu · 409 đã đăng ký · 404 xoá người không có; thân yêu cầu thiếu / sai kiểu', async () => {
  const { call, request } = await boot();
  await request(111);
  for (const chatId of ['abc', '', '12 3', '1'.repeat(21), '@thanh', 123456, null, undefined, { $ne: 1 }, ['1']]) {
    const r = await call('POST', '/api/telegram/approve', { body: { chatId } });
    // số nguyên hợp lệ (123456) được chấp nhận về mặt định dạng nhưng không có yêu cầu → 404; còn lại là 400
    assert.equal(r.status, chatId === 123456 ? 404 : 400, JSON.stringify(chatId));
  }
  assert.equal((await call('POST', '/api/telegram/approve', { body: {} })).status, 400);
  assert.equal((await call('POST', '/api/telegram/approve', { raw: '[]' })).status, 400);
  assert.equal((await call('GET', '/api/telegram/lookup/abc')).status, 400);

  const none = await call('POST', '/api/telegram/approve', { body: { chatId: '999' } });
  assert.deepEqual([none.status, none.json.error.code], [404, 'NO_PENDING']);
  assert.equal((await call('POST', '/api/telegram/reject', { body: { chatId: '999' } })).json.error.code, 'NO_PENDING');

  await call('POST', '/api/telegram/approve', { body: { chatId: '111' } });
  const dup = await call('POST', '/api/telegram/approve', { body: { chatId: '111' } });
  assert.deepEqual([dup.status, dup.json.error.code], [409, 'ALREADY_REGISTERED']);
  assert.equal((await call('GET', '/api/telegram/lookup/111')).json.error.code, 'ALREADY_REGISTERED');
  assert.equal((await call('POST', '/api/telegram/remove', { body: { chatId: '999' } })).json.error.code, 'NOT_FOUND');
  assert.equal((await call('POST', '/api/telegram/pause', { body: { chatId: '999' } })).status, 404);
  assert.equal((await call('POST', '/api/telegram/resume', { body: { chatId: '999' } })).status, 404);
});

test('đủ số người nhận tối đa (subscribersMax) thì chặn duyệt thêm, báo rõ; xoá bớt thì duyệt tiếp được', async () => {
  const small = structuredClone(contract);
  small.telegram.subscribersMax = 1;
  const { call, request } = await boot({ contract: small });
  await request(1);
  await request(2);
  assert.equal((await call('POST', '/api/telegram/approve', { body: { chatId: '1' } })).status, 200);
  const full = await call('POST', '/api/telegram/approve', { body: { chatId: '2' } });
  assert.deepEqual([full.status, full.json.error.code], [409, 'LIMIT']);
  assert.match(full.json.error.message, /Đã đủ 1 người nhận/);
  assert.equal((await call('GET', '/api/telegram/lookup/2')).status, 200); // yêu cầu vẫn còn nguyên
  await call('POST', '/api/telegram/remove', { body: { chatId: '1' } });
  assert.equal((await call('POST', '/api/telegram/approve', { body: { chatId: '2' } })).status, 200);
});

test('duyệt thành công dù người dùng đã chặn bot: notified=false để web báo "chưa nhắn được", người đó vẫn nằm trong danh sách', async () => {
  const { call, fake, request } = await boot();
  await request(111);
  const { err } = await import('./helpers/fake-telegram.js');
  fake.fail('sendMessage', (a) => (a.chatId === '111' ? err('forbidden') : null));
  const r = await call('POST', '/api/telegram/approve', { body: { chatId: '111' } });
  assert.equal(r.status, 200);
  assert.equal(r.json.notified, false);
  assert.equal((await call('GET', '/api/telegram/subscribers')).json.subscribers.length, 1);
});

test('tên Telegram có thẻ HTML được trả về nguyên chữ (đã làm sạch ký tự lừa), không bị diễn giải; không lộ token bot', async () => {
  const { call, request } = await boot();
  await request(111, { id: 111, first_name: '‮Giảng viên', last_name: '<img src=x onerror=alert(1)>', username: 'giangvien_that' });
  const raw = await call('GET', '/api/telegram/subscribers');
  assert.equal(raw.json.pending[0].name, 'Giảng viên <img src=x onerror=alert(1)>');
  assert.ok(!JSON.stringify(raw.json).includes(TOKEN.split(':')[1]));
});

test('log quản lý chỉ ghi chat ID rút gọn; từ chối truy cập được ghi log kèm địa chỉ nguồn', async () => {
  const { call, request } = await boot();
  logs.length = 0;
  await request(482916037);
  await call('POST', '/api/telegram/approve', { body: { chatId: '482916037' } });
  await call('GET', '/api/telegram/subscribers', { host: '192.168.1.20:3000' });
  const all = logs.map((l) => l[1]).join('\n');
  assert.ok(all.includes('Đã duyệt người nhận: chat …6037'));
  assert.ok(!all.includes('482916037'));
  assert.ok(logs.some((l) => l[0] === 'warn' && /Từ chối truy cập quản lý Telegram \(không phải từ máy chủ\) từ 127\.0\.0\.1/.test(l[1])));
});
