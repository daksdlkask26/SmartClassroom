// Ứng dụng Express: API dưới /api, phục vụ thư mục frontend/, các đường dẫn trang trả về index.html.
import path from 'node:path';
import express from 'express';
import { ApiError, sendError } from './errors.js';
import { attachSession, requireAuth, requireSameOrigin } from './middleware/auth.js';
import { authRoutes } from './routes/auth.js';
import { deviceRoutes } from './routes/device.js';
import { healthRoutes } from './routes/health.js';
import { historyRoutes } from './routes/history.js';
import { ledRoutes } from './routes/led.js';
import { sessionRoutes } from './routes/session.js';
import { stateRoutes } from './routes/state.js';

/**
 * @param {object} deps
 * @param {object} deps.config                     từ loadConfig()
 * @param {object} deps.log                        từ createLogger()
 * @param {() => string} [deps.getMqttStatus]      'connected' | 'disconnected'
 * @param {object} [deps.state]                    createState() — cần cho /api/state
 * @param {object} [deps.history]                  provider lịch sử — cần cho /api/history
 * @param {(cmd: object) => Promise} [deps.publishLedCmd]     gửi led/cmd — cần cho /api/led/* (cùng với state)
 * @param {(cmd: object) => Promise} [deps.publishConfigCmd]  gửi config/cmd — cần cho /api/device/* (cùng với state)
 * @param {object} [deps.authService]              createAuthService() — bật khi AUTH_ENABLED=true
 * @param {object} [deps.loginLimiter]             createLoginLimiter() — giới hạn lần đăng nhập sai
 * @param {(tokenHash: string) => void} [deps.onLogout]  gọi sau khi thu hồi phiên (đóng các WS cùng phiên)
 */
export function createApp({
  config, log, getMqttStatus = () => 'disconnected', state, history, publishLedCmd, publishConfigCmd, authService = null, loginLimiter = null, onLogout = null,
}) {
  const app = express();
  app.disable('x-powered-by');

  app.use((_req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Referrer-Policy', 'same-origin');
    next();
  });

  // ---------- API ----------
  const api = express.Router();
  api.use(express.json({ limit: '8kb' }));
  api.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  // Gắn req.auth từ cookie sc_session ngay đầu /api để /api/session, plugin và requireAuth đều đọc được.
  api.use(attachSession({ config, authService }));

  // Công khai
  api.use(healthRoutes({ config, getMqttStatus }));
  api.use(sessionRoutes({ config }));
  api.use(authRoutes({ config, authService, limiter: loginLimiter, onLogout }));

  // Route do plugin đăng ký (ví dụ /api/telegram/*) đặt TRƯỚC requireAuth vì mỗi plugin tự bảo vệ độc lập
  // (telegramAdminGuard trả 403 đồng nhất và hỗ trợ Bearer token không cần cookie phiên).
  const pluginRoutes = express.Router();
  api.use(pluginRoutes);

  // Các route cốt lõi cần phiên đăng nhập khi AUTH_ENABLED=true và chặn POST khác Origin
  api.use(requireAuth({ config }));
  api.use(requireSameOrigin);
  if (state) api.use(stateRoutes({ config, state }));
  if (history) api.use(historyRoutes({ history }));
  if (state && publishLedCmd) api.use(ledRoutes({ config, state, publishLedCmd }));
  if (state && publishConfigCmd) api.use(deviceRoutes({ config, state, publishConfigCmd }));

  api.use((req, res) => sendError(res, 404, 'NOT_FOUND', `Không có API ${req.method} ${req.originalUrl}`));
  app.use('/api', api);
  app.mountPlugin = (name, router) => pluginRoutes.use(`/${name}`, router);

  // ---------- Giao diện ----------
  app.use(express.static(config.webRoot, { index: 'index.html', extensions: ['html'] }));

  // Đường dẫn trang (/giam-sat, /lich-su?…) do router phía trình duyệt xử lý.
  // Chỉ trả index.html cho GET muốn nhận HTML và không giống tên tệp (không có dấu chấm).
  app.get('/{*splat}', (req, res, next) => {
    if (path.extname(req.path) || !req.accepts('html')) return next();
    res.sendFile(path.join(config.webRoot, 'index.html'));
  });

  app.use((req, res) => res.status(404).type('text/plain; charset=utf-8').send('Không tìm thấy'));

  // ---------- Lỗi ----------
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, _next) => {
    if (err instanceof ApiError) return sendError(res, err.status, err.code, err.message);
    if (err.type === 'entity.parse.failed') return sendError(res, 400, 'BAD_REQUEST', 'Thân yêu cầu không phải JSON hợp lệ');
    if (err.type === 'entity.too.large') return sendError(res, 413, 'PAYLOAD_TOO_LARGE', 'Thân yêu cầu quá lớn');
    log.error(`${req.method} ${req.originalUrl}`, err);
    sendError(res, 500, 'INTERNAL', 'Lỗi máy chủ');
  });

  return app;
}
