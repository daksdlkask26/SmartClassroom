// Khu "Người nhận cảnh báo" trên trang /telegram: quản trị viên duyệt / từ chối yêu cầu, tạm dừng, xoá người nhận.
// Dữ liệu lấy từ /api/telegram/* (core/telegram-admin.js); backend quyết định ai được gọi (mặc định: chỉ từ chính máy chủ).
//
// Trạng thái cả khu: loading · ready · locked (không có quyền) · error (không tải được) · off (bot chưa bật).
// Danh sách tự làm mới mỗi 5 giây khi tab đang mở; đếm ngược của yêu cầu chạy theo giờ máy chủ (core/clock.js).
// Mọi tên / username / ghi chú đến từ người dùng Telegram: luôn qua esc() trước khi đưa vào HTML.
import { serverNow, onTick } from '../core/clock.js';
import { formatDayMonth, formatWhen } from '../core/format.js';
import {
  approve, CHAT_ID, countdown, displayName, failureKind, loadList, lookup, pause, readToken, reject, remainingRatio, remove,
  resume, saveToken,
} from '../core/telegram-admin.js';
import { telegramLimits } from '../core/bot-preview.js';
import { cells, esc, icon } from './dom.js';
import { showToast } from './toast.js';

const POLL_MS = 5000;
const FAILURES_BEFORE_ERROR = 3;

/**
 * @param {HTMLElement} root   phần tử <section> của panel
 * @param {{ store: object, t: Function }} deps
 * @returns {{ destroy(): void, refresh(): Promise<void> }}
 */
export function createTelegramAdmin(root, { store, t }) {
  const S = {
    phase: 'loading', // loading | ready | locked | error | off
    list: { pending: [], subscribers: [], limits: null },
    idValue: '', labelValue: '', tokenValue: '',
    preview: null,   // chat ID đang xem thẻ xác nhận
    error: null,     // 'format' | 'none' | 'dup' | 'cap' | … (lỗi hiện dưới ô nhập)
    confirm: null,   // chat ID đang hỏi xác nhận xoá
    busy: false,
    focus: null,     // 'id' | 'label' | 'token'
    token: readToken(),
    tokenRejected: false,
    failures: 0,
  };
  let destroyed = false;
  let known = null; // tập chat ID đang chờ ở lần tải trước (để báo yêu cầu mới)
  let pollTimer = null;
  let inflight = null;

  const limits = () => S.list.limits ?? telegramLimits(store.get().config);
  const now = () => serverNow();
  const nameOf = (p) => displayName(p, t('tgadm.noName'));
  const pad2 = (n) => String(n).padStart(2, '0');
  const leftText = (c) => t(c.soon ? 'tgadm.leftSoon' : 'tgadm.left', { m: c.m, s: pad2(c.s) });
  const pendingOf = (id) => S.list.pending.find((p) => p.chatId === id);
  const subOf = (id) => S.list.subscribers.find((x) => x.chatId === id);

  // ---------- Dựng giao diện ----------
  const head = (meta) => `<div class="ri-panel__head"><h2 class="ri-panel__title" id="tg-manage">${esc(t('tgadm.title'))}</h2><span class="ri-panel__meta">${esc(meta)}</span></div>`;

  function errMessage(kind) {
    return t(`tgadm.err.${['format', 'none', 'dup', 'cap', 'tooMany', 'network'].includes(kind) ? kind : 'other'}`, {
      min: limits().pendingMin, max: limits().subscribersMax, code: '',
    });
  }

  function formSection(off) {
    const e = S.error;
    const p = S.preview ? pendingOf(S.preview) : null;
    const dis = off || S.busy ? ' disabled' : '';
    return `<section class="ri-tgadm__sec" aria-labelledby="tgadm-add">
      <div class="ri-tgadm__head"><h3 class="ri-label" id="tgadm-add">${esc(t('tgadm.add.title'))}</h3><span class="ri-meta">${esc(t('tgadm.add.meta', { min: limits().pendingMin }))}</span></div>
      <p class="ri-tgadm__hint">${esc(t('tgadm.add.hint'))}</p>
      <form data-form novalidate>
        <label class="ri-label ri-tgadm__lab" for="tgadm-id">${esc(t('tgadm.id.label'))}</label>
        <div class="ri-tgadm__row">
          <div class="ri-field${e ? ' ri-field--error' : ''}">
            <input id="tgadm-id" name="id" inputmode="numeric" autocomplete="off" spellcheck="false" maxlength="20" placeholder="${esc(t('tgadm.id.placeholder'))}"${e ? ' aria-invalid="true" aria-describedby="tgadm-err"' : ''}${dis}>
            ${e ? icon('triangle-alert', 'ri-field__icon') : ''}
          </div>
          <button class="ri-btn ri-btn--primary" type="submit"${dis}>${esc(t('tgadm.check'))}</button>
        </div>
        ${e ? `<p class="ri-field__msg" id="tgadm-err" role="alert">${icon('triangle-alert')}<span>${esc(errMessage(e))}</span></p>` : ''}
      </form>
      ${p ? card(p) : ''}
    </section>`;
  }

  function card(p) {
    return `<div class="ri-tgadm__card" role="group" aria-labelledby="tgadm-card-h">
      <h4 class="ri-label" id="tgadm-card-h">${esc(t('tgadm.card.title'))}</h4>
      <dl class="ri-tgadm__kv">
        <dt class="ri-tgadm__k">${esc(t('tgadm.k.id'))}</dt><dd class="ri-tgadm__v ri-tgadm__id">${esc(p.chatId)}</dd>
        <dt class="ri-tgadm__k">${esc(t('tgadm.k.name'))}</dt><dd class="ri-tgadm__v">${esc(p.name || '—')}</dd>
        <dt class="ri-tgadm__k">${esc(t('tgadm.k.user'))}</dt><dd class="ri-tgadm__v">${p.username ? `@${esc(p.username)}` : '—'}</dd>
        <dt class="ri-tgadm__k">${esc(t('tgadm.k.req'))}</dt><dd class="ri-tgadm__v">${esc(t('tgadm.card.req', { time: formatWhen(p.requestedAt, new Date(now())) }))} · <span data-exp="${esc(p.chatId)}"></span></dd>
      </dl>
      <div><label class="ri-label ri-tgadm__lab" for="tgadm-label">${esc(t('tgadm.label.label'))}</label>
        <div class="ri-field"><input id="tgadm-label" maxlength="60" autocomplete="off" placeholder="${esc(t('tgadm.label.placeholder'))}"${S.busy ? ' disabled' : ''}></div></div>
      <p class="ri-tgadm__note">${esc(t('tgadm.card.note'))}</p>
      <div class="ri-tgadm__actions">
        <button class="ri-btn ri-btn--primary" type="button" data-act="approve"${S.busy ? ' disabled' : ''}>${icon('check', 'ri-icon--sm')}${esc(t('tgadm.approve'))}</button>
        <button class="ri-btn" type="button" data-act="reject" data-id="${esc(p.chatId)}"${S.busy ? ' disabled' : ''}>${esc(t('tgadm.reject'))}</button>
        <button class="ri-link" type="button" data-act="cancel">${esc(t('tgadm.cancel'))}</button>
      </div>
    </div>`;
  }

  function pendingSection(off) {
    const items = S.list.pending;
    const full = items.length >= limits().pendingMax;
    const dis = off || S.busy ? ' disabled' : '';
    const body = !items.length
      ? `<p class="ri-tgadm__empty">${esc(t('tgadm.wait.empty'))}</p>`
      : `<ul class="ri-tgadm__list ri-tgadm__scroll" tabindex="0" aria-label="${esc(t('tgadm.wait.aria'))}">${items.map((p) => {
        return `<li class="ri-tgadm__item">
          <div class="ri-tgadm__who"><p class="ri-tgadm__name">${esc(nameOf(p))}</p>
            <p class="ri-tgadm__sub"><span class="ri-tgadm__mono">${esc(p.chatId)}</span>${p.username ? ` · @${esc(p.username)}` : ''}</p></div>
          <div class="ri-tgadm__ops">
            <button class="ri-btn ri-btn--sm" type="button" data-act="pick" data-id="${esc(p.chatId)}" aria-label="${esc(t('tgadm.pickAria', { name: nameOf(p) }))}"${dis}>${esc(t('tgadm.pick'))}</button>
            <button class="ri-btn ri-btn--sm" type="button" data-act="reject" data-id="${esc(p.chatId)}" aria-label="${esc(t('tgadm.rejectAria', { name: nameOf(p) }))}"${dis}>${esc(t('tgadm.reject'))}</button>
          </div>
          <div class="ri-tgadm__time"><span class="ri-tgadm__timetext">${icon('clock', 'ri-icon--sm')}<span data-exp="${esc(p.chatId)}"></span></span>
            <span class="ri-tgadm__bar" aria-hidden="true"><i data-expbar="${esc(p.chatId)}"></i></span></div>
        </li>`;
      }).join('')}</ul>`;
    return `<section class="ri-tgadm__sec ri-tgadm__sec--fill" aria-labelledby="tgadm-wait">
      <div class="ri-tgadm__head"><h3 class="ri-label" id="tgadm-wait">${esc(t('tgadm.wait.title'))}</h3><span class="ri-meta">${esc(t('tgadm.wait.meta', { n: items.length, max: limits().pendingMax }))}</span></div>
      ${full ? `<div class="ri-banner ri-banner--warning" role="status" style="margin-bottom:var(--space-3)">${icon('triangle-alert')}<p>${esc(t('tgadm.wait.full'))}</p></div>` : ''}
      ${body}</section>`;
  }

  function subsSection(off) {
    const subs = S.list.subscribers;
    const dis = off || S.busy ? ' disabled' : '';
    const nowDate = new Date(now());
    const body = !subs.length
      ? `<p class="ri-tgadm__empty">${esc(t('tgadm.subs.empty'))}</p>`
      : `<ul class="ri-tgadm__list ri-tgadm__scroll" tabindex="0" aria-label="${esc(t('tgadm.subs.aria'))}">${subs.map((s) => {
        const active = s.status === 'active';
        const title = nameOf(s);
        const line = `${s.label ? `${esc(s.name || '')}${s.name ? ' · ' : ''}` : ''}${s.username ? `@${esc(s.username)} · ` : ''}<span class="ri-tgadm__mono">${esc(s.chatId)}</span>`;
        const meta = `${t('tgadm.subs.since', { date: formatDayMonth(s.subscribedAt) })} · ${s.lastAlertAt ? t('tgadm.subs.lastAlert', { when: formatWhen(s.lastAlertAt, nowDate) }) : t('tgadm.subs.noAlert')}`;
        return `<li class="ri-tgadm__item">
          <div class="ri-tgadm__who"><p class="ri-tgadm__name">${esc(title)}</p><p class="ri-tgadm__sub">${line}</p><p class="ri-meta">${esc(meta)}</p></div>
          <div class="ri-tgadm__side">
            <span class="ri-level ${active ? 'ri-level--normal' : 'ri-level--watch'}">${esc(t(active ? 'tgadm.status.active' : 'tgadm.status.paused'))}</span>
            <div class="ri-tgadm__btns">
              <button class="ri-btn ri-btn--sm" type="button" data-act="${active ? 'pause' : 'resume'}" data-id="${esc(s.chatId)}" aria-label="${esc(t(active ? 'tgadm.pauseAria' : 'tgadm.resumeAria', { name: title }))}"${dis}>${esc(t(active ? 'tgadm.pause' : 'tgadm.resume'))}</button>
              <button class="ri-btn ri-btn--sm" type="button" data-act="ask-remove" data-id="${esc(s.chatId)}" aria-label="${esc(t('tgadm.removeAria', { name: title }))}"${dis}>${esc(t('tgadm.remove'))}</button>
            </div>
          </div>
          ${S.confirm === s.chatId ? `<div class="ri-tgadm__confirm ri-banner ri-banner--error" role="alertdialog" aria-label="${esc(t('tgadm.confirm.aria'))}">${icon('triangle-alert')}
            <div class="ri-banner__body"><p>${esc(t('tgadm.confirm.text', { name: title }))}</p>
            <div class="ri-tgadm__actions"><button class="ri-btn ri-btn--primary ri-btn--sm" type="button" data-act="do-remove" data-id="${esc(s.chatId)}"${S.busy ? ' disabled' : ''}>${esc(t('tgadm.confirm.yes'))}</button>
            <button class="ri-link" type="button" data-act="cancel-remove">${esc(t('tgadm.confirm.no'))}</button></div></div></div>` : ''}
        </li>`;
      }).join('')}</ul>`;
    return `<section class="ri-tgadm__sec ri-tgadm__sec--fill" aria-labelledby="tgadm-subs">
      <div class="ri-tgadm__head"><h3 class="ri-label" id="tgadm-subs">${esc(t('tgadm.subs.title'))}</h3><span class="ri-meta">${esc(t('tgadm.subs.meta', { n: subs.length, max: limits().subscribersMax }))}</span></div>
      ${body}</section>`;
  }

  function tokenForm() {
    return `<form class="ri-tgadm__tokenform" data-token-form novalidate>
      <label class="ri-label" for="tgadm-token">${esc(t('tgadm.token.label'))}</label>
      <div class="ri-tgadm__row">
        <div class="ri-field${S.tokenRejected ? ' ri-field--error' : ''}"><input id="tgadm-token" type="password" autocomplete="off" spellcheck="false" placeholder="${esc(t('tgadm.token.placeholder'))}"${S.tokenRejected ? ' aria-invalid="true" aria-describedby="tgadm-token-err"' : ''}></div>
        <button class="ri-btn ri-btn--sm" type="submit">${esc(t('tgadm.token.submit'))}</button>
      </div>
      ${S.tokenRejected ? `<p class="ri-field__msg" id="tgadm-token-err" role="alert">${icon('triangle-alert')}<span>${esc(t('tgadm.token.bad'))}</span></p>` : ''}
    </form>`;
  }

  function view() {
    switch (S.phase) {
      case 'locked':
        return head(t('tgadm.meta.locked')) + `<div class="ri-tgadm__state">${icon('user')}<p><strong>${esc(t('tgadm.locked.title'))}</strong></p><p>${esc(t('tgadm.locked.text'))}</p>${tokenForm()}</div>`;
      case 'loading':
        return head(t('tgadm.meta.loading')) + `<div class="ri-tgadm__state" role="status">${cells(0, 'ri-cells--sweep')}<p>${esc(t('tgadm.loading'))}</p></div>`;
      case 'error':
        return head(t('tgadm.meta.error')) + `<div class="ri-banner ri-banner--error" role="alert">${icon('triangle-alert')}<div class="ri-banner__body"><p>${esc(t('tgadm.error'))}</p>
          <div class="ri-tgadm__actions"><button class="ri-btn ri-btn--sm" type="button" data-act="retry">${icon('refresh-cw', 'ri-icon--sm')}${esc(t('tgadm.retry'))}</button></div></div></div>`;
      default: {
        const off = S.phase === 'off';
        const previewing = S.preview && pendingOf(S.preview);
        return head(off ? t('tgadm.meta.off') : t('tgadm.meta', { p: S.list.pending.length, s: S.list.subscribers.length }))
          + (off ? `<div class="ri-banner ri-banner--warning" role="status" style="margin-bottom:var(--space-5)">${icon('triangle-alert')}<p>${esc(t('tgadm.off'))}</p></div>` : '')
          + `<div class="ri-tgadm"><div class="ri-tgadm__col">${formSection(off)}${previewing ? '' : pendingSection(off)}</div>${subsSection(off)}</div>`;
      }
    }
  }

  let lastHtml = '';
  function render() {
    if (destroyed) return;
    const html = view();
    root.classList.toggle('ri-dashed', S.phase === 'locked');
    // Chữ đang gõ KHÔNG nằm trong HTML (chỉ gán vào ô nhập sau khi dựng): nhờ vậy mỗi lần tự làm mới mà dữ liệu
    // không đổi thì HTML giống hệt và KHÔNG dựng lại, ô đang gõ giữ nguyên chữ, con trỏ và focus.
    if (html !== lastHtml) {
      lastHtml = html;
      root.innerHTML = html;
      const fill = (sel, v) => { const el = root.querySelector(sel); if (el) el.value = v; };
      fill('#tgadm-id', S.idValue);
      fill('#tgadm-label', S.labelValue);
      fill('#tgadm-token', S.tokenValue);
    }
    updateTimers();
    if (S.focus) {
      const target = { id: '#tgadm-id', label: '#tgadm-label', token: '#tgadm-token' }[S.focus];
      const el = target && root.querySelector(target);
      if (el) { el.focus(); if (S.focus === 'id') el.select?.(); }
      S.focus = null;
    }
  }

  // ---------- Đếm ngược (chỉ sửa chữ, không dựng lại) ----------
  function updateTimers() {
    const at = now();
    for (const el of root.querySelectorAll('[data-exp]')) {
      const p = pendingOf(el.getAttribute('data-exp'));
      if (p) el.textContent = leftText(countdown(p.expiresAt, at));
    }
    for (const el of root.querySelectorAll('[data-expbar]')) {
      const p = pendingOf(el.getAttribute('data-expbar'));
      if (!p) continue;
      const c = countdown(p.expiresAt, at);
      el.style.width = `${Math.round(remainingRatio(c.ms, limits().pendingMin) * 100)}%`;
      el.closest('.ri-tgadm__item')?.classList.toggle('is-soon', c.soon);
    }
  }

  function expireLocally() {
    const at = now();
    const gone = S.list.pending.filter((p) => countdown(p.expiresAt, at).expired);
    if (!gone.length) return;
    S.list = { ...S.list, pending: S.list.pending.filter((p) => !gone.includes(p)) };
    for (const p of gone) {
      showToast({ kind: 'info', title: t('tgadm.toast.expired', { name: nameOf(p) }), body: t('tgadm.toast.expired.body') });
      if (S.preview === p.chatId) { S.preview = null; S.error = 'none'; }
    }
    render();
    refresh();
  }

  // ---------- Tải dữ liệu ----------
  function setPhase(phase) {
    if (S.phase !== phase) { S.phase = phase; render(); }
  }

  function refresh() {
    if (destroyed) return Promise.resolve();
    const tg = store.get().telegram;
    if (tg == null) return Promise.resolve(); // chưa nhận tin hello: chờ
    if (!tg.username) { setPhase('off'); return Promise.resolve(); }
    const run = async () => {
      if (destroyed) return;
      try {
        const data = await loadList(S.token);
        if (destroyed) return;
        S.failures = 0;
        S.tokenRejected = false;
        announceNew(data);
        S.list = data;
        if (S.phase !== 'ready') S.phase = 'ready';
        render();
      } catch (err) {
        if (destroyed) return;
        const kind = failureKind(err, { listing: true });
        if (kind === 'locked' || kind === 'tooMany') {
          S.tokenRejected = Boolean(S.token); // đã gửi mã mà vẫn bị từ chối
          setPhase('locked');
          render();
        } else if (kind === 'off') {
          setPhase('off');
        } else if (S.phase !== 'ready' || ++S.failures >= FAILURES_BEFORE_ERROR) {
          setPhase('error');
        }
      }
    };
    // nối đuôi các lần tải: lần gọi sau luôn chạy SAU lần trước (không trả dữ liệu cũ sau khi vừa duyệt / xoá)
    const p = (inflight ?? Promise.resolve()).then(run);
    inflight = p;
    p.finally(() => { if (inflight === p) inflight = null; });
    return p;
  }

  function announceNew(data) {
    const ids = new Set(data.pending.map((p) => p.chatId));
    if (known) {
      for (const p of data.pending) {
        if (!known.has(p.chatId)) showToast({ kind: 'info', title: t('tgadm.toast.new', { name: nameOf(p) }), body: t('tgadm.toast.new.body', { id: p.chatId }) });
      }
    }
    known = ids;
  }

  // ---------- Thao tác ----------
  async function act(fn, { onOk, onFail }) {
    S.busy = true;
    render();
    try {
      const res = await fn();
      await onOk(res);
    } catch (err) {
      onFail(failureKind(err), err);
    } finally {
      S.busy = false;
      await refresh();
      render();
    }
  }

  function failToast(kind, err) {
    showToast({
      kind: 'failed', title: t('tgadm.toast.failed'),
      body: kind === 'other' ? t('tgadm.err.other', { code: err?.status ?? '' }) : errMessage(kind), timeoutMs: 8000,
    });
  }

  async function onSubmit(e) {
    const form = e.target.closest('[data-form]');
    const tokenForm = e.target.closest('[data-token-form]');
    if (tokenForm) {
      e.preventDefault();
      S.token = S.tokenValue.trim() || null;
      saveToken(S.token);
      S.tokenRejected = false;
      S.phase = 'loading';
      render();
      await refresh();
      return;
    }
    if (!form) return;
    e.preventDefault();
    const id = S.idValue.trim();
    S.preview = null; S.labelValue = ''; S.error = null;
    if (!CHAT_ID.test(id)) {
      S.error = 'format'; S.focus = 'id'; render(); return;
    }
    if (subOf(id)) { S.error = 'dup'; S.focus = 'id'; render(); return; }
    S.busy = true; render();
    try {
      const found = await lookup(id, S.token);
      if (!pendingOf(id)) S.list = { ...S.list, pending: [...S.list.pending, found.pending] };
      S.preview = id; S.focus = 'label';
    } catch (err) {
      const kind = failureKind(err);
      S.error = ['none', 'dup', 'format', 'tooMany', 'network'].includes(kind) ? kind : 'other'; S.focus = 'id';
      if (kind === 'locked') S.phase = 'locked';
    } finally {
      S.busy = false;
      render();
    }
  }

  function onClick(e) {
    const b = e.target.closest('[data-act]');
    if (!b || !root.contains(b)) return;
    const a = b.getAttribute('data-act');
    const id = b.getAttribute('data-id');
    if (a === 'retry') { S.phase = 'loading'; S.failures = 0; render(); refresh(); return; }
    if (a === 'pick') { S.idValue = id; S.preview = id; S.error = null; S.labelValue = ''; S.focus = 'label'; render(); return; }
    if (a === 'cancel') { S.preview = null; S.error = null; S.focus = 'id'; render(); return; }
    if (a === 'ask-remove') { S.confirm = id; render(); return; }
    if (a === 'cancel-remove') { S.confirm = null; render(); return; }

    if (a === 'approve') {
      const p = pendingOf(S.preview);
      const label = S.labelValue.trim();
      if (!p) return;
      act(() => approve(p.chatId, label, S.token), {
        onOk(res) {
          S.preview = null; S.idValue = ''; S.labelValue = ''; S.error = null;
          showToast(res.notified
            ? { kind: 'sent', title: t('tgadm.toast.approved', { name: nameOf(p) }), body: t('tgadm.toast.approved.body') }
            : { kind: 'failed', title: t('tgadm.toast.approvedQuiet', { name: nameOf(p) }), body: t('tgadm.toast.approvedQuiet.body'), timeoutMs: 9000 });
        },
        onFail(kind, err) {
          if (kind === 'cap' || kind === 'none' || kind === 'dup') { S.error = kind; S.preview = null; S.focus = 'id'; } else failToast(kind, err);
        },
      });
    } else if (a === 'reject') {
      const p = pendingOf(id);
      act(() => reject(id, S.token), {
        onOk() {
          if (S.preview === id) { S.preview = null; S.idValue = ''; S.labelValue = ''; }
          showToast({ kind: 'info', title: t('tgadm.toast.rejected', { name: nameOf(p ?? { chatId: id }) }), body: t('tgadm.toast.rejected.body') });
        },
        onFail: failToast,
      });
    } else if (a === 'pause' || a === 'resume') {
      const s = subOf(id);
      act(() => (a === 'pause' ? pause(id, S.token) : resume(id, S.token)), {
        onOk() {
          showToast({ kind: 'info', title: t(a === 'pause' ? 'tgadm.toast.paused' : 'tgadm.toast.resumed', { name: nameOf(s ?? { chatId: id }) }), body: t(a === 'pause' ? 'tgadm.toast.paused.body' : 'tgadm.toast.resumed.body') });
        },
        onFail: failToast,
      });
    } else if (a === 'do-remove') {
      const s = subOf(id);
      act(() => remove(id, S.token), {
        onOk() {
          S.confirm = null;
          showToast({ kind: 'info', title: t('tgadm.toast.removed', { name: nameOf(s ?? { chatId: id }) }), body: t('tgadm.toast.removed.body') });
        },
        onFail(kind, err) { S.confirm = null; failToast(kind, err); },
      });
    }
  }

  function onInput(e) {
    if (e.target.id === 'tgadm-id') S.idValue = e.target.value;
    else if (e.target.id === 'tgadm-label') S.labelValue = e.target.value;
    else if (e.target.id === 'tgadm-token') S.tokenValue = e.target.value;
  }

  root.addEventListener('click', onClick);
  root.addEventListener('submit', onSubmit);
  root.addEventListener('input', onInput);

  const offTelegram = store.subscribe((s) => s.telegram, () => { refresh(); }, { immediate: false });
  const offTick = onTick(() => { updateTimers(); expireLocally(); });
  pollTimer = setInterval(() => {
    if (typeof document !== 'undefined' && document.hidden) return;
    if (S.phase === 'ready' || S.phase === 'loading') refresh();
  }, POLL_MS);

  render();
  refresh();

  return {
    refresh,
    destroy() {
      destroyed = true;
      clearInterval(pollTimer);
      offTelegram();
      offTick();
      root.removeEventListener('click', onClick);
      root.removeEventListener('submit', onSubmit);
      root.removeEventListener('input', onInput);
    },
  };
}
