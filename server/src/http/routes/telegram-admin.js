// API quản lý người nhận cảnh báo Telegram — gắn dưới /api/telegram bởi plugin telegram (plugins/telegram.js).
// Mọi route đi qua telegramAdminGuard (xem middleware/telegram-admin.js). Chat ID luôn là CHUỖI.
//
//   GET  /api/telegram/subscribers   → { now, limits, pending[], subscribers[] }
//   GET  /api/telegram/lookup/:id    → { pending }                       (404 NO_PENDING · 409 ALREADY_REGISTERED)
//   POST /api/telegram/approve       { chatId, label? } → { subscriber, notified }   (… 409 LIMIT)
//   POST /api/telegram/reject        { chatId }         → { notified }
//   POST /api/telegram/pause|resume  { chatId }         → { subscriber }
//   POST /api/telegram/remove        { chatId }         → { notified }
import { Router } from 'express';
import { AdminError } from '../../services/telegram/admin.js';
import { sendError } from '../errors.js';
import { telegramAdminGuard } from '../middleware/telegram-admin.js';

export function telegramAdminRoutes({ admin, config, log, guard = telegramAdminGuard({ config, log }) }) {
  const router = Router();
  router.use(guard);

  const handle = (fn) => async (req, res) => {
    try {
      res.json(await fn(req));
    } catch (err) {
      if (err instanceof AdminError) return sendError(res, err.status, err.code, err.message);
      log.error('Lỗi quản lý Telegram:', err.message);
      return sendError(res, 500, 'INTERNAL', 'Lỗi máy chủ');
    }
  };

  router.get('/subscribers', handle(() => admin.list()));
  router.get('/lookup/:chatId', handle((req) => admin.lookup(req.params.chatId)));
  router.post('/approve', handle((req) => admin.approve(req.body?.chatId, req.body?.label)));
  router.post('/reject', handle((req) => admin.reject(req.body?.chatId)));
  router.post('/pause', handle((req) => admin.pause(req.body?.chatId)));
  router.post('/resume', handle((req) => admin.resume(req.body?.chatId)));
  router.post('/remove', handle((req) => admin.remove(req.body?.chatId)));
  return router;
}
