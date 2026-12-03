// GET /api/session — trả thông tin phiên hiện tại của người gọi (ID 8).
// Khi AUTH_ENABLED=false giữ nguyên hành vi cũ ({ authEnabled: false, user: { username: 'giangvien01' } }).
import { Router } from 'express';

export function sessionRoutes({ config }) {
  const router = Router();
  router.get('/session', (req, res) => {
    if (!config.authEnabled) {
      return res.json({ authEnabled: false, user: { username: 'giangvien01' } });
    }
    res.json({
      authEnabled: true,
      user: req.auth?.user ?? null,
      expiresAt: req.auth?.expiresAt ?? null,
    });
  });
  return router;
}
