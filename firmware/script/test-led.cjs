#!/usr/bin/env node
'use strict';

// Biên dịch và chạy các bộ kiểm thử C++ cho LED, MQ-135 và DHT22 trên máy tính bằng g++.
// Không cần cắm board ESP32. Dừng ngay khi có lỗi biên dịch hoặc lỗi kiểm thử.
//
// Cách dùng:
//   node firmware/script/test-led.cjs          chạy test LED, MQ-135 và DHT22
//   node firmware/script/test-led.cjs --led    chỉ chạy 2 bộ test LED
//   node firmware/script/test-led.cjs --help   xem hướng dẫn

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const FIRMWARE_DIR = path.resolve(__dirname, '..');
const BUILD_DIR = path.join(FIRMWARE_DIR, 'build');
const EXT = process.platform === 'win32' ? '.exe' : '';

function printHelp() {
  console.log('Cách dùng: node firmware/script/test-led.cjs [--led] [--help]');
  console.log('  (mặc định)  biên dịch và chạy 2 bộ test LED, 2 bộ MQ-135 và 1 bộ DHT22');
  console.log('  --led       chỉ chạy 2 bộ test LED (led_logic_test, led_strip_test)');
  console.log('Biến môi trường tùy chọn: ARDUINO_JSON_INCLUDE (trỏ tới thư mục chứa ArduinoJson.h)');
}

function findArduinoJsonInclude() {
  const candidates = [
    process.env.ARDUINO_JSON_INCLUDE,
    path.join(os.homedir(), 'Documents', 'Arduino', 'libraries', 'ArduinoJson', 'src'),
    path.join(os.homedir(), 'Arduino', 'libraries', 'ArduinoJson', 'src'),
  ].filter(Boolean);
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'ArduinoJson.h'))) return dir;
  }
  console.error('Lỗi: không tìm thấy ArduinoJson.h. Cài thư viện ArduinoJson v7 trong Arduino IDE ' +
    'hoặc đặt biến ARDUINO_JSON_INCLUDE tới thư mục src/ của ArduinoJson.');
  process.exit(2);
}

function run(cmd, args, label) {
  console.log(`▸ ${label}`);
  try {
    execFileSync(cmd, args, { cwd: FIRMWARE_DIR, stdio: 'inherit' });
  } catch (err) {
    console.error(`THẤT BẠI tại bước: ${label}`);
    process.exit(err.status || 1);
  }
}

function main() {
  const args = process.argv.slice(2);
  let ledOnly = false;
  for (const arg of args) {
    if (arg === '--help' || arg === '-h') {
      printHelp();
      process.exit(0);
    } else if (arg === '--led') {
      ledOnly = true;
    } else {
      console.error(`Tham số không hợp lệ: ${arg} (xem --help)`);
      process.exit(2);
    }
  }

  const arduinoJsonDir = findArduinoJsonInclude();
  fs.mkdirSync(BUILD_DIR, { recursive: true });

  const commonFlags = ['-std=c++11', '-Wall', '-Wextra', '-Werror', '-pedantic'];
  const suites = [
    {
      name: 'led-logic-test',
      compile: [...commonFlags, '-Iinclude', '-isystem', arduinoJsonDir, 'src/led_logic.cpp', 'test/led_logic_test.cpp'],
    },
    {
      name: 'led-strip-test',
      compile: [...commonFlags, '-Itest/stubs', '-Iinclude', '-isystem', arduinoJsonDir, 'src/led_logic.cpp', 'src/led_strip.cpp', 'test/led_strip_test.cpp'],
    },
  ];

  if (!ledOnly) {
    suites.push(
      {
        name: 'mq135-test',
        compile: [...commonFlags, '-Iinclude', 'src/mq135_algorithm.cpp', 'test/mq135_test.cpp'],
      },
      {
        name: 'mq135-sensor-test',
        compile: [...commonFlags, '-Itest/stubs', '-Iinclude', 'src/mq135_algorithm.cpp', 'src/mq135_sensor.cpp', 'test/mq135_sensor_test.cpp'],
      },
      {
        name: 'dht22-sensor-test',
        compile: [...commonFlags, '-Itest/stubs', '-Iinclude', 'src/dht22_sensor.cpp', 'test/dht22_sensor_test.cpp'],
      },
    );
  }

  for (const suite of suites) {
    const outFile = path.join('build', `${suite.name}${EXT}`);
    run('g++', [...suite.compile, '-o', outFile], `Biên dịch ${suite.name}`);
    run(path.join(FIRMWARE_DIR, outFile), [], `Chạy ${suite.name}`);
  }
  console.log(`✓ Hoàn tất ${suites.length}/${suites.length} bộ kiểm thử C++.`);
}

main();
