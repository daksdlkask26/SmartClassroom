// WebSocket /ws: đẩy dữ liệu thời gian thực cho trình duyệt (contract/README.md mục 5).
// Chỉ một chiều server → client. Lệnh từ trình duyệt đi qua REST.
import { WebSocketServer } from 'ws';
import { publicTelegram } from '../config.js';

const HEARTBEAT_MS = 30_000;
const MAX_TIMEOUT_MS = 2_147_483_647; // giới hạn 32-bit của setTimeout (~24,8 ngày)
export const WS_CLOSE_AUTH_EXPIRED = 4401;
const WS_CLOSE_AUTH_REASON = 'phiên hết hạn';

/** Chặn trang web lạ mở WebSocket tới máy chủ này (cross-site WebSocket hijacking). */
export function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true; // công cụ dòng lệnh, kiểm thử — không phải trình duyệt
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

/**
 * @param {object} deps
 * @param {import('node:http').Server} deps.server
 * @param {object} deps.state
 * @param {object} deps.bus
 * @param {object} deps.config
 * @param {object} deps.log
 * @param {(req) => boolean} [deps.authorize]  ID 8 kiểm tra phiên và gắn req.auth ({ user, expiresAt, tokenHash })
 * @param {() => number} [deps.now]            đồng hồ ms (tiêm được khi kiểm thử)
 */
export function createWsServer({ server, state, bus, config, log, authorize = () => true, now = () => Date.now() }) {
  /** @type {Map<string, Set<import('ws').WebSocket>>} tokenHash → các socket cùng phiên (nhiều tab) */
  const socketsBySession = new Map();

  function clearExpiryTimer(ws) {
    if (ws.expiryTimer) {
      clearTimeout(ws.expiryTimer);
      ws.expiryTimer = null;
    }
  }

  function detachSession(ws) {
    clearExpiryTimer(ws);
    const tokenHash = ws.auth?.tokenHash;
    if (!tokenHash) return;
    const group = socketsBySession.get(tokenHash);
    if (!group) return;
    group.delete(ws);
    if (group.size === 0) socketsBySession.delete(tokenHash);
  }

  function expireSocket(ws) {
    detachSession(ws);
    if (ws.readyState === ws.OPEN || ws.readyState === ws.CONNECTING) {
      ws.close(WS_CLOSE_AUTH_EXPIRED, WS_CLOSE_AUTH_REASON);
    }
  }

  function scheduleExpiry(ws) {
    clearExpiryTimer(ws);
    const auth = ws.auth;
    if (!auth || !Number.isFinite(auth.expiresAt)) return;
    const remainMs = auth.expiresAt - now();
    if (remainMs <= 0) {
      expireSocket(ws);
      return;
    }
    ws.expiryTimer = setTimeout(() => {
      ws.expiryTimer = null;
      if (auth.expiresAt <= now()) expireSocket(ws);
      else scheduleExpiry(ws);
    }, Math.min(remainMs, MAX_TIMEOUT_MS));
    ws.expiryTimer.unref?.();
  }

  function attachSession(ws, auth) {
    ws.auth = { user: auth.user, expiresAt: auth.expiresAt, tokenHash: auth.tokenHash };
    let group = socketsBySession.get(auth.tokenHash);
    if (!group) {
      group = new Set();
      socketsBySession.set(auth.tokenHash, group);
    }
    group.add(ws);
    ws.on('close', () => detachSession(ws));
    scheduleExpiry(ws);
  }

  const wss = new WebSocketServer({
    server,
    path: '/ws',
    maxPayload: 4 * 1024,
    verifyClient: ({ req }, done) => {
      if (!sameOrigin(req)) {
        log.warn(`Từ chối WebSocket từ origin lạ: ${req.headers.origin}`);
        return done(false, 403, 'Forbidden');
      }
      if (!authorize(req)) return done(false, 401, 'Unauthorized');
      done(true);
    },
  });

  const envelope = (type, data) => JSON.stringify({ type, at: new Date().toISOString(), data });

  function broadcast(type, data) {
    const msg = envelope(type, data);
    const currentMs = now();
    for (const ws of wss.clients) {
      if (ws.readyState !== ws.OPEN) continue;
      if (ws.auth && ws.auth.expiresAt <= currentMs) {
        expireSocket(ws);
        continue;
      }
      ws.send(msg);
    }
  }

  wss.on('connection', (ws, req) => {
    if (req.auth) {
      if (req.auth.expiresAt <= now()) {
        ws.close(WS_CLOSE_AUTH_EXPIRED, WS_CLOSE_AUTH_REASON);
        return;
      }
      attachSession(ws, req.auth);
    }
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });
    ws.on('message', () => {}); // bỏ qua: client không gửi lệnh qua WebSocket
    ws.on('error', (err) => log.debug('Lỗi kết nối WebSocket:', err.message));
    ws.send(envelope('hello', {
      serverTime: new Date().toISOString(),
      mode: config.mode,
      config: config.contract,
      ...state.snapshot(),
      telegram: publicTelegram(config), // chỉ tên bot, không bao giờ có token
    }));
    log.debug(`Trình duyệt kết nối (${req.socket.remoteAddress}), đang có ${wss.clients.size}`);
  });

  const offs = [
    bus.on('reading', (r) => broadcast('reading', r), 'ws'),
    bus.on('device', (d) => broadcast('device', d), 'ws'),
    bus.on('led:sent', (l) => broadcast('led', l), 'ws'),
  ];

  // Ping định kỳ, đóng kết nối không trả lời (tab đã đóng, mạng rớt)
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) { ws.terminate(); continue; }
      ws.isAlive = false;
      ws.ping();
    }
  }, HEARTBEAT_MS).unref();

  return {
    clientCount: () => wss.clients.size,
    /** Đóng mọi WebSocket đang dùng phiên tokenHash (khi đăng xuất / thu hồi). */
    closeSession(tokenHash) {
      if (!tokenHash) return 0;
      const group = socketsBySession.get(tokenHash);
      if (!group) return 0;
      const targets = [...group];
      for (const ws of targets) expireSocket(ws);
      return targets.length;
    },
    close() {
      clearInterval(heartbeat);
      offs.forEach((off) => off());
      for (const group of socketsBySession.values()) {
        for (const ws of group) clearExpiryTimer(ws);
      }
      socketsBySession.clear();
      for (const ws of wss.clients) {
        clearExpiryTimer(ws);
        ws.terminate();
      }
      return new Promise((r) => wss.close(() => r()));
    },
  };
}
