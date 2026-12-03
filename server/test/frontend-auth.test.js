// Kiểm thử đơn vị cho quy tắc xác thực dùng chung (frontend/js/core/auth-rules.js), route và chuỗi auth.*.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  USERNAME_MIN,
  USERNAME_MAX,
  PASSWORD_MIN,
  PASSWORD_MAX,
  AUTH_FIELD_ERROR_KEYS,
  normalizeUsername,
  validateUsername,
  evaluatePasswordRules,
  validateRegisterPassword,
  validateConfirmPassword,
  validateLoginForm,
  validateRegisterForm,
  mapLoginApiError,
  mapRegisterApiError,
} from '../../frontend/js/core/auth-rules.js';
import { routes, railRoutes, tabRoutes, moreRoutes } from '../../frontend/js/routes.js';
import { matchRoute } from '../../frontend/js/core/router.js';

const FRONTEND = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../frontend');
const strings = JSON.parse(fs.readFileSync(path.join(FRONTEND, 'strings/vi.json'), 'utf8'));

test('chuẩn hóa và kiểm tra tên đăng nhập: 3–20 ký tự, chỉ a-z 0-9 _, chuyển chữ thường', () => {
  assert.equal(USERNAME_MIN, 3);
  assert.equal(USERNAME_MAX, 20);
  assert.equal(normalizeUsername('  GiangVien_01  '), 'giangvien_01');
  assert.equal(normalizeUsername(null), '');

  assert.deepEqual(validateUsername(''), { ok: false, normalized: '', code: 'USERNAME_REQUIRED' });
  assert.deepEqual(validateUsername('   '), { ok: false, normalized: '', code: 'USERNAME_REQUIRED' });
  assert.deepEqual(validateUsername('ab'), { ok: false, normalized: 'ab', code: 'USERNAME_LENGTH' });
  assert.deepEqual(validateUsername('a'.repeat(21)), { ok: false, normalized: 'a'.repeat(21), code: 'USERNAME_LENGTH' });

  assert.deepEqual(validateUsername('a_1'), { ok: true, normalized: 'a_1', code: null });
  assert.deepEqual(validateUsername('GiangVien_01'), { ok: true, normalized: 'giangvien_01', code: null });
  assert.deepEqual(validateUsername('u'.repeat(20)), { ok: true, normalized: 'u'.repeat(20), code: null });

  for (const bad of ['giang vien', 'gv-01', 'gv@01', 'gv.01', 'giảngviên']) {
    const res = validateUsername(bad);
    assert.equal(res.ok, false, bad);
    assert.equal(res.code, 'USERNAME_CHARS', bad);
  }
});

test('mật khẩu đăng ký: 10–128 ký tự, cả chữ và số, khác tên đăng nhập, KHÔNG trim hay biến đổi', () => {
  assert.equal(PASSWORD_MIN, 10);
  assert.equal(PASSWORD_MAX, 128);

  // Rỗng
  const empty = validateRegisterPassword('', 'giangvien01');
  assert.equal(empty.ok, false);
  assert.equal(empty.code, 'PASSWORD_REQUIRED');
  assert.deepEqual(empty.rules, { length: false, letterAndDigit: false, notUsername: false, allMet: false });

  // Ranh giới độ dài 9 / 10 / 128 / 129
  assert.equal(validateRegisterPassword('abcd12345', 'gv01').code, 'PASSWORD_LENGTH');
  assert.equal(validateRegisterPassword('abcd123456', 'gv01').ok, true);
  assert.equal(validateRegisterPassword(`${'a'.repeat(127)}1`, 'gv01').ok, true);
  assert.equal(validateRegisterPassword(`${'a'.repeat(128)}1`, 'gv01').code, 'PASSWORD_LENGTH');

  // Không trim: khoảng trắng đầu/cuối vẫn tính vào độ dài
  const withSpaces = validateRegisterPassword('  abc12345', 'gv01');
  assert.equal(withSpaces.ok, true);
  assert.equal(withSpaces.rules.length, true);
  assert.equal(withSpaces.rules.letterAndDigit, true);

  // Toàn chữ hoặc toàn số → thiếu độ phức tạp
  assert.equal(validateRegisterPassword('abcdefghij', 'gv01').code, 'PASSWORD_COMPLEXITY');
  assert.equal(validateRegisterPassword('1234567890', 'gv01').code, 'PASSWORD_COMPLEXITY');
  assert.equal(validateRegisterPassword('          ', 'gv01').code, 'PASSWORD_COMPLEXITY');

  // Chữ tiếng Việt + số vẫn hợp lệ
  assert.equal(validateRegisterPassword('mậtkhẩu123', 'gv01').ok, true);

  // Trùng tên đăng nhập (không phân biệt hoa/thường)
  const same = validateRegisterPassword('GiangVien01', 'giangvien01');
  assert.equal(same.ok, false);
  assert.equal(same.code, 'PASSWORD_SAME_AS_USERNAME');
  assert.equal(same.rules.notUsername, false);

  // Khác tên đăng nhập khi thêm 1 ký tự
  assert.equal(validateRegisterPassword('GiangVien01!', 'giangvien01').ok, true);

  // Khi chưa nhập username nhưng đã gõ mật khẩu hợp lệ
  assert.equal(evaluatePasswordRules('matkhau1234', '').allMet, true);
});

test('xác nhận mật khẩu so sánh nguyên văn (không trim)', () => {
  assert.deepEqual(validateConfirmPassword('matkhau1234', ''), { ok: false, code: 'CONFIRM_REQUIRED' });
  assert.deepEqual(validateConfirmPassword('matkhau1234', 'matkhau1234 '), { ok: false, code: 'CONFIRM_MISMATCH' });
  assert.deepEqual(validateConfirmPassword(' matkhau123 ', ' matkhau123 '), { ok: true, code: null });
});

test('validateLoginForm và validateRegisterForm chuẩn hóa username, giữ nguyên password', () => {
  const loginBad = validateLoginForm({ username: '  ', password: '' });
  assert.equal(loginBad.ok, false);
  assert.deepEqual(loginBad.errors, { username: 'USERNAME_REQUIRED', password: 'PASSWORD_REQUIRED' });

  const loginOk = validateLoginForm({ username: '  GV_01 ', password: '  Pass 12345  ' });
  assert.equal(loginOk.ok, true);
  assert.deepEqual(loginOk.values, { username: 'gv_01', password: '  Pass 12345  ' });

  const regBad = validateRegisterForm({ username: 'a', password: 'abc', confirmPassword: 'xyz' });
  assert.equal(regBad.ok, false);
  assert.deepEqual(regBad.errors, {
    username: 'USERNAME_LENGTH',
    password: 'PASSWORD_LENGTH',
    confirmPassword: 'CONFIRM_MISMATCH',
  });

  const regOk = validateRegisterForm({
    username: '  GiangVien_01 ',
    password: '  LopHoc2026  ',
    confirmPassword: '  LopHoc2026  ',
  });
  assert.equal(regOk.ok, true);
  assert.deepEqual(regOk.values, { username: 'giangvien_01', password: '  LopHoc2026  ' });
});

test('ánh xạ lỗi API đăng nhập trung tính và đăng ký 409/422/404/mạng', () => {
  assert.deepEqual(mapLoginApiError({ status: 401, code: 'UNAUTHORIZED' }), { key: 'auth.error', field: null });
  assert.deepEqual(mapLoginApiError({ status: 429, code: 'RATE_LIMITED' }), { key: 'auth.err.tooMany', field: null });
  assert.deepEqual(mapLoginApiError({ status: 0, code: 'NETWORK' }), { key: 'auth.err.network', field: null });
  assert.deepEqual(mapLoginApiError({ status: 404, code: 'HTTP_404' }), { key: 'auth.err.generic', field: null });

  assert.deepEqual(mapRegisterApiError({ status: 409, code: 'USERNAME_TAKEN' }), { key: 'auth.usernameTaken', field: 'username' });
  assert.deepEqual(mapRegisterApiError({ status: 422, code: 'VALIDATION_ERROR' }), { key: 'auth.err.invalidInput', field: null });
  assert.deepEqual(mapRegisterApiError({ status: 429, code: 'RATE_LIMITED' }), { key: 'auth.err.tooMany', field: null });
  assert.deepEqual(mapRegisterApiError({ status: 0, code: 'NETWORK' }), { key: 'auth.err.network', field: null });
  assert.deepEqual(mapRegisterApiError({ status: 404, code: 'HTTP_404' }), { key: 'auth.err.generic', field: null });
});

test('chuỗi auth.* đầy đủ, đúng câu trung tính và quy tắc 10–128 ký tự', () => {
  for (const key of Object.values(AUTH_FIELD_ERROR_KEYS)) {
    assert.ok(key in strings, `Thiếu chuỗi ${key}`);
  }
  assert.equal(strings['auth.error'], 'Thông tin đăng nhập chưa đúng.');
  assert.equal(strings['auth.usernameTaken'], 'Tên đăng nhập này đã có người dùng. Thử tên khác.');
  assert.equal(strings['auth.confirmMismatch'], 'Mật khẩu xác nhận chưa khớp.');
  assert.match(strings['auth.rules.length'], /10.*128/);
  assert.doesNotMatch(strings['auth.rules.length'], /\b8\b/);
  assert.doesNotMatch(strings['auth.expired.pwHintShort'], /\b8\b/);
});

test('route /dang-nhap và /dang-ky tồn tại, bật authShell và không nằm trong rail/tabbar', () => {
  const loginRoute = matchRoute({ routes, pathname: '/dang-nhap' }).route;
  const regRoute = matchRoute({ routes, pathname: '/dang-ky' }).route;
  assert.equal(loginRoute?.id, 'login');
  assert.equal(regRoute?.id, 'register');
  assert.equal(loginRoute?.authShell, true);
  assert.equal(regRoute?.authShell, true);
  for (const list of [railRoutes, tabRoutes, moreRoutes]) {
    assert.ok(!list.some((r) => r.id === 'login' || r.id === 'register'));
  }
});
