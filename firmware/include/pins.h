#pragma once

// Sơ đồ chân ESP32 DevKit 38 chân dùng chung cho cả nhóm. Đổi chân chỉ sửa tại đây.
//
// Tuyệt đối không dùng: SD0..SD3, CMD, CLK (GPIO 6-11, nối bộ nhớ flash).
// Tránh dùng: GPIO 0, 2, 5, 12, 15 (chân khởi động), GPIO 1, 3 (cổng USB nối tiếp).
// Chân analog phải thuộc ADC1 (GPIO 32-39) vì WiFi luôn bật.
namespace pins {

// ID 1, Thành. DHT22 chân DATA. Cần điện trở kéo lên 4,7-10 kΩ nếu module 4 chân trần.
constexpr unsigned char dhtData = 4;

// ID 10, Thành. Nút BOOT có sẵn trên board, giữ khoảng 5 giây để xóa cấu hình WiFi.
constexpr unsigned char bootButton = 0;

// ID 2, Tuấn (đề xuất, chưa nối). MQ-135 AO qua cầu chia áp, chân chỉ đọc thuộc ADC1.
constexpr unsigned char mq135Analog = 34;

// ID 3, Uy (đề xuất, chưa nối). WS2812 DIN, thanh 8 bóng cấp nguồn 5 V.
constexpr unsigned char ledData = 18;

} // namespace pins
