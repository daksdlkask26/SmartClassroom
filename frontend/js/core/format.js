// Định dạng số và giờ theo tiếng Việt (HANDOFF §3.2): 64,5 · 27,5 · 850; giờ theo Asia/Ho_Chi_Minh (UTC+7).

export const TIME_ZONE = 'Asia/Ho_Chi_Minh';
export const NO_VALUE = '—';

const numberFormats = new Map();
function numberFormat(decimals) {
  if (!numberFormats.has(decimals)) {
    numberFormats.set(decimals, new Intl.NumberFormat('vi-VN', {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
      useGrouping: false, // 1040 ppm, không phải 1.040
    }));
  }
  return numberFormats.get(decimals);
}

/** Số đo → chuỗi; null / không phải số → "—" (không bao giờ hiện số giả). */
export function formatNumber(value, decimals = 0) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return NO_VALUE;
  return numberFormat(decimals).format(value);
}

/**
 * Tách số để vẽ số ma trận chấm: chữ số dùng Doto, dấu phẩy dùng JetBrains Mono.
 * 64.5 → { int: "64", sep: ",", frac: "5" } · null → { int: "—", sep: "", frac: "" }
 */
export function splitNumber(value, decimals = 0) {
  const s = formatNumber(value, decimals);
  if (s === NO_VALUE) return { int: NO_VALUE, sep: '', frac: '' };
  const i = s.indexOf(',');
  return i < 0 ? { int: s, sep: '', frac: '' } : { int: s.slice(0, i), sep: ',', frac: s.slice(i + 1) };
}

const timeFormats = new Map();
function timeFormat(seconds) {
  if (!timeFormats.has(seconds)) {
    timeFormats.set(seconds, new Intl.DateTimeFormat('vi-VN', {
      timeZone: TIME_ZONE,
      hour: '2-digit',
      minute: '2-digit',
      ...(seconds ? { second: '2-digit' } : {}),
      hourCycle: 'h23',
    }));
  }
  return timeFormats.get(seconds);
}

/** Date | ISO | ms → "14:30" (hoặc "14:30:12"). Không hợp lệ → "—". */
export function formatTime(input, { seconds = false } = {}) {
  if (input == null) return NO_VALUE;
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) return NO_VALUE;
  // vi-VN có thể trả "14:30:12" hoặc "14 giờ 30"; ghép lại từ từng phần cho chắc.
  const parts = Object.fromEntries(timeFormat(seconds).formatToParts(d).map((p) => [p.type, p.value]));
  return seconds ? `${parts.hour}:${parts.minute}:${parts.second}` : `${parts.hour}:${parts.minute}`;
}

const dateTimeParts = new Intl.DateTimeFormat('vi-VN', {
  timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
function vnParts(input) {
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) return null;
  return Object.fromEntries(dateTimeParts.formatToParts(d).map((p) => [p.type, p.value]));
}

/**
 * "14:30" nếu cùng ngày với `now` (giờ Việt Nam), ngược lại "14:30 ngày 25/11/2026". Không hợp lệ → "—".
 * GIỐNG server/src/services/telegram/messages.js → formatWhen (tin của bot dùng cùng hàm này).
 */
export function formatWhen(input, now) {
  const p = vnParts(input);
  if (!p) return NO_VALUE;
  const n = vnParts(now);
  const sameDay = n && n.day === p.day && n.month === p.month && n.year === p.year;
  return sameDay ? `${p.hour}:${p.minute}` : `${p.hour}:${p.minute} ngày ${p.day}/${p.month}/${p.year}`;
}

/** "25/11" theo giờ Việt Nam (ngày đăng ký trong danh sách người nhận). */
export function formatDayMonth(input) {
  const p = vnParts(input);
  return p ? `${p.day}/${p.month}` : NO_VALUE;
}

export function formatDate(input) {
  const p = vnParts(input);
  return p ? [p.day, p.month, p.year].join('/') : NO_VALUE;
}
