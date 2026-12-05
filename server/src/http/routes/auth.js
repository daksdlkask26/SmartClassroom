// REST API tài khoản & phiên (ID 8): POST /api/auth/register, /login, /logout, /password.
// Cookie sc_session: HttpOnly, SameSite=Lax, Path=/, Secure theo AUTH_COOKIE_SECURE.
// Không bao giờ ghi mật khẩu hay token thô ra log.
import { Router } from 'express';
import { normalizeUsername } from '../../../../frontend/js/core/auth-rules.js';
import { AuthError, hashToken } from '../../auth/service.js';
import { sendError } from '../errors.js';
import { readSessionToken, requireAuth, requireSameOrigin, SESSION_COOKIE } from '../middleware/auth.js';

function sessionCookie(token, { maxAgeS, secure }) {
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeS}${secure ? '; Secure' : ''}`;
}

function clearSessionCookie({ secure }) {
  return `${SESSION_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secure ? '; Secure' : ''}`;
}

export function authRoutes({ config, authService, limiter, onLogout = null }) {
  const router = Router();
  if (!config.authEnabled || !authService) return router;

  router.use('/auth', requireSameOrigin);

  router.post('/auth/register', async (req, res, next) => {
    try {
      const user = await authService.register(req.body?.username, req.body?.password);
      res.status(201).json({ user });
    } catch (err) {
      if (err instanceof AuthError) return sendError(res, err.status, err.code, err.message);
      next(err);
    }
  });

  router.post('/auth/login', async (req, res, next) => {
    const ip = req.socket?.remoteAddress || 'unknown';
    const key = `${ip}|${normalizeUsername(req.body?.username)}`;
    const check = limiter?.check(key);
    if (check && !check.allowed) {
      res.set('Retry-After', String(check.retryAfterS));
      return sendError(res, 429, 'RATE_LIMITED', 'Thử đăng nhập quá nhiều lần. Vui lòng thử lại sau.');
    }

    try {
      const { token, user, expiresAt } = await authService.login(req.body?.username, req.body?.password);
      limiter?.reset(key);
      res.set('Set-Cookie', sessionCookie(token, {
        maxAgeS: config.authSessionTtlS,
        secure: config.authCookieSecure,
      }));
      res.status(200).json({ user, expiresAt });
    } catch (err) {
      if (err instanceof AuthError) {
        if (err.code === 'INVALID_CREDENTIALS') limiter?.recordFailure(key);
        return sendError(res, err.status, err.code, err.message);
      }
      next(err);
    }
  });

  router.post('/auth/logout', (req, res) => {
    const token = readSessionToken(req);
    if (token) {
      authService.logout(token);
      onLogout?.(hashToken(token));
    }
    res.set('Set-Cookie', clearSessionCookie({ secure: config.authCookieSecure }));
    res.status(204).end();
  });

  router.post('/auth/password', requireAuth({ config }), async (req, res, next) => {
    const ip = req.socket?.remoteAddress || 'unknown';
    const key = `${ip}|${normalizeUsername(req.auth.user.username)}`;
    const check = limiter?.check(key);
    if (check && !check.allowed) {
      res.set('Retry-After', String(check.retryAfterS));
      return sendError(res, 429, 'RATE_LIMITED', 'Thử lại quá nhiều lần. Vui lòng thử lại sau.');
    }

    try {
      const keepToken = readSessionToken(req);
      const { revokedTokenHashes } = await authService.changePassword(
        req.auth.user.id,
        req.body?.currentPassword,
        req.body?.newPassword,
        keepToken,
      );
      limiter?.reset(key);
      for (const th of revokedTokenHashes) onLogout?.(th);
      res.status(204).end();
    } catch (err) {
      if (err instanceof AuthError) {
        if (err.code === 'INVALID_CREDENTIALS') limiter?.recordFailure(key);
        return sendError(res, err.status, err.code, err.message);
      }
      next(err);
    }
  });

  return router;
}
