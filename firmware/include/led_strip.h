#pragma once

#include <cstdint>

#include "readings.h"

// ID 3 (Uy): thanh LED WS2812 tám bóng. Chân DIN khai báo trong pins.h.
namespace led_strip {

void begin();

// main.cpp gọi sau mỗi lần đọc cảm biến. Dùng để tô màu các cặp bóng theo mức của từng thông số.
void update(const sc::Readings& readings);

// Lệnh trên topic led/cmd (contract mục 2.3). payload là JSON, không có ký tự kết thúc.
void handleCommand(const std::uint8_t* payload, unsigned int length);

// "auto" hoặc "test", gửi trong trường ledMode của status.
const char* mode();

} // namespace led_strip
