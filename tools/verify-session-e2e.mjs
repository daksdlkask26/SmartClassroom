#!/usr/bin/env node
// Kiểm thử E2E trình duyệt Chrome thật cho vòng đời phiên đăng nhập (ID 8 — U3-WS & U4 mục 4b, 5, 6).
// Không thêm phụ thuộc: dùng Chrome có sẵn trên máy + WebSocket và node:sqlite có sẵn của Node 22+.
//
//   node tools/verify-session-e2e.mjs                                      tự chạy scripts/dev.js trên cổng riêng
//   node tools/verify-session-e2e.mjs --port 3126 --broker-port 1906       chọn cổng riêng
//   node tools/verify-session-e2e.mjs --help                               xem hướng dẫn
//
// Kiểm tra 7 kịch bản (AUTH_ENABLED=true, DB tạm riêng):
//   1. Hết hạn phiên (TTL ngắn 7s) trên /giam-sat: đóng WS 4401, không reconnect, xóa #page, mở hộp thoại & đăng nhập lại
//   2. 2 tab cùng phiên: đăng xuất tab 1 → tab 2 tự xóa số liệu và về /dang-nhap (BroadcastChannel, không lưu token/mật khẩu)
//   3. Tắt server ~3,5s rồi bật lại khi phiên còn hạn: báo MẤT KẾT NỐI rồi tự hồi phục, không đòi đăng nhập lại
//   4. Hết hạn lúc server đang tắt (offline): timer trình duyệt theo expiresAt/serverNow tự xóa #page và mở hộp thoại
//   5. WS nối lại thất bại khi phiên bị thu hồi trên server: tra GET /api/session và mở hộp thoại hết phiên
//   6. Phản hồi API đến muộn sau khi đăng xuất bị bỏ qua hoàn toàn (không ghi store/DOM, không toast)
//   7. 2 ngữ cảnh trình duyệt (thường + ẩn danh) cùng tài khoản: đổi mật khẩu trên /tai-khoan → bên kia bị đóng 4401 & đăng xuất
//
// Thoát với mã 1 khi có lỗi. Chrome: đặt CHROME_PATH nếu không nằm ở chỗ mặc định.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const __filename = fileURLToPath(import.meta.url);
const REPO = path.resolve(path.dirname(__filename), '..');
const SERVER = path.join(REPO, 'server');

const { values: args } = parseArgs({
  options: {
    port: { type: 'string', default: '3126' },
    'broker-port': { type: 'string', default: '1906' },
    'cdp-port': { type: 'string', default: '9256' },
    help: { type: 'boolean', short: 'h' },
  },
});

if (args.help) {
  console.log(fs.readFileSync(__filename, 'utf8').split('\n').slice(1, 18).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
  process.exit(0);
}

if (!globalThis.WebSocket) {
  console.error('Cần Node.js 22 trở lên (có WebSocket sẵn).');
  process.exit(2);
}

const PORT = Number(args.port);
const BROKER_PORT = Number(args['broker-port']);
const CDP_PORT = Number(args['cdp-port']);
const BASE = `http://localhost:${PORT}`;

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function findChrome() {
  const list = [
    process.env.CHROME_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    path.join(os.homedir(), 'AppData/Local/Google/Chrome/Application/chrome.exe'),
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
  ].filter(Boolean);
  const found = list.find((p) => fs.existsSync(p));
  if (!found) throw new Error('Không tìm thấy Chrome. Đặt biến CHROME_PATH tới chrome.exe');
  return found;
}

function killTree(child) {
  if (!child || child.exitCode !== null) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  } else {
    child.kill('SIGTERM');
  }
}

async function waitUntil(pred, label, timeoutMs = 15000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await pred()) return;
    await wait(80);
  }
  throw new Error(`Hết giờ chờ: ${label}`);
}

async function startDev({ dataDir, ttlS }) {
  const child = spawn(process.execPath, ['scripts/dev.js', '--interval', '2'], {
    cwd: SERVER,
    env: {
      ...process.env,
      PORT: String(PORT),
      BROKER_PORT: String(BROKER_PORT),
      DATA_DIR: dataDir,
      AUTH_SESSION_TTL_S: String(ttlS),
      AUTH_COOKIE_SECURE: 'false',
      PLUGINS_DISABLED: 'firestore,telegram',
      HISTORY_SEED_HOURS: '24',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let logs = '';
  child.stdout.on('data', (c) => { logs += c.toString('utf8'); });
  child.stderr.on('data', (c) => { logs += c.toString('utf8'); });

  await waitUntil(async () => {
    if (child.exitCode !== null) throw new Error(`dev.js thoát sớm (${child.exitCode}):\n${logs}`);
    try { return (await fetch(`${BASE}/api/health`)).ok; } catch { return false; }
  }, 'npm run dev health', 15000);

  return {
    child,
    getLogs: () => logs,
    async stop() {
      killTree(child);
      await waitUntil(async () => {
        try { await fetch(`${BASE}/api/health`); return false; } catch { return true; }
      }, 'server stop', 8000).catch(() => {});
      await wait(300);
    },
  };
}

async function connectTarget(target, onCloseExtra = null) {
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r, j) => {
    ws.addEventListener('open', r, { once: true });
    ws.addEventListener('error', j, { once: true });
  });

  let id = 0;
  const pending = new Map();
  const exceptions = [];
  const wsCreated = [];
  const wsClosed = [];
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
    } else if (msg.method === 'Runtime.exceptionThrown') {
      exceptions.push(msg.params.exceptionDetails?.text || 'Runtime.exceptionThrown');
    } else if (msg.method === 'Network.webSocketCreated') {
      wsCreated.push(msg.params.url);
    } else if (msg.method === 'Network.webSocketClosed') {
      wsClosed.push(msg.params.requestId);
    }
  });

  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const reqId = ++id;
    pending.set(reqId, { resolve, reject });
    ws.send(JSON.stringify({ id: reqId, method, params }));
  });

  await send('Runtime.enable');
  await send('Network.enable');
  const ev = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) {
      throw new Error(`JS error: ${r.exceptionDetails.text} ${r.exceptionDetails.exception?.description ?? ''}`);
    }
    return r.result?.value;
  };
  return {
    targetId: target.id,
    ev,
    send,
    exceptions,
    wsCreated,
    wsClosed,
    async close() {
      ws.close();
      await fetch(`http://127.0.0.1:${CDP_PORT}/json/close/${target.id}`).catch(() => {});
      await onCloseExtra?.();
    },
  };
}

async function openTab(url) {
  const res = await fetch(`http://127.0.0.1:${CDP_PORT}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' });
  const target = await res.json();
  return connectTarget(target);
}

/** Mở tab trong ngữ cảnh ẩn danh tách biệt hoàn toàn (cookie và BroadcastChannel riêng). */
async function openIncognitoTab(browserWsUrl, url) {
  const bws = new WebSocket(browserWsUrl);
  await new Promise((r, j) => {
    bws.addEventListener('open', r, { once: true });
    bws.addEventListener('error', j, { once: true });
  });
  let bid = 0;
  const bsend = (method, params = {}) => new Promise((resolve, reject) => {
    const reqId = ++bid;
    const onMsg = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id !== reqId) return;
      bws.removeEventListener('message', onMsg);
      if (m.error) reject(new Error(m.error.message));
      else resolve(m.result);
    };
    bws.addEventListener('message', onMsg);
    bws.send(JSON.stringify({ id: reqId, method, params }));
  });

  const { browserContextId } = await bsend('Target.createBrowserContext');
  const { targetId } = await bsend('Target.createTarget', { url, browserContextId });
  let target = null;
  await waitUntil(async () => {
    const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
    target = list.find((t) => t.id === targetId && t.webSocketDebuggerUrl) ?? null;
    return Boolean(target);
  }, 'incognito target ready', 8000);

  return connectTarget(target, async () => {
    try { await bsend('Target.disposeBrowserContext', { browserContextId }); } catch { /* bỏ qua */ }
    bws.close();
  });
}

async function submitForm(tab, formSel, fields) {
  await tab.ev(`(() => {
    const form = document.querySelector(${JSON.stringify(formSel)});
    if (!form) throw new Error('Không thấy form ' + ${JSON.stringify(formSel)});
    for (const [k, v] of Object.entries(${JSON.stringify(fields)})) {
      const el = form.elements[k];
      if (!el) throw new Error('Không thấy input ' + k);
      el.value = v;
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }
    form.requestSubmit();
  })()`);
}

async function waitMonitorLive(tab, label = 'monitor live') {
  await waitUntil(() => tab.ev(`(() => {
    if (location.pathname !== '/giam-sat') return false;
    const sb = (document.getElementById('statusbar')?.textContent ?? '').toUpperCase();
    const hum = document.querySelector('#page [data-metric="humidity"] [data-value]')?.textContent ?? '';
    return sb.includes('TRỰC TUYẾN') && /\\d/.test(hum) && document.querySelectorAll('#page .ri-gauge').length > 0;
  })()`), label, 20000);
}

async function assertNoSecretsInStorage(tab, pw) {
  const dump = await tab.ev(`JSON.stringify({ ls: { ...localStorage }, ss: { ...sessionStorage } })`);
  assert.ok(!dump.includes('sc_session'), `Lộ sc_session trong storage: ${dump}`);
  assert.ok(!dump.includes(pw), `Lộ mật khẩu trong storage: ${dump}`);
}

async function main() {
  const chromePath = findChrome();
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-session-e2e-data-'));
  const tmpProfile = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-session-e2e-chrome-'));
  let dev = null;
  let chrome = null;
  const USER = 'gv_ws_e2e';
  const PASS = 'MatKhau2026!';

  try {
    chrome = spawn(chromePath, [
      '--headless=new', '--disable-gpu', '--no-sandbox', '--window-size=1280,900',
      `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${tmpProfile}`, 'about:blank',
    ], { stdio: 'ignore', windowsHide: true });

    await waitUntil(async () => {
      try { return (await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`)).ok; } catch { return false; }
    }, 'Chrome CDP', 10000);
    const ver = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`)).json();
    console.log(`Chrome: ${ver.Browser}`);

    // ---------- 1. Hết hạn khi đang mở /giam-sat (TTL = 7s) ----------
    dev = await startDev({ dataDir: tmpData, ttlS: 7 });
    const tab1 = await openTab(`${BASE}/giam-sat`);
    await waitUntil(() => tab1.ev(`location.pathname === '/dang-nhap' && !!document.querySelector('form')`), 'redirect /dang-nhap');

    await tab1.ev(`document.querySelector('a[href="/dang-ky"]').click()`);
    await waitUntil(() => tab1.ev(`location.pathname === '/dang-ky' && !!document.querySelector('form')`), 'route /dang-ky');
    await submitForm(tab1, 'form', { username: USER, password: PASS, confirmPassword: PASS });
    await waitUntil(() => tab1.ev(`location.pathname === '/dang-nhap' && !!document.querySelector('form')`), 'after register -> /dang-nhap');

    await submitForm(tab1, 'form', { username: USER, password: PASS });
    await waitMonitorLive(tab1, 'S1: monitor live after login');
    const wsCountBeforeExpiry = tab1.wsCreated.length;

    await waitUntil(() => tab1.ev(`(() => {
      const se = document.getElementById('session-expired');
      return !!se && se.hidden === false;
    })()`), 'S1: #session-expired hiện khi hết TTL 7s', 14000);

    const s1State = await tab1.ev(`({
      pageChildren: document.getElementById('page')?.children.length ?? -1,
      theme: document.documentElement.getAttribute('data-theme'),
      role: document.querySelector('#session-expired [role="alertdialog"]')?.getAttribute('role') ?? null,
      path: location.pathname,
    })`);
    assert.equal(s1State.pageChildren, 0, 'S1: số liệu trong #page phải bị xóa sạch');
    assert.equal(s1State.theme, 'body', 'S1: hộp thoại hết phiên phải ép giao diện Sáng');
    assert.equal(s1State.role, 'alertdialog', 'S1: phải có role="alertdialog"');
    assert.equal(s1State.path, '/giam-sat');

    // Chờ thêm 1.5s xác nhận KHÔNG tự kết nối lại WS sau mã 4401
    await wait(1500);
    assert.equal(tab1.wsCreated.length, wsCountBeforeExpiry, 'S1: không được tạo lại WebSocket sau mã 4401');
    await assertNoSecretsInStorage(tab1, PASS);

    // Đăng nhập lại ngay từ hộp thoại hết phiên → khôi phục /giam-sat
    await submitForm(tab1, '[data-se-form]', { username: USER, password: PASS });
    await waitMonitorLive(tab1, 'S1: monitor hồi phục sau đăng nhập lại');
    const seHiddenAfterRelogin = await tab1.ev(`document.getElementById('session-expired')?.hidden === true`);
    assert.equal(seHiddenAfterRelogin, true);
    console.log('✓ 1. Hết hạn phiên (TTL=7s) trên /giam-sat → đóng WS 4401, không reconnect, xóa sạch #page, mở hộp thoại & đăng nhập lại thành công');

    await dev.stop();
    dev = null;

    // ---------- 2. Mở 2 tab, đăng xuất 1 tab → tab kia cũng xóa số liệu và về /dang-nhap ----------
    {
      const clearDb = new DatabaseSync(path.join(tmpData, 'auth-sim.sqlite'));
      clearDb.exec('DELETE FROM sessions;');
      clearDb.close();
    }
    dev = await startDev({ dataDir: tmpData, ttlS: 45 });
    await tab1.ev(`location.href = ${JSON.stringify(`${BASE}/dang-nhap`)}`);
    await waitUntil(() => tab1.ev(`location.pathname === '/dang-nhap' && !!document.querySelector('form')`), 'S2: /dang-nhap');
    await submitForm(tab1, 'form', { username: USER, password: PASS });
    await waitMonitorLive(tab1, 'S2: tab1 live');

    const tab2 = await openTab(`${BASE}/giam-sat`);
    await waitMonitorLive(tab2, 'S2: tab2 live');
    await assertNoSecretsInStorage(tab1, PASS);

    await tab1.ev(`document.querySelector('.ri-rail__logout').click()`);
    await waitUntil(() => tab1.ev(`location.pathname === '/dang-nhap' && document.querySelectorAll('#page .ri-gauge').length === 0`), 'S2: tab1 về /dang-nhap', 8000);
    await waitUntil(() => tab2.ev(`location.pathname === '/dang-nhap' && document.querySelectorAll('#page .ri-gauge').length === 0`), 'S2: tab2 về /dang-nhap qua BroadcastChannel', 8000);

    const tab2SeOpen = await tab2.ev(`(() => { const se = document.getElementById('session-expired'); return !!se && se.hidden === false; })()`);
    assert.equal(tab2SeOpen, false, 'S2: tab2 không được kẹt hộp thoại hết phiên sau khi nhận logout');
    await assertNoSecretsInStorage(tab1, PASS);
    await assertNoSecretsInStorage(tab2, PASS);
    await tab2.close();
    console.log('✓ 2. 2 tab cùng phiên: đăng xuất tab 1 → tab 2 tự xóa số liệu và về /dang-nhap (BroadcastChannel, không lưu token/mật khẩu ở storage)');

    // ---------- 3. Tắt server vài giây rồi bật lại khi phiên còn hạn → mất kết nối rồi tự hồi phục ----------
    await submitForm(tab1, 'form', { username: USER, password: PASS });
    await waitMonitorLive(tab1, 'S3: tab1 live trước khi tắt server');

    await dev.stop();
    dev = null;

    await waitUntil(() => tab1.ev(`(document.getElementById('statusbar')?.textContent ?? '').toUpperCase().includes('MẤT KẾT NỐI')`), 'S3: statusbar báo MẤT KẾT NỐI', 6000);
    await wait(3000);
    const duringDown = await tab1.ev(`({
      path: location.pathname,
      seOpen: (() => { const se = document.getElementById('session-expired'); return !!se && se.hidden === false; })(),
      statusText: document.getElementById('statusbar')?.textContent ?? '',
    })`);
    assert.equal(duringDown.path, '/giam-sat', 'S3: mất mạng không được đẩy về /dang-nhap');
    assert.equal(duringDown.seOpen, false, 'S3: mất mạng không được mở hộp thoại hết phiên');
    assert.ok(duringDown.statusText.toUpperCase().includes('MẤT KẾT NỐI'));

    // Bật lại server trên cùng PORT và DATA_DIR
    dev = await startDev({ dataDir: tmpData, ttlS: 45 });
    await waitMonitorLive(tab1, 'S3: tự hồi phục Trực tuyến sau khi bật lại server');
    const afterUp = await tab1.ev(`({
      path: location.pathname,
      seOpen: (() => { const se = document.getElementById('session-expired'); return !!se && se.hidden === false; })(),
    })`);
    assert.equal(afterUp.path, '/giam-sat');
    assert.equal(afterUp.seOpen, false);
    console.log('✓ 3. Tắt server ~3,5s rồi bật lại khi phiên còn hạn → báo Mất kết nối rồi tự hồi phục, không đòi đăng nhập lại');

    await dev.stop();
    dev = null;

    // ---------- 4. Hết hạn khi đang MẤT MẠNG (timer trình duyệt theo expiresAt / serverNow) ----------
    dev = await startDev({ dataDir: tmpData, ttlS: 7 });
    await tab1.ev(`location.href = ${JSON.stringify(`${BASE}/giam-sat`)}`);
    await waitMonitorLive(tab1, 'S4: tab1 ready');
    await tab1.ev(`document.querySelector('.ri-rail__logout').click()`);
    await waitUntil(() => tab1.ev(`location.pathname === '/dang-nhap' && !!document.querySelector('form')`), 'S4: logout cũ');
    await submitForm(tab1, 'form', { username: USER, password: PASS });
    await waitMonitorLive(tab1, 'S4: login TTL=7s live');

    await dev.stop();
    dev = null;
    await waitUntil(() => tab1.ev(`(document.getElementById('statusbar')?.textContent ?? '').toUpperCase().includes('MẤT KẾT NỐI')`), 'S4: báo mất kết nối trước khi hết hạn', 4000);
    await waitUntil(() => tab1.ev(`(() => {
      const se = document.getElementById('session-expired');
      return !!se && se.hidden === false && (document.getElementById('page')?.children.length ?? -1) === 0;
    })()`), 'S4: timer trình duyệt tự xóa số liệu & mở hộp thoại khi hết hạn lúc mất mạng', 12000);
    console.log('✓ 4. Hết hạn lúc server đang tắt (offline) → timer trình duyệt tự xóa #page và mở hộp thoại hết phiên');

    // ---------- 5. WS nối lại thất bại vì phiên bị thu hồi lúc offline → gọi GET /api/session → mở hộp thoại ----------
    dev = await startDev({ dataDir: tmpData, ttlS: 60 });
    await tab1.ev(`location.href = ${JSON.stringify(`${BASE}/dang-nhap`)}`);
    await waitUntil(() => tab1.ev(`location.pathname === '/dang-nhap' && !!document.querySelector('form')`), 'S5: /dang-nhap');
    await submitForm(tab1, 'form', { username: USER, password: PASS });
    await waitMonitorLive(tab1, 'S5: live với TTL=60s');

    await dev.stop();
    dev = null;
    // Xóa phiên trực tiếp trong SQLite để giả lập phiên bị thu hồi khi mất mạng (timer trình duyệt còn ~55s)
    const db = new DatabaseSync(path.join(tmpData, 'auth-sim.sqlite'));
    db.exec('DELETE FROM sessions;');
    db.close();

    dev = await startDev({ dataDir: tmpData, ttlS: 60 });
    await waitUntil(() => tab1.ev(`(() => {
      const se = document.getElementById('session-expired');
      return !!se && se.hidden === false && (document.getElementById('page')?.children.length ?? -1) === 0;
    })()`), 'S5: reconnect WS bị 401 → GET /api/session → mở hộp thoại hết phiên', 15000);
    console.log('✓ 5. WS nối lại thất bại khi phiên bị thu hồi trên server → tra GET /api/session và mở hộp thoại hết phiên');

    // ---------- 6. Phản hồi API đến muộn sau khi đăng xuất bị bỏ qua ----------
    await submitForm(tab1, '[data-se-form]', { username: USER, password: PASS });
    await waitMonitorLive(tab1, 'S6: relogin live');
    await tab1.ev(`document.querySelector('a[href="/den-led"]').click()`);
    await waitUntil(() => tab1.ev(`location.pathname === '/den-led' && !!document.querySelector('[data-tab="test"]')`), 'S6: /den-led');
    await tab1.ev(`document.querySelector('[data-tab="test"]').click()`);
    await waitUntil(() => tab1.ev(`!!document.querySelector('[data-act="test-apply"]') && !document.querySelector('[data-act="test-apply"]').disabled`), 'S6: nút test-apply sẵn sàng');

    await tab1.ev(`(() => {
      const orig = window.fetch.bind(window);
      window.__origFetch = orig;
      window.__resolveLate = null;
      window.fetch = (url, opts) => {
        if (String(url).startsWith('/api/led/')) {
          return new Promise((resolve) => {
            window.__resolveLate = () => resolve(new Response(JSON.stringify({ sentAt: '2026-12-05T00:00:00.000Z' }), {
              status: 202,
              headers: { 'Content-Type': 'application/json' },
            }));
          });
        }
        return orig(url, opts);
      };
      document.querySelector('[data-act="test-apply"]').click();
    })()`);
    await wait(100);
    await tab1.ev(`document.querySelector('.ri-rail__logout').click()`);
    await waitUntil(() => tab1.ev(`location.pathname === '/dang-nhap'`), 'S6: đã đăng xuất sang /dang-nhap');

    // Trả phản hồi LED muộn SAU KHI đã đăng xuất
    const lateResult = await tab1.ev(`(async () => {
      window.__resolveLate?.();
      window.fetch = window.__origFetch;
      await new Promise((r) => setTimeout(r, 150));
      return {
        path: location.pathname,
        toasts: document.getElementById('toasts')?.textContent ?? '',
        seOpen: (() => { const se = document.getElementById('session-expired'); return !!se && se.hidden === false; })(),
      };
    })()`);
    assert.equal(lateResult.path, '/dang-nhap');
    assert.ok(!lateResult.toasts.includes('Đã gửi'), `S6: không được hiện toast từ phản hồi muộn: ${lateResult.toasts}`);
    assert.equal(lateResult.seOpen, false);
    console.log('✓ 6. Phản hồi API đến muộn sau khi đăng xuất bị bỏ qua hoàn toàn (không ghi store/DOM, không toast)');

    // ---------- 7. 2 ngữ cảnh trình duyệt (thường + ẩn danh): đổi mật khẩu trên /tai-khoan → bên kia bị đóng 4401 ----------
    const NEW_PASS = 'MatKhauMoi2026!';
    await submitForm(tab1, 'form', { username: USER, password: PASS });
    await waitMonitorLive(tab1, 'S7: tab thường live');

    const incognito = await openIncognitoTab(ver.webSocketDebuggerUrl, `${BASE}/giam-sat`);
    try {
      await waitUntil(() => incognito.ev(`location.pathname === '/dang-nhap' && !!document.querySelector('form')`), 'S7: tab ẩn danh về /dang-nhap');
      await submitForm(incognito, 'form', { username: USER, password: PASS });
      await waitMonitorLive(incognito, 'S7: tab ẩn danh live với phiên riêng');

      // Tab thường mở /tai-khoan: xác nhận có Phiên đăng nhập + Đổi mật khẩu, không còn WIP
      await tab1.ev(`document.querySelector('a[href="/tai-khoan"]').click()`);
      await waitUntil(() => tab1.ev(`location.pathname === '/tai-khoan' && !!document.querySelector('[data-pw-form]') && !document.querySelector('[data-pw-panel]').hidden`), 'S7: /tai-khoan ready');
      const accInfo = await tab1.ev(`({
        hasWip: !!document.querySelector('.ri-wip'),
        user: document.querySelector('[data-user]')?.textContent ?? '',
        role: document.querySelector('[data-role]')?.textContent ?? '',
        expires: document.querySelector('[data-expires]')?.textContent ?? '',
        hasLogout: !document.querySelector('[data-logout-wrap]')?.hidden,
      })`);
      assert.equal(accInfo.hasWip, false, 'S7: không được còn khung Đang xây dựng');
      assert.equal(accInfo.user, USER);
      assert.equal(accInfo.role, 'Người dùng');
      assert.match(accInfo.expires, /\d{2}:\d{2}/);
      assert.equal(accInfo.hasLogout, true);

      // Thử sai mật khẩu hiện tại → báo lỗi, xóa cả 3 ô, KHÔNG ảnh hưởng tab ẩn danh
      await submitForm(tab1, '[data-pw-form]', {
        currentPassword: 'SaiMatKhau99!',
        newPassword: NEW_PASS,
        confirmPassword: NEW_PASS,
      });
      await waitUntil(() => tab1.ev(`!document.querySelector('[data-pw-panel] [data-summary]')?.hidden`), 'S7: hiện banner lỗi sai mật khẩu hiện tại');
      const afterWrong = await tab1.ev(`({
        cur: document.querySelector('[data-pw-form]').elements.currentPassword.value,
        next: document.querySelector('[data-pw-form]').elements.newPassword.value,
        cf: document.querySelector('[data-pw-form]').elements.confirmPassword.value,
        err: document.querySelector('[data-pw-panel] [data-summary-msg]')?.textContent ?? '',
        seOpen: (() => { const se = document.getElementById('session-expired'); return !!se && se.hidden === false; })(),
      })`);
      assert.equal(afterWrong.cur, '');
      assert.equal(afterWrong.next, '');
      assert.equal(afterWrong.cf, '');
      assert.match(afterWrong.err, /Mật khẩu hiện tại chưa đúng/);
      assert.equal(afterWrong.seOpen, false, 'S7: sai mật khẩu hiện tại không được mở hộp thoại hết phiên');

      // Đổi mật khẩu hợp lệ → tab thường hiện thành công, xóa 3 ô, vẫn sống; tab ẩn danh bị đóng 4401 & mở #session-expired
      await submitForm(tab1, '[data-pw-form]', {
        currentPassword: PASS,
        newPassword: NEW_PASS,
        confirmPassword: NEW_PASS,
      });
      await waitUntil(() => tab1.ev(`!document.querySelector('[data-pw-success]')?.hidden`), 'S7: hiện thông báo Đã đổi mật khẩu');
      const afterOk = await tab1.ev(`({
        cur: document.querySelector('[data-pw-form]').elements.currentPassword.value,
        next: document.querySelector('[data-pw-form]').elements.newPassword.value,
        cf: document.querySelector('[data-pw-form]').elements.confirmPassword.value,
      })`);
      assert.equal(afterOk.cur, '');
      assert.equal(afterOk.next, '');
      assert.equal(afterOk.cf, '');

      await waitUntil(() => incognito.ev(`(() => {
        const se = document.getElementById('session-expired');
        return !!se && se.hidden === false && (document.getElementById('page')?.children.length ?? -1) === 0;
      })()`), 'S7: tab ẩn danh bị đóng WS 4401, xóa #page và mở #session-expired', 8000);

      // Tab ẩn danh thử đăng nhập lại: mật khẩu cũ bị từ chối, mật khẩu mới thành công
      await submitForm(incognito, '[data-se-form]', { username: USER, password: PASS });
      await waitUntil(() => incognito.ev(`!document.querySelector('#session-expired [data-summary]')?.hidden`), 'S7: mật khẩu cũ bị từ chối');
      await submitForm(incognito, '[data-se-form]', { username: USER, password: NEW_PASS });
      await waitMonitorLive(incognito, 'S7: tab ẩn danh đăng nhập lại bằng mật khẩu mới');

      // Tab thường vẫn giữ phiên hiện tại và nút Đăng xuất trên /tai-khoan hoạt động
      await tab1.ev(`document.querySelector('a[href="/giam-sat"]').click()`);
      await waitMonitorLive(tab1, 'S7: phiên tab thường vẫn hoạt động sau đổi mật khẩu');
      await tab1.ev(`document.querySelector('a[href="/tai-khoan"]').click()`);
      await waitUntil(() => tab1.ev(`location.pathname === '/tai-khoan' && !!document.querySelector('[data-logout]')`), 'S7: quay lại /tai-khoan');
      await tab1.ev(`document.querySelector('[data-logout]').click()`);
      await waitUntil(() => tab1.ev(`location.pathname === '/dang-nhap'`), 'S7: nút Đăng xuất trên /tai-khoan đưa về /dang-nhap');

      await assertNoSecretsInStorage(tab1, NEW_PASS);
      await assertNoSecretsInStorage(incognito, NEW_PASS);
      assert.equal(incognito.exceptions.length, 0, `Có JS exception trên tab ẩn danh: ${incognito.exceptions.join('; ')}`);
    } finally {
      await incognito.close();
    }
    console.log('✓ 7. 2 ngữ cảnh trình duyệt (thường + ẩn danh): đổi mật khẩu trên /tai-khoan → bên kia bị đăng xuất (4401), mật khẩu cũ bị từ chối, mật khẩu mới vào được, phiên hiện tại vẫn chạy');

    assert.equal(tab1.exceptions.length, 0, `Có JS exception trên tab1: ${tab1.exceptions.join('; ')}`);
    await tab1.close();
    console.log('✓ PASS: Toàn bộ 7 kịch bản E2E trình duyệt vòng đời phiên & đổi mật khẩu.');
  } finally {
    if (dev) await dev.stop();
    killTree(chrome);
    await wait(400);
    try { fs.rmSync(tmpData, { recursive: true, force: true, maxRetries: 5 }); } catch { /* bỏ qua khóa tệp tạm Windows */ }
    try { fs.rmSync(tmpProfile, { recursive: true, force: true, maxRetries: 5 }); } catch { /* bỏ qua khóa tệp tạm Windows */ }
  }
}

main().catch((err) => {
  console.error('✗ FAIL:', err);
  process.exit(1);
});
