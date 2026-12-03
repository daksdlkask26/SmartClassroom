// Chủ đề giao diện (DECISIONS mục 9, cập nhật D10): mặc định luôn là "Sáng · Body", không theo hệ điều hành.
// Lựa chọn ("body" | "lid") lưu trên trình duyệt (localStorage), chỉ áp dụng cho các trang sau đăng nhập.
// Trang /dang-nhap, /dang-ky và hộp thoại hết phiên luôn ép hiển thị Sáng qua setForceLight(true) mà không ghi đè lựa chọn đã lưu.
//
// Luôn đặt data-theme="body" hoặc "lid" trên <html>. Bản sao rút gọn nằm trong <head> của index.html để tránh chớp sáng.

export const THEME_KEY = 'sc.theme';
export const THEME_PREFS = ['body', 'lid'];

/** 'body' | 'lid' (mọi giá trị khác đều về mặc định Sáng 'body'). */
export function resolveTheme(pref) {
  return pref === 'lid' ? 'lid' : 'body';
}

export function readThemePref(storage = safeStorage()) {
  try {
    const v = storage?.getItem(THEME_KEY);
    return v === 'lid' ? 'lid' : 'body';
  } catch {
    return 'body';
  }
}

function safeStorage() {
  try { return globalThis.localStorage ?? null; } catch { return null; }
}

let current = null;
let forcedLight = false;
const listeners = new Set();

/** Áp chủ đề lên <html>. Khi đang ở màn xác thực (forcedLight), luôn ép 'body'. */
export function applyTheme(pref = themePref(), root = document.documentElement) {
  const theme = forcedLight ? 'body' : resolveTheme(pref);
  if (root.dataset.theme !== theme) root.dataset.theme = theme;
  return theme;
}

/** Bật/tắt ép chủ đề Sáng cho /dang-nhap, /dang-ky và hộp thoại hết phiên (giữ nguyên lựa chọn đã lưu). */
export function setForceLight(on, root = document.documentElement) {
  forcedLight = Boolean(on);
  return applyTheme(themePref(), root);
}

/** Người dùng chọn Sáng / Tối ở trang Tài khoản. */
export function setThemePref(pref) {
  const p = resolveTheme(pref);
  try {
    if (p === 'body') safeStorage()?.removeItem(THEME_KEY);
    else safeStorage()?.setItem(THEME_KEY, p);
  } catch { /* chế độ riêng tư: vẫn đổi được trong phiên này */ }
  current = p;
  applyTheme(p);
  for (const fn of listeners) fn(p);
  return p;
}

/** Lựa chọn hiện tại (kể cả khi bộ nhớ không ghi được). */
export function themePref() {
  return current ?? readThemePref();
}

/** Nghe đổi lựa chọn. Trả về hàm hủy. */
export function onThemeChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Gọi một lần khi khởi động: áp chủ đề mặc định Sáng (hoặc lựa chọn đã lưu) và nghe tab khác đổi. */
export function initTheme() {
  current = readThemePref();
  applyTheme(current);
  globalThis.addEventListener?.('storage', (e) => {
    if (e.key !== THEME_KEY) return;
    current = readThemePref();
    applyTheme(current);
    for (const fn of listeners) fn(current);
  });
}
