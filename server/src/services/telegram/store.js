// Người nhận cảnh báo và trạng thái bot, lưu ra file để khởi động lại không mất đăng ký và không gửi lại cảnh báo ngay.
//
// File: server/data/telegram-<mode>-<deviceId>.json (thư mục data/ đã ignore; chứa chat ID và tên người dùng nên
// KHÔNG commit). Ghi với quyền 0600 (thư mục 0700): máy dùng chung thì người khác không đọc được.
// Tách theo MODE để người thử bot giả lập không lẫn với người nhận cảnh báo thật.
//
// {
//   "v": 2, "deviceId": "sc-01", "mode": "sim",
//   "nextUpdateOffset": 0,                          // update_id kế tiếp cần lấy, để không xử lý lại tin cũ
//   "subscribers": { "<chatId>": {                  // người đã được duyệt
//       "status": "active" | "paused",              // paused = tự /stop, vẫn nằm trong danh sách
//       "subscribedAt": "<ISO>", "lastAlertAt": "<ISO>" | null,
//       "label": "<ghi chú do quản trị viên đặt>", "name": "<tên Telegram>", "username": "<không có @>" | null } },
//   "pending": { "<chatId>": {                      // yêu cầu đang chờ duyệt (hết hạn tự xoá)
//       "requestedAt": "<ISO>", "expiresAt": "<ISO>", "name": "...", "username": "..." | null } }
// }
// File v1 (chưa có duyệt): mọi người nhận cũ thành "active".
import fs from 'node:fs';
import path from 'node:path';
import { cleanText } from './text.js';

const FILE_VERSION = 2;
const CHAT_ID = /^-?\d{1,20}$/;
const USERNAME = /^[A-Za-z0-9_]{1,32}$/;
const STATUSES = ['active', 'paused'];
const isIso = (v) => typeof v === 'string' && !Number.isNaN(Date.parse(v));
const cleanUsername = (v) => (typeof v === 'string' && USERNAME.test(v) ? v : null);

/**
 * @param {object} opts
 * @param {string} opts.dir       config.dataDir
 * @param {string} opts.mode      config.mode
 * @param {string} opts.deviceId  config.deviceId
 * @param {object} opts.log
 */
export function createTelegramStore({ dir, mode, deviceId, log }) {
  const file = path.join(dir, `telegram-${mode}-${deviceId}.json`);
  let offset = 0;
  let subs = new Map(); // chatId (chuỗi) → { status, subscribedAt, lastAlertAt, label, name, username }
  let pending = new Map(); // chatId → { requestedAt, expiresAt, name, username }
  let queue = Promise.resolve();
  let queued = false;

  /** File hỏng: giữ lại bản .bak để xem, rồi bắt đầu file mới (không làm sập backend). */
  function quarantine(why) {
    log.warn(`Bỏ qua ${file}: ${why}. Đổi tên thành .bak và bắt đầu danh sách mới`);
    try {
      fs.renameSync(file, `${file}.bak`);
      fs.chmodSync(`${file}.bak`, 0o600);
    } catch (err) {
      log.warn(`Không đổi tên được ${file}: ${err.message}`);
    }
  }

  function parseSub(id, s) {
    if (!CHAT_ID.test(id) || !isIso(s?.subscribedAt) || (s.lastAlertAt !== null && !isIso(s.lastAlertAt))) return null;
    return {
      status: STATUSES.includes(s.status) ? s.status : 'active',
      subscribedAt: s.subscribedAt,
      lastAlertAt: s.lastAlertAt ?? null,
      label: cleanText(s.label, 60),
      name: cleanText(s.name, 64),
      username: cleanUsername(s.username),
    };
  }

  function parse(data) {
    if ((data?.v !== 1 && data?.v !== FILE_VERSION) || data.deviceId !== deviceId) return 'sai phiên bản hoặc không phải của thiết bị này';
    if (!Number.isSafeInteger(data.nextUpdateOffset) || data.nextUpdateOffset < 0) return 'nextUpdateOffset không hợp lệ';
    if (!data.subscribers || typeof data.subscribers !== 'object' || Array.isArray(data.subscribers)) return 'thiếu subscribers';
    const nextSubs = new Map();
    for (const [id, s] of Object.entries(data.subscribers)) {
      const sub = parseSub(id, s);
      if (!sub) return `người nhận ${id} không hợp lệ`;
      nextSubs.set(id, sub);
    }
    const nextPending = new Map();
    if (data.v === FILE_VERSION) {
      if (!data.pending || typeof data.pending !== 'object' || Array.isArray(data.pending)) return 'thiếu pending';
      for (const [id, p] of Object.entries(data.pending)) {
        if (!CHAT_ID.test(id) || !isIso(p?.requestedAt) || !isIso(p?.expiresAt)) return `yêu cầu ${id} không hợp lệ`;
        if (nextSubs.has(id)) continue; // đã được duyệt rồi: bỏ yêu cầu thừa
        nextPending.set(id, { requestedAt: p.requestedAt, expiresAt: p.expiresAt, name: cleanText(p.name, 64), username: cleanUsername(p.username) });
      }
    }
    offset = data.nextUpdateOffset;
    subs = nextSubs;
    pending = nextPending;
    return null;
  }

  const live = (p, nowMs) => Date.parse(p.expiresAt) > nowMs;

  return {
    file,

    /** Đọc file lúc khởi động. Không có file → danh sách trống. */
    load() {
      let raw;
      try {
        raw = fs.readFileSync(file, 'utf8');
      } catch (err) {
        if (err.code !== 'ENOENT') log.warn(`Không đọc được ${file}: ${err.message}`);
        return;
      }
      let data;
      try {
        data = JSON.parse(raw);
      } catch {
        quarantine('không phải JSON hợp lệ');
        return;
      }
      const error = parse(data);
      if (error) quarantine(error);
    },

    get offset() { return offset; },
    /** Chỉ tăng, không lùi (tránh xử lý lại tin cũ). */
    setOffset(n) { if (Number.isSafeInteger(n) && n > offset) offset = n; },

    /** 'active' | 'paused' | 'pending' | null. Yêu cầu đã quá hạn (chưa kịp dọn) tính là null. */
    state(chatId, nowMs = Date.now()) {
      const id = String(chatId);
      const s = subs.get(id);
      if (s) return s.status;
      const p = pending.get(id);
      return p && live(p, nowMs) ? 'pending' : null;
    },

    // ---------- Yêu cầu chờ duyệt ----------
    pendingCount: (nowMs = Date.now()) => [...pending.values()].filter((p) => live(p, nowMs)).length,
    pendingList: (nowMs = Date.now()) => [...pending]
      .filter(([, p]) => live(p, nowMs))
      .map(([chatId, p]) => ({ chatId, ...p }))
      .sort((a, b) => Date.parse(a.requestedAt) - Date.parse(b.requestedAt)),
    getPending(chatId, nowMs = Date.now()) {
      const p = pending.get(String(chatId));
      return p && live(p, nowMs) ? { chatId: String(chatId), ...p } : null;
    },
    /** Tạo yêu cầu mới (nơi gọi đã kiểm tra chưa có và chưa đầy). Giờ hết hạn tính từ lúc người dùng gửi /start. */
    request(chatId, { requestedAt, expiresAt, name, username }) {
      pending.set(String(chatId), { requestedAt, expiresAt, name: cleanText(name, 64), username: cleanUsername(username) });
    },
    /** Duyệt: yêu cầu → người nhận đang nhận. null nếu không có yêu cầu còn hạn. */
    approve(chatId, { now, nowMs = Date.parse(now), label = '' }) {
      const id = String(chatId);
      const p = pending.get(id);
      if (!p || !live(p, nowMs)) return null;
      pending.delete(id);
      const sub = { status: 'active', subscribedAt: now, lastAlertAt: null, label: cleanText(label, 60), name: p.name, username: p.username };
      subs.set(id, sub);
      return { chatId: id, ...sub };
    },
    /** Duyệt sẵn (người trong TELEGRAM_ALLOWED_CHAT_IDS): vào thẳng danh sách, không qua hàng chờ. */
    grant(chatId, { now, name, username }) {
      const id = String(chatId);
      pending.delete(id);
      const sub = { status: 'active', subscribedAt: now, lastAlertAt: null, label: '', name: cleanText(name, 64), username: cleanUsername(username) };
      subs.set(id, sub);
      return { chatId: id, ...sub };
    },
    /** Từ chối hoặc người dùng tự huỷ yêu cầu. */
    reject(chatId) {
      const id = String(chatId);
      const p = pending.get(id);
      if (!p) return null;
      pending.delete(id);
      return { chatId: id, ...p };
    },
    /** Xoá các yêu cầu đã quá hạn. @returns {object[]} các yêu cầu vừa xoá (để báo cho người dùng) */
    expireDue(nowMs = Date.now()) {
      const due = [];
      for (const [chatId, p] of pending) {
        if (!live(p, nowMs)) { pending.delete(chatId); due.push({ chatId, ...p }); }
      }
      return due;
    },

    // ---------- Người nhận ----------
    subscriberCount: () => subs.size,
    has: (chatId) => subs.has(String(chatId)),
    getSubscriber(chatId) {
      const s = subs.get(String(chatId));
      return s ? { chatId: String(chatId), ...s } : null;
    },
    /** Bản sao danh sách người nhận (cả đang nhận lẫn tạm dừng). */
    subscribers: () => [...subs].map(([chatId, s]) => ({ chatId, ...s })),
    activeSubscribers: () => [...subs].filter(([, s]) => s.status === 'active').map(([chatId, s]) => ({ chatId, ...s })),
    /** @returns {boolean} true nếu đổi trạng thái */
    pause(chatId) {
      const s = subs.get(String(chatId));
      if (!s || s.status === 'paused') return false;
      s.status = 'paused';
      return true;
    },
    resume(chatId) {
      const s = subs.get(String(chatId));
      if (!s || s.status === 'active') return false;
      s.status = 'active';
      return true;
    },
    /** Xoá hẳn. @returns {object|null} bản ghi đã xoá */
    remove(chatId) {
      const id = String(chatId);
      const s = subs.get(id);
      if (!s) return null;
      subs.delete(id);
      return { chatId: id, ...s };
    },
    markAlerted(chatId, at) {
      const s = subs.get(String(chatId));
      if (s) s.lastAlertAt = at;
    },
    /** Cập nhật tên / username Telegram nếu người dùng đã đổi. @returns {boolean} true nếu có thay đổi */
    touch(chatId, { name, username }) {
      const rec = subs.get(String(chatId)) ?? pending.get(String(chatId));
      if (!rec) return false;
      const n = cleanText(name, 64);
      const u = cleanUsername(username);
      const changed = (n && n !== rec.name) || u !== rec.username;
      if (!changed) return false;
      if (n) rec.name = n;
      rec.username = u;
      return true;
    },

    /**
     * Ghi file: lần lượt, qua file tạm rồi đổi tên (không bao giờ để lại file ghi dở), quyền 0600.
     * Gọi nhiều lần liền nhau chỉ ghi một lần với nội dung mới nhất.
     */
    save() {
      if (queued) return queue;
      queued = true;
      queue = queue.then(async () => {
        queued = false;
        const body = `${JSON.stringify({
          v: FILE_VERSION, deviceId, mode, nextUpdateOffset: offset,
          subscribers: Object.fromEntries(subs), pending: Object.fromEntries(pending),
        }, null, 2)}\n`;
        const tmp = `${file}.tmp`;
        try {
          await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
          await fs.promises.writeFile(tmp, body, { encoding: 'utf8', mode: 0o600 });
          await fs.promises.rename(tmp, file);
        } catch (err) {
          log.warn(`Không lưu được ${file}: ${err.message}`);
        }
      });
      return queue;
    },

    /** Chờ các lần ghi còn dở (gọi khi tắt backend). */
    flush: () => queue,
  };
}
