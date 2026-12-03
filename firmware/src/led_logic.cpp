#include "led_logic.h"

#include <ArduinoJson.h>

#include <cmath>
#include <cstring>

namespace led_logic {
namespace {

// BCNN(2000, 1000, 300) = 6000 ms: đồng hồ nháy quay gọn trong [0, 6000), không bao giờ tràn.
constexpr uint32_t kBlinkCycleLcmMs = 6000;

// Ngưỡng khớp nguyên văn contract/system.json v0.4.0.
constexpr Band kTempBands[] = {
    {Level::Alert,  false, 0.0,  true,  true,  16.0, false}, // < 16
    {Level::Watch,  true,  16.0, true,  true,  20.0, false}, // 16 – < 20
    {Level::Normal, true,  20.0, true,  true,  30.0, true},  // 20 – 30
    {Level::Watch,  true,  30.0, false, true,  34.0, true},  // > 30 – 34
    {Level::Alert,  true,  34.0, false, false, 0.0,  true},  // > 34
};

constexpr Band kHumidityBands[] = {
    {Level::Alert,  false, 0.0,  true,  true,  30.0, false}, // < 30
    {Level::Watch,  true,  30.0, true,  true,  40.0, false}, // 30 – < 40
    {Level::Normal, true,  40.0, true,  true,  70.0, true},  // 40 – 70
    {Level::Watch,  true,  70.0, false, true,  85.0, true},  // > 70 – 85
    {Level::Alert,  true,  85.0, false, false, 0.0,  true},  // > 85
};

constexpr Band kCo2Bands[] = {
    {Level::Normal, false, 0.0,    true, true,  1000.0, false}, // < 1000
    {Level::Watch,  true,  1000.0, true, true,  1500.0, false}, // 1000 – < 1500
    {Level::Alert,  true,  1500.0, true, false, 0.0,    true},  // >= 1500
};

constexpr MetricSpec kSpecs[kMetricCount] = {
    {-40.0, 80.0,    0.5,  kTempBands,     sizeof(kTempBands) / sizeof(kTempBands[0])},
    {0.0,   100.0,   2.0,  kHumidityBands, sizeof(kHumidityBands) / sizeof(kHumidityBands[0])},
    {0.0,   10000.0, 50.0, kCo2Bands,      sizeof(kCo2Bands) / sizeof(kCo2Bands[0])},
};

const MetricSpec& specFor(Metric metric) {
    return kSpecs[static_cast<std::size_t>(metric)];
}

bool inBand(const Band& b, double v, double pad) {
    if (b.hasMin) {
        const double lo = b.min - pad;
        if (b.minInclusive ? (v < lo) : (v <= lo)) return false;
    }
    if (b.hasMax) {
        const double hi = b.max + pad;
        if (b.maxInclusive ? (v > hi) : (v >= hi)) return false;
    }
    return true;
}

int hexNibble(char c) {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return 10 + (c - 'a');
    if (c >= 'A' && c <= 'F') return 10 + (c - 'A');
    return -1;
}

std::size_t levelIndex(Level lv) {
    switch (lv) {
        case Level::Normal: return 0;
        case Level::Watch:  return 1;
        case Level::Alert:  return 2;
        case Level::None:   break;
    }
    return kLevelCount;
}

bool isValidVersionOne(JsonVariantConst v) {
    if (v.is<bool>() || v.is<const char*>()) return false;
    if (v.is<long>()) return v.as<long>() == 1;
    if (v.is<unsigned long>()) return v.as<unsigned long>() == 1;
    return false;
}

bool parsePaletteMetric(JsonObjectConst palObj, const char* key, Rgb out[kLevelCount]) {
    JsonArrayConst arr = palObj[key].as<JsonArrayConst>();
    if (arr.isNull() || arr.size() != kLevelCount) return false;
    for (std::size_t i = 0; i < kLevelCount; ++i) {
        if (!arr[i].is<const char*>()) return false;
        if (!parseHexColor(arr[i].as<const char*>(), out[i])) return false;
    }
    return true;
}

} // namespace

bool operator==(const Palette& a, const Palette& b) {
    for (std::size_t m = 0; m < kMetricCount; ++m) {
        for (std::size_t l = 0; l < kLevelCount; ++l) {
            if (a.colors[m][l] != b.colors[m][l]) return false;
        }
    }
    return true;
}

bool operator==(const StripPixels& a, const StripPixels& b) {
    for (std::size_t i = 0; i < kLedCount; ++i) {
        if (a.pixels[i] != b.pixels[i]) return false;
    }
    return true;
}

const MetricSpec& metricSpec(Metric metric) {
    return specFor(metric);
}

Palette defaultPalette() {
    constexpr Rgb kNormal{0x22, 0xE0, 0x5A}; // #22E05A
    constexpr Rgb kWatch{0xFF, 0xD4, 0x00};  // #FFD400
    constexpr Rgb kAlert{0xFF, 0x2A, 0x2A};  // #FF2A2A
    return {{
        {kNormal, kWatch, kAlert},
        {kNormal, kWatch, kAlert},
        {kNormal, kWatch, kAlert},
    }};
}

const char* levelName(Level level) {
    switch (level) {
        case Level::Normal: return "normal";
        case Level::Watch:  return "watch";
        case Level::Alert:  return "alert";
        case Level::None:   return nullptr;
    }
    return nullptr;
}

bool parseHexColor(const char* text, Rgb& out) {
    if (text == nullptr || text[0] != '#') return false;
    int nibbles[6];
    for (int i = 0; i < 6; ++i) {
        const char c = text[i + 1];
        if (c == '\0') return false;
        nibbles[i] = hexNibble(c);
        if (nibbles[i] < 0) return false;
    }
    if (text[7] != '\0') return false;
    out.r = static_cast<uint8_t>((nibbles[0] << 4) | nibbles[1]);
    out.g = static_cast<uint8_t>((nibbles[2] << 4) | nibbles[3]);
    out.b = static_cast<uint8_t>((nibbles[4] << 4) | nibbles[5]);
    return true;
}

Level rawLevel(Metric metric, double value) {
    if (!std::isfinite(value)) return Level::None;
    const MetricSpec& spec = specFor(metric);
    if (value < spec.validMin || value > spec.validMax) return Level::None;
    for (std::size_t i = 0; i < spec.bandCount; ++i) {
        if (inBand(spec.bands[i], value, 0.0)) return spec.bands[i].level;
    }
    return Level::None;
}

Level levelWithHysteresis(Metric metric, double value, Level prev) {
    const Level raw = rawLevel(metric, value);
    if (raw == Level::None || prev == Level::None || raw == prev) return raw;
    const MetricSpec& spec = specFor(metric);
    for (std::size_t i = 0; i < spec.bandCount; ++i) {
        if (spec.bands[i].level == prev && inBand(spec.bands[i], value, spec.hysteresis)) {
            return prev;
        }
    }
    return raw;
}

std::size_t physicalIndex(std::size_t logicalIndex, bool reverseOrder) {
    if (logicalIndex >= kLedCount) return kLedCount - 1;
    return reverseOrder ? (kLedCount - 1 - logicalIndex) : logicalIndex;
}

void LedState::reset() {
    mode = Mode::Auto;
    palette = defaultPalette();
    testOn = false;
    testColor = kOff;
    networkConnected = false;
    for (std::size_t m = 0; m < kMetricCount; ++m) status[m] = SensorStatus::NoData;
    levels = {Level::None, Level::None, Level::None};
    hasTicked = false;
    lastTickMs = 0;
    blinkClockMs = 0;
}

void LedState::setPalette(const Palette& next) {
    palette = next;
}

void LedState::setNetworkConnected(bool connected) {
    networkConnected = connected;
}

void LedState::updateReadings(const sc::Readings& readings) {
    // DHT22: nhiệt độ & độ ẩm (mỗi thông số giữ mức trước riêng, kiểm hữu hạn + miền hợp lệ).
    if (!readings.dht22.ok) {
        status[0] = SensorStatus::Error;
        status[1] = SensorStatus::Error;
        levels.temperature = Level::None;
        levels.humidity = Level::None;
    } else {
        const Level nextTemp = levelWithHysteresis(Metric::Temperature, readings.dht22.temperature, levels.temperature);
        if (nextTemp == Level::None) {
            status[0] = SensorStatus::Error;
            levels.temperature = Level::None;
        } else {
            status[0] = SensorStatus::Ok;
            levels.temperature = nextTemp;
        }

        const Level nextHum = levelWithHysteresis(Metric::Humidity, readings.dht22.humidity, levels.humidity);
        if (nextHum == Level::None) {
            status[1] = SensorStatus::Error;
            levels.humidity = Level::None;
        } else {
            status[1] = SensorStatus::Ok;
            levels.humidity = nextHum;
        }
    }

    // MQ-135: phân biệt warming / ok / error.
    const char* mqState = readings.co2.state;
    if (mqState != nullptr && std::strcmp(mqState, "warming") == 0) {
        status[2] = SensorStatus::Warming;
        levels.co2 = Level::None;
    } else if (readings.co2.ok && (mqState == nullptr || std::strcmp(mqState, "ok") == 0)) {
        const Level nextCo2 = levelWithHysteresis(Metric::Co2, static_cast<double>(readings.co2.ppm), levels.co2);
        if (nextCo2 == Level::None) {
            status[2] = SensorStatus::Error;
            levels.co2 = Level::None;
        } else {
            status[2] = SensorStatus::Ok;
            levels.co2 = nextCo2;
        }
    } else {
        status[2] = SensorStatus::Error;
        levels.co2 = Level::None;
    }
}

CommandResult LedState::applyCommand(const char* payload, std::size_t length) {
    if (payload == nullptr || length == 0 || length > kMaxCommandBytes) {
        return CommandResult::Ignored;
    }

    JsonDocument doc;
    const DeserializationError err = deserializeJson(doc, payload, length);
    if (err || !doc.is<JsonObjectConst>()) {
        return CommandResult::Ignored;
    }

    if (!isValidVersionOne(doc["v"])) {
        return CommandResult::Ignored;
    }

    if (!doc["mode"].is<const char*>()) {
        return CommandResult::Ignored;
    }
    const char* cmdMode = doc["mode"].as<const char*>();

    if (std::strcmp(cmdMode, "test") == 0) {
        if (!doc["on"].is<bool>() || !doc["color"].is<const char*>()) {
            return CommandResult::Ignored;
        }
        Rgb color{};
        if (!parseHexColor(doc["color"].as<const char*>(), color)) {
            return CommandResult::Ignored;
        }
        mode = Mode::Test;
        testOn = doc["on"].as<bool>();
        testColor = color;
        return CommandResult::AppliedTest;
    }

    if (std::strcmp(cmdMode, "auto") == 0) {
        if (!doc["palette"].isUnbound()) {
            JsonObjectConst palObj = doc["palette"].as<JsonObjectConst>();
            if (palObj.isNull()) return CommandResult::Ignored;

            Palette parsed{};
            if (!parsePaletteMetric(palObj, "temperature", parsed.colors[0])
                || !parsePaletteMetric(palObj, "humidity", parsed.colors[1])
                || !parsePaletteMetric(palObj, "co2", parsed.colors[2])) {
                return CommandResult::Ignored;
            }

            const bool changed = (parsed != palette);
            palette = parsed;
            mode = Mode::Auto;
            testOn = false;
            return changed ? CommandResult::AppliedPaletteChanged
                           : CommandResult::AppliedPaletteUnchanged;
        }

        mode = Mode::Auto;
        testOn = false;
        return CommandResult::AppliedAuto;
    }

    return CommandResult::Ignored;
}

void LedState::advanceClock(uint32_t nowMs) {
    if (!hasTicked) {
        lastTickMs = nowMs;
        hasTicked = true;
        return;
    }
    const uint32_t delta = static_cast<uint32_t>(nowMs - lastTickMs);
    lastTickMs = nowMs;
    blinkClockMs = (blinkClockMs + (delta % kBlinkCycleLcmMs)) % kBlinkCycleLcmMs;
}

StripPixels LedState::render() const {
    StripPixels out{};

    if (mode == Mode::Test) {
        const Rgb fill = testOn ? testColor : kOff;
        for (std::size_t i = 0; i < kLedCount; ++i) out.pixels[i] = fill;
        return out;
    }

    const bool slowOn = (blinkClockMs % kSlowBlinkPeriodMs) < (kSlowBlinkPeriodMs / 2);
    const bool netOn = (blinkClockMs % kNetBlinkPeriodMs) < (kNetBlinkPeriodMs / 2);
    const bool warmFirst = (blinkClockMs % kWarmBlinkPeriodMs) < (kWarmBlinkPeriodMs / 2);
    const bool errOn = (blinkClockMs % kErrorBlinkPeriodMs) < (kErrorBlinkPeriodMs / 2);

    // Cặp 1–2: hệ thống (bóng 1 trắng nháy chậm báo đang chạy; bóng 2 xanh dương báo WiFi+MQTT).
    out.pixels[0] = slowOn ? kSystemRunColor : kOff;
    out.pixels[1] = (networkConnected || netOn) ? kSystemNetColor : kOff;

    // Cặp 3–4 nhiệt độ, 5–6 độ ẩm, 7–8 CO2.
    const Level metricLevels[kMetricCount] = {levels.temperature, levels.humidity, levels.co2};
    for (std::size_t m = 0; m < kMetricCount; ++m) {
        const std::size_t first = 2 + m * 2;
        const std::size_t second = first + 1;

        switch (status[m]) {
            case SensorStatus::NoData:
                out.pixels[first] = slowOn ? kBlinkWhite : kOff;
                out.pixels[second] = slowOn ? kBlinkWhite : kOff;
                break;
            case SensorStatus::Warming:
                out.pixels[first] = warmFirst ? kBlinkWhite : kOff;
                out.pixels[second] = warmFirst ? kOff : kBlinkWhite;
                break;
            case SensorStatus::Error:
                out.pixels[first] = errOn ? kBlinkWhite : kOff;
                out.pixels[second] = errOn ? kBlinkWhite : kOff;
                break;
            case SensorStatus::Ok: {
                const std::size_t idx = levelIndex(metricLevels[m]);
                const Rgb color = (idx < kLevelCount) ? palette.colors[m][idx] : kOff;
                out.pixels[first] = color;
                out.pixels[second] = color;
                break;
            }
        }
    }
    return out;
}

StripPixels LedState::renderAt(uint32_t nowMs) {
    advanceClock(nowMs);
    return render();
}

const char* LedState::modeName() const {
    return mode == Mode::Test ? "test" : "auto";
}

} // namespace led_logic
