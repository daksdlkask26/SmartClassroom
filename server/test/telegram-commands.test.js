import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readContract } from '../src/config.js';
import {
  createReplyThrottle, handleUpdate, isPreApproved, MAX_QUERY_AGE_S, parseCommand,
} from '../src/services/telegram/commands.js';
import { createTelegramStore } from '../src/services/telegram/store.js';

const contract = readContract();
const BOT = 'SmartClassroom16Bot';
const NOW = new Date('2026-11-26T07:30:20.000Z');
const MIN = 60_000;
const log = { warn() {}, info() {}, debug() {}, error() {} };
const latest = {
  receivedAt: '2026-11-26T07:30:00.000Z', seq: 1, temperature: 27.5, humidity: 64.5, co2: 850,
  sensors: { dht22: 'ok', mq135: 'ok' }, levels: {}, levelsSource: 'server',
};
const state = { latest: () => latest, device: () => ({ online: true, reason: 'telemetry' }) };

function setup({ allowedChatIds = [], contract: c = contract, throttle } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-tg-cmd-'));
  const store = createTelegramStore({ dir, mode: 'sim', deviceId: 'sc-01', log });
  const run = (text, { chat = { id: 111, type: 'private' }, from, date = NOW.getTime() / 1000, extra = {}, now = NOW } = {}) => handleUpdate(
    { update_id: 1, message: { message_id: 1, date, chat, ...(from === undefined ? {} : { from }), ...(text === undefined ? {} : { text }), ...extra } },
    { store, state, contract: c, botUsername: BOT, allowedChatIds, now, throttle },
  );
  /** Người dùng được duyệt (như khi quản trị viên bấm Duyệt). */
  const approve = (id = 111) => {
    store.request(String(id), { requestedAt: NOW.toISOString(), expiresAt: new Date(NOW.getTime() + 30 * MIN).toISOString(), name: 'An', username: null });
    store.approve(String(id), { now: NOW.toISOString() });
  };
  return { store, run, approve, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('parseCommand: /doam, /doam@TenBot (không phân biệt hoa thường), bot khác, chữ thường', () => {
  assert.deepEqual(parseCommand('/doam', BOT), { name: 'doam', forOtherBot: false });
  assert.deepEqual(parseCommand('/DoAm@smartclassroom16bot', BOT), { name: 'doam', forOtherBot: false });
  assert.deepEqual(parseCommand('/trangthai ngay', BOT), { name: 'trangthai', forOtherBot: false });
  assert.deepEqual(parseCommand('/doam@OtherBot', BOT), { name: 'doam', forOtherBot: true });
  assert.equal(parseCommand('doam', BOT), null);
  assert.equal(parseCommand(undefined, BOT), null);
  assert.equal(parseCommand('/doamxyz', BOT).name, 'doamxyz');
});

test('danh sách duyệt sẵn: để trống thì không ai được duyệt sẵn', () => {
  assert.equal(isPreApproved([], 999), false);
  assert.equal(isPreApproved(['111'], 111), true);
  assert.equal(isPreApproved(['111'], '222'), false);
});

test('/start lần đầu: tạo yêu cầu chờ duyệt (chưa phải người nhận), trả mã chat ID, giờ hết hạn tính từ lúc gửi', () => {
  const { store, run, cleanup } = setup();
  const sentAt = NOW.getTime() / 1000 - 90; // gửi cách đây 90 giây
  const r = run('/start', { date: sentAt, from: { id: 111, first_name: 'Nguyễn', last_name: 'Văn An', username: 'vanan_21' } });
  assert.equal(r.action, 'start-new');
  assert.equal(r.changed, true);
  assert.equal(r.chatId, '111');
  assert.equal(r.text, 'Mã chat ID của bạn: <b>111</b>\nGửi mã này cho quản trị viên trong 30 phút để được duyệt nhận cảnh báo.');
  assert.equal(store.state('111', NOW.getTime()), 'pending');
  assert.deepEqual(store.activeSubscribers(), []); // CHƯA nhận cảnh báo
  const p = store.getPending('111', NOW.getTime());
  assert.equal(p.name, 'Nguyễn Văn An');
  assert.equal(p.username, 'vanan_21');
  assert.equal(Date.parse(p.expiresAt), sentAt * 1000 + 30 * MIN);
  cleanup();
});

test('/start khi đang chờ: nhắc lại mã và số phút còn lại, KHÔNG kéo dài thêm giờ, không đổi dữ liệu', () => {
  const { store, run, cleanup } = setup();
  run('/start');
  const before = store.getPending('111', NOW.getTime()).expiresAt;
  const later = new Date(NOW.getTime() + 9 * MIN + 10_000);
  const again = run('/start', { date: later.getTime() / 1000, now: later });
  assert.equal(again.action, 'start-pending');
  assert.equal(again.changed, false);
  assert.equal(again.text, 'Yêu cầu của bạn đang chờ duyệt (còn 21 phút).\nMã chat ID của bạn: <b>111</b>');
  assert.equal(store.getPending('111', later.getTime()).expiresAt, before);
  cleanup();
});

test('hàng chờ đầy (pendingMax): người mới nhận "thử lại sau", người đã chờ không bị đẩy ra; chỗ trống thì vào được', () => {
  const small = structuredClone(contract);
  small.telegram.pendingMax = 2;
  const { store, run, cleanup } = setup({ contract: small });
  assert.equal(run('/start', { chat: { id: 1, type: 'private' } }).action, 'start-new');
  assert.equal(run('/start', { chat: { id: 2, type: 'private' } }).action, 'start-new');
  const full = run('/start', { chat: { id: 3, type: 'private' } });
  assert.equal(full.action, 'start-full');
  assert.equal(full.text, 'Hàng chờ đang đầy. Hãy thử lại sau vài phút.');
  assert.equal(full.changed, false);
  assert.deepEqual(store.pendingList(NOW.getTime()).map((p) => p.chatId), ['1', '2']);
  store.reject('1');
  assert.equal(run('/start', { chat: { id: 3, type: 'private' } }).action, 'start-new');
  cleanup();
});

test('/start cũ đã quá hạn từ lúc gửi (gửi lúc bot tắt): không tạo yêu cầu chết, bảo gửi lại', () => {
  const { store, run, cleanup } = setup();
  const r = run('/start', { date: NOW.getTime() / 1000 - 31 * 60 });
  assert.equal(r.action, 'start-expired');
  assert.equal(r.text, 'Yêu cầu đăng ký đã hết hạn. Gửi /start để thử lại.');
  assert.equal(store.pendingCount(NOW.getTime()), 0);
  // còn trong hạn dù đã cũ hơn 2 phút: vẫn tạo, giờ hết hạn tính từ lúc gửi
  assert.equal(run('/start', { date: NOW.getTime() / 1000 - 10 * 60 }).action, 'start-new');
  cleanup();
});

test('đã được duyệt: /start báo đã đăng ký; /stop TẠM DỪNG (vẫn trong danh sách); /start lại thì bật lại ngay, không cần duyệt', () => {
  const { store, run, approve, cleanup } = setup();
  approve();
  assert.equal(run('/start').text, 'Bạn đã đăng ký nhận cảnh báo rồi.\nGửi /stop nếu muốn tạm dừng.');

  const stop = run('/stop');
  assert.equal(stop.action, 'stop-paused');
  assert.equal(stop.changed, true);
  assert.equal(stop.text, 'Đã tạm dừng nhận cảnh báo.\nGửi /start để nhận lại.');
  assert.equal(store.state('111', NOW.getTime()), 'paused');
  assert.equal(store.subscriberCount(), 1);
  assert.deepEqual(store.activeSubscribers(), []);

  assert.equal(run('/stop').action, 'stop-already');
  const back = run('/start');
  assert.equal(back.action, 'start-resumed');
  assert.equal(back.text, 'Đã bật lại nhận cảnh báo độ ẩm.');
  assert.equal(store.state('111', NOW.getTime()), 'active');
  cleanup();
});

test('/stop khi đang chờ duyệt thì huỷ yêu cầu; /stop khi chưa đăng ký thì báo chưa đăng ký', () => {
  const { store, run, cleanup } = setup();
  const none = run('/stop');
  assert.equal(none.action, 'stop-none');
  assert.equal(none.changed, false);
  assert.match(none.text, /^Bạn chưa đăng ký nhận cảnh báo\./);

  run('/start', { chat: { id: 222, type: 'private' } });
  const cancel = run('/stop', { chat: { id: 222, type: 'private' }, date: NOW.getTime() / 1000 + 61, now: new Date(NOW.getTime() + 61_000) });
  assert.equal(cancel.action, 'stop-cancelled');
  assert.equal(store.pendingCount(NOW.getTime()), 0);
  cleanup();
});

test('người trong danh sách duyệt sẵn: /start vào thẳng danh sách nhận, không qua hàng chờ', () => {
  const { store, run, cleanup } = setup({ allowedChatIds: ['111'] });
  const r = run('/start', { from: { id: 111, first_name: 'Cô', last_name: 'Lan', username: 'colan' } });
  assert.equal(r.action, 'start-approved');
  assert.equal(r.text, 'Tài khoản của bạn đã đăng ký nhận cảnh báo độ ẩm thành công.');
  assert.equal(store.state('111', NOW.getTime()), 'active');
  assert.equal(store.getSubscriber('111').name, 'Cô Lan');
  assert.equal(store.pendingCount(NOW.getTime()), 0);
  // người không có trong danh sách vẫn phải chờ duyệt
  assert.equal(run('/start', { chat: { id: 222, type: 'private' } }).action, 'start-new');
  cleanup();
});

test('người chưa được duyệt không xem được số liệu: cả 4 lệnh chỉ nhắc đăng ký (hoặc nhắc mã chat ID nếu đang chờ)', () => {
  const { run, cleanup } = setup();
  for (const cmd of ['/doam', '/nhietdo', '/khongkhi', '/trangthai']) {
    const r = run(cmd, { chat: { id: Number(`9${cmd.length}`), type: 'private' } });
    assert.equal(r.action, 'not-approved', cmd);
    assert.match(r.text, /Gửi \/start để đăng ký/);
    for (const secret of ['64,5', '27,5', '850']) assert.ok(!r.text.includes(secret), `${cmd} lộ ${secret}`);
  }
  run('/start');
  const waiting = run('/doam', { date: NOW.getTime() / 1000 + 61, now: new Date(NOW.getTime() + 61_000) });
  assert.equal(waiting.action, 'not-approved');
  assert.match(waiting.text, /đang chờ duyệt \(còn 29 phút\)/);
  assert.match(waiting.text, /<b>111<\/b>/);
  assert.ok(!waiting.text.includes('64,5'));
  cleanup();
});

test('người đã duyệt (kể cả đang tạm dừng) hỏi được cả 4 lệnh số liệu', () => {
  const { run, approve, cleanup } = setup();
  approve();
  assert.equal(run('/doam').text, '<b>Độ ẩm</b>: 64,5 %\n🟢 TỐT · Trong ngưỡng 30–85 %\nCập nhật lúc 14:30');
  assert.match(run('/nhietdo').text, /^<b>Nhiệt độ<\/b>: 27,5 °C\n🟢 TỐT/);
  assert.match(run('/khongkhi').text, /^<b>CO₂ ước lượng<\/b>: 850 ppm\n\n🟢 TỐT/);
  assert.match(run('/trangthai').text, /^Thiết bị <b>TRỰC TUYẾN<\/b>\n\n<b>Độ ẩm<\/b>: 64,5 % → 🟢 TỐT/);
  run('/stop');
  assert.equal(run('/doam').action, 'doam'); // tạm dừng cảnh báo chứ không mất quyền hỏi
  cleanup();
});

test('lệnh hỏi số liệu gửi từ lâu (> 120 giây, ví dụ lúc backend tắt) bị bỏ qua, không trả số liệu lệch thời điểm', () => {
  const { run, approve, cleanup } = setup();
  approve();
  assert.equal(run('/doam', { date: NOW.getTime() / 1000 - MAX_QUERY_AGE_S - 1 }), null);
  assert.equal(run('/doam', { date: NOW.getTime() / 1000 - MAX_QUERY_AGE_S + 1 }).action, 'doam');
  cleanup();
});

test('lệnh lạ, chữ thường, tin không phải chữ (ảnh, nhãn dán): trả hướng dẫn đủ 6 lệnh', () => {
  const { run, cleanup } = setup();
  let id = 500;
  for (const r of [run('/abc'), run('chào bot', { chat: { id: id++, type: 'private' } }), run(undefined, { chat: { id: id++, type: 'private' }, extra: { sticker: { file_id: 'x' } } })]) {
    assert.equal(r.action, 'help');
    for (const c of ['/start', '/stop', '/trangthai', '/doam', '/nhietdo', '/khongkhi']) assert.ok(r.text.includes(c), c);
  }
  cleanup();
});

test('chat nhóm: chỉ nhắc mở chat riêng khi có lệnh của bot này; tin thường hoặc lệnh bot khác thì im lặng; không đăng ký được', () => {
  const { store, run, cleanup } = setup();
  const group = { id: -100123, type: 'supergroup' };
  assert.equal(run('/start', { chat: group }).action, 'group');
  assert.equal(store.pendingCount(NOW.getTime()), 0);
  assert.equal(run('xin chào', { chat: group }), null);
  assert.equal(run('/doam@OtherBot', { chat: group }), null);
  assert.equal(run('/doam@OtherBot'), null); // chat riêng nhưng gọi bot khác
  cleanup();
});

test('bỏ qua tin do bot khác gửi, và tin có người gửi khác chat (không phải chat riêng thật)', () => {
  const { store, run, cleanup } = setup();
  assert.equal(run('/start', { from: { id: 111, is_bot: true } }), null);
  assert.equal(run('/start', { from: { id: 999, first_name: 'Lạ' } }), null);
  assert.equal(store.pendingCount(NOW.getTime()), 0);
  cleanup();
});

test('tên giả bằng ký tự đảo chiều bị làm sạch ngay khi nhận; username sai dạng bị bỏ', () => {
  const { store, run, cleanup } = setup();
  run('/start', { from: { id: 111, first_name: '‮Giảng viên', last_name: '<b>THẬT</b>', username: 'có dấu cách' } });
  const p = store.getPending('111', NOW.getTime());
  assert.equal(p.name, 'Giảng viên <b>THẬT</b>');
  assert.equal(p.username, null);
  cleanup();
});

test('người đã biết đổi tên: cập nhật vào danh sách và báo "có đổi" để lưu file', () => {
  const { store, run, approve, cleanup } = setup();
  approve();
  const r = run('/doam', { from: { id: 111, first_name: 'An', last_name: 'Mới', username: 'an_moi' } });
  assert.equal(r.changed, true);
  assert.equal(store.getSubscriber('111').name, 'An Mới');
  assert.equal(store.getSubscriber('111').username, 'an_moi');
  assert.equal(run('/doam', { from: { id: 111, first_name: 'An', last_name: 'Mới', username: 'an_moi' } }).changed, false);
  cleanup();
});

test('giới hạn tin trả lời cho người CHƯA duyệt: mỗi chat một tin mỗi phút; người đã duyệt không bị giới hạn', () => {
  const throttle = createReplyThrottle({ windowMs: 60_000 });
  const { store, run, approve, cleanup } = setup({ throttle });
  assert.equal(run('/abc').action, 'help');
  const second = run('/abc', { date: NOW.getTime() / 1000 + 5, now: new Date(NOW.getTime() + 5000) });
  assert.equal(second.action, 'throttled');
  assert.equal(second.text, null);
  const spam = run('/start', { date: NOW.getTime() / 1000 + 6, now: new Date(NOW.getTime() + 6000) });
  assert.equal(spam.text, null);
  assert.equal(store.pendingCount(NOW.getTime()), 0); // bị giới hạn thì cũng không tạo yêu cầu
  const after = new Date(NOW.getTime() + 61_000);
  assert.equal(run('/start', { date: after.getTime() / 1000, now: after }).action, 'start-new');

  approve(222);
  for (let i = 0; i < 5; i++) assert.equal(run('/doam', { chat: { id: 222, type: 'private' }, date: NOW.getTime() / 1000 + i, now: new Date(NOW.getTime() + i * 1000) }).action, 'doam');
  cleanup();
});

test('/start sau khi khởi động lại (đọc lại file) vẫn nhận ra người đã chờ và người đã được duyệt', async () => {
  const { store, run, approve, cleanup } = setup();
  run('/start', { chat: { id: 1, type: 'private' } });
  approve(2);
  await store.save();
  const reloaded = createTelegramStore({ dir: path.dirname(store.file), mode: 'sim', deviceId: 'sc-01', log });
  reloaded.load();
  const ask = (id, text = '/start') => handleUpdate(
    { update_id: 2, message: { message_id: 2, date: NOW.getTime() / 1000 + 61, chat: { id, type: 'private' }, text } },
    { store: reloaded, state, contract, botUsername: BOT, allowedChatIds: [], now: new Date(NOW.getTime() + 61_000) },
  );
  assert.equal(ask(1).action, 'start-pending');
  assert.equal(ask(2).action, 'start-active');
  cleanup();
});
