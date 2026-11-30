import '../../vendor/chart.umd.min.js';
import { formatDayMonth, formatNumber, formatTime } from '../core/format.js';
import { historyPointTime, historyValue, vietnamDate } from '../core/history.js';

const LINE_SCALES = { temperature: [20, 35], co2: [400, 1200] };

function palette(canvas, metric) {
  const css = getComputedStyle(canvas);
  const token = (name) => css.getPropertyValue(name).trim();
  return {
    ink: token('--ink'), muted: token('--ink-2'), line: token('--line'),
    guide: token('--line-strong'), surface: token('--surface'), data: token('--data-' + metric),
    alert: token('--accent-alert'), shade: token('--accent-alert-tint'), font: token('--font-mono'),
  };
}

function todayPattern(ctx, colors) {
  const tile = document.createElement('canvas');
  tile.width = tile.height = 8;
  const pen = tile.getContext('2d');
  pen.fillStyle = colors.surface;
  pen.fillRect(0, 0, 8, 8);
  pen.strokeStyle = colors.data;
  pen.lineWidth = 2;
  pen.beginPath();
  pen.moveTo(-2, 2); pen.lineTo(2, -2);
  pen.moveTo(-2, 10); pen.lineTo(10, -2);
  pen.moveTo(6, 10); pen.lineTo(10, 6);
  pen.stroke();
  return ctx.createPattern(tile, 'repeat') ?? colors.data;
}

function shadeHumidity(chart, [low, high], colors) {
  const { ctx, chartArea: { left, right, top, bottom }, scales: { y } } = chart;
  const highY = y.getPixelForValue(high);
  const lowY = y.getPixelForValue(low);
  ctx.save();
  ctx.fillStyle = colors.shade;
  ctx.fillRect(left, top, right - left, highY - top);
  ctx.fillRect(left, lowY, right - left, bottom - lowY);
  ctx.strokeStyle = colors.alert;
  ctx.setLineDash([4, 4]);
  ctx.beginPath();
  for (const y of [highY, lowY]) { ctx.moveTo(left, y); ctx.lineTo(right, y); }
  ctx.stroke();
  ctx.restore();
}

function drawMaxima(chart, points, todayIndex, colors) {
  const { ctx, scales: { y } } = chart;
  const bars = chart.getDatasetMeta(0).data;
  ctx.save();
  ctx.strokeStyle = colors.ink;
  ctx.lineWidth = 2;
  ctx.beginPath();
  for (const [index, point] of points.entries()) {
    if (!Number.isFinite(point.max)) continue;
    const { x, width } = bars[index];
    const half = Math.min(width / 2, 14);
    const height = y.getPixelForValue(point.max);
    ctx.moveTo(x - half, height);
    ctx.lineTo(x + half, height);
  }
  ctx.stroke();
  if (Number.isFinite(points[todayIndex]?.avg)) {
    const { x, y, base, width } = bars[todayIndex];
    ctx.strokeStyle = colors.data;
    ctx.setLineDash([6, 4]);
    ctx.strokeRect(x - width / 2, Math.min(y, base), width, Math.abs(y - base));
  }
  ctx.restore();
}

export function createHistoryChart(canvas, { data, decimals, limits, today, t, onSelect }) {
  const { metric, bucket, unit, points } = data;
  const daily = bucket === 'day';
  const todayIndex = daily ? points.findIndex((p) => vietnamDate(Date.parse(p.t)) === today) : -1;
  let colors = palette(canvas, metric);
  let hatch = daily ? todayPattern(canvas.getContext('2d'), colors) : null;
  let selected = points.findLastIndex((p) => Number.isFinite(p.avg));

  function select(index) {
    if (index === selected) return;
    selected = index;
    onSelect(points[index]);
  }

  function setTooltip(chart, index) {
    const active = Number.isFinite(points[index]?.avg) ? [{ datasetIndex: 0, index }] : [];
    const anchor = active.length ? chart.getDatasetMeta(0).data[index].tooltipPosition() : { x: 0, y: 0 };
    chart.setActiveElements(active);
    chart.tooltip.setActiveElements(active, anchor);
  }

  const annotations = {
    id: 'history-annotations',
    beforeDraw(chart) {
      if (limits && chart.chartArea) shadeHumidity(chart, limits, colors);
    },
    afterDatasetsDraw(chart) {
      if (daily) drawMaxima(chart, points, todayIndex, colors);
      if (selected < 0) return;
      const { ctx, chartArea, scales: { x } } = chart;
      const px = x.getPixelForValue(selected);
      ctx.save();
      ctx.strokeStyle = colors.guide;
      ctx.setLineDash([3, 4]);
      ctx.beginPath();
      ctx.moveTo(px, chartArea.top);
      ctx.lineTo(px, chartArea.bottom);
      ctx.stroke();
      ctx.restore();
    },
    afterEvent(chart, args) {
      const { event, inChartArea } = args;
      if (event.type === 'mouseout') {
        setTooltip(chart, -1);
        args.changed = true;
        return;
      }
      if (!inChartArea || !Number.isFinite(event.x)) return;
      const index = Math.max(0, Math.min(points.length - 1, chart.scales.x.getValueForPixel(event.x)));
      select(index);
      setTooltip(chart, index);
      args.changed = true;
    },
  };

  const outside = (value) => limits && Number.isFinite(value) && (value < limits[0] || value > limits[1]);
  const scale = metric === 'humidity' ? { min: 0, max: 100 }
    : daily ? { beginAtZero: true, suggestedMax: Math.max(...points.map((p) => p.max ?? 0)) }
      : { suggestedMin: LINE_SCALES[metric][0], suggestedMax: LINE_SCALES[metric][1] };
  const yTicks = metric === 'humidity' ? { stepSize: 20 } : { maxTicksLimit: 6 };
  const chart = new globalThis.Chart(canvas, {
    type: daily ? 'bar' : 'line',
    data: {
      labels: points.map((p) => p.t),
      datasets: [{
        data: points.map((p) => p.avg),
        spanGaps: false,
        maxBarThickness: 44,
        borderColor: () => colors.data,
        backgroundColor: ({ dataIndex }) => dataIndex === todayIndex ? hatch : colors.data,
        borderWidth: daily ? 0 : 2,
        pointBorderColor: ({ raw }) => outside(raw) ? colors.alert : colors.data,
        pointBackgroundColor: ({ raw }) => outside(raw) ? colors.alert : colors.surface,
        pointStyle: ({ raw }) => outside(raw) ? 'rect' : 'circle',
        pointRadius: ({ raw }) => outside(raw) ? 5 : points.length > 48 ? 1.5 : 2.5,
      }],
    },
    plugins: [annotations],
    options: {
      responsive: true, maintainAspectRatio: false, animation: false, locale: 'vi-VN',
      interaction: { mode: 'index', intersect: false, axis: 'x' },
      plugins: {
        legend: { display: false },
        tooltip: {
          // Dùng cùng mốc với thước đọc, kể cả khi mốc đó là null.
          events: [], position: 'nearest', yAlign: 'bottom',
          backgroundColor: () => colors.ink, titleColor: () => colors.surface, bodyColor: () => colors.surface,
          displayColors: false,
          callbacks: {
            title: ([item]) => item ? historyPointTime(points[item.dataIndex].t, bucket) : '',
            label: ({ dataIndex }) => {
              const point = points[dataIndex];
              return ['avg', 'min', 'max'].map((key) => t(`history.tooltip.${key}`, {
                value: historyValue(point[key], unit, decimals),
              }));
            },
          },
        },
      },
      scales: {
        x: {
          grid: { display: false },
          ticks: {
            autoSkip: daily, maxTicksLimit: 8, maxRotation: 0,
            color: () => colors.muted, font: () => ({ family: colors.font, size: 11 }),
            callback(value) {
              const iso = points[value]?.t;
              if (daily) return formatDayMonth(iso);
              const mobile = this.chart.width < 520;
              const step = mobile ? 6 : 3;
              const limit = mobile ? 5 : 9;
              const interval = Math.max(1, Math.ceil(points.length / (limit * step))) * step;
              return value % interval === 0 ? [formatTime(iso), formatDayMonth(iso)] : '';
            },
          },
        },
        y: {
          ...scale,
          title: { display: true, text: unit, color: () => colors.muted },
          grid: { color: () => colors.line },
          ticks: { ...yTicks, color: () => colors.muted, callback: (value) => formatNumber(value, decimals) },
        },
      },
    },
  });

  const keyboard = (event) => {
    const key = event.key;
    const index = key === 'Home' ? 0 : key === 'End' ? points.length - 1
      : key === 'ArrowLeft' ? selected - 1 : key === 'ArrowRight' ? selected + 1 : null;
    if (index === null) return;
    event.preventDefault();
    select(Math.max(0, Math.min(points.length - 1, index)));
    setTooltip(chart, selected);
    chart.draw();
  };
  canvas.addEventListener('keydown', keyboard);
  if (selected >= 0) onSelect(points[selected]);

  const refreshTheme = () => {
    colors = palette(canvas, metric);
    if (daily) hatch = todayPattern(canvas.getContext('2d'), colors);
    chart.update('none');
  };
  const theme = new MutationObserver(refreshTheme);
  theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class'] });
  window.addEventListener('beforeprint', refreshTheme);
  window.addEventListener('afterprint', refreshTheme);
  return () => {
    canvas.removeEventListener('keydown', keyboard);
    window.removeEventListener('beforeprint', refreshTheme);
    window.removeEventListener('afterprint', refreshTheme);
    theme.disconnect();
    chart.destroy();
  };
}
