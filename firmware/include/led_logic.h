#pragma once

#include <cstddef>
#include <cstdint>

#include "readings.h"

// Phần logic thuần của ID 3 (thanh LED WS2812 8 bóng): phân loại mức + khoảng trễ (hysteresis),
// nhận 3 dạng lệnh led/cmd, dựng màu 8 bóng và nhịp nháy không chặn.
// Không phụ thuộc phần cứng Arduino/NeoPixel/Preferences để kiểm thử trực tiếp trên máy tính.
namespace led_logic {

constexpr std::size_t kLedCount = 8;
constexpr std::size_t kMetricCount = 3;
constexpr std::size_t kLevelCount = 3;
constexpr std::size_t kMaxCommandBytes = 512;

// Chu kỳ nháy (ms) đã chốt khớp frontend/strings/vi.json.
constexpr uint32_t kSlowBlinkPeriodMs = 2000;   // 1000 ms bật / 1000 ms tắt (bóng 1 chạy, chưa có số đo)
constexpr uint32_t kNetBlinkPeriodMs = 1000;    // 500 ms bật / 500 ms tắt (bóng 2 đang kết nối lại)
constexpr uint32_t kWarmBlinkPeriodMs = 1000;   // 500 ms bóng 7 / 500 ms bóng 8 (MQ-135 đang làm nóng)
constexpr uint32_t kErrorBlinkPeriodMs = 300;   // 150 ms bật / 150 ms tắt (lỗi cảm biến)

enum class Metric : uint8_t { Temperature = 0, Humidity = 1, Co2 = 2 };
enum class Level : uint8_t { None = 0, Normal = 1, Watch = 2, Alert = 3 };
enum class SensorStatus : uint8_t { NoData = 0, Ok = 1, Warming = 2, Error = 3 };
enum class Mode : uint8_t { Auto = 0, Test = 1 };

enum class CommandResult : uint8_t {
    Ignored = 0,
    AppliedAuto,
    AppliedPaletteChanged,
    AppliedPaletteUnchanged,
    AppliedTest
};

struct Rgb {
    uint8_t r;
    uint8_t g;
    uint8_t b;
};

inline bool operator==(const Rgb& a, const Rgb& b) {
    return a.r == b.r && a.g == b.g && a.b == b.b;
}

inline bool operator!=(const Rgb& a, const Rgb& b) {
    return !(a == b);
}

constexpr Rgb kOff{0x00, 0x00, 0x00};
constexpr Rgb kSystemRunColor{0xFF, 0xFF, 0xFF}; // #FFFFFF
constexpr Rgb kSystemNetColor{0x2F, 0x6B, 0xFF}; // #2F6BFF
constexpr Rgb kBlinkWhite{0xFF, 0xFF, 0xFF};     // #FFFFFF

// 3 thông số (nhiệt độ, độ ẩm, CO2) × 3 mức (bình thường, cần chú ý, cảnh báo).
struct Palette {
    Rgb colors[kMetricCount][kLevelCount];
};

bool operator==(const Palette& a, const Palette& b);
inline bool operator!=(const Palette& a, const Palette& b) { return !(a == b); }

struct Levels {
    Level temperature;
    Level humidity;
    Level co2;
};

struct StripPixels {
    Rgb pixels[kLedCount];
};

// Cấu trúc đặc tả ngưỡng và khoảng trễ của một thông số (đối chiếu với contract/system.json).
struct Band {
    Level level;
    bool hasMin;
    double min;
    bool minInclusive;
    bool hasMax;
    double max;
    bool maxInclusive;
};

struct MetricSpec {
    double validMin;
    double validMax;
    double hysteresis;
    const Band* bands;
    std::size_t bandCount;
};

const MetricSpec& metricSpec(Metric metric);

bool operator==(const StripPixels& a, const StripPixels& b);
inline bool operator!=(const StripPixels& a, const StripPixels& b) { return !(a == b); }

// Bảng màu mặc định theo contract/system.json (#22E05A, #FFD400, #FF2A2A).
Palette defaultPalette();

// Tên mức theo contract ("normal" | "watch" | "alert"), nullptr khi Level::None.
const char* levelName(Level level);

// Đọc chuỗi "#RRGGBB" (đúng 7 ký tự, không phân biệt hoa thường).
bool parseHexColor(const char* text, Rgb& out);

// Phân loại mức thô (không hysteresis) theo contract/system.json v0.4.0.
// Trả Level::None khi không hữu hạn hoặc nằm ngoài khoảng metrics.*.valid.
Level rawLevel(Metric metric, double value);

// Phân loại mức có khoảng trễ (±0,5 °C · ±2 % · ±50 ppm), đối chiếu server/src/core/levels.js.
Level levelWithHysteresis(Metric metric, double value, Level prev);

// Chuyển chỉ số bóng logic 0..7 sang vị trí vật lý (hỗ trợ đảo chiều thanh LED khi lắp hộp).
std::size_t physicalIndex(std::size_t logicalIndex, bool reverseOrder);

// Trạng thái logic của thanh LED: tách dữ liệu bền (palette) khỏi dữ liệu tạm (test mode).
struct LedState {
    Mode mode = Mode::Auto;
    Palette palette = defaultPalette();
    bool testOn = false;
    Rgb testColor = kOff;
    bool networkConnected = false;

    SensorStatus status[kMetricCount] = {
        SensorStatus::NoData, SensorStatus::NoData, SensorStatus::NoData
    };
    Levels levels = {Level::None, Level::None, Level::None};

    bool hasTicked = false;
    uint32_t lastTickMs = 0;
    uint32_t blinkClockMs = 0;

    void reset();
    void setPalette(const Palette& next);
    void setNetworkConnected(bool connected);
    void updateReadings(const sc::Readings& readings);

    // Đọc payload JSON theo độ dài thực (không giả định kết thúc NUL).
    CommandResult applyCommand(const char* payload, std::size_t length);

    // Tiến đồng hồ nháy an toàn khi millis() quay vòng 32-bit.
    void advanceClock(uint32_t nowMs);

    // Tính màu 8 bóng tại thời điểm hiện tại của blinkClockMs.
    StripPixels render() const;
    StripPixels renderAt(uint32_t nowMs);

    const char* modeName() const;
};

} // namespace led_logic
