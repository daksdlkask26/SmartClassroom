// Chủ đề giao diện (frontend/js/core/theme.js): mặc định luôn là Sáng · Body (không theo hệ điều hành, DECISIONS mục 9).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readThemePref, resolveTheme, THEME_KEY, THEME_PREFS } from '../../frontend/js/core/theme.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const fakeStorage = (value) => ({ getItem: (k) => (k === THEME_KEY ? value : null) });

test('chủ đề: mặc định luôn là Sáng (body), chỉ chuyển Tối (lid) khi người dùng chọn', () => {
  assert.deepEqual(THEME_PREFS, ['body', 'lid']);
  assert.equal(resolveTheme('body'), 'body');
  assert.equal(resolveTheme('lid'), 'lid');
  assert.equal(resolveTheme('system'), 'body');
  assert.equal(resolveTheme(null), 'body');
  assert.equal(resolveTheme('lạ'), 'body');
});

test('chủ đề: đọc lựa chọn đã lưu; chưa chọn / giá trị lạ / bộ nhớ lỗi → Sáng (body)', () => {
  assert.equal(readThemePref(fakeStorage('lid')), 'lid');
  assert.equal(readThemePref(fakeStorage('body')), 'body');
  assert.equal(readThemePref(fakeStorage(null)), 'body');
  assert.equal(readThemePref(fakeStorage('system')), 'body');
  assert.equal(readThemePref(fakeStorage('dark')), 'body');
  assert.equal(readThemePref({ getItem() { throw new Error('chế độ riêng tư'); } }), 'body');
  assert.equal(readThemePref(null), 'body');
});

test('chủ đề: script đầu <head> của index.html mặc định Sáng và ép Sáng trên /dang-nhap, /dang-ky', () => {
  const html = fs.readFileSync(path.join(ROOT, 'frontend/index.html'), 'utf8');
  assert.ok(html.includes(`localStorage.getItem('${THEME_KEY}')`), 'cùng khóa localStorage');
  assert.ok(!html.includes('prefers-color-scheme'), 'không theo hệ điều hành nữa');
  assert.ok(/dang-nhap\|dang-ky/.test(html), 'ép Sáng trên trang xác thực');
  assert.ok(/!isAuth && p === 'lid' \? 'lid' : 'body'/.test(html), 'cùng luật chọn chủ đề');
  assert.ok(!/<html[^>]*data-theme=/.test(html), 'không cố định data-theme trên <html>');
});
