#include "led_logic.h"

#include <ArduinoJson.h>

#include <cassert>
#include <cmath>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <iostream>
#include <limits>
#include <string>

namespace {

using namespace led_logic;

sc::Readings makeReadings(bool dhtOk, float temp, float hum, bool co2Ok, int ppm, const char* mqState) {
    sc::Readings r{};
    r.dht22 = {dhtOk, temp, hum};
    r.co2 = {co2Ok, ppm, mqState};
    return r;
}

// L01: Bảng ranh giới khớp contract/README.md mục 4 và contract/system.json v0.4.0.
void testRawLevelBoundaries() {
    // Nhiệt độ (°C): <16 alert, 16..<20 watch, 20..30 normal, >30..34 watch, >34 alert
    assert(rawLevel(Metric::Temperature, 15.9) == Level::Alert);
    assert(rawLevel(Metric::Temperature, 16.0) == Level::Watch);
    assert(rawLevel(Metric::Temperature, 19.9) == Level::Watch);
    assert(rawLevel(Metric::Temperature, 20.0) == Level::Normal);
    assert(rawLevel(Metric::Temperature, 30.0) == Level::Normal);
    assert(rawLevel(Metric::Temperature, 30.1) == Level::Watch);
    assert(rawLevel(Metric::Temperature, 34.0) == Level::Watch);
    assert(rawLevel(Metric::Temperature, 34.1) == Level::Alert);

    // Độ ẩm (%): <30 alert, 30..<40 watch, 40..70 normal, >70..85 watch, >85 alert
    assert(rawLevel(Metric::Humidity, 29.9) == Level::Alert);
    assert(rawLevel(Metric::Humidity, 30.0) == Level::Watch);
    assert(rawLevel(Metric::Humidity, 39.9) == Level::Watch);
    assert(rawLevel(Metric::Humidity, 40.0) == Level::Normal);
    assert(rawLevel(Metric::Humidity, 70.0) == Level::Normal);
    assert(rawLevel(Metric::Humidity, 70.1) == Level::Watch);
    assert(rawLevel(Metric::Humidity, 85.0) == Level::Watch);
    assert(rawLevel(Metric::Humidity, 85.1) == Level::Alert);

    // CO2 (ppm): <1000 normal, 1000..<1500 watch, >=1500 alert
    assert(rawLevel(Metric::Co2, 999.0) == Level::Normal);
    assert(rawLevel(Metric::Co2, 1000.0) == Level::Watch);
    assert(rawLevel(Metric::Co2, 1499.0) == Level::Watch);
    assert(rawLevel(Metric::Co2, 1500.0) == Level::Alert);

    // Giá trị không hữu hạn hoặc ngoài miền hợp lệ -> Level::None (không bao giờ thành 0 hay Normal).
    const double nanVal = std::numeric_limits<double>::quiet_NaN();
    const double infVal = std::numeric_limits<double>::infinity();
    assert(rawLevel(Metric::Temperature, nanVal) == Level::None);
    assert(rawLevel(Metric::Temperature, infVal) == Level::None);
    assert(rawLevel(Metric::Temperature, -40.1) == Level::None);
    assert(rawLevel(Metric::Temperature, 80.1) == Level::None);
    assert(rawLevel(Metric::Temperature, -40.0) == Level::Alert);
    assert(rawLevel(Metric::Temperature, 80.0) == Level::Alert);

    assert(rawLevel(Metric::Humidity, -0.1) == Level::None);
    assert(rawLevel(Metric::Humidity, 100.1) == Level::None);
    assert(rawLevel(Metric::Humidity, 0.0) == Level::Alert);
    assert(rawLevel(Metric::Humidity, 100.0) == Level::Alert);

    assert(rawLevel(Metric::Co2, -1.0) == Level::None);
    assert(rawLevel(Metric::Co2, 10001.0) == Level::None);
    assert(rawLevel(Metric::Co2, 0.0) == Level::Normal);
    assert(rawLevel(Metric::Co2, 10000.0) == Level::Alert);

    assert(std::strcmp(levelName(Level::Normal), "normal") == 0);
    assert(std::strcmp(levelName(Level::Watch), "watch") == 0);
    assert(std::strcmp(levelName(Level::Alert), "alert") == 0);
    assert(levelName(Level::None) == nullptr);
}

// L02: Hysteresis đầy đủ cho ngưỡng trên, ngưỡng dưới và nhảy vượt cấp (đối chiếu 46 mốc levels.js).
void testHysteresis() {
    // Nhiệt độ ±0.5 °C — chuỗi ngưỡng trên: 30 -> 30.5 -> 30.6 -> 30 -> 29.5
    Level lv = levelWithHysteresis(Metric::Temperature, 30.0, Level::None);
    assert(lv == Level::Normal);
    lv = levelWithHysteresis(Metric::Temperature, 30.5, lv);
    assert(lv == Level::Normal);
    lv = levelWithHysteresis(Metric::Temperature, 30.6, lv);
    assert(lv == Level::Watch);
    lv = levelWithHysteresis(Metric::Temperature, 30.0, lv);
    assert(lv == Level::Watch);
    lv = levelWithHysteresis(Metric::Temperature, 29.6, lv);
    assert(lv == Level::Watch);
    lv = levelWithHysteresis(Metric::Temperature, 29.5, lv);
    assert(lv == Level::Normal);

    // Nhiệt độ ±0.5 °C — chuỗi ngưỡng dưới: 20 -> 19.5 -> 19.4 -> 20 -> 20.4 -> 20.5
    lv = levelWithHysteresis(Metric::Temperature, 20.0, Level::Normal);
    assert(lv == Level::Normal);
    lv = levelWithHysteresis(Metric::Temperature, 19.5, lv);
    assert(lv == Level::Normal);
    lv = levelWithHysteresis(Metric::Temperature, 19.4, lv);
    assert(lv == Level::Watch);
    lv = levelWithHysteresis(Metric::Temperature, 20.0, lv);
    assert(lv == Level::Watch);
    lv = levelWithHysteresis(Metric::Temperature, 20.4, lv);
    assert(lv == Level::Watch);
    lv = levelWithHysteresis(Metric::Temperature, 20.5, lv);
    assert(lv == Level::Normal);

    // Nhiệt độ — biên Watch <-> Alert và nhảy cóc
    assert(levelWithHysteresis(Metric::Temperature, 34.5, Level::Watch) == Level::Watch);
    assert(levelWithHysteresis(Metric::Temperature, 34.6, Level::Watch) == Level::Alert);
    assert(levelWithHysteresis(Metric::Temperature, 33.6, Level::Alert) == Level::Alert);
    assert(levelWithHysteresis(Metric::Temperature, 33.5, Level::Alert) == Level::Watch);
    assert(levelWithHysteresis(Metric::Temperature, 15.5, Level::Watch) == Level::Watch);
    assert(levelWithHysteresis(Metric::Temperature, 15.4, Level::Watch) == Level::Alert);
    assert(levelWithHysteresis(Metric::Temperature, 16.4, Level::Alert) == Level::Alert);
    assert(levelWithHysteresis(Metric::Temperature, 16.5, Level::Alert) == Level::Watch);
    assert(levelWithHysteresis(Metric::Temperature, 35.0, Level::Normal) == Level::Alert);
    assert(levelWithHysteresis(Metric::Temperature, 15.0, Level::Normal) == Level::Alert);
    assert(levelWithHysteresis(Metric::Temperature, 25.0, Level::Alert) == Level::Normal);

    // Độ ẩm ±2 % — ngưỡng trên, ngưỡng dưới, nhảy cóc
    assert(levelWithHysteresis(Metric::Humidity, 72.0, Level::Normal) == Level::Normal);
    assert(levelWithHysteresis(Metric::Humidity, 72.1, Level::Normal) == Level::Watch);
    assert(levelWithHysteresis(Metric::Humidity, 68.1, Level::Watch) == Level::Watch);
    assert(levelWithHysteresis(Metric::Humidity, 68.0, Level::Watch) == Level::Normal);
    assert(levelWithHysteresis(Metric::Humidity, 87.0, Level::Watch) == Level::Watch);
    assert(levelWithHysteresis(Metric::Humidity, 87.1, Level::Watch) == Level::Alert);
    assert(levelWithHysteresis(Metric::Humidity, 83.1, Level::Alert) == Level::Alert);
    assert(levelWithHysteresis(Metric::Humidity, 83.0, Level::Alert) == Level::Watch);
    assert(levelWithHysteresis(Metric::Humidity, 38.0, Level::Normal) == Level::Normal);
    assert(levelWithHysteresis(Metric::Humidity, 37.9, Level::Normal) == Level::Watch);
    assert(levelWithHysteresis(Metric::Humidity, 41.9, Level::Watch) == Level::Watch);
    assert(levelWithHysteresis(Metric::Humidity, 42.0, Level::Watch) == Level::Normal);
    assert(levelWithHysteresis(Metric::Humidity, 28.0, Level::Watch) == Level::Watch);
    assert(levelWithHysteresis(Metric::Humidity, 27.9, Level::Watch) == Level::Alert);
    assert(levelWithHysteresis(Metric::Humidity, 31.9, Level::Alert) == Level::Alert);
    assert(levelWithHysteresis(Metric::Humidity, 32.0, Level::Alert) == Level::Watch);
    assert(levelWithHysteresis(Metric::Humidity, 88.0, Level::Normal) == Level::Alert);
    assert(levelWithHysteresis(Metric::Humidity, 25.0, Level::Normal) == Level::Alert);
    assert(levelWithHysteresis(Metric::Humidity, 60.0, Level::Alert) == Level::Normal);

    // CO2 ±50 ppm — ngưỡng trên, ngưỡng dưới, nhảy cóc
    assert(levelWithHysteresis(Metric::Co2, 1049.0, Level::Normal) == Level::Normal);
    assert(levelWithHysteresis(Metric::Co2, 1050.0, Level::Normal) == Level::Watch);
    assert(levelWithHysteresis(Metric::Co2, 950.0, Level::Watch) == Level::Watch);
    assert(levelWithHysteresis(Metric::Co2, 949.0, Level::Watch) == Level::Normal);
    assert(levelWithHysteresis(Metric::Co2, 1549.0, Level::Watch) == Level::Watch);
    assert(levelWithHysteresis(Metric::Co2, 1550.0, Level::Watch) == Level::Alert);
    assert(levelWithHysteresis(Metric::Co2, 1450.0, Level::Alert) == Level::Alert);
    assert(levelWithHysteresis(Metric::Co2, 1449.0, Level::Alert) == Level::Watch);
    assert(levelWithHysteresis(Metric::Co2, 1600.0, Level::Normal) == Level::Alert);
    assert(levelWithHysteresis(Metric::Co2, 800.0, Level::Alert) == Level::Normal);

    // Độc lập từng thông số trong LedState
    LedState st;
    st.updateReadings(makeReadings(true, 25.0f, 55.0f, true, 700, "ok"));
    assert(st.levels.temperature == Level::Normal);
    assert(st.levels.humidity == Level::Normal);
    assert(st.levels.co2 == Level::Normal);

    // Nhiệt độ vượt >30.5 -> Watch, độ ẩm giữ trong vùng trễ <=72 -> Normal, CO2 nhảy cóc -> Alert
    st.updateReadings(makeReadings(true, 30.6f, 72.0f, true, 1600, "ok"));
    assert(st.levels.temperature == Level::Watch);
    assert(st.levels.humidity == Level::Normal);
    assert(st.levels.co2 == Level::Alert);
}

// L03: Chưa có dữ liệu, DHT lỗi, MQ warming/lỗi, NaN/ngoài miền và phục hồi.
void testSensorStatesAndBlinking() {
    LedState st;
    // Trước lần đọc đầu tiên: mọi thông số đều NoData (nháy chậm trắng đồng pha), mức None.
    assert(st.levels.temperature == Level::None);
    assert(st.levels.humidity == Level::None);
    assert(st.levels.co2 == Level::None);

    StripPixels f0 = st.renderAt(0);
    assert(f0.pixels[0] == kSystemRunColor); // bóng 1 nháy chậm bật ở t=0
    assert(f0.pixels[1] == kSystemNetColor); // bóng 2 chưa kết nối -> nháy bật ở t=0
    for (std::size_t i = 2; i < kLedCount; ++i) assert(f0.pixels[i] == kBlinkWhite);

    StripPixels f600 = st.renderAt(600);
    assert(f600.pixels[0] == kSystemRunColor); // 600 < 1000 -> bóng 1 vẫn bật
    assert(f600.pixels[1] == kOff);            // 600 >= 500 -> bóng 2 tắt khi chưa nối mạng

    StripPixels f1100 = st.renderAt(1100);
    assert(f1100.pixels[0] == kOff);           // 1100 >= 1000 -> bóng 1 tắt
    for (std::size_t i = 2; i < kLedCount; ++i) assert(f1100.pixels[i] == kOff);

    // Bật kết nối mạng -> bóng 2 luôn sáng xanh dương
    st.setNetworkConnected(true);
    assert(st.renderAt(1600).pixels[1] == kSystemNetColor);

    // DHT22 lỗi, MQ-135 đang làm nóng
    st.updateReadings(makeReadings(false, 0.0f, 0.0f, false, 0, "warming"));
    assert(st.levels.temperature == Level::None);
    assert(st.levels.humidity == Level::None);
    assert(st.levels.co2 == Level::None);

    // Reset clock về 0 bằng đối tượng mới để kiểm từng mốc nháy chính xác
    LedState st2;
    st2.setNetworkConnected(true);
    st2.updateReadings(makeReadings(false, 0.0f, 0.0f, false, 0, "warming"));
    StripPixels t0 = st2.renderAt(0);
    // Lỗi cảm biến (chu kỳ 300ms): 0..149 bật, 150..299 tắt
    assert(t0.pixels[2] == kBlinkWhite && t0.pixels[3] == kBlinkWhite);
    assert(t0.pixels[4] == kBlinkWhite && t0.pixels[5] == kBlinkWhite);
    // MQ warming (luân phiên 500ms): 0..499 bóng 7 bật / bóng 8 tắt
    assert(t0.pixels[6] == kBlinkWhite && t0.pixels[7] == kOff);

    StripPixels t160 = st2.renderAt(160);
    assert(t160.pixels[2] == kOff && t160.pixels[3] == kOff);
    assert(t160.pixels[4] == kOff && t160.pixels[5] == kOff);
    assert(t160.pixels[6] == kBlinkWhite && t160.pixels[7] == kOff);

    StripPixels t520 = st2.renderAt(520);
    // 520 % 1000 = 520 >= 500 -> đảo bóng 7 tắt / bóng 8 bật
    assert(t520.pixels[6] == kOff && t520.pixels[7] == kBlinkWhite);

    // DHT22 chỉ sai 1 thông số (temperature NaN, humidity 60% hợp lệ) -> chỉ cặp 3-4 lỗi, cặp 5-6 vẫn tô màu
    const float nanF = std::numeric_limits<float>::quiet_NaN();
    st2.updateReadings(makeReadings(true, nanF, 60.0f, true, 850, "ok"));
    assert(st2.levels.temperature == Level::None);
    assert(st2.levels.humidity == Level::Normal);
    assert(st2.levels.co2 == Level::Normal);
    StripPixels partial = st2.renderAt(600); // 600 % 300 = 0 -> error blink ON
    assert(partial.pixels[2] == kBlinkWhite && partial.pixels[3] == kBlinkWhite);
    assert(partial.pixels[4] == defaultPalette().colors[1][0]);
    assert(partial.pixels[6] == defaultPalette().colors[2][0]);

    // Phục hồi đầy đủ
    st2.updateReadings(makeReadings(true, 26.0f, 60.0f, true, 850, "ok"));
    assert(st2.levels.temperature == Level::Normal);
    assert(st2.renderAt(700).pixels[2] == defaultPalette().colors[0][0]);
}

// L04 & L05: Parse led/cmd theo độ dài thực (không giả định NUL), từ chối lệnh hỏng, test 8 bóng, lặp lệnh.
void testCommandsAndTestMode() {
    LedState st;
    st.setNetworkConnected(true);
    st.updateReadings(makeReadings(true, 25.0f, 55.0f, true, 700, "ok"));

    // Payload không kết thúc bằng NUL (có rác phía sau độ dài thực)
    const char rawBuf[] = "{\"v\":1,\"mode\":\"test\",\"on\":true,\"color\":\"#00c9b7\"}GARBAGE_NOT_NUL";
    const std::size_t exactLen = std::strlen("{\"v\":1,\"mode\":\"test\",\"on\":true,\"color\":\"#00c9b7\"}");
    assert(st.applyCommand(rawBuf, exactLen) == CommandResult::AppliedTest);
    assert(std::strcmp(st.modeName(), "test") == 0);

    // Chế độ test ON: cả 8 bóng (gồm cả bóng hệ thống 1-2) đều là #00C9B7
    const Rgb teal{0x00, 0xC9, 0xB7};
    StripPixels testOnFrame = st.renderAt(0);
    for (std::size_t i = 0; i < kLedCount; ++i) assert(testOnFrame.pixels[i] == teal);

    // Chế độ test OFF: cả 8 bóng (gồm cả bóng hệ thống 1-2) đều tắt
    const char* testOff = "{\"v\":1,\"mode\":\"test\",\"on\":false,\"color\":\"#00C9B7\"}";
    assert(st.applyCommand(testOff, std::strlen(testOff)) == CommandResult::AppliedTest);
    StripPixels testOffFrame = st.renderAt(500);
    for (std::size_t i = 0; i < kLedCount; ++i) assert(testOffFrame.pixels[i] == kOff);

    // Áp dụng bảng màu 9 màu hợp lệ
    const char* palCmd =
        "{\"v\":1,\"mode\":\"auto\",\"palette\":{"
        "\"temperature\":[\"#00C9B7\",\"#FF7A00\",\"#8A3FFF\"],"
        "\"humidity\":[\"#22e05a\",\"#ff7a00\",\"#ff2a2a\"],"
        "\"co2\":[\"#FFFFFF\",\"#FFD400\",\"#FF3FA4\"]}}";
    assert(st.applyCommand(palCmd, std::strlen(palCmd)) == CommandResult::AppliedPaletteChanged);
    assert(std::strcmp(st.modeName(), "auto") == 0);

    const Palette savedPal = st.palette;
    assert((savedPal.colors[0][0] == Rgb{0x00, 0xC9, 0xB7}));
    assert((savedPal.colors[1][1] == Rgb{0xFF, 0x7A, 0x00}));
    assert((savedPal.colors[2][2] == Rgb{0xFF, 0x3F, 0xA4}));

    // Gửi lặp cùng bảng màu -> AppliedPaletteUnchanged (tránh ghi flash dư)
    assert(st.applyCommand(palCmd, std::strlen(palCmd)) == CommandResult::AppliedPaletteUnchanged);

    // Về test rồi về auto (không kèm palette) -> giữ bảng màu đã lưu và khôi phục bóng hệ thống
    assert(st.applyCommand(rawBuf, exactLen) == CommandResult::AppliedTest);
    const char* autoCmd = "{\"v\":1,\"mode\":\"auto\"}";
    assert(st.applyCommand(autoCmd, std::strlen(autoCmd)) == CommandResult::AppliedAuto);
    assert(std::strcmp(st.modeName(), "auto") == 0);
    assert(st.palette == savedPal);
    StripPixels backAuto = st.renderAt(1000);
    assert(backAuto.pixels[1] == kSystemNetColor);
    assert(backAuto.pixels[2] == savedPal.colors[0][0]);

    // Các lệnh hỏng / quá dài -> bị bỏ qua, không làm mất bảng màu và chế độ đang dùng
    const char* badCommands[] = {
        "",
        "{",
        "[]",
        "{\"v\":2,\"mode\":\"auto\"}",
        "{\"v\":\"1\",\"mode\":\"auto\"}",
        "{\"v\":true,\"mode\":\"auto\"}",
        "{\"v\":1.5,\"mode\":\"auto\"}",
        "{\"mode\":\"auto\"}",
        "{\"v\":1,\"mode\":\"blink\"}",
        "{\"v\":1,\"mode\":\"test\",\"on\":\"yes\",\"color\":\"#FFFFFF\"}",
        "{\"v\":1,\"mode\":\"test\",\"on\":true,\"color\":\"#FFF\"}",
        "{\"v\":1,\"mode\":\"test\",\"on\":true,\"color\":\"FF0000\"}",
        "{\"v\":1,\"mode\":\"test\",\"on\":true,\"color\":\"#GGGGGG\"}",
        "{\"v\":1,\"mode\":\"auto\",\"palette\":null}",
        "{\"v\":1,\"mode\":\"auto\",\"palette\":[]}",
        // Thiếu co2
        "{\"v\":1,\"mode\":\"auto\",\"palette\":{\"temperature\":[\"#111111\",\"#222222\",\"#333333\"],\"humidity\":[\"#111111\",\"#222222\",\"#333333\"]}}",
        // Chỉ có 2 màu
        "{\"v\":1,\"mode\":\"auto\",\"palette\":{\"temperature\":[\"#111111\",\"#222222\"],\"humidity\":[\"#111111\",\"#222222\",\"#333333\"],\"co2\":[\"#111111\",\"#222222\",\"#333333\"]}}",
        // Có 4 màu
        "{\"v\":1,\"mode\":\"auto\",\"palette\":{\"temperature\":[\"#111111\",\"#222222\",\"#333333\",\"#444444\"],\"humidity\":[\"#111111\",\"#222222\",\"#333333\"],\"co2\":[\"#111111\",\"#222222\",\"#333333\"]}}",
        // Sai 1 mã màu
        "{\"v\":1,\"mode\":\"auto\",\"palette\":{\"temperature\":[\"#111111\",\"#222222\",\"#333333\"],\"humidity\":[\"#111111\",\"vang\",\"#333333\"],\"co2\":[\"#111111\",\"#222222\",\"#333333\"]}}",
    };
    for (const char* bad : badCommands) {
        assert(st.applyCommand(bad, std::strlen(bad)) == CommandResult::Ignored);
        assert(st.palette == savedPal);
        assert(std::strcmp(st.modeName(), "auto") == 0);
    }

    // Payload vượt kMaxCommandBytes (512 byte)
    std::string huge(kMaxCommandBytes + 1, ' ');
    assert(st.applyCommand(huge.data(), huge.size()) == CommandResult::Ignored);
    assert(st.applyCommand(nullptr, 10) == CommandResult::Ignored);
}

// L07: Đồng hồ nháy vượt vòng millis() 32-bit và ánh xạ đảo chiều bóng 1..8.
void testWrapAroundAndIndexMapping() {
    LedState st;
    // Bắt đầu sát giới hạn uint32_t (còn 200 ms trước khi quay về 0)
    const uint32_t nearMax = 0xFFFFFFFFU - 200U;
    assert(st.renderAt(nearMax).pixels[0] == kSystemRunColor); // blinkClock = 0 -> bật

    // Bước thêm 1100 ms xuyên qua 0 (quay vòng 32-bit)
    const uint32_t afterWrap = static_cast<uint32_t>(nearMax + 1100U);
    assert(afterWrap < nearMax);
    assert(st.renderAt(afterWrap).pixels[0] == kOff);          // blinkClock = 1100 -> tắt

    // Bước thêm 1000 ms -> blinkClock = 2100 -> 2100 % 2000 = 100 -> bật lại
    assert(st.renderAt(static_cast<uint32_t>(afterWrap + 1000U)).pixels[0] == kSystemRunColor);

    // Ánh xạ đảo chiều thanh LED
    assert(physicalIndex(0, false) == 0);
    assert(physicalIndex(7, false) == 7);
    assert(physicalIndex(0, true) == 7);
    assert(physicalIndex(7, true) == 0);
    assert(physicalIndex(2, true) == 5);
}

// Đối chiếu trực tiếp hằng số ngưỡng, miền valid và hysteresis trong led_logic.cpp với contract/system.json.
void testMatchesContractSystemJson() {
    std::ifstream file("../contract/system.json");
    if (!file.is_open()) {
        file.open("contract/system.json");
    }
    if (!file.is_open()) {
        std::cerr << "FAIL: khong mo duoc contract/system.json de doi chieu nguong\n";
        std::exit(1);
    }

    JsonDocument doc;
    const DeserializationError err = deserializeJson(doc, file);
    if (err) {
        std::cerr << "FAIL: doc JSON contract/system.json loi: " << err.c_str() << "\n";
        std::exit(1);
    }

    const struct {
        Metric metric;
        const char* name;
    } items[kMetricCount] = {
        {Metric::Temperature, "temperature"},
        {Metric::Humidity, "humidity"},
        {Metric::Co2, "co2"},
    };

    bool ok = true;
    const auto expectNear = [&](const char* metricName, const char* field, double got, double want) {
        if (std::fabs(got - want) > 1e-9) {
            std::cerr << "FAIL [contract mismatch] " << metricName << "." << field
                      << ": led_logic=" << got << " != contract=" << want << "\n";
            ok = false;
        }
    };
    const auto expectBool = [&](const char* metricName, const char* field, bool got, bool want) {
        if (got != want) {
            std::cerr << "FAIL [contract mismatch] " << metricName << "." << field
                      << ": led_logic=" << (got ? "true" : "false")
                      << " != contract=" << (want ? "true" : "false") << "\n";
            ok = false;
        }
    };

    for (std::size_t m = 0; m < kMetricCount; ++m) {
        const char* name = items[m].name;
        const MetricSpec& spec = metricSpec(items[m].metric);

        JsonArrayConst valid = doc["metrics"][name]["valid"].as<JsonArrayConst>();
        if (valid.isNull() || valid.size() != 2) {
            std::cerr << "FAIL: thieu metrics." << name << ".valid trong contract/system.json\n";
            std::exit(1);
        }
        expectNear(name, "valid[0]", spec.validMin, valid[0].as<double>());
        expectNear(name, "valid[1]", spec.validMax, valid[1].as<double>());
        expectNear(name, "hysteresis", spec.hysteresis, doc["hysteresis"][name].as<double>());

        JsonArrayConst bands = doc["levels"][name]["bands"].as<JsonArrayConst>();
        if (bands.isNull() || bands.size() != spec.bandCount) {
            std::cerr << "FAIL [contract mismatch] " << name << ".bands.size: led_logic="
                      << spec.bandCount << " != contract=" << bands.size() << "\n";
            ok = false;
            continue;
        }

        for (std::size_t i = 0; i < spec.bandCount; ++i) {
            const Band& b = spec.bands[i];
            JsonObjectConst cb = bands[i].as<JsonObjectConst>();
            const std::string prefix = "bands[" + std::to_string(i) + "]";

            const char* gotLevel = levelName(b.level);
            const char* wantLevel = cb["level"].as<const char*>();
            if (gotLevel == nullptr || wantLevel == nullptr || std::strcmp(gotLevel, wantLevel) != 0) {
                std::cerr << "FAIL [contract mismatch] " << name << "." << prefix << ".level: led_logic="
                          << (gotLevel ? gotLevel : "null") << " != contract=" << (wantLevel ? wantLevel : "null") << "\n";
                ok = false;
            }

            const bool wantHasMin = !cb["min"].isUnbound();
            expectBool(name, (prefix + ".hasMin").c_str(), b.hasMin, wantHasMin);
            if (b.hasMin && wantHasMin) {
                expectNear(name, (prefix + ".min").c_str(), b.min, cb["min"].as<double>());
                const bool wantMinInc = cb["minInclusive"].isUnbound() ? true : cb["minInclusive"].as<bool>();
                expectBool(name, (prefix + ".minInclusive").c_str(), b.minInclusive, wantMinInc);
            }

            const bool wantHasMax = !cb["max"].isUnbound();
            expectBool(name, (prefix + ".hasMax").c_str(), b.hasMax, wantHasMax);
            if (b.hasMax && wantHasMax) {
                expectNear(name, (prefix + ".max").c_str(), b.max, cb["max"].as<double>());
                const bool wantMaxInc = cb["maxInclusive"].isUnbound() ? true : cb["maxInclusive"].as<bool>();
                expectBool(name, (prefix + ".maxInclusive").c_str(), b.maxInclusive, wantMaxInc);
            }
        }
    }

    if (!ok) {
        std::exit(1);
    }
}

} // namespace

int main() {
    testRawLevelBoundaries();
    testHysteresis();
    testSensorStatesAndBlinking();
    testCommandsAndTestMode();
    testWrapAroundAndIndexMapping();
    testMatchesContractSystemJson();
    std::cout << "PASS: LED pure logic (boundaries, hysteresis, states, commands, wrap-around, contract sync)\n";
    return 0;
}
