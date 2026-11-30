export const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const VN_OFFSET_MS = 7 * HOUR_MS;

export const HISTORY_DAY_LIMITS = { hour: 7, day: 93 };
export const HISTORY_METRICS = { humidity: 'do-am', temperature: 'nhiet-do', co2: 'co2' };

export function historyMetric(searchParams) {
  const slug = searchParams.get('chi-so');
  return Object.keys(HISTORY_METRICS).find((metric) => HISTORY_METRICS[metric] === slug) ?? 'humidity';
}

export function vietnamDate(now) {
  return new Date(now + VN_OFFSET_MS).toISOString().slice(0, 10);
}

function vnMidnight(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return NaN;
  const ms = Date.parse(date + 'T00:00:00+07:00');
  return Number.isFinite(ms) && vietnamDate(ms) === date ? ms : NaN;
}

/** Các mốc UTC theo ms. Ngày tùy chọn bao gồm cả ngày kết thúc. */
export function historyRange({ range, fromDate, toDate }, now) {
  if (range === 'custom') {
    const from = vnMidnight(fromDate);
    const last = vnMidnight(toDate);
    return from <= last ? { from, to: last + DAY_MS } : null;
  }
  if (range === '7d') {
    const to = vnMidnight(vietnamDate(now)) + DAY_MS;
    return { from: to - 7 * DAY_MS, to };
  }
  const to = (Math.floor(now / HOUR_MS) + 1) * HOUR_MS;
  return { from: to - DAY_MS, to };
}

export const historyDays = ({ from, to }) => (to - from) / DAY_MS;

export function historyPath(metric, bucket, { from, to }) {
  const q = new URLSearchParams({ metric, bucket, from: new Date(from).toISOString(), to: new Date(to).toISOString() });
  return '/api/history?' + q;
}
import { formatDate, formatNumber, formatTime, NO_VALUE } from './format.js';


export function historyPointTime(input, bucket) {
  const date = formatDate(input);
  return bucket === 'hour' ? date + ' ' + formatTime(input) : date;
}

export function historyValue(value, unit, decimals) {
  const number = formatNumber(value, decimals);
  return number === NO_VALUE ? number : number + ' ' + unit;
}
