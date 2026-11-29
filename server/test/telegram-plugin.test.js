// Plugin Telegram: khởi động nền, nhận lệnh bằng long polling, lỗi Telegram, dừng sạch. Telegram giả, không gửi tin thật.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig, readContract } from '../src/config.js';
import { createBus } from '../src/core/bus.js';
import { createState } from '../src/core/state.js';
import { register } from '../src/plugins/telegram.js';
import { createTelegramClient, sleep } from '../src/services/telegram/client.js';
import { createFakeTelegram, err, until } from './helpers/fake-telegram.js';

const contract = readContract();
const TOKEN = '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw0';
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-tg-plugin-'));
after(() => fs.rmSync(root, { recursive: true, force: true }));

const logs = [];
const log = {
  error: (...a) => logs.push(['error', a.join(' ')]), warn: (...a) => logs.push(['warn', a.join(' ')]),
  info: (...a) => logs.push(['info', a.join(' ')]), debug: (...a) => logs.push(['debug', a.join(' ')]), child() { return log; },
};
const fastWait = (ms, signal) => sleep(1, signal);
let n = 0;

async function start({ fake = createFakeTelegram(), env = {}, dir = path.join(root, `run-${++n}`), createClient } = {}) {
  const config = loadConfig({
    env: { TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_BOT_USERNAME: 'SmartClassroomTestBot', DATA_DIR: dir, ...env }, contract,
  });
  const bus = createBus(log);
  const state = createState({ bus });
  const handle = await register({ bus, state, config, log, createClient: createClient ?? fake.createClient, wait: fastWait });
  const file = () => JSON.parse(fs.readFileSync(path.join(dir, `telegram-${config.mode}-sc-01.json`), 'utf8'));
  return { fake, handle, bus, state, dir, file };
}
const polling = (fake) => until(() => fake.count('getUpdates') > 0, 'bắt đầu polling');

test('không có token: plugin tự tắt, không gọi Telegram', async () => {
  logs.length = 0;
  const bus = createBus(log);
  const handle = await register({
    bus, state: createState({ bus }), config: loadConfig({ env: {}, contract }), log,
    createClient: () => { throw new Error('không được gọi'); },
  });
  assert.equal(handle, undefined);
  assert.ok(logs.some((l) => l[0] === 'info' && /TELEGRAM_BOT_TOKEN/.test(l[1])));
});

test('register trả về ngay dù Telegram treo; close huỷ được ngay', async () => {
  const fake = createFakeTelegram();
  fake.client.getMe = ({ signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(err('aborted'))));
  const t0 = Date.now();
  const { handle } = await start({ fake });
  assert.ok(Date.now() - t0 < 200, 'register chờ mạng');
  const t1 = Date.now();
  await handle.close();
  assert.ok(Date.now() - t1 < 500, 'close không huỷ được');
});

test('khởi động: mất mạng thì tự thử lại (báo warn một lần), rồi đăng ký 6 lệnh và bắt đầu nhận tin', async () => {
  const fake = createFakeTelegram();
  for (let i = 0; i < 3; i++) fake.fail('getMe', err('network'));
  logs.length = 0;
  const { handle } = await start({ fake });
  await polling(fake);
  assert.equal(fake.count('getMe'), 4);
  assert.equal(logs.filter((l) => /Chưa kết nối được Telegram/.test(l[1])).length, 1);
  const cmds = fake.calls.find((c) => c.method === 'setMyCommands').args.commands.map((c) => c.command);
  assert.deepEqual(cmds, ['start', 'stop', 'trangthai', 'doam', 'nhietdo', 'khongkhi']); // đăng ký và tổng quan trước, rồi các số đo
  await handle.close();
});

test('token sai (401): báo lỗi một lần, không polling, không gửi cảnh báo; backend vẫn chạy', async () => {
  const fake = createFakeTelegram();
  fake.fail('getMe', err('unauthorized'));
  logs.length = 0;
  const { handle, state } = await start({ fake });
  await until(() => logs.some((l) => l[0] === 'error' && /401/.test(l[1])), 'báo 401');
  state.applyReading({ receivedAt: new Date().toISOString(), seq: 1, temperature: 27, humidity: 90, co2: 800, sensors: { dht22: 'ok', mq135: 'ok' }, levels: {}, levelsSource: 'server' });
  await handle.idle();
  assert.equal(fake.count('getUpdates'), 0);
  assert.equal(fake.count('sendMessage'), 0);
  await handle.close();
});

test('tên bot trong .env khác bot thật của token: cảnh báo trong log', async () => {
  logs.length = 0;
  const { fake, handle } = await start({ fake: createFakeTelegram({ username: 'OtherNameBot' }) });
  await polling(fake);
  assert.ok(logs.some((l) => l[0] === 'warn' && /@OtherNameBot/.test(l[1])));
  await handle.close();
});

test('nhận lệnh: /start tạo yêu cầu chờ duyệt (ra file, chưa nhận cảnh báo); được duyệt thì mới xem được số liệu; offset được lưu', async () => {
  const { fake, handle, state, file } = await start();
  await polling(fake);
  fake.push({ text: '/start', chatId: 111, extra: { from: { id: 111, first_name: 'Nguyễn', last_name: 'Văn An', username: 'vanan_21' } } });
  await until(() => fake.sent.length === 1, 'trả lời /start');
  assert.equal(fake.sent[0].text, '[GIẢ LẬP] Mã chat ID của bạn: <b>111</b>\nGửi mã này cho quản trị viên trong 30 phút để được duyệt nhận cảnh báo.');
  await until(() => file().pending['111'], 'lưu yêu cầu chờ duyệt');
  assert.equal(file().pending['111'].name, 'Nguyễn Văn An');
  assert.deepEqual(file().subscribers, {}); // CHƯA phải người nhận

  state.applyReading({ receivedAt: new Date().toISOString(), seq: 1, temperature: 27.5, humidity: 64.5, co2: 850, sensors: { dht22: 'ok', mq135: 'ok' }, levels: {}, levelsSource: 'server' });
  const approved = await handle.admin.approve('111', 'SV An');
  assert.equal(approved.notified, true);
  assert.equal(fake.sent[1].text, '[GIẢ LẬP] Tài khoản của bạn đã đăng ký nhận cảnh báo độ ẩm thành công.');
  fake.push({ text: '/doam', chatId: 111 });
  await until(() => fake.sent.length === 3, 'trả lời /doam sau khi duyệt');
  assert.match(fake.sent[2].text, /^\[GIẢ LẬP\] <b>Độ ẩm<\/b>: 64,5 %\n🟢 TỐT/);
  assert.equal(file().subscribers['111'].label, 'SV An');
  await handle.close();
  assert.equal(file().nextUpdateOffset, 3); // 2 tin đã xử lý
});

test('khởi động lại: tiếp tục từ offset đã lưu, không xử lý lại tin cũ; người nhận vẫn còn', async () => {
  const dir = path.join(root, 'offset');
  const a = await start({ dir });
  await polling(a.fake);
  a.fake.push({ text: '/start', chatId: 111 });
  await until(() => a.fake.sent.length === 1, 'trả lời');
  await a.handle.close();

  const b = await start({ dir });
  await polling(b.fake);
  assert.equal(b.fake.calls.find((c) => c.method === 'getUpdates').args.offset, 2);
  assert.ok(b.file().pending['111']); // yêu cầu chờ duyệt vẫn còn sau khi khởi động lại
  await b.handle.close();
});

test('polling: 409 báo rõ "chỉ một máy" đúng một lần dù lặp lại; lỗi mạng báo warn một lần rồi tự hồi phục', async () => {
  const fake = createFakeTelegram();
  for (let i = 0; i < 3; i++) fake.fail('getUpdates', err('conflict'));
  for (let i = 0; i < 3; i++) fake.fail('getUpdates', err('network'));
  logs.length = 0;
  const { handle } = await start({ fake });
  fake.push({ text: '/start', chatId: 5 });
  await until(() => fake.sent.length === 1, 'hồi phục và trả lời');
  assert.equal(logs.filter((l) => l[0] === 'error' && /409/.test(l[1]) && /PLUGINS_DISABLED=telegram/.test(l[1])).length, 1);
  assert.equal(logs.filter((l) => l[0] === 'warn' && /Không nhận được tin Telegram/.test(l[1])).length, 1);
  assert.ok(logs.some((l) => /nhận tin Telegram trở lại/.test(l[1])));
  await handle.close();
});

test('polling: 401 giữa chừng thì dừng polling, không thử lại liên tục', async () => {
  const fake = createFakeTelegram();
  fake.fail('getUpdates', err('unauthorized'));
  const { handle } = await start({ fake });
  await polling(fake);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(fake.count('getUpdates'), 1);
  await handle.close();
});

test('trả lời thất bại vì người dùng đã chặn bot: xoá người đó khỏi danh sách, polling vẫn chạy tiếp', async () => {
  const fake = createFakeTelegram();
  const { handle, file } = await start({ fake });
  await polling(fake);
  fake.push({ text: '/start', chatId: 111 });
  await until(() => fake.sent.length === 1, 'tạo yêu cầu');
  await handle.admin.approve('111');
  await until(() => file().subscribers['111'], 'đã duyệt');
  fake.fail('sendMessage', err('forbidden'));
  fake.push({ text: '/doam', chatId: 111 });
  await until(() => !file().subscribers['111'], 'xoá người nhận');
  fake.push({ text: '/start', chatId: 222 });
  await until(() => fake.sent.some((m) => m.chatId === '222'), 'vẫn nhận lệnh');
  await handle.close();
});

test('duyệt / từ chối / xoá: bot nhắn người dùng; tạm dừng và bật lại bởi quản trị viên thì không nhắn; chặn bot thì báo "chưa nhắn được" nhưng việc đã làm vẫn giữ', async () => {
  const fake = createFakeTelegram();
  const { handle, file } = await start({ fake });
  await polling(fake);
  for (const id of [111, 222, 333]) fake.push({ text: '/start', chatId: id });
  await until(() => fake.sent.length === 3, 'ba yêu cầu');
  const sentBefore = fake.sent.length;

  assert.equal((await handle.admin.approve('111')).notified, true);
  assert.equal((await handle.admin.reject('222')).notified, true);
  assert.deepEqual(fake.sent.slice(sentBefore).map((m) => [m.chatId, m.text.replace('[GIẢ LẬP] ', '')]), [
    ['111', 'Tài khoản của bạn đã đăng ký nhận cảnh báo độ ẩm thành công.'],
    ['222', 'Yêu cầu đăng ký của bạn đã bị từ chối.'],
  ]);
  assert.deepEqual(Object.keys(file().pending), ['333']);

  const n = fake.sent.length;
  await handle.admin.pause('111');
  await handle.admin.resume('111');
  assert.equal(fake.sent.length, n); // tạm dừng / bật lại: không nhắn
  assert.equal(file().subscribers['111'].status, 'active');

  assert.equal((await handle.admin.remove('111')).notified, true);
  assert.match(fake.sent.at(-1).text, /Bạn đã bị gỡ khỏi danh sách nhận cảnh báo/);
  assert.deepEqual(file().subscribers, {});

  // người 333 đã chặn bot: duyệt vẫn thành công nhưng báo notified=false
  fake.fail('sendMessage', (a) => (a.chatId === '333' ? err('forbidden') : null));
  const r = await handle.admin.approve('333');
  assert.equal(r.notified, false);
  assert.equal(file().subscribers['333'].status, 'active');
  await handle.close();
});

test('/stop của người dùng = tạm dừng (còn trong danh sách); /start lại thì bật lại, không cần duyệt', async () => {
  const fake = createFakeTelegram();
  const { handle, file } = await start({ fake });
  await polling(fake);
  fake.push({ text: '/start', chatId: 111 });
  await until(() => fake.sent.length === 1, 'yêu cầu');
  await handle.admin.approve('111');
  fake.push({ text: '/stop', chatId: 111 });
  await until(() => file().subscribers['111']?.status === 'paused', 'tạm dừng');
  fake.push({ text: '/start', chatId: 111 });
  await until(() => file().subscribers['111']?.status === 'active', 'bật lại');
  assert.match(fake.sent.at(-1).text, /Đã bật lại nhận cảnh báo độ ẩm/);
  await handle.close();
});

test('người trong TELEGRAM_ALLOWED_CHAT_IDS: /start là vào thẳng danh sách nhận', async () => {
  const fake = createFakeTelegram();
  const { handle, file } = await start({ fake, env: { TELEGRAM_ALLOWED_CHAT_IDS: '111' } });
  await polling(fake);
  fake.push({ text: '/start', chatId: 111 });
  await until(() => fake.sent.length === 1, 'trả lời /start');
  assert.equal(fake.sent[0].text, '[GIẢ LẬP] Tài khoản của bạn đã đăng ký nhận cảnh báo độ ẩm thành công.');
  assert.equal(file().subscribers['111'].status, 'active');
  assert.deepEqual(file().pending, {});
  await handle.close();
});

test('yêu cầu hết hạn: bộ đếm nền xoá khỏi hàng chờ và nhắn người dùng gửi lại /start (chỉ một lần)', async () => {
  const fake = createFakeTelegram();
  const clock = { now: new Date() };
  const config = loadConfig({ env: { TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_BOT_USERNAME: 'SmartClassroomTestBot', DATA_DIR: path.join(root, 'expire') }, contract });
  const bus = createBus(log);
  const handle = await register({ bus, state: createState({ bus }), config, log, createClient: fake.createClient, wait: fastWait, now: () => clock.now, sweepMs: 3_600_000 });
  await polling(fake);
  const file = () => JSON.parse(fs.readFileSync(path.join(root, 'expire', 'telegram-sim-sc-01.json'), 'utf8'));
  fake.push({ text: '/start', chatId: 111, extra: { date: Math.floor(clock.now.getTime() / 1000) } });
  await until(() => fake.sent.length === 1, 'yêu cầu');
  assert.equal(handle.admin.list().pending.length, 1);

  clock.now = new Date(clock.now.getTime() + 29 * 60_000);
  await handle.sweep();
  assert.equal(fake.sent.length, 1); // chưa hết hạn

  clock.now = new Date(clock.now.getTime() + 2 * 60_000);
  assert.equal(handle.admin.list().pending.length, 0); // hết hạn: ẩn ngay, không đợi lần dọn
  await handle.sweep();
  await handle.sweep();
  assert.equal(fake.sent.length, 2);
  assert.equal(fake.sent[1].text, '[GIẢ LẬP] Yêu cầu đăng ký đã hết hạn. Gửi /start để thử lại.');
  assert.deepEqual(file().pending, {});
  await handle.close();
});

test('log chỉ ghi chat ID rút gọn (4 số cuối), không ghi tên người dùng', async () => {
  const fake = createFakeTelegram();
  logs.length = 0;
  const { handle } = await start({ fake });
  await polling(fake);
  fake.push({ text: '/start', chatId: 482916037, extra: { from: { id: 482916037, first_name: 'Bí mật', last_name: 'Danh tính' } } });
  await until(() => fake.sent.length === 1, 'yêu cầu');
  await handle.admin.approve('482916037');
  await handle.close();
  const all = logs.map((l) => l[1]).join('\n');
  assert.ok(all.includes('…6037'));
  assert.ok(!all.includes('482916037'));
  assert.ok(!all.includes('Bí mật'));
});

test('dừng: huỷ long polling đang chờ ngay, ghi file xong rồi mới trả về', async () => {
  const { fake, handle, file, dir } = await start();
  await polling(fake);
  fake.push({ text: '/start', chatId: 111 });
  await until(() => fake.sent.length === 1, 'trả lời');
  const t0 = Date.now();
  await handle.close();
  assert.ok(Date.now() - t0 < 500);
  assert.ok(file().pending['111']);
  assert.ok(!fs.readdirSync(dir).some((f) => f.endsWith('.tmp')));
});

test('token không bao giờ xuất hiện trong log, kể cả khi lỗi mạng nhắc lại URL chứa token', async () => {
  const leakyFetch = async (url) => { throw Object.assign(new TypeError(`fetch failed ${url}`), { cause: { message: `ECONNREFUSED ${url}` } }); };
  logs.length = 0;
  const { handle } = await start({
    createClient: ({ token, wait }) => createTelegramClient({ token, wait, fetch: leakyFetch }),
  });
  await until(() => logs.some((l) => /Chưa kết nối được Telegram/.test(l[1])), 'báo lỗi mạng');
  await handle.close();
  const all = logs.map((l) => l[1]).join('\n');
  assert.ok(all.includes('***'));
  assert.ok(!all.includes(TOKEN));
  assert.ok(!all.includes(TOKEN.split(':')[1]));
});
