// Đăng nhập (ID 8 — DK-01 / MB-01).
// Chỉ dựng khung UI và gọi POST /api/auth/login qua core/api.js (backend làm ở U3, nối vòng đời phiên ở U4).
// Không giả lập đăng nhập thành công; không lưu password/token vào storage; xóa password khỏi ô sau khi gửi.
import { postJSON } from '../core/api.js';
import { AUTH_FIELD_ERROR_KEYS, mapLoginApiError, validateLoginForm } from '../core/auth-rules.js';
import { esc, icon, setText } from '../components/dom.js';
import {
  authBrandColumn, authField, authSummaryBanner, bindPasswordToggles,
  clearFieldErrors, paintAuthTwins, setFieldError, setSummaryBanner,
} from '../components/auth-ui.js';

let activeController = null;
let unmountCleanup = null;

function template(t) {
  return `
    <div class="ri-auth">
      ${authBrandColumn(t)}

      <section class="ri-auth__panel" aria-labelledby="login-title">
        <div class="ri-auth__box">
          <header class="ri-page__head ri-auth__head">
            <h1 class="ri-page__title ri-auth__title" id="login-title" tabindex="-1">${esc(t('page.login.title'))}</h1>
            <p class="ri-page__subtitle ri-auth__subtitle">
              <span class="is-long">${esc(t('page.login.subtitle'))}</span>
              <span class="is-short">${esc(t('page.login.subtitleShort'))}</span>
            </p>
          </header>

          <div class="ri-banner ri-auth__notice" role="status" data-notice hidden>
            ${icon('check')}
            <div class="ri-banner__body">
              <p class="ri-auth__notice-title" data-notice-title></p>
              <p class="ri-auth__notice-msg" data-notice-msg></p>
            </div>
          </div>

          ${authSummaryBanner(t)}

          <form class="ri-auth__form" data-auth-form novalidate>
            ${authField({
              id: 'login-username',
              name: 'username',
              label: t('auth.username'),
              autocomplete: 'username',
              autocapitalize: 'none',
              t,
            })}
            ${authField({
              id: 'login-password',
              name: 'password',
              label: t('auth.password'),
              type: 'password',
              autocomplete: 'current-password',
              hint: t('auth.password.pasteHint'),
              hintShort: t('auth.password.pasteHintShort'),
              passwordToggle: true,
              t,
            })}
            <button class="ri-btn ri-btn--primary ri-auth__submit" type="submit" data-submit>
              ${esc(t('auth.login.submit'))}
            </button>
          </form>

          <div class="ri-auth__divider" aria-hidden="true"></div>

          <p class="ri-auth__switch">
            <span>${esc(t('auth.login.noAccount'))}</span>
            <a class="ri-link" href="/dang-ky">${esc(t('auth.login.toRegister'))}</a>
          </p>
        </div>
      </section>
    </div>`;
}

export default {
  mount(el, { t, auth }) {
    el.innerHTML = template(t);
    paintAuthTwins(el);

    const form = el.querySelector('[data-auth-form]');
    const userInput = form.elements.username;
    const passInput = form.elements.password;
    const submitBtn = el.querySelector('[data-submit]');
    const noticeEl = el.querySelector('[data-notice]');
    const resetVisibility = bindPasswordToggles(el, t);

    const notice = auth?.consumeNotice?.();
    if (notice && noticeEl) {
      noticeEl.hidden = false;
      setText(noticeEl.querySelector('[data-notice-title]'), notice.title || '');
      setText(noticeEl.querySelector('[data-notice-msg]'), notice.body || '');
      if (notice.username) userInput.value = notice.username;
    }

    let submitting = false;
    let mounted = true;

    const clearOnEdit = (name) => () => {
      setFieldError(el, name, '');
      setSummaryBanner(el);
    };
    userInput.addEventListener('input', clearOnEdit('username'));
    passInput.addEventListener('input', clearOnEdit('password'));

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (submitting) return;

      clearFieldErrors(el);
      setSummaryBanner(el);

      const check = validateLoginForm({
        username: userInput.value,
        password: passInput.value,
      });

      if (!check.ok) {
        for (const [field, code] of Object.entries(check.errors)) {
          setFieldError(el, field, t(AUTH_FIELD_ERROR_KEYS[code]));
        }
        setSummaryBanner(el, {
          title: t('auth.err.summaryTitle'),
          message: t('auth.err.summaryForm'),
        });
        const firstBad = Object.keys(check.errors)[0];
        form.elements[firstBad]?.focus();
        return;
      }

      submitting = true;
      submitBtn.disabled = true;
      setText(submitBtn, t('auth.login.submitting'));

      activeController?.abort();
      const ac = new AbortController();
      activeController = ac;

      try {
        const data = await postJSON('/api/auth/login', check.values, { signal: ac.signal });
        if (!mounted) return;
        passInput.value = '';
        resetVisibility();
        auth?.onLoginSuccess?.(data);
      } catch (err) {
        if (err.name === 'AbortError' || !mounted) return;
        const mapped = mapLoginApiError(err);
        setSummaryBanner(el, {
          title: t('auth.err.summaryTitle'),
          message: t(mapped.key),
        });
      } finally {
        if (activeController === ac) activeController = null;
        if (mounted) {
          passInput.value = '';
          resetVisibility();
          submitting = false;
          submitBtn.disabled = false;
          setText(submitBtn, t('auth.login.submit'));
        }
      }
    });

    unmountCleanup = () => {
      mounted = false;
      activeController?.abort();
      activeController = null;
    };
  },

  unmount() {
    unmountCleanup?.();
    unmountCleanup = null;
  },
};
