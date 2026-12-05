// Quy tắc kiểm tra tài khoản dùng chung cho Đăng nhập, Đăng ký và Hết phiên (ID 8).
// Hàm thuần, không đụng DOM: kiểm thử trực tiếp bằng node --test.
//
// Quy tắc đã chốt:
// - Tên đăng nhập: 3–20 ký tự, chỉ a-z 0-9 _, chuẩn hóa về chữ thường.
// - Mật khẩu: 10–128 ký tự, có cả chữ và số, khác tên đăng nhập, KHÔNG trim hay biến đổi.

export const USERNAME_MIN = 3;
export const USERNAME_MAX = 20;
export const USERNAME_RE = /^[a-z0-9_]+$/;

export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 128;

const LETTER_RE = /\p{L}/u;
const DIGIT_RE = /[0-9]/;

/** Chuẩn hóa tên đăng nhập: cắt khoảng trắng hai đầu và chuyển chữ thường. */
export function normalizeUsername(raw) {
  return String(raw ?? '').trim().toLowerCase();
}

/** Kiểm tra tên đăng nhập khi đăng ký. Trả { ok, normalized, code }. */
export function validateUsername(raw) {
  const normalized = normalizeUsername(raw);
  if (normalized.length === 0) {
    return { ok: false, normalized, code: 'USERNAME_REQUIRED' };
  }
  if (normalized.length < USERNAME_MIN || normalized.length > USERNAME_MAX) {
    return { ok: false, normalized, code: 'USERNAME_LENGTH' };
  }
  if (!USERNAME_RE.test(normalized)) {
    return { ok: false, normalized, code: 'USERNAME_CHARS' };
  }
  return { ok: true, normalized, code: null };
}

/**
 * Đánh giá trực tiếp 3 quy tắc mật khẩu khi gõ (không trim hay biến đổi password).
 * Trả trạng thái từng mục cho hộp "Quy tắc mật khẩu" trên màn Đăng ký.
 */
export function evaluatePasswordRules(password, username = '') {
  const pw = typeof password === 'string' ? password : String(password ?? '');
  const normUser = normalizeUsername(username);
  const length = pw.length >= PASSWORD_MIN && pw.length <= PASSWORD_MAX;
  const letterAndDigit = LETTER_RE.test(pw) && DIGIT_RE.test(pw);
  const notUsername = pw.length > 0 && (normUser === '' || pw.toLowerCase() !== normUser);
  return {
    length,
    letterAndDigit,
    notUsername,
    allMet: length && letterAndDigit && notUsername,
  };
}

/** Kiểm tra mật khẩu đăng ký (không trim hay biến đổi). Trả { ok, code, rules }. */
export function validateRegisterPassword(password, username = '') {
  const pw = typeof password === 'string' ? password : String(password ?? '');
  const rules = evaluatePasswordRules(pw, username);
  if (pw.length === 0) return { ok: false, code: 'PASSWORD_REQUIRED', rules };
  if (!rules.length) return { ok: false, code: 'PASSWORD_LENGTH', rules };
  if (!rules.letterAndDigit) return { ok: false, code: 'PASSWORD_COMPLEXITY', rules };
  if (!rules.notUsername) return { ok: false, code: 'PASSWORD_SAME_AS_USERNAME', rules };
  return { ok: true, code: null, rules };
}

/** Kiểm tra ô xác nhận mật khẩu (so sánh đúng từng ký tự, không trim). */
export function validateConfirmPassword(password, confirmPassword) {
  const pw = typeof password === 'string' ? password : String(password ?? '');
  const cf = typeof confirmPassword === 'string' ? confirmPassword : String(confirmPassword ?? '');
  if (cf.length === 0) return { ok: false, code: 'CONFIRM_REQUIRED' };
  if (cf !== pw) return { ok: false, code: 'CONFIRM_MISMATCH' };
  return { ok: true, code: null };
}

/**
 * Kiểm tra đầu vào form Đăng nhập / Đăng nhập lại.
 * Chuẩn hóa tên đăng nhập về chữ thường; giữ nguyên mật khẩu (không trim).
 */
export function validateLoginForm({ username, password }) {
  const normUser = normalizeUsername(username);
  const pw = typeof password === 'string' ? password : String(password ?? '');
  const errors = {};
  if (normUser.length === 0) errors.username = 'USERNAME_REQUIRED';
  if (pw.length === 0) errors.password = 'PASSWORD_REQUIRED';
  return {
    ok: Object.keys(errors).length === 0,
    values: { username: normUser, password: pw },
    errors,
  };
}

/**
 * Kiểm tra đầu vào form Đăng ký.
 * Chuẩn hóa tên đăng nhập; giữ nguyên mật khẩu và xác nhận mật khẩu.
 */
export function validateRegisterForm({ username, password, confirmPassword }) {
  const u = validateUsername(username);
  const pw = typeof password === 'string' ? password : String(password ?? '');
  const cf = typeof confirmPassword === 'string' ? confirmPassword : String(confirmPassword ?? '');
  const p = validateRegisterPassword(pw, u.normalized);
  const c = validateConfirmPassword(pw, cf);
  const errors = {};
  if (!u.ok) errors.username = u.code;
  if (!p.ok) errors.password = p.code;
  if (!c.ok) errors.confirmPassword = c.code;
  return {
    ok: Object.keys(errors).length === 0,
    values: { username: u.normalized, password: pw },
    errors,
    rules: p.rules,
  };
}

/** Đánh giá 4 quy tắc mật khẩu mới khi đổi mật khẩu (3 quy tắc chung + khác mật khẩu hiện tại). */
export function evaluateChangePasswordRules(newPassword, username = '', currentPassword = '') {
  const base = evaluatePasswordRules(newPassword, username);
  const next = typeof newPassword === 'string' ? newPassword : String(newPassword ?? '');
  const cur = typeof currentPassword === 'string' ? currentPassword : String(currentPassword ?? '');
  const notCurrent = next.length > 0 && (cur.length === 0 || next !== cur);
  return {
    ...base,
    notCurrent,
    allMet: base.allMet && notCurrent,
  };
}

/**
 * Kiểm tra đầu vào form Đổi mật khẩu (không trim hay biến đổi mật khẩu).
 */
export function validateChangePasswordForm({ username = '', currentPassword, newPassword, confirmPassword }) {
  const cur = typeof currentPassword === 'string' ? currentPassword : String(currentPassword ?? '');
  const next = typeof newPassword === 'string' ? newPassword : String(newPassword ?? '');
  const cf = typeof confirmPassword === 'string' ? confirmPassword : String(confirmPassword ?? '');
  const p = validateRegisterPassword(next, username);
  const c = validateConfirmPassword(next, cf);
  const rules = evaluateChangePasswordRules(next, username, cur);
  const errors = {};
  if (cur.length === 0) errors.currentPassword = 'PASSWORD_REQUIRED';
  if (!p.ok) errors.newPassword = p.code;
  else if (cur.length > 0 && next === cur) errors.newPassword = 'PASSWORD_SAME_AS_CURRENT';
  if (!c.ok) errors.confirmPassword = c.code;
  return {
    ok: Object.keys(errors).length === 0,
    values: { currentPassword: cur, newPassword: next },
    errors,
    rules,
  };
}

/** Ánh xạ mã lỗi kiểm tra trường sang khóa chuỗi trong vi.json. */
export const AUTH_FIELD_ERROR_KEYS = Object.freeze({
  USERNAME_REQUIRED: 'auth.err.usernameRequired',
  USERNAME_LENGTH: 'auth.err.usernameLength',
  USERNAME_CHARS: 'auth.err.usernameChars',
  PASSWORD_REQUIRED: 'auth.err.passwordRequired',
  PASSWORD_LENGTH: 'auth.err.passwordLength',
  PASSWORD_COMPLEXITY: 'auth.err.passwordComplexity',
  PASSWORD_SAME_AS_USERNAME: 'auth.err.passwordSameAsUsername',
  PASSWORD_SAME_AS_CURRENT: 'auth.err.passwordSameAsCurrent',
  CONFIRM_REQUIRED: 'auth.err.confirmRequired',
  CONFIRM_MISMATCH: 'auth.confirmMismatch',
});

/** Ánh xạ lỗi API POST /api/auth/login → khóa chuỗi trung tính (không lộ tên có tồn tại). */
export function mapLoginApiError(err) {
  const status = err?.status ?? 0;
  const code = err?.code ?? '';
  if (status === 401 || code === 'INVALID_CREDENTIALS' || code === 'UNAUTHORIZED') {
    return { key: 'auth.error', field: null };
  }
  if (status === 429 || code === 'RATE_LIMITED') {
    return { key: 'auth.err.tooMany', field: null };
  }
  if (status === 0 || code === 'NETWORK') {
    return { key: 'auth.err.network', field: null };
  }
  return { key: 'auth.err.generic', field: null };
}

/** Ánh xạ lỗi API POST /api/auth/register → khóa chuỗi + trường bị lỗi (nếu có). */
export function mapRegisterApiError(err) {
  const status = err?.status ?? 0;
  const code = err?.code ?? '';
  if (status === 409 || code === 'USERNAME_TAKEN') {
    return { key: 'auth.usernameTaken', field: 'username' };
  }
  if (status === 422 || code === 'VALIDATION_ERROR') {
    return { key: 'auth.err.invalidInput', field: null };
  }
  if (status === 429 || code === 'RATE_LIMITED') {
    return { key: 'auth.err.tooMany', field: null };
  }
  if (status === 0 || code === 'NETWORK') {
    return { key: 'auth.err.network', field: null };
  }
  return { key: 'auth.err.generic', field: null };
}

/** Ánh xạ lỗi API POST /api/auth/password (phân biệt UNAUTHORIZED hết phiên với INVALID_CREDENTIALS sai mật khẩu cũ). */
export function mapChangePasswordApiError(err) {
  const status = err?.status ?? 0;
  const code = err?.code ?? '';
  if (status === 401 && code === 'UNAUTHORIZED') {
    return { key: 'auth.expired', field: null, sessionExpired: true };
  }
  if (status === 401 || code === 'INVALID_CREDENTIALS') {
    return { key: 'account.password.wrongCurrent', field: 'currentPassword', sessionExpired: false };
  }
  if (status === 422 || code === 'VALIDATION_ERROR') {
    return { key: 'auth.err.invalidInput', field: null, sessionExpired: false };
  }
  if (status === 429 || code === 'RATE_LIMITED') {
    return { key: 'auth.err.tooMany', field: null, sessionExpired: false };
  }
  if (status === 0 || code === 'NETWORK') {
    return { key: 'auth.err.network', field: null, sessionExpired: false };
  }
  return { key: 'auth.err.generic', field: null, sessionExpired: false };
}
