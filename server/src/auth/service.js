// Dịch vụ tài khoản và phiên đăng nhập bằng node:sqlite (ID 8).
// Dùng lại quy tắc kiểm tra từ frontend/js/core/auth-rules.js, không viết lại quy tắc.
// DB chỉ lưu password_hash và sha256(token), không bao giờ lưu hay ghi log password/token thô.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  normalizeUsername,
  validateRegisterPassword,
  validateUsername,
} from '../../../frontend/js/core/auth-rules.js';
import { hashPassword, verifyPassword } from './password.js';

const TOKEN_BYTES = 32;
const INVALID_LOGIN_MSG = 'Thông tin đăng nhập chưa đúng.';
export const ROLES = Object.freeze(['user', 'admin']);

/** File SQLite tài khoản theo chế độ chạy (server.js và scripts/create-admin.js dùng chung). */
export function authDbFile({ dataDir, mode }) {
  return path.join(dataDir, mode === 'live' ? 'auth-live.sqlite' : 'auth-sim.sqlite');
}

export class AuthError extends Error {
  constructor(code, status, message, detail = null) {
    super(message);
    this.name = 'AuthError';
    this.code = code;
    this.status = status;
    if (detail) this.detail = detail;
  }
}

export function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function isUniqueConstraintError(err) {
  const text = `${err?.errstr ?? ''} ${err?.message ?? ''}`;
  return /UNIQUE constraint failed/i.test(text);
}

/**
 * Tạo dịch vụ auth gắn với một file SQLite cụ thể (tránh singleton toàn cục).
 * @param {{ file: string, ttlS?: number, now?: () => number }} opts
 */
export function createAuthService({ file, ttlS = 7200, now = () => Date.now() }) {
  if (!file || typeof file !== 'string') {
    throw new TypeError('createAuthService cần đường dẫn file SQLite');
  }
  if (!Number.isFinite(ttlS) || ttlS <= 0) {
    throw new RangeError('ttlS phải là số dương');
  }

  if (file !== ':memory:') {
    fs.mkdirSync(path.dirname(file), { recursive: true });
  }

  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON;');
  if (file !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'user',
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);
    CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at);
  `);

  const insertUserStmt = db.prepare(
    'INSERT INTO users (username, password_hash, role, created_at) VALUES (?, ?, ?, ?)',
  );
  const findUserByUsernameStmt = db.prepare(
    'SELECT id, username, password_hash, role FROM users WHERE username = ?',
  );
  const findUserByIdStmt = db.prepare(
    'SELECT id, username, password_hash, role FROM users WHERE id = ?',
  );
  const updatePasswordStmt = db.prepare(
    'UPDATE users SET password_hash = ? WHERE id = ?',
  );
  const updateRoleStmt = db.prepare('UPDATE users SET role = ? WHERE id = ?');
  const insertSessionStmt = db.prepare(
    'INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)',
  );
  const findSessionStmt = db.prepare(`
    SELECT s.expires_at, u.id, u.username, u.role
    FROM sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ?
  `);
  const listUserSessionsStmt = db.prepare('SELECT token_hash FROM sessions WHERE user_id = ?');
  const deleteUserSessionsStmt = db.prepare('DELETE FROM sessions WHERE user_id = ?');
  const listOtherSessionsStmt = db.prepare(
    'SELECT token_hash FROM sessions WHERE user_id = ? AND token_hash <> ?',
  );
  const deleteOtherSessionsStmt = db.prepare(
    'DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?',
  );
  const deleteSessionStmt = db.prepare('DELETE FROM sessions WHERE token_hash = ?');
  const pruneExpiredSessionsStmt = db.prepare('DELETE FROM sessions WHERE expires_at <= ?');

  let closed = false;

  function assertRole(role) {
    if (!ROLES.includes(role)) {
      throw new AuthError('VALIDATION_ERROR', 422, 'Vai trò không hợp lệ.', { field: 'role', reason: 'ROLE_INVALID' });
    }
  }

  /** Tạo tài khoản với vai trò cho trước, cùng quy tắc kiểm tra như đăng ký trên web. */
  async function createUser(username, password, role) {
    assertRole(role);
    const u = validateUsername(username);
    if (!u.ok) {
      throw new AuthError('VALIDATION_ERROR', 422, 'Tên đăng nhập không hợp lệ.', { field: 'username', reason: u.code });
    }
    if (typeof password !== 'string') {
      throw new AuthError('VALIDATION_ERROR', 422, 'Mật khẩu không hợp lệ.', { field: 'password', reason: 'PASSWORD_REQUIRED' });
    }
    const p = validateRegisterPassword(password, u.normalized);
    if (!p.ok) {
      throw new AuthError('VALIDATION_ERROR', 422, 'Mật khẩu chưa đạt quy tắc.', { field: 'password', reason: p.code });
    }

    if (findUserByUsernameStmt.get(u.normalized)) {
      throw new AuthError('USERNAME_TAKEN', 409, 'Tên đăng nhập này đã có người dùng. Thử tên khác.');
    }

    const passwordHash = await hashPassword(password);
    try {
      const info = insertUserStmt.run(u.normalized, passwordHash, role, now());
      return {
        id: Number(info.lastInsertRowid),
        username: u.normalized,
        role,
      };
    } catch (err) {
      if (isUniqueConstraintError(err)) {
        throw new AuthError('USERNAME_TAKEN', 409, 'Tên đăng nhập này đã có người dùng. Thử tên khác.');
      }
      throw err;
    }
  }

  return {
    /** Đăng ký tài khoản thường qua web (role luôn là 'user', client không tự cấp quyền được). */
    register(username, password) {
      return createUser(username, password, 'user');
    },

    /** Tạo tài khoản quản trị. Chỉ gọi từ CLI chạy trên máy chủ (scripts/create-admin.js), không có route HTTP. */
    createAdmin(username, password) {
      return createUser(username, password, 'admin');
    },

    /** Tra tài khoản theo tên (không trả password_hash); null nếu không có. */
    findUser(username) {
      const norm = normalizeUsername(username);
      const row = norm ? findUserByUsernameStmt.get(norm) : null;
      return row ? { id: Number(row.id), username: row.username, role: row.role } : null;
    },

    /**
     * Đổi vai trò của tài khoản đã có (chỉ dùng từ CLI). Phiên đang mở nhận vai trò mới ngay ở lần tra phiên kế tiếp
     * vì getSession() đọc role từ bảng users. Trả user sau khi đổi, hoặc null nếu không có tài khoản.
     */
    setRole(username, role) {
      assertRole(role);
      const norm = normalizeUsername(username);
      const row = norm ? findUserByUsernameStmt.get(norm) : null;
      if (!row) return null;
      updateRoleStmt.run(role, row.id);
      return { id: Number(row.id), username: row.username, role };
    },

    /** Kiểm tra đăng nhập và cấp phiên mới (token ngẫu nhiên 32 byte, DB chỉ lưu sha256). */
    async login(username, password) {
      const normUser = normalizeUsername(username);
      if (!normUser || typeof password !== 'string' || password.length === 0) {
        throw new AuthError('INVALID_CREDENTIALS', 401, INVALID_LOGIN_MSG);
      }

      const row = findUserByUsernameStmt.get(normUser);
      if (!row) {
        throw new AuthError('INVALID_CREDENTIALS', 401, INVALID_LOGIN_MSG);
      }

      const matched = await verifyPassword(password, row.password_hash);
      if (!matched) {
        throw new AuthError('INVALID_CREDENTIALS', 401, INVALID_LOGIN_MSG);
      }

      const currentMs = now();
      pruneExpiredSessionsStmt.run(currentMs);
      const token = crypto.randomBytes(TOKEN_BYTES).toString('base64url');
      const expiresAt = currentMs + Math.round(ttlS * 1000);
      insertSessionStmt.run(hashToken(token), row.id, expiresAt);

      return {
        token,
        user: {
          id: Number(row.id),
          username: row.username,
          role: row.role,
        },
        expiresAt,
      };
    },

    /** Tra phiên theo token thô; trả null nếu không tồn tại hoặc đã hết hạn. */
    getSession(token) {
      if (typeof token !== 'string' || token.length === 0) return null;
      const tokenHash = hashToken(token);
      const row = findSessionStmt.get(tokenHash);
      if (!row) return null;
      if (Number(row.expires_at) <= now()) {
        deleteSessionStmt.run(tokenHash);
        return null;
      }
      return {
        user: {
          id: Number(row.id),
          username: row.username,
          role: row.role,
        },
        expiresAt: Number(row.expires_at),
      };
    },

    /**
     * Đổi mật khẩu và xóa mọi phiên KHÁC của user (giữ phiên ứng với keepToken nếu có).
     * Trả danh sách tokenHash bị thu hồi để server đóng các WebSocket tương ứng (mã 4401).
     */
    async changePassword(userId, currentPassword, newPassword, keepToken = null) {
      if (!Number.isInteger(userId) || userId <= 0) {
        throw new AuthError('INVALID_CREDENTIALS', 401, INVALID_LOGIN_MSG);
      }
      if (typeof currentPassword !== 'string' || currentPassword.length === 0) {
        throw new AuthError('VALIDATION_ERROR', 422, 'Vui lòng nhập mật khẩu hiện tại.', {
          field: 'currentPassword', reason: 'PASSWORD_REQUIRED',
        });
      }
      if (typeof newPassword !== 'string') {
        throw new AuthError('VALIDATION_ERROR', 422, 'Mật khẩu mới không hợp lệ.', {
          field: 'newPassword', reason: 'PASSWORD_REQUIRED',
        });
      }

      const row = findUserByIdStmt.get(userId);
      if (!row) {
        throw new AuthError('INVALID_CREDENTIALS', 401, INVALID_LOGIN_MSG);
      }

      const matched = await verifyPassword(currentPassword, row.password_hash);
      if (!matched) {
        throw new AuthError('INVALID_CREDENTIALS', 401, 'Mật khẩu hiện tại chưa đúng.');
      }

      const p = validateRegisterPassword(newPassword, row.username);
      if (!p.ok) {
        throw new AuthError('VALIDATION_ERROR', 422, 'Mật khẩu mới chưa đạt quy tắc.', {
          field: 'newPassword', reason: p.code,
        });
      }
      if (newPassword === currentPassword) {
        throw new AuthError('VALIDATION_ERROR', 422, 'Mật khẩu mới phải khác mật khẩu hiện tại.', {
          field: 'newPassword', reason: 'PASSWORD_SAME_AS_CURRENT',
        });
      }

      const nextHash = await hashPassword(newPassword);
      const keepHash = typeof keepToken === 'string' && keepToken.length > 0 ? hashToken(keepToken) : null;
      let revokedRows;
      db.exec('BEGIN IMMEDIATE;');
      try {
        updatePasswordStmt.run(nextHash, row.id);
        if (keepHash) {
          revokedRows = listOtherSessionsStmt.all(row.id, keepHash);
          deleteOtherSessionsStmt.run(row.id, keepHash);
        } else {
          revokedRows = listUserSessionsStmt.all(row.id);
          deleteUserSessionsStmt.run(row.id);
        }
        db.exec('COMMIT;');
      } catch (err) {
        db.exec('ROLLBACK;');
        throw err;
      }

      return { revokedTokenHashes: revokedRows.map((r) => r.token_hash) };
    },

    /** Thu hồi phiên theo token thô; gọi lặp lại không ném lỗi. */
    logout(token) {
      if (typeof token !== 'string' || token.length === 0) return false;
      const info = deleteSessionStmt.run(hashToken(token));
      return info.changes > 0;
    },

    /** Đóng kết nối SQLite an toàn (gọi lại không lỗi). */
    close() {
      if (closed) return;
      closed = true;
      db.close();
    },
  };
}
