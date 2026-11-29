// Telegram (DK-12 / MB-12, HANDOFF §3.6). Thứ tự: 3 bước liên kết → quy tắc cảnh báo → lệnh của bot → người nhận cảnh báo.
//
// - 3 bước: mở bot → gửi /start (bot trả mã chat ID, giữ yêu cầu `telegram.pendingMin` phút) → chờ quản trị viên duyệt.
// - Lệnh của bot: 6 khung chat dựng từ SỐ LIỆU THẬT đang có (core/bot-preview.js), ghi rõ "minh họa". Chữ trong bong bóng
//   TRÙNG NGUYÊN VĂN tin bot gửi (test/telegram-messages.test.js so từng chuỗi với server/src/services/telegram/messages.js).
// - Người nhận cảnh báo: khu quản lý của quản trị viên (components/tg-admin.js); người khác thấy khu bị khoá.
// - Phần động: tên bot + nút mở bot (tin hello → telegram.username; null = bot chưa bật, nút bị khoá),
//   vạch "hiện tại" trên thang độ ẩm, các khung chat.
// Ngưỡng 30 / 85 % và thời gian nghỉ 30 phút lấy từ contract/system.json → telegram.
import { botMessages, EXAMPLE_CHAT_ID, lineToHtml, lineToPlain, telegramLimits } from '../core/bot-preview.js';
import { formatNumber, NO_VALUE } from '../core/format.js';
import { scalePercent } from '../core/device-view.js';
import { isLive } from '../core/connection.js';
import { serverNow } from '../core/clock.js';
import { esc, setText } from '../components/dom.js';
import { createTelegramAdmin } from '../components/tg-admin.js';
import { pageHead } from './_shared.js';

let offs = [];
let admin = null;

const pct = (n) => `${Number(n.toFixed(2))}%`;

function limits(s) {
  const l = telegramLimits(s.config);
  return { low: l.humidityLow, high: l.humidityHigh, m: l.cooldownMin, pendingMin: l.pendingMin };
}

/** Tên bot công khai; chỉ nhận đúng dạng tên Telegram để không ghép chuỗi lạ vào liên kết. null = chưa có / bot tắt. */
export function botUsername(s) {
  const u = s.telegram?.username;
  return typeof u === 'string' && /^[A-Za-z0-9_]{5,32}$/.test(u) ? u : null;
}

/** Chuỗi có bản dài (desktop) và bản ngắn (MB-12). */
function longShort(long, short) {
  return `<span class="is-long">${esc(long)}</span><span class="is-short">${esc(short)}</span>`;
}

/** Ghép câu có một chỗ chèn "chip" đen nhỏ (tên bot, lệnh) thay cho khối đen riêng. Chuỗi luôn được thoát. */
function withChip(template, chip) {
  const [pre, post = ''] = template.split('\u0000');
  return `${esc(pre)}<code class="ri-tgstep__inline">${esc(chip)}</code>${esc(post)}`;
}

function steps(t, s) {
  const username = botUsername(s);
  // telegram === null: chưa nhận hello → giữ chỗ, chưa báo "bot chưa bật"
  const off = s.telegram != null && !username;
  const bot = username ? `@${username}` : t('tg.bot');
  const open = username
    ? `<a class="ri-btn ri-btn--sm ri-tgstep__btn" href="https://t.me/${username}" target="_blank" rel="noopener noreferrer">${esc(t('tg.open'))}</a>`
    : `<button class="ri-btn ri-btn--sm ri-tgstep__btn" type="button" disabled>${esc(t('tg.open'))}</button>`;
  const { pendingMin } = limits(s);
  const step1 = off
    ? esc(t('tg.step1.textOff'))
    : withChip(t('tg.step1.text', { bot: '\u0000' }), bot);
  return `
    <section class="ri-panel ri-tg__link" aria-labelledby="tg-link">
      <div class="ri-panel__head">
        <h2 class="ri-panel__title" id="tg-link">${esc(t('tg.link'))}</h2>
        <span class="ri-panel__meta">${esc(t(off ? 'tg.link.metaOff' : 'tg.link.meta'))}</span>
      </div>
      <ol class="ri-tg__steps">
        <li class="ri-tgstep">
          <h3 class="ri-tgstep__title"><span class="ri-tgstep__num" aria-hidden="true">1</span>${esc(t('tg.step1.title'))}</h3>
          <p class="ri-tgstep__text" data-bot-text>${step1}</p>
          ${open}
        </li>
        <li class="ri-tgstep">
          <h3 class="ri-tgstep__title"><span class="ri-tgstep__num" aria-hidden="true">2</span>${esc(t('tg.step2.title'))}</h3>
          <p class="ri-tgstep__text">${withChip(t('tg.step2.text', { cmd: '\u0000', min: pendingMin }), '/start')}</p>
          <p class="ri-tgstep__reply">${esc(t('tg.step2.reply', { id: EXAMPLE_CHAT_ID }))}</p>
        </li>
        <li class="ri-tgstep">
          <h3 class="ri-tgstep__title"><span class="ri-tgstep__num" aria-hidden="true">3</span>${esc(t('tg.step3.title'))}</h3>
          <p class="ri-tgstep__text">${esc(t('tg.step3.text'))}</p>
          <p class="ri-tgstep__reply">${esc(t('tg.msg.approved'))}</p>
        </li>
      </ol>
    </section>`;
}

function rules(t, s) {
  const { low, high, m } = limits(s);
  const nums = [[0, '0 %', ''], [low, `${low} %`, ' is-alert'], [high, `${high} %`, ' is-alert'], [100, '100 %', ' is-end']]
    .map(([v, label, cls]) => `<span class="ri-tgscale__num${cls}" style="--x:${pct(v)}">${esc(label)}</span>`).join('');
  return `
    <section class="ri-panel ri-tg__rules" aria-labelledby="tg-rules">
      <div class="ri-panel__head">
        <h2 class="ri-panel__title" id="tg-rules">${esc(t('tg.rules'))}</h2>
        <span class="ri-panel__meta">${longShort(t('tg.rules.meta'), t('tg.rules.metaShort'))}</span>
      </div>
      <div class="ri-tgrules">
        <div class="ri-tgrules__col">
          <p class="ri-tg__rule">${longShort(t('tg.rule', { low, high }), t('tg.ruleShort', { low, high }))}</p>

          <div class="ri-tgscale" role="img" data-scale aria-label="${esc(t('tg.scale.aria', { low, high, v: NO_VALUE }))}">
            <div class="ri-tgscale__tags" aria-hidden="true">
              <span class="ri-tgscale__tag is-alert">${longShort(t('tg.scale.low'), t('tg.scale.lowShort', { low }))}</span>
              <span class="ri-tgscale__tag ri-tgscale__tag--mid" style="--x:${pct(low)}">${esc(t('tg.scale.mid'))}</span>
              <span class="ri-tgscale__tag ri-tgscale__tag--end is-alert">${longShort(t('tg.scale.high'), t('tg.scale.highShort', { high }))}</span>
            </div>
            <div class="ri-tgscale__bar" aria-hidden="true">
              <span class="ri-tgscale__zone ri-zone--out ri-zone--edge" style="left:0;width:${pct(low)}"></span>
              <span class="ri-tgscale__zone ri-zone--out ri-zone--edge" style="left:${pct(high)};width:${pct(100 - high)}"></span>
              <i class="ri-tgscale__tick" style="--x:0%"></i>
              <i class="ri-tgscale__tick is-alert" style="--x:${pct(low)}"></i>
              <i class="ri-tgscale__tick is-alert" style="--x:${pct(high)}"></i>
              <i class="ri-tgscale__tick" style="--x:100%"></i>
              <i class="ri-tgscale__now" data-now hidden></i>
            </div>
            <div class="ri-tgscale__nums" aria-hidden="true">${nums}</div>
            <p class="ri-tgscale__nowlabel" data-now-label aria-hidden="true" hidden></p>
          </div>
        </div>

        <div class="ri-tgrules__col">
          <p class="ri-tg__cooldown">${longShort(t('tg.cooldown', { m }), t('tg.cooldownShort', { m }))}</p>
          <div class="ri-cool" aria-hidden="true">
            <div class="ri-cool__labels">
              <span style="--x:18%">${esc(t('tg.cooldown.alert'))}</span>
              <span style="--x:72%">${esc(t('tg.cooldown.again'))}</span>
            </div>
            <div class="ri-cool__line">
              <span class="ri-cool__gap ri-hatch"></span>
              <i style="--x:18%"></i><i style="--x:72%"></i>
            </div>
            <p class="ri-cool__cap">${longShort(t('tg.cooldown.gap', { m }), t('tg.cooldown.gapShort', { m }))}</p>
          </div>
          <p class="ri-tg__foot">${esc(t('tg.noOther'))}</p>
        </div>
      </div>
    </section>`;
}

// Thứ tự: hàng 1 = đăng ký + tổng quan, hàng 2 = ba lệnh đo
const COMMANDS = ['start', 'stop', 'trangthai', 'doam', 'nhietdo', 'khongkhi'];

function commandsPanel(t) {
  return `
    <section class="ri-panel ri-tg__ask" aria-labelledby="tg-ask">
      <div class="ri-panel__head">
        <h2 class="ri-panel__title" id="tg-ask">${esc(t('tg.ask'))}</h2>
        <span class="ri-panel__meta">${longShort(t('tg.ask.meta'), t('tg.ask.metaShort'))}</span>
      </div>
      <div class="ri-tgq" data-commands></div>
    </section>`;
}

/** Một cột: nút lệnh + mô tả cùng một hàng, rồi các tin bot trả lời. */
function column(cmd, msgs, t) {
  const text = msgs.map((m) => m.lines.map(lineToPlain).join(' ')).join(' ').replace(/[🟢🟡🔴⚠]/g, '').replace(/\s+/g, ' ').trim();
  const bubbles = msgs.map((m) => `${m.note ? `<p class="ri-tgchat__note">${esc(m.note)}</p>` : ''}`
    + `<div class="ri-tgchat__bot${m.spaced ? ' ri-tgchat__bot--spaced' : ''}">${m.lines.map((l) => `<p>${lineToHtml(l)}</p>`).join('')}</div>`).join('');
  return `
    <section class="ri-tgq__col" aria-label="${esc(t('tg.cmd.aria', { cmd: `/${cmd}` }))}">
      <div class="ri-tgq__head"><p class="ri-tgchat__me">/${cmd}</p><p class="ri-tgq__desc">${esc(t(`tg.cmd.${cmd}`))}</p></div>
      <div class="ri-tgq__msgs" role="group" aria-label="${esc(t('tg.cmd.replyAria', { text }))}">${bubbles}</div>
    </section>`;
}

function template(t, s) {
  return pageHead({
    title: t('page.telegram.title'),
    subtitle: t('page.telegram.subtitle'),
    subtitleShort: t('page.telegram.subtitleShort'),
  }) + `
    <div class="ri-tg">
      ${steps(t, s)}
      ${rules(t, s)}
      ${commandsPanel(t)}
      <section class="ri-panel ri-tg__manage" id="manage" data-manage aria-labelledby="tg-manage"></section>
    </div>`;
}

function render(root, s, t) {
  const { low, high } = limits(s);
  // Vạch "hiện tại" chỉ khi số còn trực tiếp; cũ / ngoại tuyến thì ẩn, không chỉ vào giá trị đã qua
  const value = isLive(s.status) ? (s.latest?.humidity ?? null) : null;
  const x = scalePercent(value);
  const nowEl = root.querySelector('[data-now]');
  const labelEl = root.querySelector('[data-now-label]');
  nowEl.hidden = x === null;
  labelEl.hidden = x === null;
  const v = formatNumber(value, 1);
  if (x !== null) {
    nowEl.style.setProperty('--x', pct(x));
    labelEl.style.setProperty('--x', pct(x));
    setText(labelEl, t('tg.scale.now', { v }));
  }
  root.querySelector('[data-scale]').setAttribute('aria-label', t('tg.scale.aria', { low, high, v }));

  // Khung chat: dựng lại theo số liệu hiện có (chữ y hệt tin bot sẽ gửi lúc này)
  const msgs = botMessages({ latest: s.latest, device: s.device, config: s.config, now: new Date(serverNow()), t });
  const html = COMMANDS.map((c) => column(c, msgs[c], t)).join('');
  const box = root.querySelector('[data-commands]');
  if (box.dataset.html !== html) { box.dataset.html = html; box.innerHTML = html; }
}

export default {
  mount(el, { store, t }) {
    el.innerHTML = template(t, store.get());
    const renderAll = () => render(el, store.get(), t);
    // Ngưỡng và tên bot nằm trong khung tĩnh → dựng lại ĐÚNG hai khối đó khi config / tin hello về sau.
    // Không dựng lại cả trang: khu quản lý đang chạy (đếm ngược, ô đang gõ) không được bị xoá.
    const redrawStatic = () => {
      const s = store.get();
      el.querySelector('.ri-tg__link').outerHTML = steps(t, s);
      el.querySelector('.ri-tg__rules').outerHTML = rules(t, s);
      renderAll();
    };
    offs = [
      store.subscribe((s) => s.config, redrawStatic, { immediate: false }),
      store.subscribe((s) => s.telegram, redrawStatic, { immediate: false }),
      store.subscribe((s) => s.latest, renderAll),
      store.subscribe((s) => s.status, renderAll, { immediate: false }),
      store.subscribe((s) => s.device, renderAll, { immediate: false }),
    ];
    admin = createTelegramAdmin(el.querySelector('[data-manage]'), { store, t });
  },
  unmount() {
    offs.forEach((off) => off());
    offs = [];
    admin?.destroy();
    admin = null;
  },
};
