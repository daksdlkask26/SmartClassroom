#!/usr/bin/env node
'use strict';

// Sinh firmware/include/portal_page.h từ design/prototypes/portal-wifi.head.html (giao diện portal, ID 10).
// Sửa giao diện ở file .html rồi chạy: node firmware/script/make-portal-header.cjs

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const source = path.join(ROOT, 'design', 'prototypes', 'portal-wifi.head.html');
const target = path.join(ROOT, 'firmware', 'include', 'portal_page.h');

const html = fs.readFileSync(source, 'utf8');
if (html.includes(')PORTAL"')) {
  console.error('Lỗi: file nguồn chứa chuỗi đóng )PORTAL" nên không nhúng được.');
  process.exit(1);
}

fs.writeFileSync(target, `#pragma once

// FILE SINH TỰ ĐỘNG, KHÔNG SỬA TAY. Nguồn: design/prototypes/portal-wifi.head.html
// Sinh lại: node firmware/script/make-portal-header.cjs
// CSS và JavaScript chèn vào <head> của trang WiFiManager (ID 10).
#include <Arduino.h>

namespace portal_page {

const char kHead[] PROGMEM = R"PORTAL(${html})PORTAL";

} // namespace portal_page
`);
console.log(`Đã ghi ${path.relative(ROOT, target)} (${Buffer.byteLength(html)} byte)`);
