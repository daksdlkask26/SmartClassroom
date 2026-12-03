// Hộp thoại / trang Phiên đăng nhập đã hết hạn (ID 8 — DK-03 desktop · MB-03 mobile).
// DECISIONS D7 & HANDOFF §3.8:
// - Desktop (DK-03): hộp thoại role="alertdialog" trên nền dữ liệu đã che bằng khối đặc (không để lộ số).
// - Mobile (MB-03): trang toàn màn hình có thanh trạng thái hết phiên và khối che dữ liệu bên dưới.
// - Bẫy focus (Tab/Shift+Tab), Esc KHÔNG đóng (bắt buộc đăng nhập lại), khôi phục focus khi close().
// - Chưa nối vào luồng 401/WebSocket/store (thuộc U4); cung cấp API open({ username }) / close().
import { postJSON } from '../core/api.js';
import { AUTH_FIELD_ERROR_KEYS, mapLoginApiError, validateLoginForm } from '../core/auth-rules.js';
import { esc, icon, setText } from './dom.js';
import {
  authField, authSummaryBanner, bindPasswordToggles, clearFieldErrors, setFieldError, setSummaryBanner,
} from './auth-ui.js';

const FOCUSABLE_SEL = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

function focusablesIn(container) {
  return [...container.querySelectorAll(FOCUSABLE_SEL)].filter((el) => {
    if (el.closest('[hidden]')) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.display !== 'none' && el.getClientRects().length > 0;
  });
}

function template(t) {
  return `
    <div class="ri-se__cover" aria-hidden="true">
      <div class="ri-se__cover-bar">${esc(t('auth.expired.bar'))}</div>
      <div class="ri-se__cover-body">
        <div class="ri-se__block ri-se__block--head"></div>
        <div class="ri-se__cover-grid">
          <div class="ri-se__block ri-se__block--tall"></div>
          <div class="ri-se__cover-right">
            <div class="ri-se__block ri-se__block--hero"></div>
            <div class="ri-se__cover-pair">
              <div class="ri-se__block ri-se__block--card"></div>
              <div class="ri-se__block ri-se__block--card"></div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <div class="ri-se__scrim" aria-hidden="true"></div>

    <div class="ri-se__mobile-bar" aria-hidden="true">${esc(t('auth.expired.bar'))}</div>

    <div class="ri-se__stage">
      <div class="ri-se__dialog" role="alertdialog" aria-modal="true"
        aria-labelledby="se-title" aria-describedby="se-desc" tabindex="-1">
        <div class="ri-se__lock" aria-hidden="true">${icon('lock')}</div>

        <h2 class="ri-se__title" id="se-title">${esc(t('auth.expired.title'))}</h2>
        <p class="ri-se__desc" id="se-desc">
          <span class="is-long">${esc(t('auth.expired.desc'))}</span>
          <span class="is-short">${esc(t('auth.expired.descShort'))}</span>
        </p>

        ${authSummaryBanner(t)}

        <form class="ri-auth__form" data-se-form novalidate>
          ${authField({
            id: 'se-username',
            name: 'username',
            label: t('auth.username'),
            autocomplete: 'username',
            autocapitalize: 'none',
            hint: t('auth.expired.userHint'),
            hintShort: t('auth.username.hint'),
            t,
          })}
          ${authField({
            id: 'se-password',
            name: 'password',
            label: t('auth.password'),
            type: 'password',
            autocomplete: 'current-password',
            hint: t('auth.password.pasteHintShort'),
            hintShort: t('auth.expired.pwHintShort'),
            passwordToggle: true,
            t,
          })}

          <button class="ri-btn ri-btn--primary ri-auth__submit" type="submit" data-se-submit>
            ${esc(t('auth.expired.submit'))}
          </button>
        </form>

        <div class="ri-se__actions">
          <button class="ri-link ri-se__switch" type="button" data-se-switch>
            ${esc(t('auth.expired.switch'))}
          </button>
        </div>

        <div class="ri-se__mobile-cover" aria-hidden="true">
          <p class="ri-se__mobile-cover-label">${esc(t('auth.expired.coverLabel'))}</p>
          <div class="ri-se__block ri-se__block--m1"></div>
          <div class="ri-se__block ri-se__block--m2"></div>
          <div class="ri-se__block ri-se__block--m3"></div>
        </div>
      </div>
    </div>`;
}

/**
 * Tạo bộ điều khiển hộp thoại/trang Hết phiên (DK-03 / MB-03).
 * @param {{ t: Function, appEl?: HTMLElement|null, navigate?: (to: string) => void, onLoginSuccess?: (data: any) => void, onClose?: () => void }} opts
 */
export function createSessionExpired({ t, appEl = null, navigate = null, onLoginSuccess = null, onClose = null }) {
  let root = null;
  let openState = false;
  let previousFocus = null;
  let submitting = false;
  let activeController = null;
  let onSwitchCb = null;
  let resetVisibility = () => {};

  function onKeyDown(e) {
    if (!openState || !root) return;
    if (e.key === 'Escape') {
      // Bắt buộc đăng nhập lại: Esc không đóng hộp thoại (HANDOFF §3.8).
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (e.key !== 'Tab') return;
    const dialog = root.querySelector('.ri-se__dialog');
    const items = focusablesIn(dialog);
    if (!items.length) {
      e.preventDefault();
      dialog?.focus();
      return;
    }
    const first = items[0];
    const last = items[items.length - 1];
    const current = document.activeElement;
    if (e.shiftKey) {
      if (current === first || !dialog.contains(current)) {
        e.preventDefault();
        last.focus();
      }
    } else if (current === last || !dialog.contains(current)) {
      e.preventDefault();
      first.focus();
    }
  }

  function ensureMounted() {
    if (root) return root;
    root = document.createElement('div');
    root.className = 'ri-se';
    root.id = 'session-expired';
    root.hidden = true;
    root.innerHTML = template(t);
    document.body.appendChild(root);

    const form = root.querySelector('[data-se-form]');
    const userInput = form.elements.username;
    const passInput = form.elements.password;
    const submitBtn = root.querySelector('[data-se-submit]');
    const switchBtn = root.querySelector('[data-se-switch]');
    resetVisibility = bindPasswordToggles(root, t);

    const clearOnEdit = (name) => () => {
      setFieldError(root, name, '');
      setSummaryBanner(root);
    };
    userInput.addEventListener('input', clearOnEdit('username'));
    passInput.addEventListener('input', clearOnEdit('password'));

    switchBtn.addEventListener('click', () => {
      const cb = onSwitchCb;
      close();
      if (typeof cb === 'function') cb();
      else navigate?.('/dang-nhap');
    });

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (submitting) return;

      clearFieldErrors(root);
      setSummaryBanner(root);

      const check = validateLoginForm({
        username: userInput.value,
        password: passInput.value,
      });

      if (!check.ok) {
        for (const [field, code] of Object.entries(check.errors)) {
          setFieldError(root, field, t(AUTH_FIELD_ERROR_KEYS[code]));
        }
        setSummaryBanner(root, {
          title: t('auth.err.summaryTitle'),
          message: t('auth.err.summaryForm'),
        });
        const firstBad = Object.keys(check.errors)[0];
        form.elements[firstBad]?.focus();
        return;
      }

      submitting = true;
      submitBtn.disabled = true;
      setText(submitBtn, t('auth.expired.submitting'));

      activeController?.abort();
      const ac = new AbortController();
      activeController = ac;

      try {
        const data = await postJSON('/api/auth/login', check.values, { signal: ac.signal });
        if (!openState) return;
        passInput.value = '';
        resetVisibility();
        close();
        onLoginSuccess?.(data);
      } catch (err) {
        if (err.name === 'AbortError' || !openState) return;
        const mapped = mapLoginApiError(err);
        setSummaryBanner(root, {
          title: t('auth.err.summaryTitle'),
          message: t(mapped.key),
        });
      } finally {
        if (activeController === ac) activeController = null;
        if (root) {
          passInput.value = '';
          resetVisibility();
          submitting = false;
          submitBtn.disabled = false;
          setText(submitBtn, t('auth.expired.submit'));
        }
      }
    });

    return root;
  }

  function open({ username = '', onSwitchAccount = null } = {}) {
    const el = ensureMounted();
    if (!openState) {
      previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      document.addEventListener('keydown', onKeyDown, true);
    }
    onSwitchCb = onSwitchAccount;
    openState = true;

    const form = el.querySelector('[data-se-form]');
    clearFieldErrors(el);
    setSummaryBanner(el);
    form.elements.username.value = username ? String(username) : '';
    form.elements.password.value = '';
    resetVisibility();

    const isAuthShell = appEl?.classList.contains('ri-app--auth');
    el.classList.toggle('ri-se--full-cover', Boolean(isAuthShell));
    el.hidden = false;

    if (appEl) {
      appEl.setAttribute('aria-hidden', 'true');
      appEl.inert = true;
    }
    document.documentElement.classList.add('ri-has-modal');

    // Focus vào ô mật khẩu nếu đã điền sẵn tên đăng nhập, ngược lại focus ô tên đăng nhập.
    const focusTarget = form.elements.username.value ? form.elements.password : form.elements.username;
    focusTarget.focus();
  }

  function close() {
    if (!openState || !root) return;
    openState = false;
    activeController?.abort();
    activeController = null;
    submitting = false;

    const form = root.querySelector('[data-se-form]');
    if (form) {
      form.elements.password.value = '';
      resetVisibility();
    }
    const submitBtn = root.querySelector('[data-se-submit]');
    if (submitBtn) {
      submitBtn.disabled = false;
      setText(submitBtn, t('auth.expired.submit'));
    }

    root.hidden = true;
    document.removeEventListener('keydown', onKeyDown, true);
    document.documentElement.classList.remove('ri-has-modal');

    if (appEl) {
      appEl.removeAttribute('aria-hidden');
      appEl.inert = false;
    }

    const toRestore = previousFocus;
    previousFocus = null;
    onSwitchCb = null;
    onClose?.();
    if (toRestore && toRestore.isConnected && typeof toRestore.focus === 'function') {
      toRestore.focus();
    }
  }

  return {
    open,
    close,
    isOpen: () => openState,
  };
}
