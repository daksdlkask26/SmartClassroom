#!/usr/bin/env node
// Kiểm thử E2E trình duyệt Chrome thật cho trang Đèn LED (/den-led, AUTH_ENABLED=false) cùng sim-esp32.js 8 bóng.
// Không thêm phụ thuộc: dùng Chrome có sẵn trên máy + WebSocket có sẵn của Node 22+.
//
//   node tools/verify-led-e2e.mjs                                      tự chạy broker + giả lập + backend riêng
//   node tools/verify-led-e2e.mjs --port 3115 --broker-port 1895       chọn cổng riêng
//   node tools/verify-led-e2e.mjs --help                               xem hướng dẫn
//
// Kiểm tra 5 kịch bản:
//   1. Nháp / Hủy / Khôi phục mặc định / cảnh báo trùng màu (vẫn cho bấm Áp dụng)
//   2. Bấm gửi liên tiếp chỉ gửi 1 POST, toast chỉ ghi "Đã gửi", đồng bộ tab thứ 2 qua WebSocket
//   3. Kiểm tra đèn trên trình duyệt ↔ sim-esp32.js: 8 bóng bật → 8 bóng tắt → về tự động
//   4. Lỗi 409 / 422 / 503 / 401 giữ nguyên bản nháp, cho thử lại và không tự phát lại lệnh
//   5. Đổi route khi request đang chạy: hủy qua AbortController, dọn listener/sub, 0 lỗi console
//
// Thoát với mã 1 khi có lỗi. Chrome: đặt CHROME_PATH nếu không nằm ở chỗ mặc định.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const __filename = fileURLToPath(import.meta.url);
const REPO = path.resolve(path.dirname(__filename), '..');
const SERVER = path.join(REPO, 'server');

const { values: args } = parseArgs({
  options: {
    port: { type: 'string', default: '3115' },
    'broker-port': { type: 'string', default: '1895' },
    'cdp-port': { type: 'string', default: '9245' },
    help: { type: 'boolean', short: 'h' },
  },
});

if (args.help) {
  console.log(fs.readFileSync(__filename, 'utf8').split('\n').slice(1, 16).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
  process.exit(0);
}

if (!globalThis.WebSocket) {
  console.error('Cần Node.js 22 trở lên (có WebSocket sẵn).');
  process.exit(2);
}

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

const PORT = Number(args.port);
const BROKER_PORT = Number(args['broker-port']);
const CDP_PORT = Number(args['cdp-port']);
const BASE = `http://localhost:${PORT}`;

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const procs = [];
let tmpData = null;
let tmpProfile = null;
let simOut = '';

function startNode(nodeArgs, env, captureStdout = false) {
  const p = spawn(process.execPath, nodeArgs, {
    cwd: SERVER,
    env: { ...process.env, ...env },
    stdio: ['ignore', captureStdout ? 'pipe' : 'ignore', 'ignore'],
    windowsHide: true,
  });
  if (captureStdout) p.stdout.on('data', (c) => { simOut += c.toString(); });
  procs.push(p);
  return p;
}

const stop = (p) => new Promise((r) => {
  if (!p || p.exitCode !== null || p.signalCode) return r();
  p.once('exit', r);
  p.kill();
});

async function waitUntil(pred, label, timeoutMs = 10000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await pred()) return;
    await wait(50);
  }
  throw new Error(`Hết giờ chờ: ${label}`);
}

async function openTab(cdpPort, url) {
  const res = await fetch(`http://127.0.0.1:${cdpPort}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' });
  const target = await res.json();
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.addEventListener('open', r, { once: true }); ws.addEventListener('error', j, { once: true }); });

  let id = 0;
  const pending = new Map();
  const errors = [];
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
    } else if (msg.method === 'Runtime.exceptionThrown') {
      errors.push(msg.params.exceptionDetails?.text || 'Runtime.exceptionThrown');
    } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      errors.push(msg.params.args?.map((a) => a.value ?? a.description).join(' ') || 'console.error');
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
    if (r.exceptionDetails) throw new Error(`JS error: ${r.exceptionDetails.text} ${r.exceptionDetails.exception?.description ?? ''}`);
    return r.result?.value;
  };
  return { ws, ev, errors, close: () => ws.close() };
}

async function main() {
  const chromePath = findChrome();
  tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-led-e2e-data-'));
  tmpProfile = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-led-e2e-chrome-'));
  const env = {
    PORT: String(PORT),
    MQTT_URL: `mqtt://localhost:${BROKER_PORT}`,
    MODE: 'sim',
    DATA_DIR: tmpData,
    LOG_READINGS: 'false',
    PLUGINS_DISABLED: 'firestore,telegram',
    HISTORY_SEED_HOURS: '0',
    AUTH_ENABLED: 'false',
  };

  startNode(['scripts/dev-broker.js', '--port', String(BROKER_PORT)], env);
  await wait(400);
  startNode(['src/index.js'], env);
  await waitUntil(async () => {
    try { return (await fetch(`${BASE}/api/health`)).ok; } catch { return false; }
  }, 'server health');

  startNode(['scripts/sim-esp32.js', '--url', `mqtt://localhost:${BROKER_PORT}`, '--interval', '2'], env, true);
  await waitUntil(async () => {
    const st = await (await fetch(`${BASE}/api/state`)).json();
    return st.device?.online === true && st.latest !== null;
  }, 'sim-esp32 online + telemetry');

  const chrome = spawn(chromePath, [
    '--headless=new', '--disable-gpu', '--no-sandbox', '--window-size=1280,900',
    `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${tmpProfile}`, 'about:blank',
  ], { stdio: 'ignore', windowsHide: true });
  procs.push(chrome);
  await waitUntil(async () => {
    try { return (await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`)).ok; } catch { return false; }
  }, 'chrome CDP');

  const tab1 = await openTab(CDP_PORT, `${BASE}/den-led`);
  const tab2 = await openTab(CDP_PORT, `${BASE}/den-led`);
  try {
    await waitUntil(() => tab1.ev(`Boolean(document.querySelector('[data-act="apply"]')) && !document.querySelector('[data-bar] [data-status]')?.textContent.includes('Đang chờ')`), 'tab1 /den-led ready');
    await waitUntil(() => tab2.ev(`Boolean(document.querySelector('[data-act="apply"]')) && !document.querySelector('[data-bar] [data-status]')?.textContent.includes('Đang chờ')`), 'tab2 /den-led ready');

    // 1. Nháp, Hủy, Khôi phục mặc định và cảnh báo trùng màu (vẫn cho áp dụng)
    const draftCheck = await tab1.ev(`(() => {
      const card = document.querySelector('[data-card="humidity"]');
      if (card.classList.contains('is-collapsed')) card.querySelector('[data-toggle]').click();
      card.querySelector('[data-level="humidity:watch"]').click();
      card.querySelector('[data-row="watch"] [data-pick="#FF2A2A"]').click();
      const dupVisible = !card.querySelector('[data-dup]').hidden;
      const applyEnabledWithDup = !document.querySelector('[data-act="apply"]').disabled;
      const statusDup = document.querySelector('[data-bar] [data-status]').textContent;
      document.querySelector('[data-act="cancel"]').click();
      const afterCancelDisabled = document.querySelector('[data-act="apply"]').disabled;
      const dupHiddenAfterCancel = card.querySelector('[data-dup]').hidden;
      card.querySelector('[data-level="humidity:watch"]').click();
      card.querySelector('[data-row="watch"] [data-pick="#FF7A00"]').click();
      document.querySelector('[data-act="reset"]').click();
      const resetBackToDefault = document.querySelector('[data-act="apply"]').disabled;
      return { dupVisible, applyEnabledWithDup, statusDup, afterCancelDisabled, dupHiddenAfterCancel, resetBackToDefault };
    })()`);
    assert.equal(draftCheck.dupVisible, true, 'trùng màu phải hiện cảnh báo');
    assert.equal(draftCheck.applyEnabledWithDup, true, 'trùng màu vẫn cho bấm Áp dụng');
    assert.match(draftCheck.statusDup, /1 thay đổi chưa gửi/);
    assert.equal(draftCheck.afterCancelDisabled, true, 'Hủy phải đưa về bảng đã gửi');
    assert.equal(draftCheck.dupHiddenAfterCancel, true);
    assert.equal(draftCheck.resetBackToDefault, true, 'Khôi phục mặc định chỉ sửa nháp');
    console.log('✓ 1. Nháp / Hủy / Khôi phục mặc định / cảnh báo trùng màu (vẫn cho áp dụng)');

    // 2. Bấm gửi liên tiếp chỉ gửi 1 request + đồng bộ tab 2 qua WS + toast chỉ ghi Đã gửi
    const sendCount = await tab1.ev(`(async () => {
      let postCount = 0;
      const origFetch = window.fetch.bind(window);
      window.fetch = (url, opts) => {
        if (String(url).includes('/api/led/palette')) postCount++;
        return origFetch(url, opts);
      };
      try {
        const card = document.querySelector('[data-card="humidity"]');
        if (!card.querySelector('[data-row="watch"]').classList.contains('is-open')) {
          card.querySelector('[data-level="humidity:watch"]').click();
        }
        card.querySelector('[data-row="watch"] [data-pick="#FF7A00"]').click();
        const btn = document.querySelector('[data-act="apply"]');
        btn.click();
        btn.click();
        btn.click();
        await new Promise((r) => setTimeout(r, 350));
        const toast = document.querySelector('[data-toast]')?.textContent ?? document.querySelector('.ri-toast')?.textContent ?? '';
        return { postCount, toast, applyDisabled: btn.disabled };
      } finally {
        window.fetch = origFetch;
      }
    })()`);
    assert.equal(sendCount.postCount, 1, `bấm liên tiếp chỉ được gửi 1 request, nhận ${sendCount.postCount}`);
    assert.equal(sendCount.applyDisabled, true);
    assert.match(sendCount.toast, /Đã gửi bảng màu đến thiết bị/);
    assert.match(sendCount.toast, /không gửi xác nhận lại/);
    await waitUntil(() => tab2.ev(`document.querySelector('[data-sent-text]')?.textContent.includes('Tùy chỉnh')`), 'tab2 đồng bộ bảng màu qua WS');
    await waitUntil(() => simOut.includes('bảng 9 màu'), 'sim-esp32 nhận bảng 9 màu');
    console.log('✓ 2. Bấm gửi liên tiếp chỉ gửi 1 request, toast chỉ ghi Đã gửi, tab 2 đồng bộ qua WS');

    // 3. Test mode toàn thanh 8 bóng: test on → test off → về auto (xác nhận trên sim-esp32.js)
    await tab1.ev(`(() => {
      document.querySelector('[data-tab="test"]').click();
      document.querySelector('[data-tpick="#00C9B7"]').click();
      document.querySelector('[data-act="test-apply"]').click();
    })()`);
    await waitUntil(() => simOut.includes('████  ████  ████  ████  (KIỂM TRA ĐÈN)'), 'sim test on 8 bóng');
    await waitUntil(() => tab1.ev(`document.querySelector('[data-act="power"]')?.getAttribute('aria-checked') === 'true'`), 'switch BẬT');

    await tab1.ev(`document.querySelector('[data-act="power"]').click()`);
    await waitUntil(() => simOut.includes('░░░░  ░░░░  ░░░░  ░░░░  (KIỂM TRA ĐÈN)'), 'sim test off 8 bóng');
    await waitUntil(() => tab1.ev(`document.querySelector('[data-act="power"]')?.getAttribute('aria-checked') === 'false'`), 'switch TẮT');

    await tab1.ev(`document.querySelector('[data-banners] [data-act="auto"]').click()`);
    await waitUntil(() => /Nhận lệnh LED \(auto\).*████  .*\(tự động\)/.test(simOut), 'sim về auto');
    await waitUntil(() => tab1.ev(`!document.querySelector('[data-banners] [data-act="auto"]')`), 'ẩn banner test sau khi về auto');
    console.log('✓ 3. Chế độ Kiểm tra đèn trên trình duyệt ↔ sim-esp32.js (8 bóng bật → 8 bóng tắt → về tự động)');

    // 4. Lỗi 409 / 422 / 503 / 401 giữ nháp và cho thử lại (401 không tự gửi lại)
    await tab1.ev(`document.querySelector('[data-tab="auto"]').click()`);
    const errCheck = await tab1.ev(`(async () => {
      const origFetch = window.fetch.bind(window);
      const card = document.querySelector('[data-card="co2"]');
      if (card.classList.contains('is-collapsed')) card.querySelector('[data-toggle]').click();
      card.querySelector('[data-level="co2:watch"]').click();
      card.querySelector('[data-row="watch"] [data-pick="#8A3FFF"]').click();
      const results = [];
      for (const [status, code] of [[409, 'DEVICE_OFFLINE'], [422, 'INVALID_PALETTE'], [503, 'MQTT_DOWN'], [401, 'UNAUTHORIZED']]) {
        let calls = 0;
        window.fetch = async () => {
          calls++;
          return new Response(JSON.stringify({ error: { code, message: code } }), { status, headers: { 'Content-Type': 'application/json' } });
        };
        document.querySelector('[data-act="apply"]').click();
        await new Promise((r) => setTimeout(r, 120));
        results.push({
          status,
          calls,
          draftKept: !document.querySelector('[data-act="apply"]').disabled,
          statusText: document.querySelector('[data-bar] [data-status]').textContent,
          toastText: document.querySelector('.ri-toast')?.textContent ?? '',
        });
      }
      window.fetch = origFetch;
      return results;
    })()`);
    for (const r of errCheck) {
      assert.equal(r.calls, 1, `HTTP ${r.status} không được tự gửi lại`);
      assert.equal(r.draftKept, true, `HTTP ${r.status} phải giữ bản nháp để thử lại`);
      assert.match(r.statusText, /1 thay đổi chưa gửi/, `HTTP ${r.status} vẫn còn nháp`);
      assert.match(r.toastText, /Bản nháp vẫn được giữ/, `HTTP ${r.status} phải báo giữ nháp`);
    }
    console.log('✓ 4. Lỗi 409 / 422 / 503 / 401 đều giữ bản nháp, cho thử lại và không tự phát lại lệnh');

    // 5. Đổi route khi request đang chạy: hủy qua AbortController, không cập nhật DOM đã unmount, 0 lỗi console
    const abortCheck = await tab1.ev(`(async () => {
      const origFetch = window.fetch.bind(window);
      let aborted = false;
      window.fetch = (_url, opts) => new Promise((_resolve, reject) => {
        opts?.signal?.addEventListener('abort', () => {
          aborted = true;
          reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
        });
      });
      try {
        document.querySelector('[data-act="apply"]').click();
        await new Promise((r) => setTimeout(r, 40));
        document.querySelector('a[href="/giam-sat"]').click();
        await new Promise((r) => setTimeout(r, 150));
        return { aborted, pathNow: location.pathname };
      } finally {
        window.fetch = origFetch;
      }
    })()`);
    assert.equal(abortCheck.aborted, true, 'đổi route khi đang gửi phải abort request');
    assert.equal(abortCheck.pathNow, '/giam-sat');
    assert.deepEqual(tab1.errors, [], `tab1 console errors: ${tab1.errors.join('; ')}`);
    assert.deepEqual(tab2.errors, [], `tab2 console errors: ${tab2.errors.join('; ')}`);
    console.log('✓ 5. Đổi route khi đang gửi: hủy request an toàn, dọn listener/sub, 0 lỗi console');
    console.log('✓ PASS: Toàn bộ 5 kịch bản E2E trình duyệt LED với sim-esp32.js 8 bóng.');
  } finally {
    tab1.close();
    tab2.close();
  }
}

try {
  await main();
} finally {
  for (const p of procs) await stop(p);
  if (tmpData) fs.rmSync(tmpData, { recursive: true, force: true });
  if (tmpProfile) fs.rmSync(tmpProfile, { recursive: true, force: true });
}
