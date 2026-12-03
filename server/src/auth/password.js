// Băm và kiểm tra mật khẩu bằng crypto.scrypt (ID 8).
// Định dạng lưu: "scrypt$<saltBase64>$<hashBase64>". Không bao giờ trim mật khẩu hay ghi ra log.
import crypto from 'node:crypto';
import { promisify } from 'node:util';

const scryptAsync = promisify(crypto.scrypt);

const SCHEME = 'scrypt';
const SALT_BYTES = 16;
const KEY_BYTES = 64;

/** Băm mật khẩu với salt ngẫu nhiên 16 byte. */
export async function hashPassword(password) {
  if (typeof password !== 'string' || password.length === 0) {
    throw new TypeError('Mật khẩu phải là chuỗi không rỗng');
  }
  const salt = crypto.randomBytes(SALT_BYTES);
  const derived = await scryptAsync(password, salt, KEY_BYTES);
  return `${SCHEME}$${salt.toString('base64')}$${derived.toString('base64')}`;
}

/** So sánh mật khẩu với chuỗi đã lưu bằng timingSafeEqual. */
export async function verifyPassword(password, stored) {
  if (typeof password !== 'string' || typeof stored !== 'string') return false;
  const parts = stored.split('$');
  if (parts.length !== 3 || parts[0] !== SCHEME) return false;

  const salt = Buffer.from(parts[1], 'base64');
  const expected = Buffer.from(parts[2], 'base64');
  if (salt.length === 0 || expected.length === 0) return false;

  const actual = await scryptAsync(password, salt, expected.length);
  if (actual.length !== expected.length) return false;
  return crypto.timingSafeEqual(actual, expected);
}
