// Nội dung tin bot gửi (ID 6, 7). Hàm thuần: nhận số liệu, trả chuỗi HTML của Telegram (chỉ thẻ <b>).
//
// Trang Telegram của website hiện các khung chat "ví dụ" TRÙNG NGUYÊN VĂN những tin này
// (frontend/js/core/bot-preview.js + frontend/strings/vi.json → tg.msg.*). Đổi câu ở đây thì đổi cả bên đó;
// test/telegram-messages.test.js so từng chuỗi giữa hai bên.
//
// Kiểu trình bày:
//   - /doam, /nhietdo: các dòng sát nhau ("\n").
//   - /khongkhi, /trangthai: mỗi dòng cách nhau một dòng trống ("\n\n"), vì tin dài hơn.
//   - Mức: 🟢 TỐT · 🟡 CẦN CHÚ Ý · 🔴 CẢNH BÁO — luôn đi kèm chữ, không chỉ dựa vào màu.
// Số theo kiểu Việt Nam (64,5), giờ theo Asia/Ho_Chi_Minh dù máy chủ chạy múi giờ nào.
import { levelFor } from '../../core/levels.js';
import { telegramLimits } from './limits.js';
import { bold } from './text.js';

export const TIME_ZONE = 'Asia/Ho_Chi_Minh';
export const NO_VALUE = '—';
export const SIM_PREFIX = '[GIẢ LẬP] ';
export const NO_DATA = 'Chưa có số liệu từ thiết bị.';

const numberFormats = new Map();
/** 64.5 → "64,5"; null / không phải số → "—". Giống frontend/js/core/format.js. */
export function formatNumber(value, decimals = 0) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return NO_VALUE;
  if (!numberFormats.has(decimals)) {
    numberFormats.set(decimals, new Intl.NumberFormat('vi-VN', {
      minimumFractionDigits: decimals, maximumFractionDigits: decimals, useGrouping: false,
    }));
  }
  return numberFormats.get(decimals).format(value);
}

const partsFormat = new Intl.DateTimeFormat('vi-VN', {
  timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
function vnParts(input) {
  const d = new Date(input);
  if (Number.isNaN(d.getTime())) return null;
  return Object.fromEntries(partsFormat.formatToParts(d).map((p) => [p.type, p.value]));
}

/** "14:30" theo giờ Việt Nam. */
export function formatTime(input) {
  const p = vnParts(input);
  return p ? `${p.hour}:${p.minute}` : NO_VALUE;
}

/** "14:30" nếu cùng ngày với now (giờ Việt Nam), ngược lại "14:30 ngày 25/11/2026". */
export function formatWhen(input, now) {
  const p = vnParts(input);
  if (!p) return NO_VALUE;
  const n = vnParts(now);
  const sameDay = n && n.day === p.day && n.month === p.month && n.year === p.year;
  return sameDay ? `${p.hour}:${p.minute}` : `${p.hour}:${p.minute} ngày ${p.day}/${p.month}/${p.year}`;
}

/** Tin gửi đi khi MODE khác live luôn có nhãn [GIẢ LẬP], để không ai nhầm số giả là số thật. */
export const withMode = (text, mode) => (mode === 'live' ? text : SIM_PREFIX + text);

/** 'low' | 'high' | null. Đúng bằng ngưỡng thì không cảnh báo (contract mục 4: 30 và 85 là "cần chú ý"). */
export function humidityAlert(h, { humidityLow, humidityHigh }) {
  if (typeof h !== 'number' || !Number.isFinite(h)) return null;
  if (h < humidityLow) return 'low';
  if (h > humidityHigh) return 'high';
  return null;
}

/**
 * Số liệu còn mới không: giống thanh trạng thái trên web (contract mục 5).
 * @returns {null | 'offline' | 'stale'}
 */
export function staleness({ latest, device, contract, now }) {
  if (device && device.online === false) return 'offline';
  const at = Date.parse(latest?.receivedAt);
  const limitS = contract.timing?.staleAfterS ?? 90;
  if (Number.isFinite(at) && now.getTime() - at > limitS * 1000) return 'stale';
  return null;
}

// ---------- Mức ----------
export const LEVELS = {
  normal: { dot: '🟢', text: 'TỐT' },
  watch: { dot: '🟡', text: 'CẦN CHÚ Ý' },
  alert: { dot: '🔴', text: 'CẢNH BÁO' },
};
export const levelLabel = (level) => `${LEVELS[level].dot} ${LEVELS[level].text}`;

const joinLines = (lines, spaced = false) => lines.join(spaced ? '\n\n' : '\n');
const isNumber = (v) => typeof v === 'number' && Number.isFinite(v);

// ---------- Ghi chú theo ngưỡng ----------
function humidityNote(h, contract, level) {
  const { humidityLow: low, humidityHigh: high } = telegramLimits(contract);
  if (h > high) return `Cao hơn ngưỡng ${high} %`;
  if (h < low) return `Thấp hơn ngưỡng ${low} %`;
  return level === 'normal' || level == null ? `Trong ngưỡng ${low}–${high} %` : 'Chưa đến ngưỡng cảnh báo';
}

function temperatureNote(t, contract, level) {
  const band = contract.levels?.temperature?.bands.find((b) => b.level === 'normal');
  if (!band) return '';
  const range = `${formatNumber(band.min, 0)}–${formatNumber(band.max, 0)} °C`;
  if (level === 'normal') return `Trong khoảng ${range}`;
  return `${t < band.min ? 'Thấp hơn' : 'Cao hơn'} mức ${range}`;
}

function co2Note(_c, contract, level) {
  const band = contract.levels?.co2?.bands.find((b) => b.level === level);
  if (!band) return '';
  if (band.min === undefined) return `Dưới ${formatNumber(band.max, 0)} ppm`;
  if (band.max === undefined) return `Từ ${formatNumber(band.min, 0)} ppm trở lên`;
  return `Từ ${formatNumber(band.min, 0)} đến ${formatNumber(band.max, 0)} ppm`;
}

const METRICS = {
  humidity: {
    label: 'Độ ẩm', unit: '%', decimals: 1, sensor: 'dht22', value: (l) => l.humidity, note: humidityNote,
    error: (when) => `Cảm biến độ ẩm (DHT22) đang báo lỗi nên chưa đo được (${when}).`,
  },
  temperature: {
    label: 'Nhiệt độ', unit: '°C', decimals: 1, sensor: 'dht22', value: (l) => l.temperature, note: temperatureNote,
    error: (when) => `Cảm biến nhiệt độ (DHT22) đang báo lỗi nên chưa đo được (${when}).`,
  },
  co2: {
    label: 'CO₂ ước lượng', unit: 'ppm', decimals: 0, sensor: 'mq135', value: (l) => l.co2, note: co2Note, spaced: true,
    error: (when) => `Cảm biến CO₂ (MQ-135) đang báo lỗi nên chưa đo được (${when}).`,
  },
};

/** Mức của một thông số: ưu tiên mức đã có trong bản tin (đồng bộ với trang Giám sát), thiếu thì tính theo contract. */
function levelOf(latest, metric, contract) {
  const v = METRICS[metric].value(latest);
  if (!isNumber(v)) return null;
  const given = latest.levels?.[metric];
  if (given) return given;
  try {
    return levelFor(contract, metric, v);
  } catch {
    return null;
  }
}

const decimalsOf = (metric, contract) => contract.metrics?.[metric]?.decimals ?? METRICS[metric].decimals;

function staleLine(kind, latest, now) {
  const when = formatWhen(latest.receivedAt, now);
  return kind === 'offline'
    ? `⚠ Dữ liệu cũ: thiết bị đang ngoại tuyến, số đo lần cuối lúc ${when}.`
    : `⚠ Dữ liệu cũ: chưa có bản tin mới từ ${when}.`;
}

/** /doam · /nhietdo · /khongkhi: cùng một khuôn (nhãn + giá trị, mức + ghi chú, [ghi chú phụ], giờ cập nhật). */
export function metricReply(metric, { latest, device, contract, now }) {
  if (!latest) return NO_DATA;
  const m = METRICS[metric];
  const when = formatWhen(latest.receivedAt, now);
  const sensor = latest.sensors?.[m.sensor];
  if (sensor === 'error') return m.error(when);
  if (metric === 'co2' && sensor === 'warming') {
    return joinLines([`${bold(m.label)}: cảm biến MQ-135 đang làm nóng`, 'Chưa có giá trị tham khảo.'], true);
  }
  const v = m.value(latest);
  if (!isNumber(v)) return NO_DATA;

  const text = `${formatNumber(v, decimalsOf(metric, contract))} ${m.unit}`;
  const level = levelOf(latest, metric, contract);
  const note = m.note(v, contract, level);
  const stale = staleness({ latest, device, contract, now });
  if (stale) {
    return joinLines([`${bold(m.label)} đo lần cuối: ${text} (${when})`, note, staleLine(stale, latest, now)], m.spaced);
  }
  const head = level ? `${levelLabel(level)} · ${note}` : note;
  const extra = metric === 'co2' ? ['Ước lượng từ cảm biến MQ-135, chỉ để tham khảo.'] : [];
  return joinLines([`${bold(m.label)}: ${text}`, head, ...extra, `Cập nhật lúc ${when}`], m.spaced);
}

export const doamReply = (view) => metricReply('humidity', view);
export const nhietdoReply = (view) => metricReply('temperature', view);
export const khongkhiReply = (view) => metricReply('co2', view);

/** Trả lời /trangthai. */
export function trangthaiReply({ latest, device, contract, now }) {
  const online = device?.online === true;
  if (!latest) {
    const st = device?.reason === 'unknown' || !device ? 'chưa kết nối' : online ? 'trực tuyến' : 'ngoại tuyến';
    return `${NO_DATA}\nThiết bị: ${st}.`;
  }
  const stale = staleness({ latest, device, contract, now });
  const row = (metric) => {
    const m = METRICS[metric];
    const sensor = latest.sensors?.[m.sensor];
    if (sensor === 'error') return `${bold(m.label)}: lỗi cảm biến`;
    if (metric === 'co2' && sensor === 'warming') return `${bold(m.label)}: cảm biến đang làm nóng`;
    const v = m.value(latest);
    if (!isNumber(v)) return `${bold(m.label)}: ${NO_VALUE}`;
    const base = `${bold(m.label)}: ${formatNumber(v, decimalsOf(metric, contract))} ${m.unit}`;
    const level = stale ? null : levelOf(latest, metric, contract);
    return level ? `${base} → ${levelLabel(level)}` : base;
  };
  const lines = [
    `Thiết bị ${bold(online ? 'TRỰC TUYẾN' : 'NGOẠI TUYẾN')}`,
    row('humidity'), row('temperature'), row('co2'),
    `Cập nhật ${formatWhen(latest.receivedAt, now)}`,
  ];
  // Giờ "Cập nhật" đã là giờ của số đo lần cuối, nên dòng cảnh báo chỉ cần nói số liệu cũ
  if (stale) lines.push(stale === 'offline' ? '⚠ Dữ liệu cũ: thiết bị đang ngoại tuyến.' : '⚠ Dữ liệu cũ: chưa có bản tin mới.');
  return joinLines(lines, true);
}

/** Tin cảnh báo độ ẩm. */
export function alertMessage({ kind, reading, contract }) {
  const tg = telegramLimits(contract);
  const v = formatNumber(reading.humidity, contract.metrics?.humidity?.decimals ?? 1);
  const time = formatTime(reading.receivedAt);
  const line = kind === 'high'
    ? `⚠ CẢNH BÁO: ĐỘ ẨM CAO\nĐộ ẩm phòng học ${v} % lúc ${time}, cao hơn ngưỡng ${tg.humidityHigh} %.`
    : `⚠ CẢNH BÁO: ĐỘ ẨM THẤP\nĐộ ẩm phòng học ${v} % lúc ${time}, thấp hơn ngưỡng ${tg.humidityLow} %.`;
  return `${line}\nBot nghỉ ${tg.cooldownMin} phút rồi mới nhắc lại. Gửi /doam để xem số mới nhất.`;
}

// ---------- Lệnh ----------
// Thứ tự = thứ tự trong menu lệnh của Telegram (setMyCommands): đăng ký trước, rồi tổng quan, rồi các số đo.
export const COMMANDS = [
  { command: 'start', description: 'Đăng ký nhận cảnh báo' },
  { command: 'stop', description: 'Tạm dừng nhận cảnh báo' },
  { command: 'trangthai', description: 'Tình trạng thiết bị' },
  { command: 'doam', description: 'Độ ẩm hiện tại' },
  { command: 'nhietdo', description: 'Nhiệt độ hiện tại' },
  { command: 'khongkhi', description: 'Không khí (CO₂ ước lượng) hiện tại' },
];

export const helpText = () => `Các lệnh:\n${COMMANDS.map((c) => `/${c.command} — ${c.description.toLowerCase()}`).join('\n')}`;
export const unknownReply = () => `Bot chưa hiểu tin này.\n${helpText()}`;
export const privateOnlyReply = () => 'Bot chỉ nhận lệnh trong tin nhắn riêng. Hãy mở chat riêng với bot.';

// ---------- Đăng ký (luồng duyệt) ----------
/** /start lần đầu: bot trả mã chat ID và giữ yêu cầu `pendingMin` phút. */
export const startNewReply = ({ chatId, contract }) => `Mã chat ID của bạn: ${bold(chatId)}\n`
  + `Gửi mã này cho quản trị viên trong ${telegramLimits(contract).pendingMin} phút để được duyệt nhận cảnh báo.`;
/** /start khi yêu cầu còn đang chờ: không kéo dài thêm giờ. */
export const startPendingReply = ({ chatId, minutesLeft }) => `Yêu cầu của bạn đang chờ duyệt (còn ${minutesLeft} phút).\nMã chat ID của bạn: ${bold(chatId)}`;
export const startActiveReply = () => 'Bạn đã đăng ký nhận cảnh báo rồi.\nGửi /stop nếu muốn tạm dừng.';
export const startResumedReply = () => 'Đã bật lại nhận cảnh báo độ ẩm.';
export const startFullReply = () => 'Hàng chờ đang đầy. Hãy thử lại sau vài phút.';
/** Dùng cả khi /start gửi lúc bot đang tắt và đã quá hạn, lẫn khi yêu cầu hết hạn chưa được duyệt. */
export const expiredReply = () => 'Yêu cầu đăng ký đã hết hạn. Gửi /start để thử lại.';
/** Người trong TELEGRAM_ALLOWED_CHAT_IDS và người được quản trị viên duyệt nhận cùng một câu. */
export const approvedReply = () => 'Tài khoản của bạn đã đăng ký nhận cảnh báo độ ẩm thành công.';
export const rejectedReply = () => 'Yêu cầu đăng ký của bạn đã bị từ chối.';
export const removedReply = () => 'Bạn đã bị gỡ khỏi danh sách nhận cảnh báo.\nGửi /start để đăng ký lại.';

export const stopActiveReply = () => 'Đã tạm dừng nhận cảnh báo.\nGửi /start để nhận lại.';
export const stopPausedReply = () => 'Bạn đang tạm dừng nhận cảnh báo.\nGửi /start để nhận lại.';
export const stopPendingReply = () => 'Đã huỷ yêu cầu đăng ký.\nGửi /start để đăng ký lại.';
export const stopNoneReply = () => 'Bạn chưa đăng ký nhận cảnh báo.\nGửi /start để đăng ký.';
