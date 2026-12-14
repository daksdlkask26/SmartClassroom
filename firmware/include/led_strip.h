#pragma once

#include <cstdint>

#include "led_logic.h"
#include "readings.h"

// ID 3 (Uy): thanh LED WS2812 tám bóng. Chân DIN khai báo trong pins.h.
namespace led_strip {

// Khởi tạo thanh WS2812 và đọc bảng màu đã lưu trong Preferences (nếu có).
void begin();

// Cập nhật số đo cảm biến (tính mức có hysteresis và vẽ lại đèn).
void update(const sc::Readings& readings);

// Gọi thường xuyên trong loop(). Trên ESP32, begin() đã tạo task FreeRTOS riêng vẽ đèn mỗi 20 ms
// (nháy không phụ thuộc loop() bị chặn khi mất mạng) nên hàm này không làm gì; trên máy tính vẽ trực tiếp.
void tick();

// Cập nhật trạng thái kết nối WiFi + MQTT cho bóng 2 (hệ thống).
void setNetworkConnected(bool connected);

// Lệnh trên topic led/cmd (contract mục 2.3). payload là JSON, không giả định kết thúc NUL.
void handleCommand(const std::uint8_t* payload, unsigned int length);

// "auto" hoặc "test", gửi trong trường ledMode của status.
const char* mode();

// Lấy mức hiện tại có hysteresis để gắn vào telemetry.levels (U2).
led_logic::Levels levels();

// Lấy bảng màu đang áp dụng (dùng cho kiểm thử / chẩn đoán).
led_logic::Palette palette();

// Trạng thái đọc/ghi Preferences để kiểm tra lỗi flash.
bool hasStoredPalette();
bool lastSaveOk();

} // namespace led_strip
