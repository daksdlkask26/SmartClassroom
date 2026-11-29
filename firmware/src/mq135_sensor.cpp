#include "mq135_sensor.h"

// CHỖ TRỐNG CHO TUẤN (ID 2). Hiện luôn báo "đang làm nóng", nên telemetry gửi co2 = null,
// đúng contract. Khi làm thật:
//   1. begin(): pinMode cho pins::mq135Analog, nạp R0 từ flash (Preferences) nếu đã hiệu chuẩn.
//   2. read(): lấy vài mẫu analogReadMilliVolts(pins::mq135Analog) / 1000.0 (đổi sang V),
//      gọi mq135::Estimator::update() trong mq135_algorithm.h, rồi đổi kết quả sang Co2Reading:
//        Ok      -> {true,  ppm, "ok"}
//        Warming -> {false, 0,   "warming"}
//        Error   -> {false, 0,   "error"}
//   3. Chân phải thuộc ADC1 và AO phải qua cầu chia áp (xem README, mục sơ đồ chân).

namespace mq135_sensor {

void begin() {}

sc::Co2Reading read() {
    return {false, 0, "warming"};
}

} // namespace mq135_sensor
