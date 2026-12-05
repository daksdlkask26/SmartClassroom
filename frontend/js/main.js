// Khởi động giao diện: chuỗi → store → đọc phiên (/api/session) → (nếu đã đăng nhập mới mở WS) → router.
// Khi AUTH_ENABLED=false: chạy y như cũ, không chặn truy cập.
import { loadStrings, t } from './core/i18n.js';
import { createStore, initialState } from './core/store.js';
import { deriveStatus, effectiveStaleAfterS, STATUS } from './core/connection.js';
import { onTick, serverNow, syncServerTime } from './core/clock.js';
import { connectWs, wsUrl } from './core/ws.js';
import { getJSON, postJSON, setUnauthorizedHandler } from './core/api.js';
import { createRouter } from './core/router.js';
import { routes, redirects, notFound, railRoutes, tabRoutes, moreRoutes } from './routes.js';
import { createRail } from './components/rail.js';
import { createTabbar } from './components/tabbar.js';
import { createStatusbar } from './components/statusbar.js';
import { initToasts, showToast } from './components/toast.js';
import { createSessionExpired } from './components/session-expired.js';
import { initTheme, setForceLight } from './core/theme.js';
import { saveToken } from './core/telegram-admin.js';
import { clearLedMemo } from './pages/led.js';

const $ = (id) => document.getElementById(id);
const AUTH_CHANNEL_NAME = 'sc-auth';
const MAX_TIMEOUT_MS = 2_147_483_647; // giới hạn 32-bit của setTimeout (~24,8 ngày)

/** Chỉ cho phép đường quay lại nội bộ hợp lệ (chặn URL ngoài và tránh lặp về /dang-nhap, /dang-ky). */
function safeReturnPath(raw) {
  if (typeof raw !== 'string') return '/giam-sat';
  if (!raw.startsWith('/') || raw.startsWith('//')) return '/giam-sat';
  if (/^\/(dang-nhap|dang-ky)(\/|\?|$)/.test(raw)) return '/giam-sat';
  return raw;
}

async function boot() {
  initTheme();
  try {
    await loadStrings();
  } catch (err) {
    $('page').innerHTML = '<p class="ri-page__subtitle">Không tải được giao diện. Hãy tải lại trang.</p>';
    throw err;
  }

  const store = createStore({ ...initialState, status: STATUS.CONNECTING });
  const appEl = document.querySelector('.ri-app');
  const chromeEls = [$('rail'), $('statusbar'), $('tabbar'), $('more')];
  const pageEl = $('page');

  let socket = null;
  let router = null;
  let current = null;
  let currentRoute = null;
  let token = 0;
  let sessionEpoch = 0; // tăng mỗi khi đăng xuất / hết phiên / đăng nhập mới để bỏ qua phản hồi đến muộn
  let expiryTimer = null;
  let sessionCheckCtrl = null;
  let returnPath = '/giam-sat';
  let loginNotice = null;
  let loggingOut = false;

  let authChannel = null;
  if (typeof BroadcastChannel === 'function') {
    try { authChannel = new BroadcastChannel(AUTH_CHANNEL_NAME); } catch { authChannel = null; }
  }

  const isAuthRequired = () => {
    const ss = store.get().session;
    return Boolean(ss?.authEnabled && !ss?.user);
  };

  function setChromeHidden(hidden) {
    appEl?.classList.toggle('ri-app--auth', hidden);
    for (const el of chromeEls) {
      if (!el) continue;
      if (el.id === 'more') {
        if (hidden) el.hidden = true;
      } else {
        el.hidden = hidden;
      }
    }
  }

  function syncThemeLock() {
    const forceLight = Boolean(currentRoute?.authShell) || sessionExpired.isOpen() || isAuthRequired();
    setForceLight(forceLight);
  }

  function clearSessionExpiryTimer() {
    clearTimeout(expiryTimer);
    expiryTimer = null;
  }

  function abortSessionCheck() {
    sessionCheckCtrl?.abort();
    sessionCheckCtrl = null;
  }

  function unmountDataPage() {
    token += 1; // hủy route.load() đang chờ (nếu có)
    if (current && !currentRoute?.authShell) {
      current.unmount?.();
      current = null;
      pageEl.replaceChildren();
    }
  }

  function scheduleSessionExpiry() {
    clearSessionExpiryTimer();
    const ss = store.get().session;
    if (!ss?.authEnabled || !ss?.user || !Number.isFinite(ss.expiresAt)) return;
    const remainMs = ss.expiresAt - serverNow();
    if (remainMs <= 0) {
      handleSessionExpired();
      return;
    }
    expiryTimer = setTimeout(() => {
      expiryTimer = null;
      const cur = store.get().session;
      if (!cur?.authEnabled || !cur?.user || !Number.isFinite(cur.expiresAt)) return;
      if (cur.expiresAt <= serverNow()) handleSessionExpired();
      else scheduleSessionExpiry();
    }, Math.min(remainMs, MAX_TIMEOUT_MS));
  }

  async function checkSessionAfterWsFailure(epoch) {
    if (epoch !== sessionEpoch || loggingOut || sessionCheckCtrl) return;
    const cur = store.get().session;
    if (!cur?.authEnabled || !cur?.user) return;
    const ctrl = new AbortController();
    sessionCheckCtrl = ctrl;
    try {
      const fresh = await getJSON('/api/session', { signal: ctrl.signal });
      if (epoch !== sessionEpoch || ctrl.signal.aborted) return;
      if (fresh?.authEnabled && !fresh?.user) {
        handleSessionExpired();
      }
    } catch {
      // Lỗi mạng / AbortError: giữ nguyên trạng thái mất kết nối / dữ liệu cũ, không coi là hết phiên.
    } finally {
      if (sessionCheckCtrl === ctrl) sessionCheckCtrl = null;
    }
  }

  function openDataStream() {
    if (socket) return;
    const epoch = sessionEpoch;
    socket = connectWs({
      url: wsUrl(),
      onConn(conn) {
        if (epoch !== sessionEpoch) return;
        store.set({ conn });
      },
      onAuthExpired() {
        if (epoch !== sessionEpoch) return;
        handleSessionExpired();
      },
      onReconnectFailed() {
        checkSessionAfterWsFailure(epoch);
      },
      onMessage(msg) {
        if (epoch !== sessionEpoch) return;
        if (msg.at) syncServerTime(msg.at);
        const d = msg.data;
        switch (msg.type) {
          case 'hello':
            syncServerTime(d.serverTime);
            scheduleSessionExpiry();
            if (epoch !== sessionEpoch) return;
            store.set({ config: d.config, mode: d.mode, latest: d.latest, device: d.device, led: d.led, telegram: d.telegram ?? null });
            break;
          case 'reading':
            store.set((s) => ({ latest: d, beat: s.beat + 1 }));
            break;
          case 'device':
            store.set({ device: d });
            break;
          case 'led':
            store.set({ led: d });
            break;
          default:
            break;
        }
      },
    });
  }

  function closeDataStream() {
    socket?.close();
    socket = null;
  }

  /** Xóa sạch dữ liệu nhạy cảm trên trình duyệt khi đăng xuất hoặc hết phiên. */
  function clearSensitiveState() {
    sessionEpoch += 1;
    clearSessionExpiryTimer();
    abortSessionCheck();
    closeDataStream();
    unmountDataPage();
    clearLedMemo();
    saveToken(null);
    const authEnabled = Boolean(store.get().session?.authEnabled);
    store.set({
      ...initialState,
      session: { authEnabled, user: null, expiresAt: null },
      status: STATUS.CONNECTING,
    });
  }

  function broadcastLogout() {
    try {
      authChannel?.postMessage({ type: 'logout' });
    } catch {
      // Bỏ qua nếu kênh đã đóng.
    }
  }

  function applyRemoteLogout() {
    const ss = store.get().session;
    if (!ss?.authEnabled) return;
    if (!ss.user && !sessionExpired.isOpen()) return;
    sessionExpired.close();
    clearSensitiveState();
    returnPath = '/giam-sat';
    syncThemeLock();
    router?.navigate('/dang-nhap', { replace: true });
  }

  function activateSession(data) {
    sessionEpoch += 1;
    store.set({
      session: { authEnabled: true, user: data?.user ?? null, expiresAt: data?.expiresAt ?? null },
    });
    syncThemeLock();
    scheduleSessionExpiry();
    if (!isAuthRequired()) openDataStream();
  }

  async function handleLogout() {
    if (loggingOut) return;
    const ss = store.get().session;
    if (!ss?.authEnabled) {
      router?.navigate('/dang-nhap');
      return;
    }
    loggingOut = true;
    const logoutReq = postJSON('/api/auth/logout', {}).catch(() => {});
    sessionExpired.close();
    clearSensitiveState();
    try {
      await logoutReq;
    } finally {
      loggingOut = false;
    }
    broadcastLogout();
    returnPath = '/giam-sat';
    syncThemeLock();
    router?.navigate('/dang-nhap', { replace: true });
  }

  // ---------- Khung ----------
  initToasts($('toasts'), { t });
  const rail = createRail($('rail'), { routes: railRoutes, t, onLogout: handleLogout });
  const tabbar = createTabbar($('tabbar'), $('more'), { tabRoutes, moreRoutes, t });
  const statusbar = createStatusbar($('statusbar'), { store, t, onRetry: () => socket?.reconnectNow() });
  $('rail').setAttribute('aria-label', t('app.nav'));
  $('tabbar').setAttribute('aria-label', t('app.nav'));
  document.querySelector('.ri-skip').textContent = t('app.skip');

  // ---------- Hộp thoại hết phiên (DK-03/MB-03) ----------
  const sessionExpired = createSessionExpired({
    t,
    appEl,
    navigate: (to, o) => router?.navigate(to, o),
    onClose: () => syncThemeLock(),
    onLoginSuccess(data) {
      activateSession(data);
      const target = safeReturnPath(window.location.pathname + window.location.search + window.location.hash);
      router?.navigate(target, { replace: true });
    },
  });

  function handleSessionExpired() {
    if (loggingOut) return;
    const ss = store.get().session;
    if (!ss?.authEnabled || !ss?.user || sessionExpired.isOpen()) return;
    const prevUser = ss.user.username ?? '';
    clearSensitiveState();
    setForceLight(true);
    sessionExpired.open({
      username: prevUser,
      onSwitchAccount() {
        returnPath = safeReturnPath(window.location.pathname + window.location.search + window.location.hash);
        router?.navigate('/dang-nhap', { replace: true });
      },
    });
  }

  // Đồng bộ đăng xuất từ tab khác qua BroadcastChannel('sc-auth') (không lưu token/mật khẩu).
  authChannel?.addEventListener('message', (ev) => {
    if (ev.data?.type === 'logout') applyRemoteLogout();
  });

  // Gặp 401 từ API dữ liệu (trừ /api/auth/*) → xóa số liệu và mở hộp thoại hết phiên.
  setUnauthorizedHandler(() => handleSessionExpired());

  // ---------- Trạng thái kết nối ----------
  function recompute() {
    const s = store.get();
    const ss = s.session;
    if (ss?.authEnabled && ss?.user && Number.isFinite(ss.expiresAt) && serverNow() >= ss.expiresAt) {
      handleSessionExpired();
      return;
    }
    const { status } = deriveStatus({
      ws: s.conn.ws,
      latest: s.latest,
      device: s.device,
      now: serverNow(),
      staleAfterS: effectiveStaleAfterS(s.device?.intervalS, s.config?.timing?.staleAfterS),
    });
    if (status !== s.status) store.set({ status });
  }
  store.subscribe((s) => s.conn, recompute, { immediate: false });
  store.subscribe((s) => s.latest, recompute, { immediate: false });
  store.subscribe((s) => s.device, recompute, { immediate: false });
  store.subscribe((s) => s.config, recompute, { immediate: false });
  onTick(recompute);

  // ---------- Đọc phiên TRƯỚC khi mở WebSocket hay mount trang dữ liệu ----------
  store.subscribe((s) => s.session, (session) => {
    rail.setUser(session?.user?.username);
    rail.setLogoutVisible(Boolean(session?.authEnabled));
  });
  try {
    const session = await getJSON('/api/session');
    store.set({ session });
  } catch (err) {
    store.set({ session: { authEnabled: true, user: null, expiresAt: null } });
    showToast({
      kind: 'failed',
      id: 'session',
      title: t('toast.apiFailed.title'),
      body: t('toast.apiFailed.body', { code: err.code ?? 'NETWORK' }),
    });
  }

  if (!isAuthRequired()) {
    scheduleSessionExpiry();
    if (!isAuthRequired()) openDataStream();
  }

  const authActions = {
    consumeNotice() {
      const n = loginNotice;
      loginNotice = null;
      return n;
    },
    onRegisterSuccess(user) {
      loginNotice = {
        title: t('auth.register.successTitle'),
        body: t('auth.register.successBody'),
        username: user?.username ?? '',
      };
      router?.navigate('/dang-nhap');
    },
    onLoginSuccess(data) {
      activateSession(data);
      const target = safeReturnPath(returnPath);
      returnPath = '/giam-sat';
      router?.navigate(target, { replace: true });
    },
    onLogout: handleLogout,
    onUnauthorized: handleSessionExpired,
  };

  // ---------- Router ----------
  router = createRouter({
    routes,
    redirects,
    notFound,
    async onRoute(route, url, { initial, pop }) {
      const my = ++token;

      // Chưa đăng nhập khi AUTH_ENABLED=true → nhớ trang muốn vào, ẩn khung và về /dang-nhap.
      if (isAuthRequired() && !route.authShell) {
        if (sessionExpired.isOpen()) sessionExpired.close();
        returnPath = safeReturnPath(url.pathname + url.search + url.hash);
        currentRoute = { authShell: true };
        setChromeHidden(true);
        syncThemeLock();
        router.navigate('/dang-nhap', { replace: true });
        return;
      }

      // Đã đăng nhập khi AUTH_ENABLED=true mà mở lại /dang-nhap hoặc /dang-ky → đưa về trang dữ liệu.
      const ss = store.get().session;
      if (ss?.authEnabled && ss?.user && route.authShell) {
        router.navigate(safeReturnPath(returnPath), { replace: true });
        return;
      }

      currentRoute = route;
      const isAuthShell = Boolean(route.authShell);
      setChromeHidden(isAuthShell);
      syncThemeLock();

      rail.setActive(route.id);
      tabbar.setActive(route.id);
      statusbar.setActive(route.id);
      document.title = `${t(route.titleKey)} · ${t('app.name')}`;

      let mod;
      try {
        mod = await route.load();
      } catch (err) {
        if (my !== token) return;
        showToast({ kind: 'failed', id: 'route', title: t('toast.apiFailed.title'), body: err.message });
        return;
      }
      if (my !== token) return;

      current?.unmount?.();
      pageEl.classList.remove('is-entering');
      pageEl.replaceChildren();
      const mountEpoch = sessionEpoch;
      const pageStore = {
        get: store.get,
        subscribe: store.subscribe,
        set(patch) {
          // Bỏ qua mọi phản hồi API đến muộn sau khi đã đăng xuất / đổi phiên.
          if (mountEpoch !== sessionEpoch || isAuthRequired()) return;
          store.set(patch);
        },
      };
      current = mod.default;
      current.mount(pageEl, {
        store: pageStore,
        t,
        url,
        route,
        auth: authActions,
        navigate: (to, o) => router.navigate(to, o),
      });

      if (!initial) {
        void pageEl.offsetWidth;
        pageEl.classList.add('is-entering');
        if (!pop) window.scrollTo({ top: 0 });
        pageEl.querySelector('h1')?.focus({ preventScroll: true });
      }
    },
  });
  router.start();
}

boot();
