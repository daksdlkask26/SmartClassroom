import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readContract } from '../src/config.js';
import { levelFor } from '../src/core/levels.js';
import {
  alertMessage, approvedReply, COMMANDS, doamReply, expiredReply, formatNumber, formatTime, formatWhen, helpText, humidityAlert,
  khongkhiReply, levelLabel, nhietdoReply, NO_DATA, removedReply, rejectedReply, startActiveReply, startFullReply, startNewReply,
  startPendingReply, startResumedReply, staleness, stopActiveReply, stopNoneReply, stopPausedReply, stopPendingReply,
  trangthaiReply, unknownReply, withMode,
} from '../src/services/telegram/messages.js';
import { bold, cleanText, esc, maskChatId, toPlain } from '../src/services/telegram/text.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as webFormat from '../../frontend/js/core/format.js';
import {
  botMessages, EXAMPLE_CHAT_ID, joinMessage, levelFor as webLevelFor, staleness as webStaleness,
} from '../../frontend/js/core/bot-preview.js';
import { setStrings, t } from '../../frontend/js/core/i18n.js';

const contract = readContract();
const FRONTEND = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../frontend');
const strings = JSON.parse(fs.readFileSync(path.join(FRONTEND, 'strings/vi.json'), 'utf8'));
const NOW = new Date('2026-11-26T07:30:20.000Z'); // 14:30:20 giờ Việt Nam
const reading = (over = {}) => ({
  receivedAt: '2026-11-26T07:30:00.000Z', seq: 1, temperature: 27.5, humidity: 64.5, co2: 850,
  sensors: { dht22: 'ok', mq135: 'ok' }, levels: {}, levelsSource: 'server', ...over,
});
const online = { online: true, reason: 'telemetry', lastSeenAt: '2026-11-26T07:30:00.000Z' };
const view = (latest, device = online, now = NOW) => ({ latest, device, contract, now });
const lines = (text, spaced = false) => text.split(spaced ? '\n\n' : '\n');

test('ngưỡng cảnh báo lấy từ contract: biên 29,9 / 30 / 85 / 85,1; null và không phải số thì không báo', () => {
  const tg = contract.telegram;
  assert.equal(humidityAlert(29.9, tg), 'low');
  assert.equal(humidityAlert(30, tg), null);
  assert.equal(humidityAlert(64.5, tg), null);
  assert.equal(humidityAlert(85, tg), null);
  assert.equal(humidityAlert(85.1, tg), 'high');
  for (const v of [null, undefined, NaN, '90']) assert.equal(humidityAlert(v, tg), null);
  assert.equal(humidityAlert(50, { humidityLow: 55, humidityHigh: 85 }), 'low'); // đổi contract thì đổi theo
});

test('số và giờ kiểu Việt Nam, khớp frontend/js/core/format.js', () => {
  for (const [v, d] of [[64.5, 1], [27.46, 1], [30, 1], [850, 0], [1040, 0], [-3.2, 1], [null, 1]]) {
    assert.equal(formatNumber(v, d), webFormat.formatNumber(v, d));
  }
  for (const at of ['2026-11-26T07:30:00.000Z', '2026-11-25T17:05:00.000Z']) assert.equal(formatTime(at), webFormat.formatTime(at));
  assert.equal(formatTime('2026-11-26T07:30:00.000Z'), '14:30');
  assert.equal(formatWhen('2026-11-26T07:30:00.000Z', NOW), '14:30');
  assert.equal(formatWhen('2026-11-25T07:30:00.000Z', NOW), '14:30 ngày 25/11/2026');
  assert.equal(formatWhen('2026-11-25T17:05:00.000Z', NOW), '00:05'); // 00:05 ngày 26 giờ VN = cùng ngày
});

// ---------- /doam ----------
test('/doam: mức TỐT / CẦN CHÚ Ý / CẢNH BÁO và ghi chú theo ngưỡng cảnh báo', () => {
  assert.equal(doamReply(view(reading())), '<b>Độ ẩm</b>: 64,5 %\n🟢 TỐT · Trong ngưỡng 30–85 %\nCập nhật lúc 14:30');
  assert.equal(doamReply(view(reading({ humidity: 88 }))), '<b>Độ ẩm</b>: 88,0 %\n🔴 CẢNH BÁO · Cao hơn ngưỡng 85 %\nCập nhật lúc 14:30');
  assert.equal(doamReply(view(reading({ humidity: 29.9 }))), '<b>Độ ẩm</b>: 29,9 %\n🔴 CẢNH BÁO · Thấp hơn ngưỡng 30 %\nCập nhật lúc 14:30');
  // 70 < h ≤ 85 và 30 ≤ h < 40 là "cần chú ý" nhưng CHƯA tới ngưỡng bot báo
  for (const h of [75.2, 35]) {
    assert.equal(doamReply(view(reading({ humidity: h }))), `<b>Độ ẩm</b>: ${formatNumber(h, 1)} %\n🟡 CẦN CHÚ Ý · Chưa đến ngưỡng cảnh báo\nCập nhật lúc 14:30`);
  }
});

test('mức lấy từ bản tin (đồng bộ trang Giám sát) nếu có, thiếu thì tính theo contract', () => {
  const given = doamReply(view(reading({ humidity: 64.5, levels: { humidity: 'watch' } })));
  assert.match(given, /🟡 CẦN CHÚ Ý · Chưa đến ngưỡng cảnh báo/); // firmware báo watch (khoảng trễ) thì nói đúng như vậy
  for (const h of [10, 29.9, 30, 39.9, 40, 70, 70.1, 85, 85.1, 100]) {
    const level = levelFor(contract, 'humidity', h);
    assert.ok(doamReply(view(reading({ humidity: h }))).includes(levelLabel(level)), String(h));
  }
});

test('/doam: không có số liệu, DHT22 lỗi, độ ẩm null', () => {
  assert.equal(doamReply(view(null)), NO_DATA);
  assert.equal(doamReply(view(reading({ humidity: null, temperature: null, sensors: { dht22: 'error', mq135: 'ok' } }))),
    'Cảm biến độ ẩm (DHT22) đang báo lỗi nên chưa đo được (14:30).');
  assert.equal(doamReply(view(reading({ humidity: null }))), NO_DATA);
});

// ---------- /nhietdo ----------
test('/nhietdo: khoảng bình thường lấy từ contract (20–30 °C); thấp / cao hơn thì nói rõ', () => {
  assert.equal(nhietdoReply(view(reading())), '<b>Nhiệt độ</b>: 27,5 °C\n🟢 TỐT · Trong khoảng 20–30 °C\nCập nhật lúc 14:30');
  assert.equal(nhietdoReply(view(reading({ temperature: 32 }))), '<b>Nhiệt độ</b>: 32,0 °C\n🟡 CẦN CHÚ Ý · Cao hơn mức 20–30 °C\nCập nhật lúc 14:30');
  assert.equal(nhietdoReply(view(reading({ temperature: 18 }))), '<b>Nhiệt độ</b>: 18,0 °C\n🟡 CẦN CHÚ Ý · Thấp hơn mức 20–30 °C\nCập nhật lúc 14:30');
  assert.equal(nhietdoReply(view(reading({ temperature: 36 }))), '<b>Nhiệt độ</b>: 36,0 °C\n🔴 CẢNH BÁO · Cao hơn mức 20–30 °C\nCập nhật lúc 14:30');
  assert.equal(nhietdoReply(view(null)), NO_DATA);
  assert.equal(nhietdoReply(view(reading({ temperature: null, humidity: null, sensors: { dht22: 'error', mq135: 'ok' } }))),
    'Cảm biến nhiệt độ (DHT22) đang báo lỗi nên chưa đo được (14:30).');

  const custom = structuredClone(contract);
  custom.levels.temperature.bands.find((b) => b.level === 'normal').max = 28;
  assert.match(nhietdoReply({ ...view(reading()), contract: custom }), /Trong khoảng 20–28 °C/);
});

// ---------- /khongkhi ----------
test('/khongkhi: CO₂ ước lượng, mức theo contract, ghi chú "chỉ để tham khảo"; các dòng cách nhau một dòng trống', () => {
  const ok = khongkhiReply(view(reading()));
  assert.equal(ok, '<b>CO₂ ước lượng</b>: 850 ppm\n\n🟢 TỐT · Dưới 1000 ppm\n\nƯớc lượng từ cảm biến MQ-135, chỉ để tham khảo.\n\nCập nhật lúc 14:30');
  assert.equal(lines(ok, true).length, 4);
  assert.match(khongkhiReply(view(reading({ co2: 1200 }))), /🟡 CẦN CHÚ Ý · Từ 1000 đến 1500 ppm/);
  assert.match(khongkhiReply(view(reading({ co2: 1800 }))), /🔴 CẢNH BÁO · Từ 1500 ppm trở lên/);
  assert.equal(khongkhiReply(view(null)), NO_DATA);
});

test('/khongkhi: MQ-135 đang làm nóng, lỗi cảm biến, chưa có số', () => {
  assert.equal(khongkhiReply(view(reading({ co2: null, sensors: { dht22: 'ok', mq135: 'warming' } }))),
    '<b>CO₂ ước lượng</b>: cảm biến MQ-135 đang làm nóng\n\nChưa có giá trị tham khảo.');
  assert.equal(khongkhiReply(view(reading({ co2: null, sensors: { dht22: 'ok', mq135: 'error' } }))),
    'Cảm biến CO₂ (MQ-135) đang báo lỗi nên chưa đo được (14:30).');
  assert.equal(khongkhiReply(view(reading({ co2: null }))), NO_DATA);
});

// ---------- /trangthai ----------
test('/trangthai: tình trạng thiết bị, ba số đo kèm mức, giờ cập nhật ở cuối; mỗi dòng cách nhau một dòng trống', () => {
  const text = trangthaiReply(view(reading()));
  assert.deepEqual(lines(text, true), [
    'Thiết bị <b>TRỰC TUYẾN</b>',
    '<b>Độ ẩm</b>: 64,5 % → 🟢 TỐT',
    '<b>Nhiệt độ</b>: 27,5 °C → 🟢 TỐT',
    '<b>CO₂ ước lượng</b>: 850 ppm → 🟢 TỐT',
    'Cập nhật 14:30',
  ]);
  const alert = trangthaiReply(view(reading({ humidity: 88, temperature: 33.9, co2: 1620 })));
  assert.match(alert, /Độ ẩm<\/b>: 88,0 % → 🔴 CẢNH BÁO/);
  assert.match(alert, /Nhiệt độ<\/b>: 33,9 °C → 🟡 CẦN CHÚ Ý/);
  assert.match(alert, /CO₂ ước lượng<\/b>: 1620 ppm → 🔴 CẢNH BÁO/);
});

test('/trangthai: DHT22 lỗi vẫn hiện CO₂; MQ-135 làm nóng; chưa có bản tin', () => {
  const dht = trangthaiReply(view(reading({ temperature: null, humidity: null, sensors: { dht22: 'error', mq135: 'ok' } })));
  assert.deepEqual(lines(dht, true), [
    'Thiết bị <b>TRỰC TUYẾN</b>', '<b>Độ ẩm</b>: lỗi cảm biến', '<b>Nhiệt độ</b>: lỗi cảm biến',
    '<b>CO₂ ước lượng</b>: 850 ppm → 🟢 TỐT', 'Cập nhật 14:30',
  ]);
  const warm = trangthaiReply(view(reading({ co2: null, sensors: { dht22: 'ok', mq135: 'warming' } })));
  assert.match(warm, /<b>CO₂ ước lượng<\/b>: cảm biến đang làm nóng\n\nCập nhật 14:30$/);
  assert.equal(trangthaiReply(view(null, { online: false, reason: 'unknown' })), 'Chưa có số liệu từ thiết bị.\nThiết bị: chưa kết nối.');
  assert.equal(trangthaiReply(view(null, { online: false, reason: 'lwt' })), 'Chưa có số liệu từ thiết bị.\nThiết bị: ngoại tuyến.');
  assert.equal(trangthaiReply(view(null, online)), 'Chưa có số liệu từ thiết bị.\nThiết bị: trực tuyến.');
});

test('dữ liệu cũ (quá staleAfterS) và thiết bị ngoại tuyến: vẫn trả giá trị cuối, bỏ mức, ghi rõ "Dữ liệu cũ"', () => {
  const late = new Date(NOW.getTime() + (contract.timing.staleAfterS + 5) * 1000);
  assert.equal(staleness({ latest: reading(), device: online, contract, now: NOW }), null);
  assert.equal(staleness({ latest: reading(), device: online, contract, now: late }), 'stale');
  assert.equal(staleness({ latest: reading(), device: { online: false }, contract, now: NOW }), 'offline');

  assert.equal(doamReply(view(reading(), online, late)),
    '<b>Độ ẩm</b> đo lần cuối: 64,5 % (14:30)\nTrong ngưỡng 30–85 %\n⚠ Dữ liệu cũ: chưa có bản tin mới từ 14:30.');
  assert.match(khongkhiReply(view(reading(), online, late)), /^<b>CO₂ ước lượng<\/b> đo lần cuối: 850 ppm \(14:30\)\n\nDưới 1000 ppm\n\n⚠ Dữ liệu cũ/);

  const nextDay = new Date('2026-11-27T01:00:00.000Z');
  const off = trangthaiReply(view(reading(), { online: false, reason: 'lwt' }, nextDay));
  assert.deepEqual(lines(off, true), [
    'Thiết bị <b>NGOẠI TUYẾN</b>', '<b>Độ ẩm</b>: 64,5 %', '<b>Nhiệt độ</b>: 27,5 °C', '<b>CO₂ ước lượng</b>: 850 ppm',
    'Cập nhật 14:30 ngày 26/11/2026', '⚠ Dữ liệu cũ: thiết bị đang ngoại tuyến.',
  ]);
  const offDoam = doamReply(view(reading(), { online: false, reason: 'lwt' }, nextDay));
  assert.match(offDoam, /⚠ Dữ liệu cũ: thiết bị đang ngoại tuyến, số đo lần cuối lúc 14:30 ngày 26\/11\/2026\.$/);
  assert.ok(!trangthaiReply(view(reading(), online, late)).includes('→')); // dữ liệu cũ thì không dán mức lên số cũ
});

// ---------- Cảnh báo, đăng ký, lệnh ----------
test('tin cảnh báo: số, giờ, ngưỡng và thời gian nghỉ lấy từ contract', () => {
  const high = alertMessage({ kind: 'high', reading: reading({ humidity: 88 }), contract });
  assert.match(high, /ĐỘ ẨM CAO/);
  assert.match(high, /88,0 % lúc 14:30, cao hơn ngưỡng 85 %/);
  assert.match(high, /nghỉ 30 phút/);
  const low = alertMessage({ kind: 'low', reading: reading({ humidity: 24 }), contract });
  assert.match(low, /ĐỘ ẨM THẤP/);
  assert.match(low, /24,0 % lúc 14:30, thấp hơn ngưỡng 30 %/);
});

test('tin đăng ký: mã chat ID in đậm, số phút lấy từ contract; các tình huống /start và /stop', () => {
  assert.equal(startNewReply({ chatId: '482916037', contract }),
    'Mã chat ID của bạn: <b>482916037</b>\nGửi mã này cho quản trị viên trong 30 phút để được duyệt nhận cảnh báo.');
  assert.match(startNewReply({ chatId: '1', contract: { telegram: { pendingMin: 10 } } }), /trong 10 phút/);
  assert.equal(startPendingReply({ chatId: '482916037', minutesLeft: 21 }), 'Yêu cầu của bạn đang chờ duyệt (còn 21 phút).\nMã chat ID của bạn: <b>482916037</b>');
  assert.equal(startActiveReply(), 'Bạn đã đăng ký nhận cảnh báo rồi.\nGửi /stop nếu muốn tạm dừng.');
  assert.equal(startResumedReply(), 'Đã bật lại nhận cảnh báo độ ẩm.');
  assert.equal(startFullReply(), 'Hàng chờ đang đầy. Hãy thử lại sau vài phút.');
  assert.equal(expiredReply(), 'Yêu cầu đăng ký đã hết hạn. Gửi /start để thử lại.');
  assert.equal(approvedReply(), 'Tài khoản của bạn đã đăng ký nhận cảnh báo độ ẩm thành công.');
  assert.equal(rejectedReply(), 'Yêu cầu đăng ký của bạn đã bị từ chối.');
  assert.match(removedReply(), /^Bạn đã bị gỡ khỏi danh sách nhận cảnh báo\./);
  assert.equal(stopActiveReply(), 'Đã tạm dừng nhận cảnh báo.\nGửi /start để nhận lại.');
  assert.match(stopPausedReply(), /đang tạm dừng/);
  assert.match(stopPendingReply(), /Đã huỷ yêu cầu/);
  assert.equal(stopNoneReply(), 'Bạn chưa đăng ký nhận cảnh báo.\nGửi /start để đăng ký.');
});

test('lệnh: /start và /stop đứng đầu menu, đủ 6 lệnh, mô tả dài 3–256 ký tự (giới hạn của Telegram)', () => {
  assert.deepEqual(COMMANDS.map((c) => c.command), ['start', 'stop', 'trangthai', 'doam', 'nhietdo', 'khongkhi']);
  for (const c of COMMANDS) assert.ok(c.description.length >= 3 && c.description.length <= 256, c.command);
  for (const c of COMMANDS) assert.ok(helpText().includes(`/${c.command}`) && unknownReply().includes(`/${c.command}`));
});

test('MODE khác live: nhãn [GIẢ LẬP] ở đầu mọi tin', () => {
  assert.equal(withMode('abc', 'live'), 'abc');
  assert.equal(withMode('abc', 'sim'), '[GIẢ LẬP] abc');
});

// ---------- Văn bản gửi Telegram ----------
test('HTML: esc, bold, toPlain; mọi tin tạo ra chỉ chứa thẻ <b> và khi bỏ thẻ không còn ký tự < >', () => {
  assert.equal(esc('a<b>&"c'), 'a&lt;b&gt;&amp;"c');
  assert.equal(bold('<x>'), '<b>&lt;x&gt;</b>');
  assert.equal(toPlain('<b>Độ ẩm</b>: 64,5 % &lt;&amp;&gt;'), 'Độ ẩm: 64,5 % <&>');
  const all = [
    doamReply(view(reading())), nhietdoReply(view(reading())), khongkhiReply(view(reading())), trangthaiReply(view(reading())),
    startNewReply({ chatId: '1', contract }), startPendingReply({ chatId: '1', minutesLeft: 3 }),
  ];
  for (const m of all) {
    assert.deepEqual([...m.matchAll(/<\/?([a-z]+)>/g)].map((x) => x[1]).filter((t) => t !== 'b'), [], m);
    assert.ok(!/[<>]/.test(toPlain(m)), m);
  }
});

test('cleanText: bỏ ký tự đảo chiều chữ / điều khiển / chiều rộng 0, gộp khoảng trắng, cắt theo ký tự (không cắt đôi emoji)', () => {
  assert.equal(cleanText('‮binh‬  ​ thường\u0000'), 'binh thường');
  assert.equal(cleanText('  a \n\t b  '), 'a b');
  assert.equal(cleanText('😀'.repeat(100), 64), '😀'.repeat(64));
  assert.equal(cleanText(null), '');
  assert.equal(cleanText('1234567', 3), '123');
});

test('maskChatId: log chỉ ghi 4 số cuối', () => {
  assert.equal(maskChatId('482916037'), '…6037');
  assert.equal(maskChatId(111), '111');
  assert.equal(maskChatId('-1001234567890'), '…7890');
});

// ---------- Trang web ↔ bot: khung chat "ví dụ" TRÙNG NGUYÊN VĂN tin bot gửi ----------
const LATE = new Date(NOW.getTime() + (contract.timing.staleAfterS + 5) * 1000);
const NEXT_DAY = new Date('2026-11-27T01:00:00.000Z');
const dhtError = { dht22: 'error', mq135: 'ok' };
const SCENARIOS = [
  ['bình thường', reading(), online, NOW],
  ['độ ẩm cao 88', reading({ humidity: 88 }), online, NOW],
  ['độ ẩm thấp 29,9', reading({ humidity: 29.9 }), online, NOW],
  ['độ ẩm cần chú ý 75,2', reading({ humidity: 75.2 }), online, NOW],
  ['độ ẩm cần chú ý 35', reading({ humidity: 35 }), online, NOW],
  ['nhiệt độ 32 (cao), 18 (thấp), 36 (nguy)', reading({ temperature: 32 }), online, NOW],
  ['nhiệt độ thấp 18', reading({ temperature: 18 }), online, NOW],
  ['nhiệt độ quá nóng 36, CO₂ 1800', reading({ temperature: 36, co2: 1800 }), online, NOW],
  ['CO₂ cần chú ý 1200', reading({ co2: 1200 }), online, NOW],
  ['mức có sẵn trong bản tin ưu tiên hơn tính lại', reading({ levels: { humidity: 'watch', temperature: 'alert', co2: 'watch' } }), online, NOW],
  ['DHT22 lỗi', reading({ temperature: null, humidity: null, sensors: dhtError }), online, NOW],
  ['MQ-135 đang làm nóng', reading({ co2: null, sensors: { dht22: 'ok', mq135: 'warming' } }), online, NOW],
  ['MQ-135 lỗi', reading({ co2: null, sensors: { dht22: 'ok', mq135: 'error' } }), online, NOW],
  ['độ ẩm null không lỗi', reading({ humidity: null }), online, NOW],
  ['dữ liệu cũ (quá staleAfterS)', reading(), online, LATE],
  ['thiết bị ngoại tuyến, hôm sau', reading(), { online: false, reason: 'lwt' }, NEXT_DAY],
  ['chưa có số liệu, chưa kết nối', null, { online: false, reason: 'unknown' }, NOW],
  ['chưa có số liệu, không biết thiết bị', null, null, NOW],
  ['chưa có số liệu, ngoại tuyến', null, { online: false, reason: 'lwt' }, NOW],
  ['chưa có số liệu, trực tuyến', null, online, NOW],
];

test('web ↔ bot: 4 lệnh số liệu trùng nguyên văn trên mọi tình huống (bình thường, cảnh báo, lỗi cảm biến, dữ liệu cũ, ngoại tuyến…)', () => {
  setStrings(strings);
  for (const [name, latest, device, now] of SCENARIOS) {
    const web = botMessages({ latest, device, config: contract, now, t });
    const v = { latest, device, contract, now };
    assert.equal(joinMessage(web.doam[0]), doamReply(v), `${name} · /doam`);
    assert.equal(joinMessage(web.nhietdo[0]), nhietdoReply(v), `${name} · /nhietdo`);
    assert.equal(joinMessage(web.khongkhi[0]), khongkhiReply(v), `${name} · /khongkhi`);
    assert.equal(joinMessage(web.trangthai[0]), trangthaiReply(v), `${name} · /trangthai`);
  }
});

test('web ↔ bot: kiểu trình bày (dòng sát nhau hay cách một dòng trống) khớp với tin thật', () => {
  setStrings(strings);
  const web = botMessages({ latest: reading(), device: online, config: contract, now: NOW, t });
  assert.deepEqual([web.doam[0].spaced, web.nhietdo[0].spaced, web.khongkhi[0].spaced, web.trangthai[0].spaced], [false, false, true, true]);
  assert.equal(web.trangthai[0].lines.length, 5);
  assert.equal(web.khongkhi[0].lines.length, 4);
});

test('web ↔ bot: khung /start và /stop trùng tin đăng ký thật; số phút lấy từ contract', () => {
  setStrings(strings);
  const web = botMessages({ latest: reading(), device: online, config: contract, now: NOW, t });
  assert.equal(joinMessage(web.start[0]), startNewReply({ chatId: EXAMPLE_CHAT_ID, contract }));
  assert.equal(web.start[1].lines[0], approvedReply());
  assert.equal(web.start[1].note, 'Sau khi được duyệt');
  assert.equal(joinMessage(web.stop[0]), stopActiveReply());
  const ten = structuredClone(contract);
  ten.telegram.pendingMin = 10;
  const web10 = botMessages({ latest: null, device: null, config: ten, now: NOW, t });
  assert.equal(joinMessage(web10.start[0]), startNewReply({ chatId: EXAMPLE_CHAT_ID, contract: ten }));
  assert.match(joinMessage(web10.start[0]), /trong 10 phút/);
});

test('web ↔ bot: đổi ngưỡng trong contract thì cả hai bên đổi theo, vẫn trùng nhau', () => {
  setStrings(strings);
  const custom = structuredClone(contract);
  custom.telegram.humidityLow = 40;
  custom.telegram.humidityHigh = 80;
  custom.levels.temperature.bands.find((b) => b.level === 'normal').max = 28;
  custom.levels.co2.bands.find((b) => b.level === 'normal').max = 800;
  for (const l of [reading(), reading({ humidity: 82, co2: 900, temperature: 29 }), reading({ humidity: 38 })]) {
    const web = botMessages({ latest: l, device: online, config: custom, now: NOW, t });
    const v = { latest: l, device: online, contract: custom, now: NOW };
    assert.equal(joinMessage(web.doam[0]), doamReply(v));
    assert.equal(joinMessage(web.nhietdo[0]), nhietdoReply(v));
    assert.equal(joinMessage(web.khongkhi[0]), khongkhiReply(v));
    assert.equal(joinMessage(web.trangthai[0]), trangthaiReply(v));
  }
});

test('web ↔ bot: mức (levelFor), dữ liệu cũ (staleness) và giờ (formatWhen) tính giống nhau', () => {
  for (const metric of ['humidity', 'temperature', 'co2']) {
    for (const v of [-5, 0, 10, 15.9, 16, 19.9, 20, 29.9, 30, 30.1, 33.9, 34, 34.1, 39.9, 40, 69.9, 70, 70.1, 84.9, 85, 85.1, 100, 999, 1000, 1499, 1500, 1620, 5000, null, NaN]) {
      let expected;
      try { expected = levelFor(contract, metric, v); } catch { expected = null; } // ngoài vùng hợp lệ: server ném lỗi, web trả null
      assert.equal(webLevelFor(contract, metric, v), expected, `${metric} ${v}`);
    }
  }
  for (const [, latest, device, now] of SCENARIOS) {
    if (latest) assert.equal(webStaleness({ latest, device, config: contract, now }), staleness({ latest, device, contract, now }));
  }
  for (const at of ['2026-11-26T07:30:00.000Z', '2026-11-25T07:30:00.000Z', '2026-11-25T17:05:00.000Z', 'hỏng']) {
    assert.equal(webFormat.formatWhen(at, NOW), formatWhen(at, NOW), at);
  }
});

test('web: mọi khoá tg.msg.* đều là chuỗi và không còn khoá của luồng cũ', () => {
  for (const [k, v] of Object.entries(strings)) if (k.startsWith('tg.msg.')) assert.equal(typeof v, 'string', k);
  for (const old of ['tg.reply.doam', 'tg.reply.trangthai', 'tg.step3.reply', 'tg.noStatus']) assert.equal(strings[old], undefined, old);
});
