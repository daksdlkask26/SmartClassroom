// Tính màu 8 bóng LED và dựng dòng hiển thị terminal cho giả lập ESP32 (contract/README.md mục 2.3).
// Tách thành hàm thuần để kiểm thử được mà không cần mở kết nối MQTT.

const METRIC_PAIRS = ['temperature', 'humidity', 'co2'];

export function swatch(hex, tty = false) {
  if (!hex) return tty ? '\x1b[2m░░\x1b[0m' : '░░';
  if (!tty) return '██';
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return `\x1b[48;2;${r};${g};${b}m  \x1b[0m`;
}

/**
 * Trả về mảng 8 phần tử (`#RRGGBB` hoặc `null` khi tắt/nháy) cho thanh LED.
 * Ở chế độ Kiểm tra đèn (`mode === 'test'`), cả 8 bóng (gồm cả 2 bóng hệ thống 1–2)
 * cùng hiển thị `led.test.color` khi `on: true` hoặc cùng tắt (`null`) khi `on: false`.
 */
export function resolveSimLedColors({ contract, led, lastLevels = {}, connected = false }) {
  const count = contract.led.count ?? 8;
  if (led?.mode === 'test') {
    const color = led.test?.on && led.test?.color ? led.test.color : null;
    return Array(count).fill(color);
  }
  const sys = [contract.led.systemColors.run, connected ? contract.led.systemColors.net : null];
  const order = contract.led.levelOrder;
  const palette = led?.palette ?? contract.led.defaultPalette;
  const cells = METRIC_PAIRS.flatMap((m) => {
    const lv = lastLevels[m];
    const idx = lv ? order.indexOf(lv) : -1;
    const c = idx >= 0 ? (palette?.[m]?.[idx] ?? null) : null; // null = nháy trắng (lỗi / làm nóng / chưa có số)
    return [c, c];
  });
  return [...sys, ...cells];
}

export function drawLeds({ contract, led, lastLevels = {}, connected = false, tty = false }) {
  const all = resolveSimLedColors({ contract, led, lastLevels, connected }).map((hex) => swatch(hex, tty));
  return `${all[0]}${all[1]}  ${all[2]}${all[3]}  ${all[4]}${all[5]}  ${all[6]}${all[7]}  (${led?.mode === 'test' ? 'KIỂM TRA ĐÈN' : 'tự động'})`;
}
