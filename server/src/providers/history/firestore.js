// Lịch sử từ Firestore (ID 5). Đọc tổng hợp cho các giờ trọn và bản ghi gốc cho tối đa hai giờ biên.
import { acquireFirestore } from '../../services/firestore/client.js';
import { collectionNames, createReadingStore } from '../../services/firestore/reading-store.js';
import { bucketSize, bucketStart } from './memory.js';

const CACHE_MS = 60_000;

async function readHoursInRange(store, from, to) {
  const hour = bucketSize('hour');
  const firstFullHour = Math.ceil(from / hour) * hour;
  const lastBoundary = bucketStart(to, 'hour');
  const reads = [];
  if (from < firstFullHour) reads.push(store.readPartialHour(from, Math.min(firstFullHour, to)));
  if (firstFullHour < lastBoundary) reads.push(store.readHourly(firstFullHour, lastBoundary));
  if (firstFullHour <= lastBoundary && lastBoundary < to) reads.push(store.readPartialHour(lastBoundary, to));
  return (await Promise.all(reads)).flat();
}

/**
 * Gom các document giờ thành điểm theo giờ hoặc ngày (00:00 UTC+7). Hàm thuần, kiểm thử được.
 * @param {{ t: number, [metric]: {n,sum,min,max} }[]} hours  theo thứ tự thời gian
 */
export function aggregateHours({ hours, metric, bucket, from, to, decimals }) {
  const f = 10 ** decimals;
  const round = (v) => Math.round(v * f) / f;
  const size = bucketSize(bucket);
  const start = bucketStart(from.getTime(), bucket);
  const end = to.getTime();

  const out = [];
  let i = hours.findIndex((h) => h.t >= start);
  if (i === -1) i = hours.length;
  for (let b = start; b < end; b += size) {
    let n = 0; let sum = 0; let min = Infinity; let max = -Infinity;
    for (; i < hours.length && hours[i].t < b + size; i++) {
      const m = hours[i][metric];
      if (!m || !m.n || hours[i].t >= end) continue;
      n += m.n; sum += m.sum; min = Math.min(min, m.min); max = Math.max(max, m.max);
    }
    out.push(n
      ? { t: new Date(b).toISOString(), avg: round(sum / n), min, max, n }
      : { t: new Date(b).toISOString(), avg: null, min: null, max: null, n: 0 });
  }
  return { start, points: out };
}

/** `acquire`, `now` chỉ để kiểm thử. */
export function create({ config, log, now = () => Date.now(), acquire = acquireFirestore }) {
  if (!config.firebase) {
    throw new Error('HISTORY_PROVIDER=firestore cần FIREBASE_PROJECT_ID trong server/.env (xem server/README.md)');
  }
  const conn = acquire(config.firebase);
  const store = createReadingStore(conn.db, { deviceId: config.deviceId, mode: config.mode });
  const cache = new Map(); // khoá [from, to] → cùng một lần đọc cho mọi chỉ số và cách gom
  log?.info(`Đọc lịch sử từ devices/${config.deviceId}/${collectionNames(config.mode).hourly}`);

  function loadHours(from, to) {
    const key = from + '|' + to;
    const hit = cache.get(key);
    if (hit && now() - hit.at < CACHE_MS) return hit.result;
    const entry = { at: now(), result: readHoursInRange(store, from, to) };
    entry.result = entry.result.catch((error) => {
      if (cache.get(key) === entry) cache.delete(key);
      throw error;
    });
    cache.set(key, entry);
    if (cache.size > 200) cache.delete(cache.keys().next().value);
    return entry.result;
  }

  return {
    async query({ metric, from, to, bucket }) {
      const { unit, decimals } = config.contract.metrics[metric];
      const hours = await loadHours(from.getTime(), to.getTime());
      const { start, points } = aggregateHours({ hours, metric, bucket, from, to, decimals });
      return { metric, unit, bucket, from: new Date(start).toISOString(), to: to.toISOString(), points };
    },

    async close() {
      cache.clear();
      await conn.release();
    },
  };
}
