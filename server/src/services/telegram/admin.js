// Quản lý người nhận cảnh báo (phía quản trị viên): xem danh sách, duyệt / từ chối yêu cầu, tạm dừng / bật lại, xoá.
// Chỉ làm việc với store và gửi tin báo cho người dùng; việc kiểm tra QUYỀN gọi nằm ở lớp HTTP
// (http/middleware/telegram-admin.js), còn lớp này kiểm tra DỮ LIỆU (mã hợp lệ, đúng trạng thái, còn chỗ).
//
// Bot nhắn cho người dùng khi: được duyệt · bị từ chối · bị xoá. (Tạm dừng / bật lại bởi quản trị viên không nhắn.)
// Yêu cầu hết hạn do bộ đếm nền của plugin nhắn, không qua đây.
import { telegramLimits } from './limits.js';
import { approvedReply, rejectedReply, removedReply } from './messages.js';
import { cleanText, maskChatId } from './text.js';

const CHAT_ID = /^-?\d{1,20}$/;

/** Lỗi nghiệp vụ có mã HTTP: lớp route đổi thành { error: { code, message } }. */
export class AdminError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = 'AdminError';
    this.status = status;
    this.code = code;
  }
}

const publicPending = (p) => ({
  chatId: p.chatId, name: p.name, username: p.username, requestedAt: p.requestedAt, expiresAt: p.expiresAt,
});
const publicSub = (s) => ({
  chatId: s.chatId, name: s.name, username: s.username, label: s.label, status: s.status,
  subscribedAt: s.subscribedAt, lastAlertAt: s.lastAlertAt,
});

/**
 * @param {object} deps
 * @param {object} deps.store
 * @param {(chatId: string, text: string) => Promise<{ ok: boolean, gone?: boolean }>} deps.deliver  gửi tin, không ném lỗi
 * @param {object} deps.contract
 * @param {object} deps.log
 * @param {() => Date} deps.now
 */
export function createAdminService({ store, deliver, contract, log, now }) {
  const limits = telegramLimits(contract);

  function id(chatId) {
    const s = typeof chatId === 'number' ? String(chatId) : chatId;
    if (typeof s !== 'string' || !CHAT_ID.test(s)) throw new AdminError(400, 'BAD_REQUEST', 'Mã chat ID chỉ gồm chữ số (tối đa 20 ký tự)');
    return s;
  }

  async function notify(chatId, text) {
    const r = await deliver(chatId, text);
    return Boolean(r?.ok);
  }

  return {
    /** Danh sách cho trang quản lý: hàng chờ (còn hạn), người nhận, hạn mức. */
    list() {
      const at = now();
      return {
        now: at.toISOString(),
        limits: { pendingMin: limits.pendingMin, pendingMax: limits.pendingMax, subscribersMax: limits.subscribersMax },
        pending: store.pendingList(at.getTime()).map(publicPending),
        subscribers: store.subscribers().map(publicSub),
      };
    },

    /** Kiểm tra một mã: còn yêu cầu chờ duyệt không (trước khi hiện thẻ xác nhận). */
    lookup(chatId) {
      const cid = id(chatId);
      const st = store.state(cid, now().getTime());
      if (st === 'active' || st === 'paused') throw new AdminError(409, 'ALREADY_REGISTERED', 'Mã này đã đăng ký rồi');
      if (st !== 'pending') throw new AdminError(404, 'NO_PENDING', 'Không có yêu cầu đang chờ cho mã này (có thể đã hết hạn)');
      return { pending: publicPending(store.getPending(cid, now().getTime())) };
    },

    async approve(chatId, label = '') {
      const cid = id(chatId);
      const at = now();
      const st = store.state(cid, at.getTime());
      if (st === 'active' || st === 'paused') throw new AdminError(409, 'ALREADY_REGISTERED', 'Mã này đã đăng ký rồi');
      if (st !== 'pending') throw new AdminError(404, 'NO_PENDING', 'Không có yêu cầu đang chờ cho mã này (có thể đã hết hạn)');
      if (store.subscriberCount() >= limits.subscribersMax) {
        throw new AdminError(409, 'LIMIT', `Đã đủ ${limits.subscribersMax} người nhận. Xoá bớt một người trước khi duyệt thêm`);
      }
      const sub = store.approve(cid, { now: at.toISOString(), label: cleanText(label, 60) });
      await store.save(); // lưu trước, rồi mới nhắn: nhắn lỗi cũng không mất việc đã duyệt
      const notified = await notify(cid, approvedReply());
      log.info(`Đã duyệt người nhận: chat ${maskChatId(cid)}`);
      return { subscriber: publicSub(sub), notified };
    },

    async reject(chatId) {
      const cid = id(chatId);
      if (!store.getPending(cid, now().getTime())) throw new AdminError(404, 'NO_PENDING', 'Không có yêu cầu đang chờ cho mã này (có thể đã hết hạn)');
      store.reject(cid);
      await store.save();
      const notified = await notify(cid, rejectedReply());
      log.info(`Đã từ chối yêu cầu: chat ${maskChatId(cid)}`);
      return { notified };
    },

    async pause(chatId) {
      const cid = id(chatId);
      const sub = store.getSubscriber(cid);
      if (!sub) throw new AdminError(404, 'NOT_FOUND', 'Không có người nhận này');
      store.pause(cid);
      await store.save();
      log.info(`Đã tạm dừng người nhận: chat ${maskChatId(cid)}`);
      return { subscriber: publicSub(store.getSubscriber(cid)) };
    },

    async resume(chatId) {
      const cid = id(chatId);
      const sub = store.getSubscriber(cid);
      if (!sub) throw new AdminError(404, 'NOT_FOUND', 'Không có người nhận này');
      store.resume(cid);
      await store.save();
      log.info(`Đã bật lại người nhận: chat ${maskChatId(cid)}`);
      return { subscriber: publicSub(store.getSubscriber(cid)) };
    },

    async remove(chatId) {
      const cid = id(chatId);
      if (!store.remove(cid)) throw new AdminError(404, 'NOT_FOUND', 'Không có người nhận này');
      await store.save();
      const notified = await notify(cid, removedReply());
      log.info(`Đã xoá người nhận: chat ${maskChatId(cid)}`);
      return { notified };
    },
  };
}
