// Tiện ích văn bản cho bot Telegram (ID 6, 7).
//
// - Tin gửi đi dùng parse_mode HTML và CHỈ dùng thẻ <b>. Mọi giá trị động đi qua esc() trước khi ghép vào tin.
// - Tên hiển thị do người dùng Telegram tự đặt: luôn qua cleanText() trước khi lưu / hiện (bỏ ký tự điều khiển và
//   ký tự đảo chiều chữ dùng để giả tên, cắt độ dài).
// - Chat ID là dữ liệu riêng tư: log chỉ ghi dạng rút gọn (maskChatId).

const ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>' };

/** Thoát ký tự đặc biệt của HTML Telegram. */
export const esc = (value) => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** <b>…</b>, nội dung đã thoát. */
export const bold = (value) => `<b>${esc(value)}</b>`;

/** Bản chữ thuần của một tin HTML: bỏ thẻ, trả ký tự đã thoát. Dùng khi Telegram từ chối định dạng. */
export const toPlain = (html) => String(html ?? '').replace(/<[^>]*>/g, '').replace(/&(?:amp|lt|gt);/g, (m) => ENTITIES[m]);

// Ký tự điều khiển, chiều rộng bằng 0 (trừ ZWNJ/ZWJ vì emoji cần), ký tự đảo chiều chữ (U+202A–202E, U+2066–2069), BOM
const UNSAFE = /[\u0000-\u001f\u007f-\u009f​‎‏‪-‮⁦-⁩﻿]/g;

/** Tên / ghi chú từ bên ngoài → chuỗi an toàn, tối đa `max` ký tự (đếm theo ký tự, không cắt giữa emoji). */
export function cleanText(value, max = 64) {
  const s = String(value ?? '').replace(UNSAFE, '').replace(/\s+/g, ' ').trim();
  return Array.from(s).slice(0, max).join('');
}

/** "482916037" → "…6037": đủ để đối chiếu khi đọc log, không lộ cả mã. */
export const maskChatId = (chatId) => {
  const s = String(chatId);
  return s.length <= 4 ? s : `…${s.slice(-4)}`;
};
