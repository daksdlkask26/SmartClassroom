import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTelegramStore } from '../src/services/telegram/store.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-tg-store-'));
after(() => fs.rmSync(root, { recursive: true, force: true }));
const warnings = [];
const log = { warn: (m) => warnings.push(m), info() {}, debug() {}, error() {} };
const fresh = (opts = {}) => {
  const dir = fs.mkdtempSync(path.join(root, 'd-'));
  return { dir, store: createTelegramStore({ dir, mode: 'sim', deviceId: 'sc-01', log, ...opts }) };
};

const T0 = Date.parse('2026-11-26T07:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();
const MIN = 60_000;
const req = (store, id, { at = T0, name = 'Nguyễn Văn An', username = 'vanan_21', min = 30 } = {}) => store.request(id, {
  requestedAt: iso(at), expiresAt: iso(at + min * MIN), name, username,
});

test('chưa có file: danh sách trống, offset 0; tên file theo MODE và DEVICE_ID', () => {
  const { dir, store } = fresh();
  store.load();
  assert.equal(store.file, path.join(dir, 'telegram-sim-sc-01.json'));
  assert.deepEqual(store.subscribers(), []);
  assert.deepEqual(store.pendingList(T0), []);
  assert.equal(store.offset, 0);
  assert.equal(store.state('1', T0), null);
});

test('yêu cầu → chờ duyệt → duyệt: đúng trạng thái ở từng bước, giữ tên / username, không còn trong hàng chờ', () => {
  const { store } = fresh();
  req(store, 111);
  assert.equal(store.state('111', T0), 'pending');
  assert.equal(store.pendingCount(T0), 1);
  assert.deepEqual(store.pendingList(T0).map((p) => [p.chatId, p.name, p.username]), [['111', 'Nguyễn Văn An', 'vanan_21']]);

  const sub = store.approve('111', { now: iso(T0 + 5 * MIN), label: 'SV An · 21CNTT1' });
  assert.equal(sub.status, 'active');
  assert.equal(sub.label, 'SV An · 21CNTT1');
  assert.equal(sub.name, 'Nguyễn Văn An');
  assert.equal(sub.lastAlertAt, null);
  assert.equal(store.state('111', T0), 'active');
  assert.equal(store.pendingCount(T0), 0);
  assert.equal(store.subscriberCount(), 1);
  assert.equal(store.approve('111', { now: iso(T0) }), null); // duyệt lần hai: không còn yêu cầu
});

test('yêu cầu quá hạn: không còn tính là chờ duyệt, không duyệt được, expireDue trả lại để báo người dùng', () => {
  const { store } = fresh();
  req(store, 111, { at: T0 });
  req(store, 222, { at: T0 + 10 * MIN });
  const at = T0 + 31 * MIN; // yêu cầu của 111 hết hạn lúc T0+30, của 222 lúc T0+40
  assert.equal(store.state('111', at), null);
  assert.equal(store.state('222', at), 'pending');
  assert.equal(store.pendingCount(at), 1);
  assert.equal(store.approve('111', { now: iso(at) }), null);

  const due = store.expireDue(at);
  assert.deepEqual(due.map((d) => d.chatId), ['111']);
  assert.deepEqual(store.expireDue(at), []);
  assert.equal(store.pendingCount(T0), 1);
  // đúng giờ hết hạn thì đã hết hạn (không kéo dài thêm)
  assert.equal(store.state('222', T0 + 40 * MIN), null);
});

test('từ chối / tự huỷ yêu cầu; duyệt sẵn (grant) vào thẳng danh sách và bỏ yêu cầu đang chờ', () => {
  const { store } = fresh();
  req(store, 111);
  assert.equal(store.reject('111').chatId, '111');
  assert.equal(store.reject('111'), null);
  assert.equal(store.state('111', T0), null);

  req(store, 222);
  const g = store.grant('222', { now: iso(T0), name: 'Cô Lan', username: 'colan' });
  assert.equal(g.status, 'active');
  assert.equal(store.pendingCount(T0), 0);
  assert.equal(store.state('222', T0), 'active');
});

test('tạm dừng, bật lại, xoá; người tạm dừng không nằm trong activeSubscribers nhưng vẫn trong subscribers', () => {
  const { store } = fresh();
  for (const id of [1, 2]) { req(store, id); store.approve(String(id), { now: iso(T0) }); }
  assert.equal(store.pause('1'), true);
  assert.equal(store.pause('1'), false); // đã tạm dừng rồi
  assert.equal(store.state('1', T0), 'paused');
  assert.deepEqual(store.activeSubscribers().map((s) => s.chatId), ['2']);
  assert.deepEqual(store.subscribers().map((s) => [s.chatId, s.status]), [['1', 'paused'], ['2', 'active']]);
  assert.equal(store.resume('1'), true);
  assert.equal(store.resume('1'), false);
  assert.equal(store.remove('2').chatId, '2');
  assert.equal(store.remove('2'), null);
  assert.equal(store.pause('999'), false);
});

test('ghi nhận cảnh báo; cập nhật tên / username khi người dùng đổi (chỉ báo "có đổi" khi thật sự đổi)', () => {
  const { store } = fresh();
  req(store, 111);
  store.approve('111', { now: iso(T0) });
  store.markAlerted('111', iso(T0 + 30 * MIN));
  assert.equal(store.getSubscriber('111').lastAlertAt, iso(T0 + 30 * MIN));

  assert.equal(store.touch('111', { name: 'Nguyễn Văn An', username: 'vanan_21' }), false);
  assert.equal(store.touch('111', { name: 'An Nguyễn', username: 'vanan_21' }), true);
  assert.equal(store.touch('111', { name: 'An Nguyễn', username: null }), true);
  assert.equal(store.getSubscriber('111').name, 'An Nguyễn');
  assert.equal(store.getSubscriber('111').username, null);
  assert.equal(store.touch('999', { name: 'x' }), false); // người lạ: không tạo bản ghi
});

test('tên giả bằng ký tự đảo chiều / điều khiển bị làm sạch; username sai dạng bị bỏ; ghi chú tối đa 60 ký tự', () => {
  const { store } = fresh();
  store.request('111', {
    requestedAt: iso(T0), expiresAt: iso(T0 + 30 * MIN),
    name: '‮Giảng​ viên\u0007   <b>THẬT</b>\n', username: 'có dấu cách',
  });
  const p = store.getPending('111', T0);
  assert.equal(p.name, 'Giảng viên <b>THẬT</b>'); // thẻ HTML giữ nguyên chữ (phía hiển thị phải thoát), ký tự lừa đã bỏ
  assert.equal(p.username, null);

  store.request('222', { requestedAt: iso(T0), expiresAt: iso(T0 + 30 * MIN), name: 'x'.repeat(200), username: 'ok_name' });
  assert.equal(store.getPending('222', T0).name.length, 64);
  const sub = store.approve('222', { now: iso(T0), label: 'g'.repeat(100) });
  assert.equal(sub.label.length, 60);
});

test('offset chỉ tăng, không lùi', () => {
  const { store } = fresh();
  store.setOffset(10);
  store.setOffset(5);
  assert.equal(store.offset, 10);
});

test('lưu rồi đọc lại (khởi động lại): giữ người nhận, trạng thái, ghi chú, giờ cảnh báo, hàng chờ, offset; không còn file tạm', async () => {
  const { dir, store } = fresh();
  req(store, 111); store.approve('111', { now: iso(T0 + MIN), label: 'Tổ kỹ thuật' });
  req(store, 222); store.approve('222', { now: iso(T0 + 2 * MIN) });
  store.markAlerted('222', iso(T0 + 30 * MIN));
  store.pause('222');
  req(store, 333, { name: 'Lê Hoàng Cường', username: null });
  store.setOffset(77);
  await store.save();

  const again = createTelegramStore({ dir, mode: 'sim', deviceId: 'sc-01', log });
  again.load();
  assert.equal(again.offset, 77);
  assert.deepEqual(again.subscribers().map((s) => [s.chatId, s.status, s.label, s.lastAlertAt]), [
    ['111', 'active', 'Tổ kỹ thuật', null],
    ['222', 'paused', '', iso(T0 + 30 * MIN)],
  ]);
  assert.deepEqual(again.pendingList(T0).map((p) => [p.chatId, p.name, p.username]), [['333', 'Lê Hoàng Cường', null]]);
  assert.deepEqual(fs.readdirSync(dir), ['telegram-sim-sc-01.json']);
  assert.equal(JSON.parse(fs.readFileSync(again.file, 'utf8')).v, 2);
});

test('file phiên bản 1 (trước khi có duyệt): mọi người nhận cũ thành "đang nhận", hàng chờ trống, giữ giờ cảnh báo và offset', () => {
  const { store } = fresh();
  fs.writeFileSync(store.file, JSON.stringify({
    v: 1, deviceId: 'sc-01', mode: 'sim', nextUpdateOffset: 9,
    subscribers: {
      111: { subscribedAt: iso(T0), lastAlertAt: null },
      222: { subscribedAt: iso(T0), lastAlertAt: iso(T0 + 30 * MIN) },
    },
  }));
  warnings.length = 0;
  store.load();
  assert.equal(warnings.length, 0);
  assert.equal(store.offset, 9);
  assert.deepEqual(store.subscribers().map((s) => [s.chatId, s.status, s.name, s.username, s.lastAlertAt]), [
    ['111', 'active', '', null, null],
    ['222', 'active', '', null, iso(T0 + 30 * MIN)],
  ]);
  assert.deepEqual(store.pendingList(T0), []);
});

test('nhiều lần save liền nhau chỉ ghi một lần, với nội dung mới nhất', async () => {
  const { store } = fresh();
  const spy = fs.promises.writeFile;
  let writes = 0;
  fs.promises.writeFile = async (...a) => { writes++; return spy(...a); };
  try {
    store.grant('1', { now: iso(T0) });
    const a = store.save();
    store.grant('2', { now: iso(T0) });
    const b = store.save();
    store.grant('3', { now: iso(T0) });
    store.save();
    await Promise.all([a, b, store.flush()]);
  } finally {
    fs.promises.writeFile = spy;
  }
  assert.equal(writes, 1);
  assert.equal(Object.keys(JSON.parse(fs.readFileSync(store.file, 'utf8')).subscribers).length, 3);
});

test('sim và live dùng file riêng', async () => {
  const { dir, store } = fresh();
  store.grant('111', { now: iso(T0) });
  await store.save();
  const live = createTelegramStore({ dir, mode: 'live', deviceId: 'sc-01', log });
  live.load();
  assert.deepEqual(live.subscribers(), []);
  assert.notEqual(live.file, store.file);
});

test('quyền file 0600, thư mục dữ liệu 0700 (máy dùng chung không đọc được chat ID); file .bak cũng 0600', { skip: process.platform === 'win32' }, async () => {
  const dir = path.join(root, 'perm', 'data');
  const store = createTelegramStore({ dir, mode: 'sim', deviceId: 'sc-01', log });
  store.grant('111', { now: iso(T0), name: 'An' });
  await store.save();
  assert.equal(fs.statSync(store.file).mode & 0o777, 0o600);
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700);

  // file cũ quyền 664 được ghi lại thành 0600 ở lần lưu kế tiếp
  fs.chmodSync(store.file, 0o664);
  store.grant('222', { now: iso(T0) });
  await store.save();
  assert.equal(fs.statSync(store.file).mode & 0o777, 0o600);

  fs.writeFileSync(store.file, '{ hỏng');
  fs.chmodSync(store.file, 0o664);
  createTelegramStore({ dir, mode: 'sim', deviceId: 'sc-01', log }).load();
  assert.equal(fs.statSync(`${store.file}.bak`).mode & 0o777, 0o600);
});

test('file hỏng / sai thiết bị / người nhận hoặc yêu cầu sai dạng / phiên bản lạ: đổi thành .bak, bắt đầu trống, không ném lỗi', () => {
  const ok = { subscribedAt: iso(T0), lastAlertAt: null };
  const bad = [
    '{ hỏng',
    JSON.stringify({ v: 1, deviceId: 'sc-02', nextUpdateOffset: 0, subscribers: {} }),
    JSON.stringify({ v: 1, deviceId: 'sc-01', nextUpdateOffset: 0, subscribers: { '@thanh': ok } }),
    JSON.stringify({ v: 2, deviceId: 'sc-01', nextUpdateOffset: 0, subscribers: {} }), // v2 mà thiếu pending
    JSON.stringify({ v: 2, deviceId: 'sc-01', nextUpdateOffset: 0, subscribers: {}, pending: { 12: { requestedAt: 'x', expiresAt: 'y' } } }),
    JSON.stringify({ v: 3, deviceId: 'sc-01', nextUpdateOffset: 0, subscribers: {}, pending: {} }),
  ];
  for (const body of bad) {
    const { dir, store } = fresh();
    fs.writeFileSync(store.file, body);
    warnings.length = 0;
    store.load();
    assert.deepEqual(store.subscribers(), []);
    assert.deepEqual(store.pendingList(T0), []);
    assert.ok(fs.existsSync(path.join(dir, 'telegram-sim-sc-01.json.bak')), body);
    assert.ok(warnings.some((w) => /\.bak/.test(w)));
  }
});
