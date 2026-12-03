// Thành phần giao diện dùng chung cho 3 màn xác thực (DK/MB-01, 02, 03).
// Dùng lại Device Twin từ components/twin.js và paintLeds từ components/led-strip.js,
// màu sắc lấy từ biến CSS trong tokens.css (không viết cứng mã hex).
import { esc, icon, setText } from './dom.js';
import { paintLeds } from './led-strip.js';
import { twinSvg } from './twin.js';

const DEFAULT_AUTH_LEDS = {
  colors: [
    'var(--led-sys-run)',
    'var(--led-sys-net)',
    'var(--led-temperature-normal)',
    'var(--led-temperature-normal)',
    'var(--led-humidity-normal)',
    'var(--led-humidity-normal)',
    'var(--led-co2-normal)',
    'var(--led-co2-normal)',
  ],
  blink: {},
};

/** 8 thanh đặc biểu trưng hộp đèn LED ở góc thương hiệu. */
function brandMark() {
  return `<span class="ri-auth__mark" aria-hidden="true">${'<span></span>'.repeat(8)}</span>`;
}

/** Khối thương hiệu + Device Twin (desktop chia đôi bên trái; mobile thu gọn phía trên). */
export function authBrandColumn(t) {
  return `
    <aside class="ri-auth__brand" aria-label="${esc(t('app.name'))}">
      <div class="ri-auth__brand-top">
        <div class="ri-auth__logo">
          ${brandMark()}
          <span class="ri-auth__brand-name">${esc(t('app.brand'))}</span>
          <span class="ri-auth__brand-tag">${esc(t('app.tagline'))}</span>
        </div>
        <p class="ri-auth__headline ri-auth__headline--desktop">${esc(t('auth.headline'))}</p>
      </div>

      <div class="ri-auth__twin-full" data-auth-twin>
        ${twinSvg(t)}
      </div>

      <div class="ri-auth__twin-compact" data-auth-twin>
        ${twinSvg(t, { compact: true })}
      </div>

      <p class="ri-auth__headline ri-auth__headline--mobile">${esc(t('auth.headline'))}</p>
      <p class="ri-auth__caption">${esc(t('auth.caption'))}</p>
    </aside>`;
}

/** Tô 8 bóng LED mặc định (Trắng · Xanh dương · 6 Xanh lá) lên các Device Twin trong root. */
export function paintAuthTwins(root) {
  for (const box of root.querySelectorAll('[data-auth-twin]')) {
    paintLeds(box, DEFAULT_AUTH_LEDS);
  }
}

/**
 * Ô nhập chuẩn HANDOFF §3.11: label + .ri-field + biểu tượng ⚠ (khi lỗi) + nút Hiện/Ẩn (mật khẩu)
 * + câu lỗi cạnh trường + gợi ý.
 */
export function authField({
  id,
  name,
  label,
  type = 'text',
  autocomplete = 'off',
  value = '',
  hint = '',
  hintShort = '',
  passwordToggle = false,
  autocapitalize = null,
  t,
}) {
  const hintId = hint ? `${id}-hint` : '';
  const errId = `${id}-err`;
  const described = hintId ? ` aria-describedby="${hintId}"` : '';
  const cap = autocapitalize ? ` autocapitalize="${autocapitalize}" autocorrect="off" spellcheck="false"` : '';
  const hintHtml = hint
    ? `<p class="ri-auth-field__hint" id="${hintId}">${
      hintShort && hintShort !== hint
        ? `<span class="is-long">${esc(hint)}</span><span class="is-short">${esc(hintShort)}</span>`
        : esc(hint)
    }</p>`
    : '';
  const toggleHtml = passwordToggle
    ? `<button class="ri-field__toggle" type="button" data-pw-toggle aria-pressed="false" aria-label="${esc(t('auth.password.showAria'))}">
        <span data-pw-icon>${icon('eye', 'ri-icon--sm')}</span>
        <span class="ri-field__toggle-text" data-pw-label>${esc(t('auth.password.show'))}</span>
      </button>`
    : '';

  return `
    <div class="ri-auth-field" data-field="${esc(name)}">
      <label class="ri-auth-field__label" for="${esc(id)}">${esc(label)}</label>
      <div class="ri-field" data-field-box>
        <input class="ri-field__input" id="${esc(id)}" name="${esc(name)}" type="${esc(type)}"
          autocomplete="${esc(autocomplete)}" value="${esc(value)}"${cap}${described} data-hint-id="${esc(hintId)}">
        <span class="ri-auth-field__erricon" data-field-erricon hidden>${icon('triangle-alert', 'ri-field__icon')}</span>
        ${toggleHtml}
      </div>
      <p class="ri-field__msg" id="${esc(errId)}" data-field-err hidden></p>
      ${hintHtml}
    </div>`;
}

/** Banner tóm tắt lỗi đầu biểu mẫu (HANDOFF §3.8, §3.11). */
export function authSummaryBanner(t) {
  return `
    <div class="ri-banner ri-banner--error ri-auth__summary" role="alert" data-summary hidden>
      ${icon('triangle-alert')}
      <div class="ri-banner__body">
        <p class="ri-auth__summary-title" data-summary-title>${esc(t('auth.err.summaryTitle'))}</p>
        <p class="ri-auth__summary-msg" data-summary-msg></p>
      </div>
    </div>`;
}

/** Gắn hành vi Hiện/Ẩn cho mọi ô mật khẩu trong root. Trả hàm resetVisibility(). */
export function bindPasswordToggles(root, t) {
  const buttons = [...root.querySelectorAll('[data-pw-toggle]')];

  function setVisible(btn, show) {
    const box = btn.closest('[data-field-box]');
    const input = box?.querySelector('input');
    if (!input) return;
    // Khi che (show=false): type="password", hiện "Hiện" + mắt mở (eye), aria-pressed="false".
    // Khi mở (show=true):  type="text",     hiện "Ẩn"   + mắt gạch (eye-off), aria-pressed="true".
    input.type = show ? 'text' : 'password';
    btn.setAttribute('aria-pressed', String(show));
    btn.setAttribute('aria-label', t(show ? 'auth.password.hideAria' : 'auth.password.showAria'));
    const iconEl = btn.querySelector('[data-pw-icon]');
    if (iconEl) iconEl.innerHTML = icon(show ? 'eye-off' : 'eye', 'ri-icon--sm');
    setText(btn.querySelector('[data-pw-label]'), t(show ? 'auth.password.hide' : 'auth.password.show'));
  }

  for (const btn of buttons) {
    setVisible(btn, false);
    btn.addEventListener('click', () => {
      const box = btn.closest('[data-field-box]');
      const input = box?.querySelector('input');
      const currentlyHidden = input ? input.type === 'password' : btn.getAttribute('aria-pressed') !== 'true';
      setVisible(btn, currentlyHidden);
    });
  }

  return function resetVisibility() {
    for (const btn of buttons) setVisible(btn, false);
  };
}

/** Đặt hoặc xóa lỗi của một trường cụ thể, đồng thời cập nhật aria-invalid và aria-describedby. */
export function setFieldError(root, name, message) {
  const wrap = root.querySelector(`[data-field="${name}"]`);
  if (!wrap) return;
  const box = wrap.querySelector('[data-field-box]');
  const input = wrap.querySelector('input');
  const errEl = wrap.querySelector('[data-field-err]');
  const errIcon = wrap.querySelector('[data-field-erricon]');
  const hintId = input?.dataset.hintId || '';
  const hasErr = Boolean(message);

  box?.classList.toggle('ri-field--error', hasErr);
  if (errIcon) errIcon.hidden = !hasErr;
  if (errEl) {
    errEl.hidden = !hasErr;
    setText(errEl, message || '');
  }
  if (input) {
    if (hasErr) {
      input.setAttribute('aria-invalid', 'true');
      const ids = [errEl?.id, hintId].filter(Boolean).join(' ');
      if (ids) input.setAttribute('aria-describedby', ids);
    } else {
      input.removeAttribute('aria-invalid');
      if (hintId) input.setAttribute('aria-describedby', hintId);
      else input.removeAttribute('aria-describedby');
    }
  }
}

/** Xóa toàn bộ lỗi từng trường trong root. */
export function clearFieldErrors(root) {
  for (const wrap of root.querySelectorAll('[data-field]')) {
    setFieldError(root, wrap.dataset.field, '');
  }
}

/** Hiện/ẩn banner tóm tắt ở đầu biểu mẫu. */
export function setSummaryBanner(root, { title = '', message = '' } = {}) {
  const box = root.querySelector('[data-summary]');
  if (!box) return;
  const show = Boolean(message);
  box.hidden = !show;
  if (show) {
    setText(box.querySelector('[data-summary-title]'), title);
    setText(box.querySelector('[data-summary-msg]'), message);
  }
}
