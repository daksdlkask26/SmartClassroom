// Lớp bảo vệ các API quản lý người nhận Telegram (/api/telegram/*). TỪ CHỐI MẶC ĐỊNH, độc lập với ID 8 (đăng nhập):
// middleware requireAuth hiện là hàm giữ chỗ cho qua tất cả nên không thể dựa vào nó.
//
// Ai được vào (kiểm tra theo thứ tự, thất bại là 403 chung một kiểu để người ngoài không dò được gì):
//  1. Mọi yêu cầu GHI phải là POST JSON (trình duyệt buộc phải hỏi trước với JSON liên miền → chặn CSRF), và nếu có
//     header Origin thì Origin phải trùng Host (chặn trang lạ gửi lệnh qua trình duyệt của quản trị viên).
//  2. Có header "Authorization: Bearer <TELEGRAM_ADMIN_TOKEN>": so sánh thời gian cố định; sai 5 lần / phút thì khoá tạm.
//     Nếu ĐÃ đặt TELEGRAM_ADMIN_TOKEN thì chỉ cách này được chấp nhận.
//  3. AUTH_ENABLED=true (ID 8 bật): chỉ phiên đăng nhập quản trị (isAdminSession ở auth.js) — không còn lối tắt tại máy chủ.
//  4. Mặc định (chưa có token, chưa có đăng nhập): chỉ khi yêu cầu đến từ CHÍNH máy chủ: địa chỉ nguồn là loopback,
//     header Host là localhost / 127.0.0.1 / [::1] (chặn DNS rebinding), và không đi qua proxy / tunnel (X-Forwarded-*).
//     Bạn cùng lớp mở http://<ip-laptop>:3000/telegram nhận 403.
import crypto from 'node:crypto';
import { sendError } from '../errors.js';
import { isAdminSession } from './auth.js';

const LOOPBACK_ADDR = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const LOOPBACK_HOST = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
const hostName = (host) => String(host ?? '').replace(/:\d+$/, '').toLowerCase();

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest();
/** So sánh thời gian cố định (không lộ độ dài hay vị trí ký tự sai). */
export const safeEqual = (a, b) => crypto.timingSafeEqual(sha(a), sha(b));

/** Đếm lần sai theo địa chỉ nguồn: quá `max` lần trong `windowMs` thì khoá đến hết cửa sổ. */
export function createFailureLimiter({ max = 5, windowMs = 60_000, now = Date.now } = {}) {
  const hits = new Map();
  const recent = (key) => {
    const list = (hits.get(key) ?? []).filter((t) => now() - t < windowMs);
    hits.set(key, list);
    return list;
  };
  return {
    blocked: (key) => recent(key).length >= max,
    fail(key) {
      recent(key).push(now());
      if (hits.size > 500) for (const k of hits.keys()) if (!recent(k).length) hits.delete(k);
    },
    reset: (key) => hits.delete(key),
  };
}

/**
 * @param {object} deps
 * @param {object} deps.config  loadConfig()
 * @param {object} deps.log
 * @param {ReturnType<typeof createFailureLimiter>} [deps.limiter]
 */
export function telegramAdminGuard({ config, log, limiter = createFailureLimiter() }) {
  const token = config.telegram?.adminToken ?? null;

  function deny(req, res, why, status = 403) {
    log.warn(`Từ chối truy cập quản lý Telegram (${why}) từ ${req.socket?.remoteAddress ?? '?'}`);
    if (status === 429) return sendError(res, 429, 'TOO_MANY_REQUESTS', 'Sai quá nhiều lần, thử lại sau ít phút');
    return sendError(res, 403, 'FORBIDDEN', 'Chỉ quản trị viên được dùng chức năng này');
  }

  return (req, res, next) => {
    // 1. Chống CSRF
    if (req.method !== 'GET' && req.method !== 'HEAD' && (req.method !== 'POST' || !req.is('application/json'))) {
      return deny(req, res, 'yêu cầu ghi không phải POST JSON');
    }
    const origin = req.headers.origin;
    if (origin) {
      let same = false;
      try { same = new URL(origin).host === req.headers.host; } catch { /* Origin hỏng */ }
      if (!same) return deny(req, res, 'Origin không trùng Host');
    }

    const key = req.socket?.remoteAddress ?? '?';
    const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];

    // 2. Token quản trị
    if (token) {
      if (limiter.blocked(key)) return deny(req, res, 'bị khoá tạm vì sai token nhiều lần', 429);
      if (bearer && safeEqual(bearer, token)) { limiter.reset(key); return next(); }
      limiter.fail(key);
      return deny(req, res, bearer ? 'sai token' : 'thiếu token');
    }

    // 3. Đã có đăng nhập (ID 8)
    if (config.authEnabled) {
      return isAdminSession(req) ? next() : deny(req, res, 'chưa đăng nhập quản trị');
    }

    // 4. Mặc định: chỉ từ chính máy chủ
    const proxied = req.headers['x-forwarded-for'] || req.headers['x-forwarded-host'] || req.headers.forwarded || req.headers['x-real-ip'];
    if (LOOPBACK_ADDR.has(key) && !proxied && LOOPBACK_HOST.has(hostName(req.headers.host))) return next();
    return deny(req, res, 'không phải từ máy chủ');
  };
}
