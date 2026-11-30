import { test } from 'node:test';
import assert from 'node:assert/strict';
import { historyMetric, historyPath, historyRange, vietnamDate } from '../../frontend/js/core/history.js';

const now = Date.parse('2026-11-29T18:43:00Z'); // 01:43 ngày 30 tại Việt Nam
const iso = ({ from, to }) => [new Date(from).toISOString(), new Date(to).toISOString()];

test('Lịch sử chọn đúng chỉ số từ liên kết Giám sát', () => {
  for (const [query, metric] of [['', 'humidity'], ['chi-so=nhiet-do', 'temperature'], ['chi-so=co2', 'co2'], ['chi-so=khac', 'humidity']]) {
    assert.equal(historyMetric(new URLSearchParams(query)), metric);
  }
});

test('24 giờ gồm giờ đang diễn ra, 7 ngày bắt đầu lúc nửa đêm Việt Nam', () => {
  assert.equal(vietnamDate(now), '2026-11-30');
  assert.deepEqual(iso(historyRange({ range: '24h' }, now)), ['2026-11-28T19:00:00.000Z', '2026-11-29T19:00:00.000Z']);
  assert.deepEqual(iso(historyRange({ range: '7d' }, now)), ['2026-11-23T17:00:00.000Z', '2026-11-30T17:00:00.000Z']);
});

test('ngày tùy chọn tính hết ngày cuối, kiểm tra ngày nhuận và thứ tự', () => {
  const custom = (fromDate, toDate) => historyRange({ range: 'custom', fromDate, toDate }, now);
  const period = custom('2028-02-29', '2028-03-01');
  assert.deepEqual(iso(period), ['2028-02-28T17:00:00.000Z', '2028-03-01T17:00:00.000Z']);
  assert.equal(custom('2027-02-29', '2027-03-01'), null);
  assert.equal(custom('2026-11-30', '2026-11-29'), null);
  const url = new URL(historyPath('co2', 'day', period), 'http://localhost');
  assert.equal(url.pathname, '/api/history');
  assert.deepEqual(Object.fromEntries(url.searchParams), { metric: 'co2', bucket: 'day', from: '2028-02-28T17:00:00.000Z', to: '2028-03-01T17:00:00.000Z' });
});
