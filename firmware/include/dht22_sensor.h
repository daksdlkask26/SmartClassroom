#pragma once

#include "readings.h"

// ID 1 (Thành): cảm biến nhiệt độ và độ ẩm DHT22. Chân DATA khai báo trong pins.h.
namespace dht22_sensor {

void begin();

// Đọc một lần. Lỗi thì thử lại một lần sau 2,1 giây (DHT22 chỉ đọc được mỗi 2 giây),
// nên có thể chặn tới khoảng 2,1 giây. Vẫn lỗi thì trả ok = false.
sc::Dht22Reading read();

} // namespace dht22_sensor
