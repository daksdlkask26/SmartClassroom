// GET /api/history?metric=humidity&from=ISO&to=ISO&bucket=hour|day
// Kiểm tra khoảng truy vấn trước khi gửi tới provider. Kết quả theo contract/examples/api.history.json.
import { Router } from 'express';
import { ApiError } from '../errors.js';
import { METRICS } from '../../core/levels.js';

const DAY_MS = 24 * 3600 * 1000;
const LIMITS = { hour: { def: 1, max: 7 }, day: { def: 7, max: 93 } }; // số ngày mặc định / tối đa
// Các mốc lưu bằng Date có độ phân giải mili giây. Chấp nhận số 0 thừa sau ba chữ số.
const ISO_DATE = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3}0*)?)?(?:Z|[+-]\d{2}:?\d{2}))?$/i;

function parseBound(value, name) {
  if (value === undefined) return undefined;
  const fail = () => new ApiError(400, 'BAD_REQUEST', name + ' cần ngày ISO 8601 hoặc giờ có múi giờ và độ chính xác mili giây');
  if (typeof value !== 'string' || !ISO_DATE.test(value)) throw fail();
  const day = value.slice(0, 10);
  const midnight = new Date(day + 'T00:00:00Z');
  const instant = new Date(value);
  if (!Number.isFinite(+instant) || !Number.isFinite(+midnight)
    || midnight.toISOString().slice(0, 10) !== day) throw fail();
  return instant;
}

export function parseHistoryQuery(q, now = new Date()) {
  const metric = q.metric;
  if (!METRICS.includes(metric)) throw new ApiError(400, 'BAD_REQUEST', `metric phải là ${METRICS.join(', ')}`);

  const bucket = q.bucket ?? 'hour';
  if (bucket !== 'hour' && bucket !== 'day') throw new ApiError(400, 'BAD_REQUEST', 'bucket phải là hour hoặc day');

  const to = parseBound(q.to, 'to') ?? now;
  const from = parseBound(q.from, 'from') ?? new Date(to.getTime() - LIMITS[bucket].def * DAY_MS);

  if (from >= to) throw new ApiError(400, 'BAD_REQUEST', 'Ngày bắt đầu phải trước ngày kết thúc');
  if (from.getUTCFullYear() < 1 || to.getUTCFullYear() > 9999) {
    throw new ApiError(400, 'BAD_REQUEST', 'Khoảng thời gian cần nằm trong năm 0001–9999 theo UTC');
  }
  if (to - from > LIMITS[bucket].max * DAY_MS) {
    throw new ApiError(400, 'BAD_REQUEST', `Khoảng tối đa ${LIMITS[bucket].max} ngày khi xem theo ${bucket === 'hour' ? 'giờ' : 'ngày'}`);
  }
  return { metric, bucket, from, to };
}

export function historyRoutes({ history }) {
  const router = Router();
  router.get('/history', async (req, res) => {
    const q = parseHistoryQuery(req.query);
    res.json(await history.query(q));
  });
  return router;
}
