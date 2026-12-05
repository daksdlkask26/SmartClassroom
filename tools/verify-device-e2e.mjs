#!/usr/bin/env node
// Kiểm thử E2E trình duyệt Chrome thật cho đổi chu kỳ gửi telemetry trên /thiet-bi (contract 0.5.0).
// Không thêm phụ thuộc: dùng Chrome có sẵn trên máy + WebSocket có sẵn của Node 22+.
//
//   node tools/verify-device-e2e.mjs                                      tự chạy scripts/dev.js trên cổng riêng
//   node tools/verify-device-e2e.mjs --port 3132 --broker-port 1912       chọn cổng riêng
//   node tools/verify-device-e2e.mjs --help                               xem hướng dẫn
//
// Kiểm tra 3 kịch bản trên 2 tab Chrome thật (AUTH_ENABLED=true, sim --interval 30 --fast-max-s 3):
//   1. Đổi 30s → 10s: toast Đã gửi, ghi chú 15 phút, sim xác nhận status.intervalS=10, tab 2 đồng bộ, mốc cũ giữ 90s
//   2. Tự quay về 30s sau hết fast-max-s (3s): cả 2 tab tự cập nhật lại Khoảng 30 giây
//   3. Đổi 30s → 60s: cả 2 tab đồng bộ 60s, mốc dữ liệu cũ nâng thành 180s, và KHÔNG tự quay về 30s (vì 60 ≥ 30)
//
// Thoát với mã 1 khi có lỗi. Chrome: đặt CHROME_PATH nếu không nằm ở chỗ mặc định.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const __filename = fileURLToPath(import.meta.url);
const REPO = path.resolve(path.dirname(__filename), '..');
const SERVER = path.join(REPO, 'server');

const { values: args } = parseArgs({
  options: {
    port: { type: 'string', default: '3132' },
    'broker-port': { type: 'string', default: '1912' },
    'cdp-port': { type: 'string', default: '9262' },
    help: { type: 'boolean', short: 'h' },
  },
});

if (args.help) {
  console.log(fs.readFileSync(__filename, 'utf8').split('\n').slice(1, 14).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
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
    await wait(60);
  }
  throw new Error(`Hết giờ chờ: ${label}`);
}

async function openTab(url) {
  const res = await fetch(`http://127.0.0.1:${CDP_PORT}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' });
  const target = await res.json();
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r, j) => {
    ws.addEventListener('open', r, { once: true });
    ws.addEventListener('error', j, { once: true });
  });

  let id = 0;
  const pending = new Map();
  const exceptions = [];
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
    } else if (msg.method === 'Runtime.exceptionThrown') {
      exceptions.push(msg.params.exceptionDetails?.text || 'Runtime.exceptionThrown');
    }
  });

  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const reqId = ++id;
    pending.set(reqId, { resolve, reject });
    ws.send(JSON.stringify({ id: reqId, method, params }));
  });

  await send('Runtime.enable');
  const ev = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) {
      throw new Error(`JS error: ${r.exceptionDetails.text} ${r.exceptionDetails.exception?.description ?? ''}`);
    }
    return r.result?.value;
  };
  return {
    ev,
    exceptions,
    async close() {
      ws.close();
      await fetch(`http://127.0.0.1:${CDP_PORT}/json/close/${target.id}`).catch(() => {});
    },
  };
}

async function main() {
  const chromePath = findChrome();
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-device-e2e-data-'));
  const tmpProfile = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-device-e2e-chrome-'));
  let dev = null;
  let chrome = null;

  try {
    dev = spawn(process.execPath, ['scripts/dev.js', '--interval', '30', '--fast-max-s', '3'], {
      cwd: SERVER,
      env: {
        ...process.env,
        PORT: String(PORT),
        BROKER_PORT: String(BROKER_PORT),
        DATA_DIR: tmpData,
        AUTH_COOKIE_SECURE: 'false',
        PLUGINS_DISABLED: 'firestore,telegram',
        HISTORY_SEED_HOURS: '0',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let devLogs = '';
    dev.stdout.on('data', (c) => { devLogs += c.toString('utf8'); });
    dev.stderr.on('data', (c) => { devLogs += c.toString('utf8'); });

    await waitUntil(async () => {
      if (dev.exitCode !== null) throw new Error(`dev.js thoát sớm (${dev.exitCode}):\n${devLogs}`);
      try { return (await fetch(`${BASE}/api/health`)).ok; } catch { return false; }
    }, 'server health', 15000);

    chrome = spawn(chromePath, [
      '--headless=new', '--disable-gpu', '--no-sandbox', '--window-size=1280,900',
      `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${tmpProfile}`, 'about:blank',
    ], { stdio: 'ignore', windowsHide: true });

    await waitUntil(async () => {
      try { return (await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`)).ok; } catch { return false; }
    }, 'Chrome CDP', 10000);
    const ver = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`)).json();
    console.log(`Chrome: ${ver.Browser}`);

    const tab1 = await openTab(`${BASE}/dang-ky`);
    await waitUntil(() => tab1.ev(`location.pathname === '/dang-ky' && !!document.querySelector('form')`), 'register form');
    await tab1.ev(`(() => {
      const f = document.querySelector('form');
      f.elements.username.value = 'gv_device';
      f.elements.password.value = 'MatKhau2026!';
      f.elements.confirmPassword.value = 'MatKhau2026!';
      f.requestSubmit();
    })()`);
    await waitUntil(() => tab1.ev(`location.pathname === '/dang-nhap' && !!document.querySelector('form')`), 'login form');
    await tab1.ev(`(() => {
      const f = document.querySelector('form');
      f.elements.username.value = 'gv_device';
      f.elements.password.value = 'MatKhau2026!';
      f.requestSubmit();
    })()`);
    await waitUntil(() => tab1.ev(`location.pathname === '/giam-sat' && (document.getElementById('statusbar')?.textContent ?? '').toUpperCase().includes('TRỰC TUYẾN')`), 'monitor online');

    await tab1.ev(`document.querySelector('a[href="/thiet-bi"]').click()`);
    await waitUntil(() => tab1.ev(`location.pathname === '/thiet-bi' && document.querySelector('[data-interval-opt="30"]')?.getAttribute('aria-pressed') === 'true' && !document.querySelector('[data-interval-opt="10"]').disabled`), 'tab1 /thiet-bi 30s active');

    const tab2 = await openTab(`${BASE}/thiet-bi`);
    await waitUntil(() => tab2.ev(`document.querySelector('[data-row="interval"] [data-main]')?.textContent === 'Khoảng 30 giây'`), 'tab2 /thiet-bi 30s');

    // 1. Đổi 30s → 10s
    await tab1.ev(`document.querySelector('[data-interval-opt="10"]').click()`);
    await waitUntil(() => tab1.ev(`document.querySelector('[data-row="interval"] [data-main]')?.textContent === 'Khoảng 10 giây' && document.querySelector('[data-interval-opt="10"]')?.getAttribute('aria-pressed') === 'true'`), 'tab1 10s');
    await waitUntil(() => tab2.ev(`document.querySelector('[data-row="interval"] [data-main]')?.textContent === 'Khoảng 10 giây'`), 'tab2 synced 10s');

    const toast10 = await tab1.ev(`document.getElementById('toasts')?.textContent ?? ''`);
    assert.match(toast10, /Đã gửi lệnh đổi chu kỳ gửi \(10 giây\)/);
    const sub10 = await tab1.ev(`document.querySelector('[data-row="interval"] [data-sub]')?.textContent ?? ''`);
    assert.match(sub10, /90 giây/);
    assert.match(sub10, /Chu kỳ dưới 30 giây tự về 30 giây sau 15 phút hoặc khi khởi động lại/);
    console.log('✓ 1. Đổi 30s → 10s: toast Đã gửi, ghi chú 15 phút đúng chuẩn, sim xác nhận status.intervalS=10, tab 2 đồng bộ, mốc cũ giữ 90s');

    // 2. Hết fast-max-s (3s) → sim tự quay về 30s, cả 2 tab tự cập nhật
    await waitUntil(() => tab1.ev(`document.querySelector('[data-row="interval"] [data-main]')?.textContent === 'Khoảng 30 giây' && document.querySelector('[data-interval-opt="30"]')?.getAttribute('aria-pressed') === 'true'`), 'tab1 auto-revert 30s', 8000);
    await waitUntil(() => tab2.ev(`document.querySelector('[data-row="interval"] [data-main]')?.textContent === 'Khoảng 30 giây'`), 'tab2 auto-revert 30s', 8000);
    console.log('✓ 2. Hết fast-max-s (3s): sim-esp32 tự quay về 30s và phát lại status, cả 2 tab tự cập nhật Khoảng 30 giây');

    // 3. Đổi 30s → 60s → mốc dữ liệu cũ nâng thành 180s và KHÔNG tự quay về 30s
    await tab1.ev(`document.querySelector('[data-interval-opt="60"]').click()`);
    await waitUntil(() => tab1.ev(`document.querySelector('[data-row="interval"] [data-main]')?.textContent === 'Khoảng 60 giây'`), 'tab1 60s');
    await waitUntil(() => tab2.ev(`document.querySelector('[data-row="interval"] [data-main]')?.textContent === 'Khoảng 60 giây'`), 'tab2 synced 60s');
    const sub60 = await tab1.ev(`document.querySelector('[data-row="interval"] [data-sub]')?.textContent ?? ''`);
    assert.match(sub60, /180 giây/);
    await wait(3500);
    assert.equal(await tab1.ev(`document.querySelector('[data-row="interval"] [data-main]')?.textContent`), 'Khoảng 60 giây');
    console.log('✓ 3. Đổi 30s → 60s: cả 2 tab đồng bộ 60s, mốc dữ liệu cũ nâng thành 180s và không tự quay về 30s sau 3,5s');

    assert.equal(tab1.exceptions.length, 0, `JS exception tab1: ${tab1.exceptions.join('; ')}`);
    assert.equal(tab2.exceptions.length, 0, `JS exception tab2: ${tab2.exceptions.join('; ')}`);
    await tab1.close();
    await tab2.close();
    console.log('✓ PASS: Toàn bộ 3 kịch bản E2E trình duyệt đổi chu kỳ gửi trên /thiet-bi.');
  } finally {
    killTree(dev);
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
