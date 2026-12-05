#!/usr/bin/env node
// Giả lập ESP32 của hộp đo: gửi telemetry + status (kèm LWT), nhận led/cmd và vẽ 8 bóng trong terminal.
//
//   npm run sim                                   kịch bản bình thường, 30 giây/bản tin
//   npm run sim -- --interval 3                   gửi nhanh để phát triển
//   npm run sim -- --scenario humid-high
//   npm run sim -- --no-levels                    không gửi `levels` (thử backend tự tính mức)
//   npm run sim -- --count 5                      gửi 5 bản tin rồi thoát
//   npm run sim -- --from-env --allow-remote --device sc-test --count 3
//
// Trong lúc chạy, bấm phím để đổi kịch bản (xem danh sách in ra khi khởi động), q để thoát.
// Mặc định nối broker cục bộ. --from-env đọc MQTT_* từ server/.env, --allow-remote cho phép broker từ xa.
import { parseArgs } from 'node:util';
import mqtt from 'mqtt';
import { loadConfig, loadEnvFile, readContract } from '../src/config.js';
import { computeLevels } from '../src/core/levels.js';
import { BAD_PAYLOADS, SCENARIOS, createSimDevice } from './sim/device.js';
import { drawLeds as formatLeds } from './sim/led-display.js';

const contract = readContract();
const { values: args } = parseArgs({
  options: {
    url: { type: 'string' },
    user: { type: 'string' },
    pass: { type: 'string' },
    device: { type: 'string' },
    interval: { type: 'string', default: String(contract.timing.intervalS) },
    'fast-max-s': { type: 'string', default: String(contract.timing.fastIntervalMaxS ?? 900) },
    scenario: { type: 'string', default: 'normal' },
    count: { type: 'string' },
    'no-levels': { type: 'boolean', default: false },
    'from-env': { type: 'boolean', default: false },
    'allow-remote': { type: 'boolean', default: false },
  },
});

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
let broker = { url: args.url ?? 'mqtt://localhost:1883', username: args.user, password: args.pass };
let deviceId = args.device ?? contract.deviceId;
let brokerAddress;
try {
  if (args['from-env']) {
    if (['url', 'user', 'pass'].some((key) => args[key] !== undefined)) {
      throw new Error('Dùng --from-env hoặc các tham số --url / --user / --pass.');
    }
    loadEnvFile();
    const { MQTT_URL, MQTT_USER, MQTT_PASS, DEVICE_ID } = process.env;
    const config = loadConfig({ contract, env: { MQTT_URL, MQTT_USER, MQTT_PASS, DEVICE_ID: args.device ?? DEVICE_ID } });
    broker = config.mqtt;
    deviceId = config.deviceId;
  }
  const { protocol, host, hostname } = new URL(broker.url);
  if (!LOCAL_HOSTS.has(hostname) && !args['allow-remote']) {
    throw new Error('Cần --allow-remote để gửi dữ liệu giả lên broker từ xa.');
  }
  brokerAddress = `${protocol}//${host}`;
} catch (err) {
  console.error(err.code === 'ERR_INVALID_URL' ? 'URL broker MQTT không hợp lệ.' : err.message);
  process.exit(2);
}

const defaultIntervalS = contract.timing.intervalS ?? 30;
let intervalMs = Math.max(0.5, Number(args.interval)) * 1000;
const fastMaxS = Number(args['fast-max-s']);
const fastMaxMs = (Number.isFinite(fastMaxS) && fastMaxS > 0 ? fastMaxS : (contract.timing.fastIntervalMaxS ?? 900)) * 1000;
const allowedIntervalsS = new Set(contract.timing.intervalOptionsS ?? [5, 10, 15, 20, 30, 60]);
const maxCount = args.count ? Number(args.count) : Infinity;
const topic = Object.fromEntries(
  Object.entries(contract.topics).map(([k, t]) => [k, t.replace('{deviceId}', deviceId)]),
);
const sim = createSimDevice({ contract, withLevels: !args['no-levels'] });
sim.setScenario(SCENARIOS[args.scenario] && !['pause', 'offline', 'bad', 'burst'].includes(args.scenario) ? args.scenario : 'normal');

// ---------- Hiển thị ----------
const tty = process.stdout.isTTY;
const time = () => new Date().toLocaleTimeString('vi-VN', { hour12: false });
const say = (msg) => console.log(`${time()}  ${msg}`);

let led = { mode: 'auto', palette: structuredClone(contract.led.defaultPalette), test: null };
let lastLevels = { temperature: null, humidity: null, co2: null };

function drawLeds() {
  return formatLeds({ contract, led, lastLevels, connected: Boolean(client?.connected), tty });
}

function printHelp() {
  console.log('\nPhím đổi kịch bản:');
  for (const [name, s] of Object.entries(SCENARIOS)) console.log(`  ${s.key}  ${name.padEnd(11)} ${s.label}`);
  console.log('  ?  in lại danh sách này');
  console.log('  q  thoát (như rút điện: broker gửi LWT ngoại tuyến)\n');
}

// ---------- MQTT ----------
let client = null;
let timer = null;
let fastRevertTimer = null;
let paused = false;
let sent = 0;

function publishTelemetry() {
  if (!client?.connected || paused) return;
  const msg = sim.next();
  lastLevels = msg.levels ?? computeLevels(contract, msg); // --no-levels: vẫn tự tính để vẽ đèn
  client.publish(topic.telemetry, JSON.stringify(msg), { qos: 0 });
  sent++;
  const f = (v, u) => (v === null ? '—' : `${v}${u}`);
  say(`#${msg.seq} ${f(msg.temperature, '°C')} ${f(msg.humidity, '%')} ${f(msg.co2, 'ppm')}  ${drawLeds()}`);
  if (sent >= maxCount) quit(false);
}

function connect() {
  client = mqtt.connect(broker.url, {
    clientId: `${deviceId}-sim`,
    username: broker.username,
    password: broker.password,
    clean: true,
    keepalive: 15,
    reconnectPeriod: 3000,
    will: { topic: topic.status, payload: Buffer.from(JSON.stringify({ v: 1, online: false })), qos: 1, retain: true },
  });

  // status retained: gửi khi vừa kết nối và khi chế độ LED đổi (contract/README.md mục 2.2)
  const publishStatus = () => {
    const status = {
      v: 1, online: true, fw: 'sim-0.1.0', intervalS: Math.round(intervalMs / 1000),
      ssid: 'Phong_A12', rssi: -55 - Math.floor(Math.random() * 15), ledMode: led.mode,
    };
    client.publish(topic.status, JSON.stringify(status), { qos: 0, retain: true });
  };

  client.on('connect', () => {
    say(`Đã kết nối ${brokerAddress} với tên ${deviceId}-sim`);
    publishStatus();
    client.subscribe(topic.ledCmd, { qos: 1 });
    if (topic.configCmd) client.subscribe(topic.configCmd, { qos: 1 });
    clearInterval(timer);
    // Chờ một chút rồi mới gửi telemetry: broker aedes làm mất bản tin retained nếu ngay sau đó
    // có bản tin thường (xem dev-broker.js). HiveMQ không bị, nhưng chờ cũng vô hại.
    setTimeout(() => {
      publishTelemetry();
      clearInterval(timer);
      timer = setInterval(publishTelemetry, intervalMs);
    }, 300);
  });

  client.on('message', (t, payload) => {
    if (topic.configCmd && t === topic.configCmd) {
      let cmd;
      try { cmd = JSON.parse(payload.toString()); } catch { return say('Nhận config/cmd hỏng, bỏ qua'); }
      if (cmd?.v !== 1 || !Number.isInteger(cmd?.intervalS) || !allowedIntervalsS.has(cmd.intervalS)) {
        return say(`Nhận config/cmd không hợp lệ, bỏ qua: ${payload}`);
      }
      const nextMs = cmd.intervalS * 1000;
      const changed = nextMs !== intervalMs;
      intervalMs = nextMs;
      if (timer) {
        clearInterval(timer);
        timer = setInterval(publishTelemetry, intervalMs);
      }
      clearTimeout(fastRevertTimer);
      fastRevertTimer = null;
      if (cmd.intervalS < defaultIntervalS) {
        fastRevertTimer = setTimeout(() => {
          fastRevertTimer = null;
          if (intervalMs === defaultIntervalS * 1000) return;
          intervalMs = defaultIntervalS * 1000;
          if (timer) {
            clearInterval(timer);
            timer = setInterval(publishTelemetry, intervalMs);
          }
          say(`Hết ${Math.round(fastMaxMs / 1000)} giây chế độ gửi nhanh, tự quay về ${defaultIntervalS} giây`);
          if (client?.connected) publishStatus();
        }, fastMaxMs);
        say(`Nhận lệnh đổi chu kỳ gửi: mỗi ${cmd.intervalS} giây (tạm trên RAM, tự về ${defaultIntervalS} giây sau ${Math.round(fastMaxMs / 1000)} giây)`);
      } else {
        say(`Nhận lệnh đổi chu kỳ gửi: mỗi ${cmd.intervalS} giây (tạm trên RAM)`);
      }
      if (changed) publishStatus();
      return;
    }
    if (t !== topic.ledCmd) return;
    let cmd;
    try { cmd = JSON.parse(payload.toString()); } catch { return say('Nhận led/cmd hỏng, bỏ qua'); }
    const prevMode = led.mode;
    if (cmd.mode === 'test') {
      led = { ...led, mode: 'test', test: { on: !!cmd.on, color: cmd.color } };
    } else if (cmd.mode === 'auto') {
      led = { ...led, mode: 'auto', test: null, ...(cmd.palette ? { palette: cmd.palette } : {}) };
    } else return say(`Nhận led/cmd không rõ chế độ: ${payload}`);
    say(`Nhận lệnh LED (${cmd.mode}${cmd.palette ? ', bảng 9 màu, lưu vào flash' : ''})  ${drawLeds()}`);
    if (led.mode !== prevMode) publishStatus();
  });

  client.on('reconnect', () => say('Đang kết nối lại broker…'));
  client.on('error', (err) => {
    if (err.code === 'ECONNREFUSED') say(`Chưa có broker tại ${brokerAddress}.`);
    else say(`Lỗi MQTT: ${err.message}`);
  });
}

// ---------- Kịch bản ----------
async function runScenario(name) {
  if (name === 'pause') {
    paused = true;
    return say('TẠM NGỪNG gửi (vẫn giữ kết nối). Bấm n để gửi lại.');
  }
  if (name === 'offline') {
    if (!client?.connected) return say('Đang ngoại tuyến rồi. Bấm n để kết nối lại.');
    clearInterval(timer);
    client.end(true); // đóng ngay, không gửi DISCONNECT → broker phát LWT
    client = null;
    return say('RỚT MẠNG: đã ngắt đột ngột, broker sẽ gửi LWT {"online":false}. Bấm n để kết nối lại.');
  }
  if (name === 'bad') {
    for (const b of BAD_PAYLOADS) {
      client?.publish(topic.telemetry, b.payload, { qos: 0 });
      say(`Gửi bản tin lỗi: ${b.note}`);
    }
    return;
  }
  if (name === 'burst') {
    say('Gửi dồn 20 bản tin…');
    for (let i = 0; i < 20; i++) {
      publishTelemetry();
      await new Promise((r) => setTimeout(r, 100));
    }
    return;
  }
  paused = false;
  sim.setScenario(name);
  say(`Kịch bản: ${SCENARIOS[name].label}`);
  if (!client) connect();
  else publishTelemetry();
}

function quit(asCrash = true) {
  clearInterval(timer);
  clearTimeout(fastRevertTimer);
  if (client) client.end(asCrash); // q: như rút điện → LWT; --count: thoát êm
  setTimeout(() => process.exit(0), 300);
}

// ---------- Khởi động ----------
console.log(`Giả lập ESP32 "${deviceId}" · mỗi ${intervalMs / 1000} giây · ${args['no-levels'] ? 'không gửi levels' : 'có gửi levels (có khoảng trễ)'}`);
if (process.stdin.isTTY) {
  printHelp();
  process.stdin.setRawMode(true);
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (key) => {
    if (key === 'q' || key === '\u0003') return quit(true);
    const entry = Object.entries(SCENARIOS).find(([, s]) => s.key === key);
    if (entry) runScenario(entry[0]);
    else if (key === '?') printHelp();
  });
}
process.on('SIGINT', () => quit(true));
process.on('SIGTERM', () => quit(true));

connect();
if (['pause', 'offline', 'bad', 'burst'].includes(args.scenario)) {
  setTimeout(() => runScenario(args.scenario), 1000);
} else if (!SCENARIOS[args.scenario]) {
  console.error(`Không có kịch bản "${args.scenario}", dùng "normal".`);
}
