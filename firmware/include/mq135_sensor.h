#pragma once

#include <cstdint>

#include "readings.h"

// ID 2 (Tuấn): đọc ADC của MQ-135 rồi quy ra CO2. Phần toán nằm ở mq135_algorithm.h
// (không phụ thuộc Arduino, kiểm thử được trên máy tính). Chân AO khai báo trong pins.h.
namespace mq135_sensor {

void begin();

// Gọi mỗi vòng loop để đọc ADC và đếm thời gian làm nóng. epochS = 0 khi chưa đồng bộ NTP.
void update(int64_t epochS = 0);
// Xử lý một dòng lệnh USB Serial với thời gian NTP nếu có.
void handleCommand(const char* line, int64_t epochS = 0);
bool isCalibrating();

// Chưa làm nóng hoặc chưa có hiệu chuẩn R0 thì trả {false, 0, "warming"}; lỗi đọc thì "error".
sc::Co2Reading read();

} // namespace mq135_sensor
