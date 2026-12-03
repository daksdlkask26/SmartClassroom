// Tạo tài khoản / Đăng ký (ID 8 — DK-02 / MB-02).
// Khung UI dùng chung auth-rules.js, gọi POST /api/auth/register qua core/api.js (backend làm ở U3).
// Quy tắc mật khẩu cập nhật Đạt/Chưa đạt ngay khi gõ; xóa mật khẩu khỏi ô sau khi gửi; không lưu storage.
import { postJSON } from '../core/api.js';
import {
  AUTH_FIELD_ERROR_KEYS, evaluatePasswordRules, mapRegisterApiError, validateRegisterForm,
} from '../core/auth-rules.js';
import { esc, icon, setText } from '../components/dom.js';
import {
  authBrandColumn, authField, authSummaryBanner, bindPasswordToggles,
  clearFieldErrors, paintAuthTwins, setFieldError, setSummaryBanner,
} from '../components/auth-ui.js';

let activeController = null;
let unmountCleanup = null;

const RULE_ITEMS = [
  ['length', 'auth.rules.length'],
  ['letterAndDigit', 'auth.rules.letterAndDigit'],
  ['notUsername', 'auth.rules.notUsername'],
];

function passwordRulesBox(t) {
  const rows = RULE_ITEMS.map(([key, labelKey]) => `
    <li class="ri-pw-rules__item" data-rule="${key}" data-met="false">
      <span class="ri-pw-rules__icon" data-rule-icon>${icon('x', 'ri-icon--sm')}</span>
      <span class="ri-pw-rules__text" data-rule-text>${esc(t('auth.rules.unmet'))} · ${esc(t(labelKey))}</span>
    </li>`).join('');
  return `
    <section class="ri-pw-rules" aria-labelledby="pw-rules-title">
      <h2 class="ri-pw-rules__title" id="pw-rules-title">${esc(t('auth.rules.title'))}</h2>
      <ul class="ri-pw-rules__list">${rows}</ul>
    </section>`;
}

function template(t) {
  return `
    <div class="ri-auth">
      ${authBrandColumn(t)}

      <section class="ri-auth__panel" aria-labelledby="register-title">
        <div class="ri-auth__box">
          <header class="ri-page__head ri-auth__head">
            <h1 class="ri-page__title ri-auth__title" id="register-title" tabindex="-1">${esc(t('page.register.title'))}</h1>
            <p class="ri-page__subtitle ri-auth__subtitle">
              <span class="is-long">${esc(t('page.register.subtitle'))}</span>
              <span class="is-short">${esc(t('page.register.subtitleShort'))}</span>
            </p>
          </header>

          ${authSummaryBanner(t)}

          <form class="ri-auth__form" data-auth-form novalidate>
            ${authField({
              id: 'reg-username',
              name: 'username',
              label: t('auth.username'),
              autocomplete: 'username',
              autocapitalize: 'none',
              hint: t('auth.username.hint'),
              t,
            })}
            ${authField({
              id: 'reg-password',
              name: 'password',
              label: t('auth.password'),
              type: 'password',
              autocomplete: 'new-password',
              passwordToggle: true,
              t,
            })}
            ${passwordRulesBox(t)}
            ${authField({
              id: 'reg-confirm',
              name: 'confirmPassword',
              label: t('auth.confirmPassword'),
              type: 'password',
              autocomplete: 'new-password',
              passwordToggle: true,
              t,
            })}
            <button class="ri-btn ri-btn--primary ri-auth__submit" type="submit" data-submit>
              ${esc(t('auth.register.submit'))}
            </button>
          </form>

          <p class="ri-auth__switch">
            <span>${esc(t('auth.register.hasAccount'))}</span>
            <a class="ri-link" href="/dang-nhap">${esc(t('auth.register.toLogin'))}</a>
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
    const confirmInput = form.elements.confirmPassword;
    const submitBtn = el.querySelector('[data-submit]');
    const resetVisibility = bindPasswordToggles(el, t);

    let submitting = false;
    let mounted = true;

    function syncPasswordRules() {
      const rules = evaluatePasswordRules(passInput.value, userInput.value);
      for (const [key, labelKey] of RULE_ITEMS) {
        const li = el.querySelector(`[data-rule="${key}"]`);
        if (!li) continue;
        const met = Boolean(rules[key]);
        if (li.dataset.met === String(met)) continue;
        li.dataset.met = String(met);
        li.classList.toggle('is-met', met);
        const iconEl = li.querySelector('[data-rule-icon]');
        if (iconEl) iconEl.innerHTML = icon(met ? 'check' : 'x', 'ri-icon--sm');
        setText(
          li.querySelector('[data-rule-text]'),
          `${t(met ? 'auth.rules.met' : 'auth.rules.unmet')} · ${t(labelKey)}`,
        );
      }
    }

    userInput.addEventListener('input', () => {
      setFieldError(el, 'username', '');
      setSummaryBanner(el);
      syncPasswordRules();
    });
    passInput.addEventListener('input', () => {
      setFieldError(el, 'password', '');
      setSummaryBanner(el);
      syncPasswordRules();
    });
    confirmInput.addEventListener('input', () => {
      setFieldError(el, 'confirmPassword', '');
      setSummaryBanner(el);
    });

    syncPasswordRules();

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (submitting) return;

      clearFieldErrors(el);
      setSummaryBanner(el);

      const check = validateRegisterForm({
        username: userInput.value,
        password: passInput.value,
        confirmPassword: confirmInput.value,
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
      setText(submitBtn, t('auth.register.submitting'));

      activeController?.abort();
      const ac = new AbortController();
      activeController = ac;

      try {
        const data = await postJSON('/api/auth/register', check.values, { signal: ac.signal });
        if (!mounted) return;
        passInput.value = '';
        confirmInput.value = '';
        resetVisibility();
        auth?.onRegisterSuccess?.(data?.user ?? { username: check.values.username });
      } catch (err) {
        if (err.name === 'AbortError' || !mounted) return;
        const mapped = mapRegisterApiError(err);
        const msg = t(mapped.key);
        if (mapped.field) setFieldError(el, mapped.field, msg);
        setSummaryBanner(el, {
          title: t('auth.err.summaryTitle'),
          message: msg,
        });
        if (mapped.field) form.elements[mapped.field]?.focus();
      } finally {
        if (activeController === ac) activeController = null;
        if (mounted) {
          passInput.value = '';
          confirmInput.value = '';
          resetVisibility();
          syncPasswordRules();
          submitting = false;
          submitBtn.disabled = false;
          setText(submitBtn, t('auth.register.submit'));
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
