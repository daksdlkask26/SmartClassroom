// Chặn truy cập khi chưa đăng nhập — ID 8 thay phần thân, GIỮ nguyên chữ ký hàm.
// Hiện AUTH_ENABLED=false nên cho qua tất cả.

/** Middleware Express cho các API cần đăng nhập. */
export function requireAuth({ config }) {
  return (_req, _res, next) => {
    if (!config.authEnabled) return next();
    // ID 8: kiểm tra phiên (cookie) → next() hoặc next(new ApiError(401, 'UNAUTHORIZED', …))
    next();
  };
}

/** Kiểm tra khi trình duyệt mở WebSocket (ws/server.js → authorize). */
export function authorizeUpgrade({ config }) {
  return (_req) => {
    if (!config.authEnabled) return true;
    // ID 8: đọc cookie phiên từ _req.headers.cookie, trả false nếu chưa đăng nhập
    return true;
  };
}

/**
 * Phiên hiện tại có phải của QUẢN TRỊ VIÊN không. Dùng cho các API quản lý (hiện: /api/telegram/*, xem
 * middleware/telegram-admin.js) khi AUTH_ENABLED=true.
 * ID 8: đọc cookie phiên từ req.headers.cookie, trả true khi tài khoản có vai trò admin.
 * Mặc định false (từ chối): chưa có đăng nhập thật thì không ai được coi là quản trị viên qua đường này.
 */
export function isAdminSession(_req) {
  return false;
}
