// Kiểm thử đơn vị cho module auth độc lập (U3 bước A–B): password, SQLite service, limiter, config.
// Mỗi test mở file SQLite tạm riêng, dùng đồng hồ giả (now) cho các ca hết hạn và dọn sạch sau khi xong.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { hashPassword, verifyPassword } from '../src/auth/password.js';
import { AuthError, createAuthService, hashToken } from '../src/auth/service.js';
import { createLoginLimiter } from '../src/auth/limiter.js';
import { describeConfig, loadConfig, readContract } from '../src/config.js';

function makeTempDb(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-auth-test-'));
  const file = path.join(dir, 'auth.sqlite');
  const closers = [];
  t.after(() => {
    for (const close of closers) close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  return {
    file,
    track(svc) {
      closers.push(() => svc.close());
      return svc;
    },
  };
}

// ---------- password.js ----------
test('password: băm bằng scrypt với salt 16 byte ngẫu nhiên, verify đúng/sai', async () => {
  const pw = '  LopHoc2026! ';
  const h1 = await hashPassword(pw);
  const h2 = await hashPassword(pw);

  // Định dạng scrypt$saltBase64$hashBase64 và salt riêng cho mỗi lần băm
  assert.notEqual(h1, h2);
  const parts = h1.split('$');
  assert.equal(parts.length, 3);
  assert.equal(parts[0], 'scrypt');
  assert.equal(Buffer.from(parts[1], 'base64').length, 16);
  assert.equal(Buffer.from(parts[2], 'base64').length, 64);

  // So sánh đúng mật khẩu gốc (không trim) và từ chối mật khẩu sai / định dạng hỏng
  assert.equal(await verifyPassword(pw, h1), true);
  assert.equal(await verifyPassword(pw, h2), true);
  assert.equal(await verifyPassword(pw.trim(), h1), false);
  assert.equal(await verifyPassword('SaiMatKhau123', h1), false);
  assert.equal(await verifyPassword('', h1), false);
  assert.equal(await verifyPassword(pw, 'md5$abc$def'), false);
  assert.equal(await verifyPassword(pw, 'khong-hop-le'), false);
  assert.equal(await verifyPassword(pw, null), false);
});

// ---------- service.js: register ----------
test('register: hợp lệ chuẩn hóa chữ thường, role luôn là user, không trả password_hash', async (t) => {
  const tmp = makeTempDb(t);
  let clock = 1_700_000_000_000;
  const svc = tmp.track(createAuthService({ file: tmp.file, ttlS: 7200, now: () => clock }));

  const user = await svc.register('  GiangVien_01  ', '  MatKhau2026 ');
  assert.deepEqual(user, { id: 1, username: 'giangvien_01', role: 'user' });
  assert.equal('password_hash' in user, false);
  assert.equal('password' in user, false);

  // Kiểm tra trực tiếp DB: bật foreign_keys và không chứa mật khẩu thô
  const rawDb = new DatabaseSync(tmp.file);
  try {
    const row = rawDb.prepare('SELECT username, password_hash, role, created_at FROM users WHERE id = 1').get();
    assert.equal(row.username, 'giangvien_01');
    assert.equal(row.role, 'user');
    assert.equal(row.created_at, clock);
    assert.ok(row.password_hash.startsWith('scrypt$'));
    assert.ok(!row.password_hash.includes('MatKhau2026'));
  } finally {
    rawDb.close();
  }
});

test('register: từ chối đầu vào sai quy tắc (dùng lại auth-rules.js) và trùng tên', async (t) => {
  const tmp = makeTempDb(t);
  const svc = tmp.track(createAuthService({ file: tmp.file, ttlS: 7200 }));

  // Sai username
  await assert.rejects(() => svc.register('ab', 'MatKhau2026'), (err) => err instanceof AuthError && err.code === 'VALIDATION_ERROR');
  await assert.rejects(() => svc.register('gv-01', 'MatKhau2026'), (err) => err instanceof AuthError && err.code === 'VALIDATION_ERROR');
  // Sai password (< 10 ký tự, thiếu số, trùng username)
  await assert.rejects(() => svc.register('gv_01', 'short1234'), (err) => err instanceof AuthError && err.code === 'VALIDATION_ERROR');
  await assert.rejects(() => svc.register('gv_01', 'khongcosonao'), (err) => err instanceof AuthError && err.code === 'VALIDATION_ERROR');
  await assert.rejects(() => svc.register('giangvien01', 'GiangVien01'), (err) => err instanceof AuthError && err.code === 'VALIDATION_ERROR');

  // Đăng ký hợp lệ rồi đăng ký trùng (khác chữ hoa/thường vẫn tính trùng)
  await svc.register('giangvien01', 'MatKhau2026');
  await assert.rejects(
    () => svc.register('GIANGVIEN01', 'MatKhauKhac99'),
    (err) => err instanceof AuthError && err.code === 'USERNAME_TAKEN' && err.status === 409,
  );
});

// ---------- service.js: login + không lưu token thô ----------
test('login: đúng mật khẩu cấp token base64url, DB chỉ lưu sha256(token); sai trả lỗi trung tính', async (t) => {
  const tmp = makeTempDb(t);
  let clock = 1_700_000_000_000;
  const svc = tmp.track(createAuthService({ file: tmp.file, ttlS: 3600, now: () => clock }));

  await svc.register('giangvien01', 'MatKhau2026!');

  // Sai mật khẩu và tên không tồn tại cùng trả INVALID_CREDENTIALS với câu giống hệt nhau
  let errWrongPw;
  let errNoUser;
  await assert.rejects(() => svc.login('giangvien01', 'SaiMatKhau99'), (e) => { errWrongPw = e; return true; });
  await assert.rejects(() => svc.login('khongtontai', 'MatKhau2026!'), (e) => { errNoUser = e; return true; });
  assert.equal(errWrongPw.code, 'INVALID_CREDENTIALS');
  assert.equal(errNoUser.code, 'INVALID_CREDENTIALS');
  assert.equal(errWrongPw.status, 401);
  assert.equal(errWrongPw.message, errNoUser.message);

  // Đăng nhập đúng (username viết hoa vẫn chuẩn hóa khớp)
  const res = await svc.login('  GiangVien01 ', 'MatKhau2026!');
  assert.equal(typeof res.token, 'string');
  assert.equal(Buffer.from(res.token, 'base64url').length, 32);
  assert.deepEqual(res.user, { id: 1, username: 'giangvien01', role: 'user' });
  assert.equal(res.expiresAt, clock + 3600 * 1000);

  // DB chỉ lưu sha256(token), không có token thô
  const rawDb = new DatabaseSync(tmp.file);
  try {
    const rows = rawDb.prepare('SELECT token_hash, user_id, expires_at FROM sessions').all();
    assert.equal(rows.length, 1);
    assert.notEqual(rows[0].token_hash, res.token);
    const expectedHash = crypto.createHash('sha256').update(res.token).digest('hex');
    assert.equal(rows[0].token_hash, expectedHash);
    assert.equal(rows[0].user_id, 1);
    assert.equal(rows[0].expires_at, res.expiresAt);
  } finally {
    rawDb.close();
  }
});

// ---------- service.js: hết hạn & logout ----------
test('getSession và logout: hết hạn theo đồng hồ giả trả null; logout thu hồi phiên', async (t) => {
  const tmp = makeTempDb(t);
  let clock = 1_700_000_000_000;
  const svc = tmp.track(createAuthService({ file: tmp.file, ttlS: 60, now: () => clock }));

  await svc.register('gv_01', 'MatKhau2026');
  const s1 = await svc.login('gv_01', 'MatKhau2026');
  const s2 = await svc.login('gv_01', 'MatKhau2026');
  assert.notEqual(s1.token, s2.token);

  // Còn hạn
  clock += 59_000;
  assert.deepEqual(svc.getSession(s1.token), {
    user: { id: 1, username: 'gv_01', role: 'user' },
    expiresAt: s1.expiresAt,
  });

  // Logout s1 chỉ thu hồi s1, s2 vẫn còn hiệu lực; gọi logout lần hai không lỗi
  assert.equal(svc.logout(s1.token), true);
  assert.equal(svc.logout(s1.token), false);
  assert.equal(svc.getSession(s1.token), null);
  assert.notEqual(svc.getSession(s2.token), null);

  // Quá hạn → getSession trả null
  clock += 1_000;
  assert.equal(svc.getSession(s2.token), null);
  assert.equal(svc.getSession('token-khong-co'), null);
  assert.equal(svc.getSession(''), null);
});

// ---------- service.js: bền vững sau đóng/mở lại DB ----------
test('mở lại DB sau khi đóng vẫn giữ user, phiên còn hạn và không hồi sinh phiên đã logout', async (t) => {
  const tmp = makeTempDb(t);
  let clock = 1_700_000_000_000;

  const svc1 = tmp.track(createAuthService({ file: tmp.file, ttlS: 300, now: () => clock }));
  await svc1.register('gv_restart', 'MatKhau2026');
  const kept = await svc1.login('gv_restart', 'MatKhau2026');
  const revoked = await svc1.login('gv_restart', 'MatKhau2026');
  svc1.logout(revoked.token);
  svc1.close();

  const svc2 = tmp.track(createAuthService({ file: tmp.file, ttlS: 300, now: () => clock }));

  assert.deepEqual(svc2.getSession(kept.token), {
    user: { id: 1, username: 'gv_restart', role: 'user' },
    expiresAt: kept.expiresAt,
  });
  assert.equal(svc2.getSession(revoked.token), null);

  const relogin = await svc2.login('gv_restart', 'MatKhau2026');
  assert.equal(relogin.user.username, 'gv_restart');
});

// ---------- service.js: changePassword ----------
test('changePassword: kiểm mật khẩu hiện tại, quy tắc, khác mật khẩu cũ, giữ phiên hiện tại và thu hồi phiên khác', async (t) => {
  const tmp = makeTempDb(t);
  let clock = 1_700_000_000_000;
  const svc = tmp.track(createAuthService({ file: tmp.file, ttlS: 3600, now: () => clock }));

  const u = await svc.register('gv_pw', 'MatKhauCu2026!');
  const otherUser = await svc.register('gv_khac', 'MatKhauKhac2026!');
  const sKeep = await svc.login('gv_pw', 'MatKhauCu2026!');
  const sDrop1 = await svc.login('gv_pw', 'MatKhauCu2026!');
  const sDrop2 = await svc.login('gv_pw', 'MatKhauCu2026!');
  const sOtherUser = await svc.login('gv_khac', 'MatKhauKhac2026!');

  // Sai mật khẩu hiện tại → 401 INVALID_CREDENTIALS, không đổi mật khẩu hay xóa phiên
  await assert.rejects(
    () => svc.changePassword(u.id, 'SaiMatKhau99!', 'MatKhauMoi2026!', sKeep.token),
    (e) => e instanceof AuthError && e.code === 'INVALID_CREDENTIALS' && e.status === 401,
  );
  assert.notEqual(svc.getSession(sDrop1.token), null);

  // Rỗng / sai quy tắc / trùng tên đăng nhập / trùng mật khẩu cũ → 422 VALIDATION_ERROR
  await assert.rejects(
    () => svc.changePassword(u.id, '', 'MatKhauMoi2026!', sKeep.token),
    (e) => e instanceof AuthError && e.code === 'VALIDATION_ERROR' && e.status === 422,
  );
  await assert.rejects(
    () => svc.changePassword(u.id, 'MatKhauCu2026!', 'ngan123', sKeep.token),
    (e) => e instanceof AuthError && e.code === 'VALIDATION_ERROR' && e.status === 422,
  );
  await assert.rejects(
    () => svc.changePassword(u.id, 'MatKhauCu2026!', 'khongcosonao', sKeep.token),
    (e) => e instanceof AuthError && e.code === 'VALIDATION_ERROR' && e.status === 422,
  );
  await assert.rejects(
    () => svc.changePassword(u.id, 'MatKhauCu2026!', 'MatKhauCu2026!', sKeep.token),
    (e) => e instanceof AuthError && e.code === 'VALIDATION_ERROR' && e.status === 422 && e.detail?.reason === 'PASSWORD_SAME_AS_CURRENT',
  );

  // Đổi thành công → trả đúng tokenHash các phiên khác, giữ sKeep, không đụng user khác
  const res = await svc.changePassword(u.id, 'MatKhauCu2026!', '  MatKhauMoi2026! ', sKeep.token);
  assert.deepEqual(
    [...res.revokedTokenHashes].sort(),
    [hashToken(sDrop1.token), hashToken(sDrop2.token)].sort(),
  );
  assert.notEqual(svc.getSession(sKeep.token), null);
  assert.equal(svc.getSession(sDrop1.token), null);
  assert.equal(svc.getSession(sDrop2.token), null);
  assert.notEqual(svc.getSession(sOtherUser.token), null);

  // Đăng nhập lại: mật khẩu cũ bị từ chối, mật khẩu mới (giữ nguyên khoảng trắng) thành công
  await assert.rejects(
    () => svc.login('gv_pw', 'MatKhauCu2026!'),
    (e) => e instanceof AuthError && e.code === 'INVALID_CREDENTIALS',
  );
  const sNew = await svc.login('gv_pw', '  MatKhauMoi2026! ');
  assert.equal(sNew.user.id, u.id);

  // Gọi 3 tham số (không truyền keepToken) → thu hồi tất cả phiên của user đó
  const allRevoked = await svc.changePassword(otherUser.id, 'MatKhauKhac2026!', 'MatKhauKhacMoi9!');
  assert.deepEqual(allRevoked.revokedTokenHashes, [hashToken(sOtherUser.token)]);
  assert.equal(svc.getSession(sOtherUser.token), null);
});

// ---------- limiter.js ----------
test('createAdmin/findUser/setRole: cùng quy tắc với đăng ký, role hợp lệ, phiên đang mở thấy role mới', async (t) => {
  const tmp = makeTempDb(t);
  const svc = tmp.track(createAuthService({ file: tmp.file, ttlS: 3600 }));

  const admin = await svc.createAdmin('  QuanTri_01 ', 'QuanTri2026!');
  assert.deepEqual(admin, { id: 1, username: 'quantri_01', role: 'admin' });
  assert.deepEqual(svc.findUser('QUANTRI_01'), { id: 1, username: 'quantri_01', role: 'admin' });
  assert.equal(svc.findUser('chua_co'), null);
  assert.equal(svc.findUser(''), null);

  // Dùng chung kiểm tra với register: mật khẩu yếu 422, trùng tên 409
  await assert.rejects(svc.createAdmin('quantri_02', 'ngan'), (e) => e instanceof AuthError && e.status === 422);
  await assert.rejects(svc.createAdmin('quantri_01', 'KhacHan2026!'), (e) => e instanceof AuthError && e.status === 409);

  // Đổi vai trò: phiên đang mở thấy ngay vai trò mới vì getSession đọc role từ bảng users
  await svc.register('gv_01', 'MatKhau2026');
  const { token } = await svc.login('gv_01', 'MatKhau2026');
  assert.equal(svc.getSession(token).user.role, 'user');
  assert.deepEqual(svc.setRole('GV_01', 'admin'), { id: 2, username: 'gv_01', role: 'admin' });
  assert.equal(svc.getSession(token).user.role, 'admin');
  svc.setRole('gv_01', 'user');
  assert.equal(svc.getSession(token).user.role, 'user');

  assert.equal(svc.setRole('chua_co', 'admin'), null);
  assert.throws(() => svc.setRole('gv_01', 'root'), (e) => e instanceof AuthError && e.detail?.reason === 'ROLE_INVALID');
  assert.equal(svc.findUser('gv_01').role, 'user');
});

test('limiter: chặn sau N lần sai, hồi phục sau cửa sổ thời gian và hỗ trợ reset', () => {
  let clock = 1_000_000;
  const lim = createLoginLimiter({ maxAttempts: 3, windowMs: 60_000, maxKeys: 2, now: () => clock });

  assert.deepEqual(lim.check('ip1'), { allowed: true, remaining: 3, retryAfterS: 0 });
  assert.equal(lim.recordFailure('ip1').allowed, true);
  assert.equal(lim.recordFailure('ip1').allowed, true);
  const third = lim.recordFailure('ip1');
  assert.equal(third.allowed, false);
  assert.equal(third.remaining, 0);
  assert.equal(third.retryAfterS, 60);
  assert.equal(lim.check('ip1').allowed, false);

  // Khóa khác không bị ảnh hưởng
  assert.equal(lim.check('ip2').allowed, true);

  // Hết cửa sổ → cho phép lại
  clock += 60_000;
  assert.deepEqual(lim.check('ip1'), { allowed: true, remaining: 3, retryAfterS: 0 });

  // Reset xóa bộ đếm ngay lập tức
  lim.recordFailure('ip1');
  lim.recordFailure('ip1');
  lim.recordFailure('ip1');
  assert.equal(lim.check('ip1').allowed, false);
  lim.reset('ip1');
  assert.equal(lim.check('ip1').allowed, true);

  // Giới hạn kích thước Map (maxKeys = 2)
  lim.recordFailure('k1');
  lim.recordFailure('k2');
  lim.recordFailure('k3');
  assert.ok(lim.size() <= 2);

  // Mặc định: 5 lần sai, cửa sổ khóa 5 phút (300 giây)
  const defLim = createLoginLimiter({ now: () => clock });
  for (let i = 0; i < 4; i++) assert.equal(defLim.recordFailure('ip|user_a').allowed, true);
  const fifth = defLim.recordFailure('ip|user_a');
  assert.equal(fifth.allowed, false);
  assert.equal(fifth.retryAfterS, 300);
});

// ---------- config.js: AUTH_SESSION_TTL_S & AUTH_COOKIE_SECURE ----------
test('config: đọc mặc định và giá trị cấu hình cho AUTH_SESSION_TTL_S và AUTH_COOKIE_SECURE', () => {
  const contract = readContract();
  const def = loadConfig({ env: {}, contract });
  assert.equal(def.authSessionTtlS, 7200);
  assert.equal(def.authCookieSecure, false);
  assert.equal(describeConfig(def).authSessionTtlS, 7200);
  assert.equal(describeConfig(def).authCookieSecure, false);

  const custom = loadConfig({ env: { AUTH_SESSION_TTL_S: '1800', AUTH_COOKIE_SECURE: 'true' }, contract });
  assert.equal(custom.authSessionTtlS, 1800);
  assert.equal(custom.authCookieSecure, true);

  assert.throws(() => loadConfig({ env: { AUTH_SESSION_TTL_S: '0' }, contract }), /AUTH_SESSION_TTL_S/);
  assert.throws(() => loadConfig({ env: { AUTH_SESSION_TTL_S: 'abc' }, contract }), /AUTH_SESSION_TTL_S/);
  assert.throws(() => loadConfig({ env: { AUTH_COOKIE_SECURE: 'maybe' }, contract }), /AUTH_COOKIE_SECURE/);
});
