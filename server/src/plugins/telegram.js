// Plugin bot Telegram (chức năng ID 6, 7): cảnh báo độ ẩm, trả lời /start /stop /trangthai /doam /nhietdo /khongkhi,
// và API quản lý người nhận (duyệt / từ chối / tạm dừng / xoá) cho trang Telegram của website.
//
// - Cấu hình: TELEGRAM_BOT_TOKEN, TELEGRAM_BOT_USERNAME, TELEGRAM_ALLOWED_CHAT_IDS (danh sách duyệt sẵn),
//   TELEGRAM_ADMIN_TOKEN (tuỳ chọn) trong server/.env. Chưa có token thì plugin tự tắt, backend vẫn chạy.
// - Đăng ký cần quản trị viên duyệt: /start tạo yêu cầu chờ `telegram.pendingMin` phút (quá hạn tự xoá và báo người dùng).
// - Nhận lệnh bằng long polling (getUpdates) vì backend chạy trên laptop, không có domain HTTPS cho webhook.
// - register() trả về NGAY: kiểm tra token, đăng ký lệnh và polling chạy nền, nên Telegram chậm hay mất mạng
//   không làm backend khởi động chậm. Lỗi Telegram chỉ ghi log, không bao giờ làm sập backend.
// - Chỉ MỘT máy chạy bot với mỗi token (contract/README.md mục 8); máy khác đặt PLUGINS_DISABLED=telegram.
import { telegramAdminRoutes } from '../http/routes/telegram-admin.js';
import { createAdminService } from '../services/telegram/admin.js';
import { planAlert } from '../services/telegram/alerts.js';
import { createTelegramClient, sleep as defaultSleep } from '../services/telegram/client.js';
import { createReplyThrottle, handleUpdate } from '../services/telegram/commands.js';
import { telegramLimits } from '../services/telegram/limits.js';
import { alertMessage, COMMANDS, expiredReply, withMode } from '../services/telegram/messages.js';
import { runPolling } from '../services/telegram/poller.js';
import { createTelegramStore } from '../services/telegram/store.js';
import { maskChatId } from '../services/telegram/text.js';

const STARTUP_MAX_BACKOFF_MS = 60_000;
const SWEEP_MS = 30_000;

/** Chat bị chặn / không còn tồn tại: không thử gửi mãi. */
const isGone = (err) => err.kind === 'forbidden'
  || (err.kind === 'bad-request' && /chat not found|user is deactivated/i.test(err.description ?? ''));

const ACTION_LOG = {
  'start-new': (id) => `Yêu cầu đăng ký mới: chat ${id}`,
  'start-approved': (id) => `Người duyệt sẵn vào danh sách: chat ${id}`,
  'start-resumed': (id) => `Đã bật lại: chat ${id}`,
  'stop-paused': (id) => `Đã tạm dừng: chat ${id}`,
  'stop-cancelled': (id) => `Đã huỷ yêu cầu đăng ký: chat ${id}`,
  'start-full': (id) => `Hàng chờ đầy, từ chối yêu cầu mới: chat ${id}`,
};

/**
 * `createClient`, `now`, `wait`, `sweepMs` chỉ để kiểm thử (Telegram giả, đồng hồ giả).
 * `http`: Express Router do khung cấp (gắn tại /api/telegram); không có khi chạy không kèm HTTP.
 */
export async function register({
  bus, state, config, log, http, createClient = createTelegramClient, now = () => new Date(), wait = defaultSleep, sweepMs = SWEEP_MS,
}) {
  if (!config.telegram) {
    log.info('Tắt: chưa đặt TELEGRAM_BOT_TOKEN trong server/.env');
    return undefined;
  }

  const { username, allowedChatIds, adminToken } = config.telegram;
  const contract = config.contract;
  const limits = telegramLimits(contract);
  const client = createClient({ token: config.telegram.token, wait });
  const store = createTelegramStore({ dir: config.dataDir, mode: config.mode, deviceId: config.deviceId, log });
  store.load();
  const throttle = createReplyThrottle();

  log.info(`Bot @${username}: ${store.activeSubscribers().length} người đang nhận, ${store.pendingCount(now().getTime())} yêu cầu chờ duyệt (${store.file})`);
  if (allowedChatIds.length) log.info(`${allowedChatIds.length} chat ID được duyệt sẵn (TELEGRAM_ALLOWED_CHAT_IDS)`);
  if (config.mode !== 'live') log.info(`MODE=${config.mode}: mọi tin bot gửi đều có nhãn [GIẢ LẬP]. Nên dùng bot riêng cho giả lập`);
  if (http) {
    log.info(adminToken
      ? 'Quản lý người nhận: cần TELEGRAM_ADMIN_TOKEN (Authorization: Bearer …)'
      : (config.authEnabled ? 'Quản lý người nhận: cần tài khoản quản trị' : 'Quản lý người nhận: chỉ mở được từ chính máy chủ (đặt TELEGRAM_ADMIN_TOKEN để quản lý từ máy khác)'));
  }

  const ctrl = new AbortController();
  const { signal } = ctrl;
  let disabled = false; // token sai (401): ngừng gửi để không báo lỗi lặp lại mỗi bản tin

  const send = (chatId, text) => client.sendMessage(chatId, withMode(text, config.mode), { signal });

  /**
   * Gửi một tin theo lệnh của người dùng hoặc của quản trị viên; KHÔNG ném lỗi.
   * @returns {Promise<{ ok: boolean, gone?: boolean }>}
   */
  async function deliver(chatId, text) {
    if (disabled) return { ok: false };
    try {
      await send(chatId, text);
      return { ok: true };
    } catch (err) {
      if (err.kind === 'aborted') return { ok: false };
      if (err.kind === 'unauthorized') {
        disabled = true;
        log.error('Telegram từ chối token (401): ngừng gửi tin');
        return { ok: false };
      }
      const gone = isGone(err);
      log.warn(`Không gửi được tin tới chat ${maskChatId(chatId)}: ${err.message}`);
      return { ok: false, gone };
    }
  }

  const admin = createAdminService({ store, deliver, contract, log, now });
  if (http) http.use(telegramAdminRoutes({ admin, config, log }));

  // ---------- Lệnh ----------
  async function onUpdate(update) {
    const r = handleUpdate(update, { store, state, contract, botUsername: username, allowedChatIds, now: now(), throttle });
    if (!r) return;
    const mask = maskChatId(r.chatId);
    if (ACTION_LOG[r.action]) log.info(ACTION_LOG[r.action](mask));
    if (r.changed) await store.save();
    if (r.text == null) return;
    const res = await deliver(r.chatId, r.text);
    if (res.gone) {
      // Người dùng đã chặn bot / xoá chat: bỏ khỏi danh sách và hàng chờ
      const removed = store.remove(r.chatId) ?? store.reject(r.chatId);
      if (removed) await store.save();
    }
  }

  // ---------- Khởi động nền: kiểm tra token, đăng ký lệnh, rồi polling ----------
  async function startup() {
    let backoff = 1000;
    let warned = false;
    let me;
    while (!signal.aborted) {
      try {
        me = await client.getMe({ signal });
        break;
      } catch (err) {
        if (err.kind === 'aborted' || signal.aborted) return;
        if (err.kind === 'unauthorized') {
          disabled = true;
          log.error('Telegram từ chối token (401). Kiểm tra TELEGRAM_BOT_TOKEN trong server/.env. Bot tắt; backend vẫn chạy');
          return;
        }
        if (!warned) log.warn(`Chưa kết nối được Telegram, tự thử lại: ${err.message}`);
        warned = true;
        try { await wait(backoff, signal); } catch { return; }
        backoff = Math.min(backoff * 2, STARTUP_MAX_BACKOFF_MS);
      }
    }
    if (!me) return;
    if (String(me.username).toLowerCase() !== username.toLowerCase()) {
      log.warn(`Token là của @${me.username} nhưng TELEGRAM_BOT_USERNAME=${username}: trang web sẽ chỉ sai bot`);
    }
    try {
      const hook = await client.getWebhookInfo({ signal });
      if (hook?.url) {
        log.error('Bot đang đặt webhook nên không nhận lệnh bằng polling được (409). '
          + 'Xoá webhook: mở https://api.telegram.org/bot<TOKEN>/deleteWebhook trong trình duyệt');
      }
    } catch (err) {
      if (err.kind !== 'aborted') log.debug(`Không đọc được webhook: ${err.message}`);
    }
    try {
      await client.setMyCommands(COMMANDS, { signal });
    } catch (err) {
      if (err.kind !== 'aborted') log.warn(`Không đăng ký được danh sách lệnh: ${err.message}`);
    }
    if (signal.aborted) return;
    log.info(`Bot @${me.username} đang nhận lệnh`);
    const result = await runPolling({ client, store, onUpdate, log, signal, wait });
    if (result === 'unauthorized') disabled = true;
  }
  const running = startup().catch((err) => log.error(`Bot dừng vì lỗi không lường trước: ${err.message}`));

  // ---------- Dọn yêu cầu hết hạn (nhắn người dùng gửi lại /start) ----------
  async function sweepNow() {
    const due = store.expireDue(now().getTime());
    if (!due.length) return;
    await store.save();
    for (const p of due) {
      log.info(`Yêu cầu đăng ký hết hạn: chat ${maskChatId(p.chatId)}`);
      await deliver(p.chatId, expiredReply());
    }
  }
  let sweeping = Promise.resolve();
  const sweep = () => {
    sweeping = sweeping.then(sweepNow).catch((err) => log.error(`Lỗi khi dọn yêu cầu hết hạn: ${err.message}`));
    return sweeping;
  };
  const sweeper = setInterval(sweep, sweepMs);
  sweeper.unref?.();

  // ---------- Cảnh báo ----------
  let failing = false;
  async function checkAlert(reading) {
    if (disabled) return;
    const at = now();
    const plan = planAlert(reading, store.activeSubscribers(), { limits, now: at });
    if (!plan || !plan.recipients.length) return;

    const text = alertMessage({ kind: plan.kind, reading, contract });
    let changed = false;
    let sent = 0;
    for (const chatId of plan.recipients) {
      try {
        await send(chatId, text);
        store.markAlerted(chatId, at.toISOString()); // chỉ tính cooldown khi đã gửi được
        changed = true;
        sent++;
      } catch (err) {
        if (err.kind === 'aborted') break;
        if (err.kind === 'unauthorized') {
          disabled = true;
          log.error('Telegram từ chối token (401): ngừng gửi cảnh báo');
          break;
        }
        if (isGone(err)) {
          store.remove(chatId);
          changed = true;
          log.warn(`Chat ${maskChatId(chatId)} đã chặn bot hoặc không còn tồn tại: xoá khỏi danh sách nhận`);
        } else if (!failing) {
          failing = true;
          log.warn(`Chưa gửi được cảnh báo tới chat ${maskChatId(chatId)}, sẽ thử lại ở bản tin sau: ${err.message}`);
        } else {
          log.debug(`Vẫn chưa gửi được cảnh báo tới chat ${maskChatId(chatId)}: ${err.message}`);
        }
      }
    }
    if (sent) {
      failing = false;
      log.info(`Đã gửi cảnh báo độ ẩm ${plan.kind === 'high' ? 'cao' : 'thấp'} (${reading.humidity} %) tới ${sent} người`);
    }
    if (changed) await store.save();
  }

  // Xử lý lần lượt từng bản tin: không gửi chồng khi bản tin đến dồn, không đọc/ghi cooldown chen nhau.
  let chain = Promise.resolve();
  const off = bus.on('reading', (reading) => {
    chain = chain.then(() => checkAlert(reading)).catch((err) => log.error(`Lỗi khi xét cảnh báo: ${err.message}`));
  }, 'telegram');

  return {
    /** Chờ các bản tin đã nhận được xét cảnh báo xong (kiểm thử dùng). */
    idle: () => chain,
    /** Dọn yêu cầu hết hạn ngay (kiểm thử dùng; bình thường bộ đếm nền tự chạy). */
    sweep,
    /** Dịch vụ quản lý người nhận (kiểm thử dùng; trình duyệt đi qua /api/telegram). */
    admin,

    async close() {
      off();
      clearInterval(sweeper);
      ctrl.abort(); // huỷ long polling và các lần chờ thử lại
      await running;
      await chain;
      await sweeping;
      await store.save();
      await store.flush();
    },
  };
}
