import { getJSON } from '../core/api.js';
import { serverNow } from '../core/clock.js';
import { formatDate, formatNumber, formatTime, NO_VALUE } from '../core/format.js';
import {
  HOUR_MS, HISTORY_DAY_LIMITS, HISTORY_METRICS, historyDays, historyMetric, historyPath,
  historyPointTime, historyRange, historyValue, vietnamDate,
} from '../core/history.js';
import { createHistoryChart } from '../components/history-chart.js';
import { esc, icon } from '../components/dom.js';
import { pageHead } from './_shared.js';

const PRESET_BUCKET = { '24h': 'hour', '7d': 'day' };
const BUCKET_PRESET = { hour: '24h', day: '7d' };
let dispose;

function template(t) {
  return pageHead({ title: t('page.history.title'), subtitle: t('page.history.subtitle') }) + `
    <div class="ri-history">
      <section class="ri-panel ri-history__filters" aria-label="${esc(t('history.filters'))}">
        <label class="ri-history__field">
          <span>${esc(t('history.metric'))}</span>
          <select data-history-metric>
            ${Object.keys(HISTORY_METRICS).map((metric) =>
              `<option value="${metric}">${esc(t(`metric.${metric}.name`))}</option>`).join('')}
          </select>
        </label>
        <div class="ri-history__field">
          <span id="history-range-label">${esc(t('history.range'))}</span>
          <div class="ri-history__options" role="group" aria-labelledby="history-range-label">
            ${['24h', '7d', 'custom'].map((range) => `
              <button type="button" data-history-preset="${range}" aria-pressed="false"
                      ${range === 'custom' ? 'aria-haspopup="dialog"' : ''}>${esc(t(`history.range.${range}`))}</button>
            `).join('')}
          </div>
        </div>
        <fieldset class="ri-history__field">
          <legend>${esc(t('history.grouping'))}</legend>
          <div class="ri-history__options">
            ${['hour', 'day'].map((bucket) => `
              <label class="ri-history__radio">
                <input class="ri-sr-only" type="radio" name="history-bucket" value="${bucket}">
                <span>${esc(t(`history.bucket.${bucket}`))}</span>
              </label>
            `).join('')}
          </div>
        </fieldset>
        <p class="ri-history__error" data-history-filter-error role="status" hidden></p>
      </section>

      <section class="ri-history__results" data-history-results aria-busy="true">
        <div class="ri-panel ri-history__message" data-history-message-box>
          <p data-history-message role="status"></p>
          <button class="ri-btn ri-btn--sm" type="button" data-history-retry hidden>${esc(t('status.retry'))}</button>
        </div>
        <div data-history-content hidden>
          <div class="ri-history__overview">
            <section class="ri-panel ri-history__plot">
              <header class="ri-history__plot-head">
                <h2 class="ri-panel__title" data-history-title></h2>
                <p class="ri-meta" data-history-period></p>
              </header>
              <div class="ri-history__visual" data-history-visual hidden>
                <div class="ri-history__selected" data-history-selected role="status"></div>
                <p class="ri-sr-only" id="history-chart-help">${esc(t('history.keyboard'))}</p>
                <div class="ri-history__canvas">
                  <canvas data-history-chart tabindex="0" role="img" aria-describedby="history-chart-help"></canvas>
                </div>
                <p class="ri-history__note" data-history-gaps hidden>${esc(t('history.gaps'))}</p>
                <p class="ri-history__note" data-history-daily hidden>${esc(t('history.dailyLegend'))}</p>
              </div>
              <p class="ri-history__note" data-history-empty hidden>${esc(t('history.empty'))}</p>
              <p class="ri-history__note" data-history-limits hidden></p>
              <p class="ri-history__note" data-history-today hidden>${esc(t('history.today'))}</p>
              <p class="ri-history__note" data-history-co2 hidden>${esc(t('metric.co2.note'))}</p>
            </section>
            <aside class="ri-panel ri-history__summary" aria-labelledby="history-summary">
              <h2 id="history-summary" class="ri-panel__title">${esc(t('history.summary'))}</h2>
              <dl>
                <div><dt>${esc(t('history.samples'))}</dt><dd data-history-count>${NO_VALUE}</dd></div>
                <div><dt>${esc(t('history.min'))}</dt><dd data-history-min>${NO_VALUE}</dd></div>
                <div><dt>${esc(t('history.max'))}</dt><dd data-history-max>${NO_VALUE}</dd></div>
              </dl>
            </aside>
          </div>
          <details class="ri-panel ri-history__table">
            <summary>${esc(t('history.showTable'))}</summary>
            <table>
              <caption data-history-caption></caption>
              <thead><tr>
                <th scope="col">${esc(t('history.time'))}</th>
                <th scope="col">${esc(t('history.avg'))}</th>
                <th scope="col">${esc(t('history.min'))}</th>
                <th scope="col">${esc(t('history.max'))}</th>
              </tr></thead>
              <tbody data-history-rows></tbody>
            </table>
          </details>
        </div>
      </section>

      <dialog class="ri-history__dialog ri-panel" aria-labelledby="history-dates-title" data-history-dialog>
        <form data-history-dates novalidate>
          <h2 id="history-dates-title" class="ri-panel__title">${esc(t('history.range.custom'))}</h2>
          <p data-history-date-hint></p>
          <div class="ri-history__dates">
            <label class="ri-history__field"><span>${esc(t('history.from'))}</span>
              <input type="date" name="from" required autocomplete="off" aria-describedby="history-date-error" autofocus>
            </label>
            <label class="ri-history__field"><span>${esc(t('history.to'))}</span>
              <input type="date" name="to" required autocomplete="off" aria-describedby="history-date-error">
            </label>
          </div>
          <p id="history-date-error" class="ri-history__error" role="alert" hidden></p>
          <div class="ri-history__dialog-actions">
            <button type="button" class="ri-btn ri-btn--sm" data-history-cancel>${esc(t('history.cancel'))}</button>
            <button type="submit" class="ri-btn ri-btn--sm ri-btn--primary">${esc(t('history.apply'))}</button>
          </div>
        </form>
      </dialog>
    </div>`;
}

function stats(points) {
  let count = 0;
  let min = Infinity;
  let max = -Infinity;
  for (const p of points) {
    if (!p.n) continue;
    count += p.n;
    min = Math.min(min, p.min);
    max = Math.max(max, p.max);
  }
  return { count, min: count ? min : null, max: count ? max : null };
}

function rows(data, decimals, limits, today, t) {
  return data.points.map((p) => {
    const alert = limits && p.n > 0 && (p.min < limits[0] || p.max > limits[1]);
    const isToday = data.bucket === 'day' && vietnamDate(Date.parse(p.t)) === today;
    return `<tr>
      <th scope="row">
        <time datetime="${esc(p.t)}">${esc(historyPointTime(p.t, data.bucket))}</time>
        ${alert ? `<span class="ri-history__outlier">${icon('triangle-alert', 'ri-icon--sm')}${esc(t('history.outside'))}</span>` : ''}
        ${isToday ? `<small>${esc(t('history.todayShort'))}</small>` : ''}
      </th>
      ${['avg', 'min', 'max'].map((key) => `<td>${esc(formatNumber(p[key], decimals))}</td>`).join('')}
    </tr>`;
  }).join('');
}

export default {
  mount(el, { store, t, url }) {
    const lifetime = new AbortController();
    const { signal } = lifetime;
    const find = (name) => el.querySelector('[data-history-' + name + ']');
    el.innerHTML = template(t);
    const dialog = find('dialog');
    const dateForm = find('dates');
    const results = find('results');
    const canvas = find('chart');
    const metricInput = find('metric');
    const presetButtons = el.querySelectorAll('[data-history-preset]');
    let selection = { metric: historyMetric(url.searchParams), range: '24h', bucket: 'hour' };
    let data = null;
    let dataPeriod;
    let request = null;
    let releaseChart;

    function syncControls() {
      metricInput.value = selection.metric;
      el.querySelector(`input[name="history-bucket"][value="${selection.bucket}"]`).checked = true;
      for (const button of presetButtons) {
        button.setAttribute('aria-pressed', String(button.dataset.historyPreset === selection.range));
      }
    }

    function showError(field, text = '') {
      field.textContent = text;
      field.hidden = !text;
    }

    function renderData(period) {
      releaseChart?.();
      releaseChart = undefined;
      const { metric, bucket, unit, points } = data;
      const config = store.get().config;
      const decimals = config?.metrics?.[metric]?.decimals ?? (metric === 'co2' ? 0 : 1);
      const limits = metric === 'humidity'
        ? [config?.telegram?.humidityLow ?? 30, config?.telegram?.humidityHigh ?? 85] : null;
      const today = vietnamDate(serverNow());
      const name = t(`metric.${metric}.name`);
      const title = t(`history.title.${bucket}`, { metric: name });
      const summary = stats(points);
      const value = (n) => historyValue(n, unit, decimals);
      const time = bucket === 'day' || selection.range === 'custom'
        ? [formatDate(period.from), formatDate(period.to - 1)]
        : [historyPointTime(period.from, 'hour'), historyPointTime(period.to - HOUR_MS, 'hour')];

      find('title').textContent = bucket === 'hour' && metric !== 'humidity'
        ? t('history.zoomTitle', { title }) : title;
      find('period').textContent = t('history.period', { from: time[0], to: time[1] });
      find('count').textContent = formatNumber(summary.count);
      find('min').textContent = value(summary.min);
      find('max').textContent = value(summary.max);
      find('caption').textContent = t('history.tableCaption', { title, unit });
      find('rows').innerHTML = rows(data, decimals, limits, today, t);
      find('gaps').hidden = !points.some((p) => !p.n);
      find('daily').hidden = bucket !== 'day';
      find('today').hidden = bucket !== 'day' || !points.some((p) => p.n > 0 && vietnamDate(Date.parse(p.t)) === today);
      find('co2').hidden = metric !== 'co2';
      find('limits').hidden = !limits;
      if (limits) find('limits').textContent = t('history.limits', { low: limits[0], high: limits[1] });
      find('visual').hidden = !summary.count;
      find('empty').hidden = !!summary.count;
      find('content').hidden = false;
      canvas.setAttribute('aria-label', title);

      if (!summary.count) return;
      releaseChart = createHistoryChart(canvas, {
        data, decimals, limits, today, t,
        onSelect(point) {
          find('selected').textContent = t('history.selection', {
            time: historyPointTime(point.t, bucket), value: value(point.avg),
          });
        },
      });
    }

    async function load() {
      request?.abort();
      const active = new AbortController();
      request = active;
      const period = historyRange(selection, serverNow());
      if (!period) return;
      data = null;
      releaseChart?.();
      releaseChart = undefined;
      results.setAttribute('aria-busy', 'true');
      find('content').hidden = true;
      find('message-box').hidden = false;
      find('retry').hidden = true;
      find('message').textContent = t('history.loading');

      try {
        const result = await getJSON(historyPath(selection.metric, selection.bucket, period), { signal: active.signal });
        if (active.signal.aborted) return;
        if (!Array.isArray(result?.points)) throw new Error('Invalid history response');
        data = result;
        dataPeriod = period;
        renderData(period);
        find('message-box').hidden = true;
      } catch (err) {
        if (active.signal.aborted) return;
        data = null;
        find('content').hidden = true;
        find('message').textContent = t('history.error');
        find('retry').hidden = false;
      } finally {
        if (!active.signal.aborted) results.setAttribute('aria-busy', 'false');
      }
    }

    function apply(next, errorField) {
      const period = historyRange(next, serverNow());
      const maxDays = HISTORY_DAY_LIMITS[next.bucket];
      const error = !period ? t('history.dateError') : historyDays(period) > maxDays
        ? t('history.limitError', { days: maxDays }) : '';
      showError(errorField, error);
      if (error) {
        syncControls();
        return false;
      }
      selection = next;
      showError(find('filter-error'));
      syncControls();
      load();
      return true;
    }

    for (const button of presetButtons) {
      button.addEventListener('click', () => {
        const range = button.dataset.historyPreset;
        if (range !== 'custom') {
          apply({ ...selection, range, bucket: PRESET_BUCKET[range] }, find('filter-error'));
          return;
        }
        const now = serverNow();
        const period = historyRange(selection, now);
        dateForm.elements.from.value = vietnamDate(period.from);
        dateForm.elements.to.value = vietnamDate(now < period.to && selection.range !== 'custom' ? now : period.to - 1);
        find('date-hint').textContent = t('history.dateHint', { days: HISTORY_DAY_LIMITS[selection.bucket] });
        showError(el.querySelector('#history-date-error'));
        dialog.showModal();
      }, { signal });
    }
    metricInput.addEventListener('change', () => apply({ ...selection, metric: metricInput.value }, find('filter-error')), { signal });
    el.addEventListener('change', (event) => {
      if (event.target.name !== 'history-bucket') return;
      const bucket = event.target.value;
      const range = selection.range === 'custom' ? 'custom' : BUCKET_PRESET[bucket];
      apply({ ...selection, bucket, range }, find('filter-error'));
    }, { signal });
    find('retry').addEventListener('click', load, { signal });
    find('cancel').addEventListener('click', () => dialog.close(), { signal });
    dateForm.addEventListener('submit', (event) => {
      event.preventDefault();
      const next = { ...selection, range: 'custom', fromDate: dateForm.elements.from.value, toDate: dateForm.elements.to.value };
      if (apply(next, el.querySelector('#history-date-error'))) dialog.close();
    }, { signal });

    // Nếu cấu hình ngưỡng đến sau bản tin HTTP, áp vào biểu đồ đang hiện.
    const offConfig = store.subscribe((s) => s.config, () => {
      if (data) renderData(dataPeriod);
    }, { immediate: false });
    syncControls();
    load();
    dispose = () => {
      lifetime.abort();
      request?.abort();
      releaseChart?.();
      offConfig();
      if (dialog.open) dialog.close();
    };
  },
  unmount() {
    dispose?.();
    dispose = undefined;
  },
};
