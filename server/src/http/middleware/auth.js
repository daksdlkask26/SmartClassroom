// Middleware xác thực phiên và kiểm tra Origin (ID 8).
// Giữ nguyên chữ ký tên hàm cũ: requireAuth, authorizeUpgrade, isAdminSession.
// Khi AUTH_ENABLED=false, mọi kiểm tra phiên cho qua như cũ.
import { hashToken } from '../../auth/service.js';
import { sameOrigin } from '../../ws/server.js';
import { ApiError } from '../errors.js';

export const SESSION_COOKIE = 'sc_session';

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** Tách header Cookie thành object gọn; bỏ qua mục lỗi định dạng. */
export function parseCookies(header) {
  const out = {};
  if (typeof header !== 'string' || header.length === 0) return out;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const name = part.slice(0, eq).trim();
    const rawVal = part.slice(eq + 1).trim();
    if (!name) continue;
    try {
      out[name] = decodeURIComponent(rawVal);
    } catch {
      out[name] = rawVal;
    }
  }
  return out;
}

/** Đọc token phiên từ cookie sc_session của request HTTP hoặc WebSocket upgrade. */
export function readSessionToken(req) {
  return parseCookies(req?.headers?.cookie)[SESSION_COOKIE] || null;
}

/** Gắn thông tin phiên thật vào req.auth ({ user, expiresAt } hoặc null) ở đầu router /api. */
export function attachSession({ config, authService = null }) {
  return (req, _res, next) => {
    if (!config.authEnabled || !authService) {
      req.auth = null;
      return next();
    }
    const token = readSessionToken(req);
    req.auth = token ? authService.getSession(token) : null;
    next();
  };
}

/** Chặn yêu cầu thay đổi trạng thái (POST/PUT/PATCH/DELETE) có Origin khác máy chủ (dùng lại sameOrigin). */
export function requireSameOrigin(req, _res, next) {
  if (MUTATING_METHODS.has(req.method) && !sameOrigin(req)) {
    return next(new ApiError(403, 'FORBIDDEN', 'Origin không hợp lệ'));
  }
  next();
}

/** Middleware Express cho các API cốt lõi cần đăng nhập (state, history, led). */
export function requireAuth({ config }) {
  return (req, _res, next) => {
    if (!config.authEnabled) return next();
    if (!req.auth?.user) {
      return next(new ApiError(401, 'UNAUTHORIZED', 'Cần đăng nhập để tiếp tục'));
    }
    next();
  };
}

/** Kiểm tra khi trình duyệt mở WebSocket (ws/server.js → authorize) và gắn req.auth ({ user, expiresAt, tokenHash }). */
export function authorizeUpgrade({ config, authService = null }) {
  return (req) => {
    if (!config.authEnabled) return true;
    if (!authService) return false;
    const token = readSessionToken(req);
    if (!token) return false;
    const session = authService.getSession(token);
    if (!session) return false;
    req.auth = { user: session.user, expiresAt: session.expiresAt, tokenHash: hashToken(token) };
    return true;
  };
}

/** Phiên hiện tại có phải quản trị viên không (dùng bởi telegramAdminGuard khi AUTH_ENABLED=true). */
export function isAdminSession(req) {
  return req?.auth?.user?.role === 'admin';
}
