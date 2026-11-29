#include "led_strip.h"

#include <Arduino.h>

// CHỖ TRỐNG CHO UY (ID 3). Hiện chưa điều khiển đèn, chỉ ghi log để biết lệnh đã tới nơi.
// Khi làm thật: dùng Adafruit_NeoPixel với pins::ledData, 8 bóng (contract/system.json, mục led),
// lưu bảng màu vào flash bằng Preferences, và có thể trả thêm `levels` cho telemetry.

namespace led_strip {

void begin() {}

void update(const sc::Readings& readings) {
    (void)readings;
}

void handleCommand(const std::uint8_t* payload, unsigned int length) {
    (void)payload;
    Serial.printf("[led/cmd] nhận %u byte, chưa xử lý (ID 3)\n", length);
}

const char* mode() {
    return "auto";
}

} // namespace led_strip
