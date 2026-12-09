#pragma once

#include "readings.h"

// ID 2 (Tuấn): đọc ADC của MQ-135 rồi quy ra CO2. Phần toán nằm ở mq135_algorithm.h
// (không phụ thuộc Arduino, kiểm thử được trên máy tính). Chân AO khai báo trong pins.h.
namespace mq135_sensor {

void begin();

// Gọi mỗi vòng loop, kể cả khi chưa kết nối mạng. Xử lý đọc ADC và bộ đếm làm nóng.
void update();
// Xử lý một dòng lệnh USB Serial (truyền từ main.cpp).
void handleCommand(const char* line);
bool isCalibrating();

// Chưa làm nóng hoặc chưa có hiệu chuẩn R0 thì trả {false, 0, "warming"}; lỗi đọc thì "error".
sc::Co2Reading read();

} // namespace mq135_sensor
