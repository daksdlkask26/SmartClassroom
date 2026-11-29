// API quản lý người nhận cảnh báo Telegram (khu "Người nhận cảnh báo" trên trang /telegram) và các hàm thuần đi kèm.
// Phía server: server/src/http/routes/telegram-admin.js (+ middleware/telegram-admin.js quyết định ai được gọi).
// Chat ID luôn là CHUỖI. Trình duyệt tự gửi cookie phiên (khi ID 8 có) hoặc mã quản trị nếu người dùng đã nhập.
import { ApiError, getJSON, postJSON } from './api.js';

const BASE = '/api/telegram';
export const TOKEN_KEY = 'sc.tgAdminToken';
/** Chỉ chữ số: bot chỉ làm việc trong chat riêng (chat ID dương). */
export const CHAT_ID = /^\d{1,20}$/;

// ---------- Mã quản trị (tuỳ chọn): chỉ giữ trong phiên trình duyệt, không bao giờ trên URL ----------
export function readToken(storage = globalThis.sessionStorage) {
  try { return storage?.getItem(TOKEN_KEY) || null; } catch { return null; }
}
export function saveToken(token, storage = globalThis.sessionStorage) {
  try {
    if (token) storage?.setItem(TOKEN_KEY, token); else storage?.removeItem(TOKEN_KEY);
  } catch { /* trình duyệt chặn lưu trữ: giữ trong bộ nhớ của trang */ }
}

const opts = (token) => (token ? { headers: { Authorization: `Bearer ${token}` } } : {});
const post = (action, body, token) => postJSON(`${BASE}/${action}`, body, opts(token));

export const loadList = (token) => getJSON(`${BASE}/subscribers`, opts(token));
export const lookup = (chatId, token) => getJSON(`${BASE}/lookup/${encodeURIComponent(chatId)}`, opts(token));
export const approve = (chatId, label, token) => post('approve', { chatId, label }, token);
export const reject = (chatId, token) => post('reject', { chatId }, token);
export const pause = (chatId, token) => post('pause', { chatId }, token);
export const resume = (chatId, token) => post('resume', { chatId }, token);
export const remove = (chatId, token) => post('remove', { chatId }, token);

/**
 * Lỗi → loại để giao diện chọn câu chữ.
 *   locked  : không có quyền (403)            off : bot chưa bật (404 khi tải danh sách)
 *   none    : không có yêu cầu chờ cho mã đó  dup : đã đăng ký rồi      cap : đủ số người nhận
 *   format  : mã sai dạng                     tooMany : sai quá nhiều lần (429)
 *   network : không tới được máy chủ          gone : người này không còn trong danh sách
 * @param {unknown} err
 * @param {{ listing?: boolean }} [ctx] listing = lỗi của lần tải danh sách (404 nghĩa là plugin tắt)
 */
export function failureKind(err, { listing = false } = {}) {
  if (!(err instanceof ApiError)) return 'other';
  if (err.status === 0 || err.code === 'NETWORK') return 'network';
  switch (err.code) {
    case 'FORBIDDEN': return 'locked';
    case 'TOO_MANY_REQUESTS': return 'tooMany';
    case 'NO_PENDING': return 'none';
    case 'ALREADY_REGISTERED': return 'dup';
    case 'LIMIT': return 'cap';
    case 'BAD_REQUEST': return 'format';
    case 'NOT_FOUND': return listing ? 'off' : 'gone';
    default: return 'other';
  }
}

export const SOON_MS = 5 * 60_000;

/** Đếm ngược tới hạn của yêu cầu. */
export function countdown(expiresAt, nowMs) {
  const ms = Math.max(0, Date.parse(expiresAt) - nowMs);
  const totalS = Math.floor(ms / 1000);
  return { ms, m: Math.floor(totalS / 60), s: totalS % 60, soon: ms < SOON_MS, expired: ms <= 0 };
}

/** Tỉ lệ thời gian còn lại (0–1) trên tổng `windowMin` phút, cho thanh đếm ngược. */
export const remainingRatio = (ms, windowMin) => Math.min(1, Math.max(0, ms / (windowMin * 60_000)));

/** Tên để hiện: tên Telegram → @username → câu "chưa có tên". Dữ liệu từ người dùng: nơi hiển thị phải thoát HTML. */
export const displayName = (p, noName) => p?.label || p?.name || (p?.username ? `@${p.username}` : noName);
