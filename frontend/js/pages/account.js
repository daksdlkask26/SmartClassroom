// Tài khoản & phiên (DK-14 / MB-14, ID 8): xem phiên hiện tại, đổi mật khẩu và chọn giao diện Sáng/Tối.
// Khi AUTH_ENABLED=false: ẩn khối đổi mật khẩu và nút đăng xuất.
import { postJSON } from '../core/api.js';
import {
  AUTH_FIELD_ERROR_KEYS,
  evaluateChangePasswordRules,
  mapChangePasswordApiError,
  validateChangePasswordForm,
} from '../core/auth-rules.js';
import { onTick, serverNow } from '../core/clock.js';
import { formatWhen, NO_VALUE } from '../core/format.js';
import { onThemeChange, setThemePref, themePref, THEME_PREFS } from '../core/theme.js';
import {
  authField,
  authSummaryBanner,
  bindPasswordToggles,
  clearFieldErrors,
  setFieldError,
  setSummaryBanner,
} from '../components/auth-ui.js';
import { esc, icon, setText } from '../components/dom.js';
import { pageHead } from './_shared.js';

let offs = [];
let activeController = null;
let unmountCleanup = null;

const RULE_ITEMS = [
  ['length', 'auth.rules.length'],
  ['letterAndDigit', 'auth.rules.letterAndDigit'],
  ['notUsername', 'auth.rules.notUsername'],
  ['notCurrent', 'auth.rules.notCurrent'],
];

function roleLabel(session, t) {
  if (!session) return NO_VALUE;
  if (!session.authEnabled) return t('account.role.authOff');
  const role = session.user?.role;
  if (role === 'admin') return t('account.role.admin');
  if (role === 'user') return t('account.role.user');
  return NO_VALUE;
}

function expiresLabel(session, t) {
  if (!session?.authEnabled || !Number.isFinite(session.expiresAt)) return NO_VALUE;
  const when = formatWhen(session.expiresAt, serverNow());
  return when === NO_VALUE ? NO_VALUE : t('account.session.expiresAtValue', { when, tz: t('status.timezone') });
}

function sessionPanel(t) {
  return `
    <section class="ri-panel" aria-labelledby="acc-session-title">
      <div class="ri-panel__head">
        <h2 class="ri-panel__title" id="acc-session-title">${esc(t('account.session.title'))}</h2>
      </div>
      <dl class="ri-dtable ri-account-meta">
        <div class="ri-dtable__row">
          <dt class="ri-dtable__label">${esc(t('account.session.username'))}</dt>
          <dd class="ri-dtable__value">
            <span class="ri-dtable__main">${icon('user')}<span data-user>${NO_VALUE}</span></span>
          </dd>
        </div>
        <div class="ri-dtable__row">
          <dt class="ri-dtable__label">${esc(t('account.session.role'))}</dt>
          <dd class="ri-dtable__value">
            <span class="ri-dtable__main" data-role>${NO_VALUE}</span>
          </dd>
        </div>
        <div class="ri-dtable__row">
          <dt class="ri-dtable__label">${esc(t('account.session.expiresAt'))}</dt>
          <dd class="ri-dtable__value">
            <span class="ri-dtable__main" data-expires>${NO_VALUE}</span>
          </dd>
        </div>
      </dl>
      <p class="ri-account__note" data-note hidden>${esc(t('account.authOff'))}</p>
      <div class="ri-account-actions" data-logout-wrap hidden>
        <button class="ri-btn" type="button" data-logout>
          ${icon('log-out')}
          <span data-logout-label>${esc(t('account.session.logout'))}</span>
        </button>
      </div>
    </section>`;
}

function passwordRulesBox(t) {
  const rows = RULE_ITEMS.map(([key, labelKey]) => `
    <li class="ri-pw-rules__item" data-rule="${key}" data-met="false">
      <span class="ri-pw-rules__icon" data-rule-icon>${icon('x', 'ri-icon--sm')}</span>
      <span class="ri-pw-rules__text" data-rule-text>${esc(t('auth.rules.unmet'))} · ${esc(t(labelKey))}</span>
    </li>`).join('');
  return `
    <section class="ri-pw-rules" aria-labelledby="acc-pw-rules-title">
      <h3 class="ri-pw-rules__title" id="acc-pw-rules-title">${esc(t('auth.rules.title'))}</h3>
      <ul class="ri-pw-rules__list">${rows}</ul>
    </section>`;
}

function passwordPanel(t) {
  return `
    <section class="ri-panel" aria-labelledby="acc-pw-title" data-pw-panel hidden>
      <div class="ri-panel__head">
        <h2 class="ri-panel__title" id="acc-pw-title">${esc(t('account.password.title'))}</h2>
      </div>
      <div class="ri-account-pw__wrap">
        <div class="ri-banner ri-auth__notice" role="status" data-pw-success hidden>
          ${icon('check')}
          <div class="ri-banner__body">
            <p class="ri-auth__notice-title">${esc(t('account.password.successTitle'))}</p>
            <p class="ri-auth__notice-msg">${esc(t('account.password.successBody'))}</p>
          </div>
        </div>

        ${authSummaryBanner(t)}

        <form class="ri-auth__form" data-pw-form novalidate>
          ${authField({
            id: 'acc-pw-current',
            name: 'currentPassword',
            label: t('account.password.current'),
            type: 'password',
            autocomplete: 'current-password',
            passwordToggle: true,
            t,
          })}
          ${authField({
            id: 'acc-pw-new',
            name: 'newPassword',
            label: t('account.password.next'),
            type: 'password',
            autocomplete: 'new-password',
            passwordToggle: true,
            t,
          })}
          ${passwordRulesBox(t)}
          ${authField({
            id: 'acc-pw-confirm',
            name: 'confirmPassword',
            label: t('account.password.confirm'),
            type: 'password',
            autocomplete: 'new-password',
            passwordToggle: true,
            t,
          })}
          <p class="ri-account__note ri-account-pw__note">${esc(t('account.password.otherDevicesNote'))}</p>
          <button class="ri-btn ri-btn--primary ri-account-pw__submit" type="submit" data-pw-submit>
            ${esc(t('account.password.submit'))}
          </button>
        </form>
      </div>
    </section>`;
}

function themePanel(t) {
  const opt = (p) => `
    <label class="ri-themeopt">
      <input class="ri-themeopt__input" type="radio" name="theme" value="${p}">
      <span class="ri-themeopt__sample ri-themeopt__sample--${p}" aria-hidden="true">
        <span class="ri-themeopt__half--${p}"><i></i></span>
      </span>
      <span class="ri-themeopt__text">
        <span class="ri-themeopt__name">${esc(t(`account.theme.${p}`))}</span>
        <span class="ri-themeopt__hint">${esc(t(`account.theme.${p}Hint`))}</span>
      </span>
      ${icon('check', 'ri-themeopt__check')}
    </label>`;
  return `
    <section class="ri-panel" aria-labelledby="theme-title">
      <div class="ri-panel__head"><h2 class="ri-panel__title" id="theme-title">${esc(t('account.theme.title'))}</h2></div>
      <fieldset class="ri-themeopts">
        <legend class="ri-sr-only">${esc(t('account.theme.legend'))}</legend>
        ${THEME_PREFS.map(opt).join('')}
      </fieldset>
      <p class="ri-account__note"><span data-theme-now></span> · ${esc(t('account.theme.note'))}</p>
    </section>`;
}

export default {
  mount(el, { t, store, auth }) {
    el.innerHTML = pageHead({ title: t('page.account.title'), subtitle: t('page.account.subtitle') }) + `
      <div class="ri-stack">
        ${sessionPanel(t)}
        ${passwordPanel(t)}
        ${themePanel(t)}
      </div>`;

    const userEl = el.querySelector('[data-user]');
    const roleEl = el.querySelector('[data-role]');
    const expiresEl = el.querySelector('[data-expires]');
    const noteEl = el.querySelector('[data-note]');
    const logoutWrap = el.querySelector('[data-logout-wrap]');
    const logoutBtn = el.querySelector('[data-logout]');
    const logoutLabel = el.querySelector('[data-logout-label]');

    const pwPanel = el.querySelector('[data-pw-panel]');
    const pwSuccess = el.querySelector('[data-pw-success]');
    const pwForm = el.querySelector('[data-pw-form]');
    const curInput = pwForm.elements.currentPassword;
    const nextInput = pwForm.elements.newPassword;
    const confirmInput = pwForm.elements.confirmPassword;
    const submitBtn = el.querySelector('[data-pw-submit]');
    const resetVisibility = bindPasswordToggles(pwPanel, t);

    let mounted = true;
    let submitting = false;
    let loggingOut = false;

    const currentUsername = () => store.get().session?.user?.username ?? '';

    function syncPasswordRules() {
      const rules = evaluateChangePasswordRules(nextInput.value, currentUsername(), curInput.value);
      for (const [key, labelKey] of RULE_ITEMS) {
        const li = pwPanel.querySelector(`[data-rule="${key}"]`);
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

    function clearInputs() {
      curInput.value = '';
      nextInput.value = '';
      confirmInput.value = '';
      resetVisibility();
      syncPasswordRules();
    }

    function renderSession(session) {
      const hasAuthSession = Boolean(session?.authEnabled && session?.user);
      setText(userEl, session?.user?.username ?? NO_VALUE);
      setText(roleEl, roleLabel(session, t));
      setText(expiresEl, expiresLabel(session, t));
      noteEl.hidden = !session || session.authEnabled;
      logoutWrap.hidden = !hasAuthSession;
      pwPanel.hidden = !hasAuthSession;
      syncPasswordRules();
    }

    offs.push(store.subscribe((s) => s.session, renderSession));
    offs.push(onTick(() => {
      const session = store.get().session;
      if (session?.authEnabled && Number.isFinite(session.expiresAt)) {
        setText(expiresEl, expiresLabel(session, t));
      }
    }));

    logoutBtn.addEventListener('click', async () => {
      if (loggingOut) return;
      loggingOut = true;
      logoutBtn.disabled = true;
      setText(logoutLabel, t('account.session.loggingOut'));
      try {
        await auth?.onLogout?.();
      } finally {
        loggingOut = false;
        if (mounted) {
          logoutBtn.disabled = false;
          setText(logoutLabel, t('account.session.logout'));
        }
      }
    });

    const onEdit = (field, updateRules) => () => {
      pwSuccess.hidden = true;
      setFieldError(pwPanel, field, '');
      setSummaryBanner(pwPanel);
      if (updateRules) syncPasswordRules();
    };
    curInput.addEventListener('input', onEdit('currentPassword', true));
    nextInput.addEventListener('input', onEdit('newPassword', true));
    confirmInput.addEventListener('input', onEdit('confirmPassword', false));
    syncPasswordRules();

    pwForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (submitting) return;

      pwSuccess.hidden = true;
      clearFieldErrors(pwPanel);
      setSummaryBanner(pwPanel);

      const check = validateChangePasswordForm({
        username: currentUsername(),
        currentPassword: curInput.value,
        newPassword: nextInput.value,
        confirmPassword: confirmInput.value,
      });

      if (!check.ok) {
        for (const [field, code] of Object.entries(check.errors)) {
          setFieldError(pwPanel, field, t(AUTH_FIELD_ERROR_KEYS[code]));
        }
        setSummaryBanner(pwPanel, {
          title: t('auth.err.summaryTitle'),
          message: t('auth.err.summaryForm'),
        });
        const firstBad = Object.keys(check.errors)[0];
        pwForm.elements[firstBad]?.focus();
        return;
      }

      submitting = true;
      submitBtn.disabled = true;
      setText(submitBtn, t('account.password.submitting'));

      activeController?.abort();
      const ac = new AbortController();
      activeController = ac;

      try {
        await postJSON('/api/auth/password', check.values, { signal: ac.signal });
        if (!mounted) return;
        pwSuccess.hidden = false;
      } catch (err) {
        if (err.name === 'AbortError' || !mounted) return;
        const mapped = mapChangePasswordApiError(err);
        if (mapped.sessionExpired) {
          auth?.onUnauthorized?.();
          return;
        }
        const msg = t(mapped.key);
        if (mapped.field) setFieldError(pwPanel, mapped.field, msg);
        setSummaryBanner(pwPanel, {
          title: t('auth.err.summaryTitle'),
          message: msg,
        });
        if (mapped.field) pwForm.elements[mapped.field]?.focus();
      } finally {
        if (activeController === ac) activeController = null;
        if (mounted) {
          clearInputs();
          submitting = false;
          submitBtn.disabled = false;
          setText(submitBtn, t('account.password.submit'));
        }
      }
    });

    const nowEl = el.querySelector('[data-theme-now]');
    const sync = (pref) => {
      for (const input of el.querySelectorAll('input[name="theme"]')) input.checked = input.value === pref;
      const theme = t(`account.theme.${pref === 'lid' ? 'lid' : 'body'}`);
      setText(nowEl, t('account.theme.now', { theme }));
    };
    el.querySelector('.ri-themeopts').addEventListener('change', (e) => {
      if (e.target.name === 'theme') setThemePref(e.target.value);
    });
    sync(themePref());
    offs.push(onThemeChange(sync));

    unmountCleanup = () => {
      mounted = false;
      activeController?.abort();
      activeController = null;
    };
  },

  unmount() {
    unmountCleanup?.();
    unmountCleanup = null;
    for (const off of offs) off?.();
    offs = [];
  },
};
