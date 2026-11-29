// Xử lý một update Telegram (tin người dùng gửi bot) → câu trả lời. Không tự gửi: plugin gửi.
// Chỉ đọc số liệu qua state (latest/device) và sửa danh sách người nhận qua store.
//
// Luồng đăng ký (cần quản trị viên duyệt, xem contract/README.md mục 8.3):
//   /start lần đầu        → tạo yêu cầu chờ duyệt, trả mã chat ID (giữ `pendingMin` phút)
//   quản trị viên duyệt    → web gọi API (services/telegram/admin.js), bot nhắn "đã đăng ký thành công"
//   /stop                  → TẠM DỪNG (vẫn nằm trong danh sách); /start lại → bật lại ngay, không cần duyệt lại
// Người trong TELEGRAM_ALLOWED_CHAT_IDS được duyệt sẵn: /start là vào thẳng danh sách.
// Người chưa được duyệt chỉ nhận hướng dẫn và mã chat ID của chính họ, không xem được số liệu.
import { telegramLimits } from './limits.js';
import {
  approvedReply, expiredReply, khongkhiReply, doamReply, nhietdoReply, privateOnlyReply, startActiveReply, startFullReply,
  startNewReply, startPendingReply, startResumedReply, stopActiveReply, stopNoneReply, stopPausedReply, stopPendingReply,
  trangthaiReply, unknownReply,
} from './messages.js';

/** Lệnh hỏi số liệu cũ hơn mức này (ví dụ gửi lúc backend đang tắt) thì bỏ qua, không trả số liệu đã lệch thời điểm. */
export const MAX_QUERY_AGE_S = 120;

/**
 * "/doam", "/doam@TenBot", "/doam thêm chữ" → { name: 'doam', forOtherBot: false }. Không phải lệnh → null.
 * @param {string} text
 * @param {string} botUsername
 */
export function parseCommand(text, botUsername) {
  const m = /^\/([A-Za-z0-9_]{1,32})(?:@([A-Za-z0-9_]{1,32}))?(?:\s|$)/.exec(text ?? '');
  if (!m) return null;
  return {
    name: m[1].toLowerCase(),
    forOtherBot: Boolean(m[2]) && m[2].toLowerCase() !== String(botUsername).toLowerCase(),
  };
}

/** TELEGRAM_ALLOWED_CHAT_IDS = danh sách duyệt sẵn (để trống = không ai được duyệt sẵn; mọi người đều phải chờ duyệt). */
export const isPreApproved = (allowedChatIds, chatId) => allowedChatIds.includes(String(chatId));

/**
 * Giới hạn tin trả lời cho người CHƯA được duyệt: mỗi chat tối đa một tin mỗi `windowMs`.
 * Chặn việc gửi lệnh dồn dập để bắt bot nhắn lại hàng loạt.
 */
export function createReplyThrottle({ windowMs = 60_000 } = {}) {
  const last = new Map();
  return {
    allow(chatId, nowMs) {
      const t = last.get(chatId);
      if (t !== undefined && nowMs - t < windowMs) return false;
      last.set(chatId, nowMs);
      if (last.size > 2000) for (const [k, v] of last) if (nowMs - v >= windowMs) last.delete(k);
      return true;
    },
  };
}

const METRIC_COMMANDS = {
  doam: doamReply, nhietdo: nhietdoReply, khongkhi: khongkhiReply, trangthai: trangthaiReply,
};

/**
 * @param {object} update  một phần tử của getUpdates
 * @param {object} ctx
 * @param {object} ctx.store        services/telegram/store.js
 * @param {object} ctx.state        state chỉ đọc: latest(), device()
 * @param {object} ctx.contract
 * @param {string} ctx.botUsername
 * @param {string[]} ctx.allowedChatIds  danh sách duyệt sẵn
 * @param {Date} ctx.now
 * @param {{ allow(chatId: string, nowMs: number): boolean }} [ctx.throttle]
 * @returns {{ chatId: string, text: string|null, changed: boolean, action: string } | null}
 *   text = null: không trả lời (bị giới hạn tin); changed = dữ liệu trong store đổi (cần lưu file); action để ghi log
 */
export function handleUpdate(update, {
  store, state, contract, botUsername, allowedChatIds = [], now, throttle,
}) {
  const msg = update?.message;
  if (!msg?.chat) return null; // chỉ xử lý tin nhắn mới; bỏ qua tin sửa, nút bấm…
  if (msg.from?.is_bot) return null;
  const chatId = String(msg.chat.id);
  const cmd = parseCommand(msg.text, botUsername);
  const reply = (text, action, changed = false) => ({ chatId, text, changed, action });

  if (msg.chat.type !== 'private') {
    // Nhóm: chỉ nhắc một câu khi có người gọi lệnh của bot này; tin thường thì im lặng.
    return cmd && !cmd.forOtherBot ? reply(privateOnlyReply(), 'group') : null;
  }
  if (cmd?.forOtherBot) return null;
  if (msg.from && String(msg.from.id) !== chatId) return null; // chat riêng thì người gửi và chat phải là một

  const limits = telegramLimits(contract);
  const nowMs = now.getTime();
  const sentMs = (msg.date ?? nowMs / 1000) * 1000;
  const ageS = (nowMs - sentMs) / 1000;
  const from = msg.from ?? {};
  const name = [from.first_name, from.last_name].filter(Boolean).join(' ') || msg.chat.title || '';
  const username = from.username ?? null;

  const touched = store.touch(chatId, { name, username });
  const st = store.state(chatId, nowMs);
  const approved = st === 'active' || st === 'paused';
  if (!approved && throttle && !throttle.allow(chatId, nowMs)) return reply(null, 'throttled', touched);
  const done = (text, action, changed = false) => reply(text, action, changed || touched);

  switch (cmd?.name) {
    case 'start': {
      if (isPreApproved(allowedChatIds, chatId)) {
        if (st === 'active') return done(startActiveReply(), 'start-active');
        if (st === 'paused') { store.resume(chatId); return done(startResumedReply(), 'start-resumed', true); }
        store.grant(chatId, { now: now.toISOString(), name, username });
        return done(approvedReply(), 'start-approved', true);
      }
      if (st === 'active') return done(startActiveReply(), 'start-active');
      if (st === 'paused') { store.resume(chatId); return done(startResumedReply(), 'start-resumed', true); }
      if (st === 'pending') {
        const left = Math.max(1, Math.ceil((Date.parse(store.getPending(chatId, nowMs).expiresAt) - nowMs) / 60_000));
        return done(startPendingReply({ chatId, minutesLeft: left }), 'start-pending');
      }
      // Lệnh /start cũ (gửi lúc bot tắt) đã quá hạn từ lúc gửi: không tạo yêu cầu đã chết
      const expiresMs = sentMs + limits.pendingMin * 60_000;
      if (expiresMs <= nowMs) return done(expiredReply(), 'start-expired');
      if (store.pendingCount(nowMs) >= limits.pendingMax) return done(startFullReply(), 'start-full');
      store.request(chatId, {
        requestedAt: new Date(sentMs).toISOString(), expiresAt: new Date(expiresMs).toISOString(), name, username,
      });
      return done(startNewReply({ chatId, contract }), 'start-new', true);
    }
    case 'stop':
      if (st === 'active') { store.pause(chatId); return done(stopActiveReply(), 'stop-paused', true); }
      if (st === 'paused') return done(stopPausedReply(), 'stop-already');
      if (st === 'pending') { store.reject(chatId); return done(stopPendingReply(), 'stop-cancelled', true); }
      return done(stopNoneReply(), 'stop-none');
    case 'doam':
    case 'nhietdo':
    case 'khongkhi':
    case 'trangthai': {
      if (!approved) {
        // Chưa được duyệt: không lộ số liệu, chỉ nhắc đăng ký (hoặc nhắc mã chat ID nếu đang chờ)
        if (st === 'pending') {
          const left = Math.max(1, Math.ceil((Date.parse(store.getPending(chatId, nowMs).expiresAt) - nowMs) / 60_000));
          return done(startPendingReply({ chatId, minutesLeft: left }), 'not-approved');
        }
        return done(stopNoneReply(), 'not-approved');
      }
      if (ageS > MAX_QUERY_AGE_S) return touched ? reply(null, 'stale-query', true) : null;
      const view = { latest: state.latest(), device: state.device(), contract, now };
      return done(METRIC_COMMANDS[cmd.name](view), cmd.name);
    }
    default:
      return done(unknownReply(), 'help'); // lệnh lạ, chữ thường, ảnh, nhãn dán…
  }
}

