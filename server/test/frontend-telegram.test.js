// Trang Telegram phía trình duyệt: hiển thị tin bot an toàn, và các hàm thuần của khu quản lý người nhận.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ApiError } from '../../frontend/js/core/api.js';
import { lineToHtml, lineToPlain } from '../../frontend/js/core/bot-preview.js';
import {
  CHAT_ID, countdown, displayName, failureKind, readToken, remainingRatio, saveToken, SOON_MS, TOKEN_KEY,
} from '../../frontend/js/core/telegram-admin.js';

const NBSP = ' ';

test('lineToHtml: <b> thành <strong>, emoji aria-hidden, số và đơn vị / mức không bị ngắt dòng', () => {
  const html = lineToHtml('<b>Độ ẩm</b>: 64,5 % → 🟢 TỐT');
  assert.match(html, /<strong>Độ ẩm<\/strong>/);
  assert.match(html, /64,5 %/);
  assert.match(html, /<span aria-hidden="true">🟢<\/span> TỐT/);
  // hai vế của mũi tên là hai cụm không ngắt: chỉ ngắt được ở mũi tên
  assert.equal((html.match(/class="ri-tgchat__nw"/g) ?? []).length >= 2, true);
  assert.match(lineToHtml('🟡 CẦN CHÚ Ý · Cao hơn mức 20–30 °C'), /CẦN CHÚ Ý/);
  assert.match(lineToHtml('Cập nhật lúc 14:30'), /<span class="ri-tgchat__nw">14:30<\/span>/);
  assert.equal(lineToHtml('Chưa có số liệu từ thiết bị.'), 'Chưa có số liệu từ thiết bị.');
});

test('lineToHtml: MỌI ký tự khác ngoài <b> bị thoát — không chèn được mã từ tên người dùng hay chữ lạ', () => {
  for (const evil of [
    '<img src=x onerror=alert(1)>', '<script>alert(1)</script>', '"><svg onload=alert(1)>', "' onmouseover='x", '<b onclick=alert(1)>x</b>',
    '&lt;b&gt;', '<b><img src=x onerror=alert(1)></b>',
  ]) {
    const html = lineToHtml(evil);
    // chỉ còn thẻ do CHÍNH hàm này tạo (strong, span): bỏ chúng đi thì không được còn ký tự < hay > nào
    const rest = html.replace(/<\/?(?:strong|span)(?: [a-z-]+="[a-z-]+")?>/g, '');
    assert.ok(!/[<>]/.test(rest), `${evil} → ${html}`);
  }
  assert.equal(lineToHtml('<script>x</script>'), '&lt;script&gt;x&lt;/script&gt;');
  assert.equal(lineToHtml('a & b'), 'a &amp; b');
});

test('lineToPlain: bỏ thẻ <b> cho nhãn của trình đọc màn hình', () => {
  assert.equal(lineToPlain('<b>Độ ẩm</b>: 64,5 %'), 'Độ ẩm: 64,5 %');
});

test('chat ID nhập vào: chỉ chữ số, 1–20 ký tự', () => {
  for (const ok of ['1', '482916037', '1'.repeat(20)]) assert.ok(CHAT_ID.test(ok), ok);
  for (const bad of ['', 'abc', '12 3', '-123', '1'.repeat(21), '１２３', '1e5', '@thanh']) assert.ok(!CHAT_ID.test(bad), bad);
});

test('failureKind: mã lỗi của API → loại lỗi để hiện đúng câu chữ', () => {
  const e = (status, code) => new ApiError(status, code, 'x');
  assert.equal(failureKind(e(403, 'FORBIDDEN'), { listing: true }), 'locked');
  assert.equal(failureKind(e(404, 'NOT_FOUND'), { listing: true }), 'off'); // plugin tắt: không có /api/telegram
  assert.equal(failureKind(e(404, 'NOT_FOUND')), 'gone');                    // xoá / tạm dừng người không còn trong danh sách
  assert.equal(failureKind(e(404, 'NO_PENDING')), 'none');
  assert.equal(failureKind(e(409, 'ALREADY_REGISTERED')), 'dup');
  assert.equal(failureKind(e(409, 'LIMIT')), 'cap');
  assert.equal(failureKind(e(400, 'BAD_REQUEST')), 'format');
  assert.equal(failureKind(e(429, 'TOO_MANY_REQUESTS')), 'tooMany');
  assert.equal(failureKind(e(0, 'NETWORK')), 'network');
  assert.equal(failureKind(e(500, 'INTERNAL')), 'other');
  assert.equal(failureKind(new Error('x')), 'other');
});

test('countdown: phút giây còn lại, "sắp hết hạn" dưới 5 phút, hết hạn thì về 0 (không âm)', () => {
  const t0 = Date.parse('2026-11-26T07:00:00.000Z');
  const exp = new Date(t0 + 21 * 60_000 + 3_000).toISOString();
  assert.deepEqual(countdown(exp, t0), { ms: 21 * 60_000 + 3_000, m: 21, s: 3, soon: false, expired: false });
  const soon = countdown(exp, t0 + 17 * 60_000);
  assert.deepEqual([soon.m, soon.s, soon.soon, soon.expired], [4, 3, true, false]);
  assert.equal(countdown(exp, t0 + 21 * 60_000 + 3_000).expired, true);
  const past = countdown(exp, t0 + 99 * 60_000);
  assert.deepEqual([past.ms, past.m, past.s, past.expired], [0, 0, 0, true]);
  assert.equal(SOON_MS, 5 * 60_000);
});

test('remainingRatio: 0–1 trên tổng thời gian chờ', () => {
  assert.equal(remainingRatio(30 * 60_000, 30), 1);
  assert.equal(remainingRatio(15 * 60_000, 30), 0.5);
  assert.equal(remainingRatio(-5, 30), 0);
  assert.equal(remainingRatio(999 * 60_000, 30), 1);
});

test('displayName: ghi chú của quản trị viên → tên Telegram → @username → câu "chưa có tên"', () => {
  assert.equal(displayName({ label: 'Cô Lan', name: 'Nguyễn Thị Lan', username: 'colan' }, '?'), 'Cô Lan');
  assert.equal(displayName({ label: '', name: 'Nguyễn Thị Lan', username: 'colan' }, '?'), 'Nguyễn Thị Lan');
  assert.equal(displayName({ name: '', username: 'colan' }, '?'), '@colan');
  assert.equal(displayName({ name: '', username: null }, 'Người dùng chưa có tên'), 'Người dùng chưa có tên');
  assert.equal(displayName(null, '?'), '?');
});

test('mã quản trị chỉ giữ trong sessionStorage (mất khi đóng tab); lưu rỗng thì xoá; trình duyệt chặn lưu trữ không gây lỗi', () => {
  const mem = new Map();
  const storage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v), removeItem: (k) => mem.delete(k) };
  assert.equal(readToken(storage), null);
  saveToken('abc', storage);
  assert.equal(mem.get(TOKEN_KEY), 'abc');
  assert.equal(readToken(storage), 'abc');
  saveToken('', storage);
  assert.equal(readToken(storage), null);
  const blocked = { getItem() { throw new Error('chặn'); }, setItem() { throw new Error('chặn'); }, removeItem() { throw new Error('chặn'); } };
  assert.equal(readToken(blocked), null);
  assert.doesNotThrow(() => saveToken('x', blocked));
  assert.equal(readToken(undefined), null);
  assert.ok(NBSP.length === 1);
});
