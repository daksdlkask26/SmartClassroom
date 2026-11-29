#!/usr/bin/env node
'use strict';

// Gom code firmware thành một thư mục sketch để mở bằng Arduino IDE và nạp lên ESP32.
//
//   src/*.cpp + include/*.h  --->  smartclassroom/   (Git bỏ qua thư mục này)
//   src/main.cpp             --->  smartclassroom/smartclassroom.ino
//
// Arduino IDE chỉ mở được thư mục phẳng có file .ino trùng tên thư mục, còn repo tách
// src/ và include/. Script này lo phần chuyển đổi, chạy giống nhau trên Windows, Linux, macOS.
//
// Cách dùng:  node firmware/script/sync-sketch.cjs [--force]
//   --force  ghi đè kể cả khi file trong smartclassroom/ đã bị sửa tay

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const FIRMWARE_DIR = path.resolve(__dirname, '..');
const SRC_DIR = path.join(FIRMWARE_DIR, 'src');
const INCLUDE_DIR = path.join(FIRMWARE_DIR, 'include');
const SKETCH_NAME = 'smartclassroom';
const OUT_DIR = path.join(FIRMWARE_DIR, SKETCH_NAME);

const MANIFEST_NAME = '.sync-manifest.json';
const NOTICE_NAME = 'KHONG_SUA_O_DAY.txt';
const BUILD_INFO_NAME = 'build_info.h';
const SECRETS_NAME = 'secrets.h';
const SECRETS_EXAMPLE_NAME = 'secrets.example.h';
const MAIN_SOURCE = 'main.cpp';
const SOURCE_EXTENSIONS = new Set(['.cpp', '.c', '.h', '.hpp']);

function fail(message) {
  console.error(`Lỗi: ${message}`);
  process.exit(1);
}

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function parseArgs(argv) {
  const options = { force: false };
  for (const arg of argv) {
    if (arg === '--force') options.force = true;
    else if (arg === '-h' || arg === '--help') {
      console.log('Cách dùng: node firmware/script/sync-sketch.cjs [--force]');
      console.log('  --force  ghi đè kể cả khi file trong smartclassroom/ đã bị sửa tay');
      process.exit(0);
    } else fail(`tham số không hợp lệ: ${arg} (xem --help)`);
  }
  return options;
}

// Đọc một thư mục phẳng. Thư mục con làm hỏng bố cục phẳng mà Arduino cần, nên báo lỗi thay vì bỏ qua.
function listFlat(dir) {
  if (!fs.existsSync(dir)) fail(`không thấy thư mục ${dir}`);
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    if (entry.isDirectory()) {
      fail(`${path.relative(FIRMWARE_DIR, path.join(dir, entry.name))}/ là thư mục con. ` +
        'src/ và include/ phải để phẳng (Arduino cần mọi file cùng một cấp).');
    }
    if (SOURCE_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) files.push(entry.name);
  }
  return files.sort();
}

function git(args) {
  try {
    return execFileSync('git', args, {
      cwd: FIRMWARE_DIR,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return null;
  }
}

function two(n) {
  return String(n).padStart(2, '0');
}

// Mã commit, thêm "-dirty" nếu thư mục firmware có thay đổi chưa commit, kèm giờ dựng.
function buildId() {
  const head = git(['rev-parse', '--short', 'HEAD']);
  const changes = git(['status', '--porcelain', '--', '.']);
  const commit = head ? head + (changes ? '-dirty' : '') : 'nogit';
  const now = new Date();
  const stamp = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())} ` +
    `${two(now.getHours())}:${two(now.getMinutes())}`;
  return `${commit} ${stamp}`;
}

function notice() {
  return [
    'THU MUC NAY DO firmware/script/sync-sketch.cjs SINH RA. KHONG SUA FILE O DAY.',
    '',
    'Sua code o firmware/src va firmware/include, roi chay lai script:',
    '  Linux / macOS : firmware/script/sync.sh',
    '  Windows       : firmware\\script\\sync.bat',
    '  hoac          : node firmware/script/sync-sketch.cjs',
    '',
    'Moi lan chay lai, cac file o day bi ghi de bang ban trong src va include.',
    'Thu muc nay duoc Git bo qua (.gitignore), nen sua o day se MAT, khong co dau vet.',
    '',
  ].join('\n');
}

// Lập danh sách file sẽ có trong smartclassroom/: tên file đích -> nội dung.
function buildPlan() {
  const plan = new Map();
  const origin = new Map();

  function add(targetName, content, source) {
    if (plan.has(targetName)) {
      fail(`trùng tên file "${targetName}" giữa ${origin.get(targetName)} và ${source}. ` +
        'Đổi tên một trong hai.');
    }
    plan.set(targetName, content);
    origin.set(targetName, source);
  }

  const srcFiles = listFlat(SRC_DIR);
  if (!srcFiles.includes(MAIN_SOURCE)) fail(`thiếu src/${MAIN_SOURCE}`);
  for (const name of srcFiles) {
    const content = fs.readFileSync(path.join(SRC_DIR, name));
    // Arduino yêu cầu file chính có đuôi .ino và trùng tên thư mục.
    add(name === MAIN_SOURCE ? `${SKETCH_NAME}.ino` : name, content, `src/${name}`);
  }

  for (const name of listFlat(INCLUDE_DIR)) {
    if (name === SECRETS_EXAMPLE_NAME) continue;
    if (name === BUILD_INFO_NAME) fail(`include/${BUILD_INFO_NAME} bị trùng tên với file do script sinh ra`);
    add(name, fs.readFileSync(path.join(INCLUDE_DIR, name)), `include/${name}`);
  }

  if (!plan.has(SECRETS_NAME)) {
    fail(`chưa có include/${SECRETS_NAME}. Sao chép include/${SECRETS_EXAMPLE_NAME} thành ` +
      `include/${SECRETS_NAME} rồi điền WiFi và tài khoản HiveMQ (file này Git bỏ qua).`);
  }

  add(BUILD_INFO_NAME, Buffer.from(`#pragma once\n#define BUILD_ID "${buildId()}"\n`), '(sinh tự động)');
  add(NOTICE_NAME, Buffer.from(notice()), '(sinh tự động)');
  return plan;
}

function readManifest() {
  const file = path.join(OUT_DIR, MANIFEST_NAME);
  if (!fs.existsSync(file)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return parsed && typeof parsed.files === 'object' && parsed.files ? parsed.files : {};
  } catch {
    return {};
  }
}

// File do script sinh ra mà nội dung hiện tại khác lúc sinh: có người đã sửa tay.
function findHandEdits(manifest) {
  const edited = [];
  for (const [name, hash] of Object.entries(manifest)) {
    const file = path.join(OUT_DIR, name);
    if (fs.existsSync(file) && sha256(fs.readFileSync(file)) !== hash) edited.push(name);
  }
  return edited.sort();
}

// Điền WiFi/HiveMQ còn trống thì firmware chạy được nhưng không kết nối. Chỉ báo tên trường, không in giá trị.
function warnEmptySecrets(plan) {
  const text = plan.get(SECRETS_NAME).toString('utf8');
  const empty = ['wifiSsid', 'mqttHost', 'mqttUsername', 'mqttPassword']
    .filter((field) => new RegExp(`${field}\\[\\]\\s*=\\s*""`).test(text));
  if (empty.length > 0) {
    console.warn(`Cảnh báo: include/${SECRETS_NAME} còn trống: ${empty.join(', ')}. ` +
      'Firmware sẽ không kết nối được.');
  }
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const plan = buildPlan();
  warnEmptySecrets(plan);

  const manifest = readManifest();
  const edited = findHandEdits(manifest);
  if (edited.length > 0 && !options.force) {
    console.error(`Lỗi: các file trong ${SKETCH_NAME}/ đã bị sửa tay:`);
    for (const name of edited) console.error(`  - ${name}`);
    console.error('Chạy lại script sẽ ghi đè và MẤT các thay đổi đó. Hãy chép thay đổi về firmware/src ' +
      'hoặc firmware/include trước, hoặc dùng --force để bỏ qua.');
    process.exit(1);
  }

  fs.mkdirSync(OUT_DIR, { recursive: true });

  const counts = { created: 0, updated: 0, unchanged: 0, removed: 0 };
  const newManifest = {};
  for (const [name, content] of plan) {
    const file = path.join(OUT_DIR, name);
    const current = fs.existsSync(file) ? fs.readFileSync(file) : null;
    if (current && current.equals(content)) counts.unchanged += 1;
    else {
      fs.writeFileSync(file, content);
      if (current) counts.updated += 1;
      else counts.created += 1;
    }
    newManifest[name] = sha256(content);
  }

  // File từng sinh ra nhưng nguồn đã bị xoá hoặc đổi tên: dọn đi để không còn file mồ côi.
  for (const name of Object.keys(manifest)) {
    if (plan.has(name)) continue;
    const file = path.join(OUT_DIR, name);
    if (fs.existsSync(file)) {
      fs.unlinkSync(file);
      counts.removed += 1;
    }
  }

  fs.writeFileSync(path.join(OUT_DIR, MANIFEST_NAME), `${JSON.stringify({ files: newManifest }, null, 2)}\n`);

  // Giữ nguyên mọi thứ không phải do script sinh (như sketch.json lưu board và cổng của Arduino IDE).
  const strangers = fs.readdirSync(OUT_DIR)
    .filter((name) => !name.startsWith('.') && !plan.has(name));

  console.log(`Đã gom firmware vào ${path.relative(process.cwd(), OUT_DIR) || OUT_DIR}`);
  console.log(`  mới ${counts.created} · cập nhật ${counts.updated} · không đổi ${counts.unchanged} · xoá ${counts.removed}`);
  if (strangers.length > 0) console.log(`  file lạ (không đụng tới): ${strangers.join(', ')}`);
  console.log(`Mở bằng Arduino IDE: ${path.join(OUT_DIR, `${SKETCH_NAME}.ino`)}`);
}

main();
