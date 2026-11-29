// Nội dung các khung chat "ví dụ" trên trang Telegram (DK-12 / MB-12): dựng từ số liệu thật đang có, TRÙNG NGUYÊN VĂN
// tin bot gửi (server/src/services/telegram/messages.js). Hàm thuần, không đụng DOM: kiểm thử bằng node --test.
//
// - Mỗi tin là danh sách dòng ở dạng HTML của Telegram (chỉ thẻ <b>); `spaced` = các dòng cách nhau một dòng trống
//   (tin dài: /trangthai, /khongkhi). Server nối dòng bằng "\n" (hoặc "\n\n" khi spaced): test/telegram-messages.test.js
//   so từng chuỗi giữa hai bên, nên đổi câu ở đây thì đổi cả server (và ngược lại).
// - Chữ nằm trong frontend/strings/vi.json → tg.msg.*; ở đây chỉ ghép.
// - lineToHtml() đổi một dòng sang HTML để hiển thị: thoát mọi ký tự, <b> → <strong>, emoji aria-hidden,
//   giữ số và đơn vị / mức không bị ngắt dòng.
import { formatNumber, formatWhen, NO_VALUE } from './format.js';
import { esc } from '../components/dom.js';

/** Chat ID ví dụ trong khung /start. */
export const EXAMPLE_CHAT_ID = '482916037';

const UNIT = { humidity: '%', temperature: '°C', co2: 'ppm' };
const SENSOR = { humidity: 'dht22', temperature: 'dht22', co2: 'mq135' };
const VALUE = { humidity: (l) => l.humidity, temperature: (l) => l.temperature, co2: (l) => l.co2 };
const DECIMALS = { humidity: 1, temperature: 1, co2: 0 };
const isNumber = (v) => typeof v === 'number' && Number.isFinite(v);

/** Hạn mức / ngưỡng của bot (contract → telegram), có mặc định như server/src/services/telegram/limits.js. */
export function telegramLimits(config) {
  const tg = config?.telegram ?? {};
  return {
    humidityLow: tg.humidityLow ?? 30,
    humidityHigh: tg.humidityHigh ?? 85,
    cooldownMin: tg.cooldownMin ?? 30,
    pendingMin: tg.pendingMin ?? 30,
    pendingMax: tg.pendingMax ?? 25,
    subscribersMax: tg.subscribersMax ?? 20,
  };
}

// ---------- Mức (giống server/src/core/levels.js) ----------
function inBand(band, v) {
  const { min, max, minInclusive = true, maxInclusive = true } = band;
  const okMin = min === undefined || (minInclusive ? v >= min : v > min);
  const okMax = max === undefined || (maxInclusive ? v <= max : v < max);
  return okMin && okMax;
}

/** 'normal' | 'watch' | 'alert' | null (null khi giá trị không phải số). */
export function levelFor(config, metric, value) {
  if (!isNumber(value)) return null;
  const spec = config?.levels?.[metric];
  const band = spec?.bands.find((b) => inBand(b, value));
  return band?.level ?? null;
}

/** Mức của một thông số: ưu tiên mức đã có trong bản tin (đồng bộ trang Giám sát), thiếu thì tính theo contract. */
function levelOf(latest, metric, config) {
  const v = VALUE[metric](latest);
  if (!isNumber(v)) return null;
  return latest.levels?.[metric] ?? levelFor(config, metric, v);
}

/** @returns {null | 'offline' | 'stale'} — giống thanh trạng thái (contract mục 5) và server. */
export function staleness({ latest, device, config, now }) {
  if (device && device.online === false) return 'offline';
  const at = Date.parse(latest?.receivedAt);
  const limitS = config?.timing?.staleAfterS ?? 90;
  if (Number.isFinite(at) && now.getTime() - at > limitS * 1000) return 'stale';
  return null;
}

/**
 * Các tin ví dụ cho 6 lệnh.
 * @param {object} input
 * @param {object|null} input.latest   Reading mới nhất
 * @param {object|null} input.device   DeviceState
 * @param {object|null} input.config   contract/system.json (tin hello)
 * @param {Date} input.now             giờ máy chủ
 * @param {(key: string, params?: object) => string} input.t
 * @returns {Record<'start'|'stop'|'trangthai'|'doam'|'nhietdo'|'khongkhi', Array<{ lines: string[], spaced: boolean, note?: string }>>}
 */
export function botMessages({ latest, device, config, now, t }) {
  const limits = telegramLimits(config);
  const noData = t('tg.msg.noData');
  const decimals = (metric) => config?.metrics?.[metric]?.decimals ?? DECIMALS[metric];
  const label = (metric) => t(`tg.msg.label.${metric}`);
  const levelText = (level) => t(`tg.msg.level.${level}`);
  const msg = (lines, spaced = false, note) => ({ lines, spaced, ...(note ? { note } : {}) });

  // ----- Ghi chú theo ngưỡng -----
  const noteFor = {
    humidity(h, level) {
      if (h > limits.humidityHigh) return t('tg.msg.hum.high', { high: limits.humidityHigh });
      if (h < limits.humidityLow) return t('tg.msg.hum.low', { low: limits.humidityLow });
      return level === 'normal' || level == null
        ? t('tg.msg.hum.within', { low: limits.humidityLow, high: limits.humidityHigh })
        : t('tg.msg.hum.notYet');
    },
    temperature(v, level) {
      const band = config?.levels?.temperature?.bands.find((b) => b.level === 'normal');
      if (!band) return '';
      const range = `${formatNumber(band.min, 0)}–${formatNumber(band.max, 0)} °C`;
      if (level === 'normal') return t('tg.msg.temp.within', { range });
      return t(v < band.min ? 'tg.msg.temp.low' : 'tg.msg.temp.high', { range });
    },
    co2(_v, level) {
      const band = config?.levels?.co2?.bands.find((b) => b.level === level);
      if (!band) return '';
      if (band.min === undefined) return t('tg.msg.co2.below', { max: formatNumber(band.max, 0) });
      if (band.max === undefined) return t('tg.msg.co2.above', { min: formatNumber(band.min, 0) });
      return t('tg.msg.co2.between', { min: formatNumber(band.min, 0), max: formatNumber(band.max, 0) });
    },
  };

  const staleLine = (kind) => t(kind === 'offline' ? 'tg.msg.stale.offline' : 'tg.msg.stale.old', { when: formatWhen(latest.receivedAt, now) });

  /** /doam · /nhietdo · /khongkhi */
  function metricMsg(metric) {
    if (!latest) return msg([noData]);
    const when = formatWhen(latest.receivedAt, now);
    const sensor = latest.sensors?.[SENSOR[metric]];
    const spaced = metric === 'co2';
    if (sensor === 'error') return msg([t(`tg.msg.err.${metric}`, { when })]);
    if (metric === 'co2' && sensor === 'warming') {
      return msg([t('tg.msg.co2.warming', { label: label(metric) }), t('tg.msg.co2.warmingNote')], true);
    }
    const v = VALUE[metric](latest);
    if (!isNumber(v)) return msg([noData]);

    const text = `${formatNumber(v, decimals(metric))} ${UNIT[metric]}`;
    const level = levelOf(latest, metric, config);
    const note = noteFor[metric](v, level);
    const stale = staleness({ latest, device, config, now });
    if (stale) {
      return msg([t('tg.msg.valueOld', { label: label(metric), v: text, when }), note, staleLine(stale)], spaced);
    }
    const head = level ? t('tg.msg.levelNote', { level: levelText(level), note }) : note;
    const extra = metric === 'co2' ? [t('tg.msg.co2.note')] : [];
    return msg([t('tg.msg.value', { label: label(metric), v: text }), head, ...extra, t('tg.msg.updatedAt', { when })], spaced);
  }

  /** /trangthai */
  function trangthaiMsg() {
    const online = device?.online === true;
    if (!latest) {
      const st = device?.reason === 'unknown' || !device ? 'unknown' : online ? 'online' : 'offline';
      return msg(t('tg.msg.deviceNone', { state: t(`tg.msg.deviceState.${st}`) }).split('\n'));
    }
    const stale = staleness({ latest, device, config, now });
    const row = (metric) => {
      const sensor = latest.sensors?.[SENSOR[metric]];
      if (sensor === 'error') return t('tg.msg.row.error', { label: label(metric) });
      if (metric === 'co2' && sensor === 'warming') return t('tg.msg.row.warming', { label: label(metric) });
      const v = VALUE[metric](latest);
      if (!isNumber(v)) return t('tg.msg.value', { label: label(metric), v: NO_VALUE });
      const base = t('tg.msg.value', { label: label(metric), v: `${formatNumber(v, decimals(metric))} ${UNIT[metric]}` });
      const level = stale ? null : levelOf(latest, metric, config);
      return level ? t('tg.msg.row.level', { row: base, level: levelText(level) }) : base;
    };
    const lines = [
      t('tg.msg.device', { state: t(online ? 'tg.msg.device.online' : 'tg.msg.device.offline') }),
      row('humidity'), row('temperature'), row('co2'),
      t('tg.msg.updated', { when: formatWhen(latest.receivedAt, now) }),
    ];
    if (stale) lines.push(t(stale === 'offline' ? 'tg.msg.stale.offlineShort' : 'tg.msg.stale.oldShort'));
    return msg(lines, true);
  }

  return {
    start: [
      msg(t('tg.msg.startNew', { id: EXAMPLE_CHAT_ID, min: limits.pendingMin }).split('\n')),
      msg([t('tg.msg.approved')], false, t('tg.later.approved')),
    ],
    stop: [msg(t('tg.msg.stopActive').split('\n'))],
    trangthai: [trangthaiMsg()],
    doam: [metricMsg('humidity')],
    nhietdo: [metricMsg('temperature')],
    khongkhi: [metricMsg('co2')],
  };
}

/** Tin → chuỗi đúng như server gửi (để so khớp trong test). */
export const joinMessage = ({ lines, spaced }) => lines.join(spaced ? '\n\n' : '\n');

/** Bản chữ thuần của một dòng (bỏ thẻ <b>) — dùng cho nhãn đọc của trình đọc màn hình. */
export const lineToPlain = (line) => String(line).replace(/<\/?b>/g, '');

const NBSP = ' ';
const EMOJI = /(🟢|🟡|🔴|⚠)/g;
const LEVELS_NBSP = /(CẦN CHÚ Ý|CẢNH BÁO)/g;
const nowrap = (html) => `<span class="ri-tgchat__nw">${html}</span>`;

/**
 * Một dòng của tin → HTML để hiển thị trong khung chat. MỌI ký tự đều đi qua esc(); chỉ <b> được giữ (thành <strong>).
 * Số và đơn vị ("64,5 %"), mức ("CẦN CHÚ Ý"), phần "→ 🟢 TỐT", giờ "14:30" không bị ngắt dòng giữa chừng.
 */
export function lineToHtml(line) {
  const segments = String(line).split(/(<b>.*?<\/b>)/);
  const html = segments.map((seg) => {
    const bold = /^<b>(.*)<\/b>$/.exec(seg);
    const text = esc(bold ? bold[1] : seg)
      .replace(/(\d) (%|°C|ppm)/g, `$1${NBSP}$2`)
      .replace(LEVELS_NBSP, (m) => m.replace(/ /g, NBSP))
      .replace(/(\d{1,2}:\d{2})/g, (m) => nowrap(m))
      .replace(EMOJI, '<span aria-hidden="true">$1</span>')
      .replace(/(<span aria-hidden="true">(?:🟢|🟡|🔴|⚠)<\/span>) /g, `$1${NBSP}`);
    return bold ? `<strong>${text}</strong>` : text;
  }).join('');
  // "<nhãn>: <giá trị>  →  <mức>": mỗi vế không bị ngắt giữa chừng, chỉ ngắt được ở mũi tên
  const arrow = html.indexOf(' →');
  if (arrow > 0) return `${nowrap(html.slice(0, arrow))} ${nowrap(html.slice(arrow + 1))}`;
  return html;
}
