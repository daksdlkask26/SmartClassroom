#include "led_strip.h"

#include <Adafruit_NeoPixel.h>
#include <Arduino.h>
#include <Preferences.h>

#include <cassert>
#include <cstring>
#include <iostream>
#include <map>
#include <string>
#include <vector>

namespace {

uint32_t nowMs = 0;

// Stub Preferences phân tách theo namespace để kiểm chứng không đụng namespace "mq135".
std::string activeNamespace;
std::map<std::string, std::map<std::string, std::vector<unsigned char>>> nvs;
bool failPrefsBegin = false;
bool failPrefsWrite = false;
bool corruptReadBack = false;
int putBytesCalls = 0;

// Stub Adafruit_NeoPixel
bool stripBeginCalled = false;
uint8_t stripBrightness = 0;
uint32_t stripPixels[8] = {};
int stripShowCalls = 0;

void resetHardwareState() {
    stripBeginCalled = false;
    stripBrightness = 0;
    std::memset(stripPixels, 0, sizeof(stripPixels));
    stripShowCalls = 0;
}

void sendCmd(const char* json) {
    led_strip::handleCommand(reinterpret_cast<const std::uint8_t*>(json),
                             static_cast<unsigned int>(std::strlen(json)));
}

uint32_t rgbHex(uint8_t r, uint8_t g, uint8_t b) {
    return Adafruit_NeoPixel::Color(r, g, b);
}

// L06: Flash trống -> bảng mặc định; lưu bảng tùy chỉnh -> khởi động lại đọc đúng; không đụng namespace mq135.
void testFreshBootSaveAndRebootPersistence() {
    nvs.clear();
    nvs["mq135"]["cal-v1"] = {0xAA, 0xBB, 0xCC, 0xDD}; // Dữ liệu MQ-135 phải giữ nguyên
    failPrefsBegin = false;
    failPrefsWrite = false;
    corruptReadBack = false;
    putBytesCalls = 0;
    nowMs = 0;
    resetHardwareState();

    led_strip::begin();
    assert(stripBeginCalled);
    assert(stripBrightness == 64); // Giới hạn độ sáng an toàn ~25%
    assert(stripShowCalls == 1);
    assert(std::strcmp(led_strip::mode(), "auto") == 0);
    assert(!led_strip::hasStoredPalette());
    assert(led_strip::palette() == led_logic::defaultPalette());

    // Gọi tick() cùng thời điểm không làm gọi strip.show() dư thừa
    led_strip::tick();
    assert(stripShowCalls == 1);

    // Gửi bảng màu tùy chỉnh -> lưu vào namespace "sc_led"
    const char* customCmd =
        "{\"v\":1,\"mode\":\"auto\",\"palette\":{"
        "\"temperature\":[\"#00C9B7\",\"#FF7A00\",\"#8A3FFF\"],"
        "\"humidity\":[\"#22E05A\",\"#FF7A00\",\"#FF2A2A\"],"
        "\"co2\":[\"#FFFFFF\",\"#FFD400\",\"#FF3FA4\"]}}";
    sendCmd(customCmd);
    assert(putBytesCalls == 1);
    assert(led_strip::lastSaveOk());
    assert(led_strip::hasStoredPalette());
    assert(activeNamespace == "sc_led");

    // Gửi lặp cùng bảng màu -> không ghi flash dư
    sendCmd(customCmd);
    assert(putBytesCalls == 1);
    assert(led_strip::lastSaveOk());

    // Vào test mode (cả 8 bóng màu #00C9B7) -> không ghi flash
    const char* testCmd = "{\"v\":1,\"mode\":\"test\",\"on\":true,\"color\":\"#00C9B7\"}";
    sendCmd(testCmd);
    assert(putBytesCalls == 1);
    assert(std::strcmp(led_strip::mode(), "test") == 0);
    for (int i = 0; i < 8; ++i) assert(stripPixels[i] == rgbHex(0x00, 0xC9, 0xB7));

    // Khởi động lại khi đang ở test mode -> luôn về auto với bảng màu đã lưu trong flash
    const led_logic::Palette expectedPal = led_strip::palette();
    nowMs = 0;
    resetHardwareState();
    led_strip::begin();
    assert(std::strcmp(led_strip::mode(), "auto") == 0);
    assert(led_strip::hasStoredPalette());
    assert(led_strip::palette() == expectedPal);

    // Dữ liệu namespace mq135 tuyệt đối không bị ảnh hưởng
    assert((nvs["mq135"]["cal-v1"] == std::vector<unsigned char>{0xAA, 0xBB, 0xCC, 0xDD}));
}

// L06: Hồ sơ flash hỏng / cụt / sai phiên bản -> dùng mặc định, không crash.
void testCorruptAndWrongVersionFlashFallsBackToDefault() {
    // 1. Cụt byte
    nvs["sc_led"]["pal-v1"] = {0x01, 0x02, 0x03};
    led_strip::begin();
    assert(!led_strip::hasStoredPalette());
    assert(led_strip::palette() == led_logic::defaultPalette());

    // 2. Lưu bản hợp lệ rồi lật bit dữ liệu palette (lỗi checksum), lật bit version và byte reserved
    const char* customCmd =
        "{\"v\":1,\"mode\":\"auto\",\"palette\":{"
        "\"temperature\":[\"#112233\",\"#445566\",\"#778899\"],"
        "\"humidity\":[\"#22E05A\",\"#FFD400\",\"#FF2A2A\"],"
        "\"co2\":[\"#22E05A\",\"#FFD400\",\"#FF2A2A\"]}}";
    sendCmd(customCmd);
    assert(led_strip::lastSaveOk());
    const auto validBlob = nvs["sc_led"]["pal-v1"];
    assert(validBlob.size() == 36);

    // Lỗi checksum trong vùng palette (byte 8)
    nvs["sc_led"]["pal-v1"] = validBlob;
    nvs["sc_led"]["pal-v1"][8] ^= 0xFF;
    led_strip::begin();
    assert(!led_strip::hasStoredPalette());
    assert(led_strip::palette() == led_logic::defaultPalette());

    // Sai phiên bản hồ sơ (byte 4)
    nvs["sc_led"]["pal-v1"] = validBlob;
    nvs["sc_led"]["pal-v1"][4] = 99;
    led_strip::begin();
    assert(!led_strip::hasStoredPalette());
    assert(led_strip::palette() == led_logic::defaultPalette());

    // Byte reserved bị sửa (byte 35)
    nvs["sc_led"]["pal-v1"] = validBlob;
    nvs["sc_led"]["pal-v1"].back() ^= 0xFF;
    led_strip::begin();
    assert(!led_strip::hasStoredPalette());
    assert(led_strip::palette() == led_logic::defaultPalette());

    // 3. Không mở được Preferences
    failPrefsBegin = true;
    led_strip::begin();
    assert(!led_strip::hasStoredPalette());
    sendCmd(customCmd);
    assert(!led_strip::lastSaveOk());
    failPrefsBegin = false;
}

// L06: Ghi flash lỗi hoặc đọc lại sai -> báo lỗi và cho phép thử lưu lại khi gửi lặp lệnh.
void testWriteAndReadbackFailureRecovery() {
    nvs.clear();
    putBytesCalls = 0;
    led_strip::begin();

    const char* customCmd =
        "{\"v\":1,\"mode\":\"auto\",\"palette\":{"
        "\"temperature\":[\"#AA0000\",\"#00AA00\",\"#0000AA\"],"
        "\"humidity\":[\"#22E05A\",\"#FFD400\",\"#FF2A2A\"],"
        "\"co2\":[\"#22E05A\",\"#FFD400\",\"#FF2A2A\"]}}";

    // Ghi thất bại (putBytes trả 0)
    failPrefsWrite = true;
    sendCmd(customCmd);
    assert(!led_strip::lastSaveOk());
    assert(!led_strip::hasStoredPalette());
    assert(putBytesCalls == 1);

    // Gửi lặp lại cùng lệnh sau khi flash hết lỗi -> phải ghi lại thành công
    failPrefsWrite = false;
    sendCmd(customCmd);
    assert(putBytesCalls == 2);
    assert(led_strip::lastSaveOk());
    assert(led_strip::hasStoredPalette());

    // Lỗi đọc lại không khớp (simulate flash ghi dở)
    const char* secondCmd =
        "{\"v\":1,\"mode\":\"auto\",\"palette\":{"
        "\"temperature\":[\"#123456\",\"#654321\",\"#ABCDEF\"],"
        "\"humidity\":[\"#22E05A\",\"#FFD400\",\"#FF2A2A\"],"
        "\"co2\":[\"#22E05A\",\"#FFD400\",\"#FF2A2A\"]}}";
    corruptReadBack = true;
    sendCmd(secondCmd);
    assert(!led_strip::lastSaveOk());
    corruptReadBack = false;
}

// L07: Tick độc lập không chặn khi mất mạng, update readings và getter levels().
void testOfflineTickAndLevelsGetter() {
    nvs.clear();
    nowMs = 0xFFFFFF00U;
    resetHardwareState();
    led_strip::begin();
    led_strip::setNetworkConnected(false);

    sc::Readings r{};
    r.dht22 = {true, 31.0f, 55.0f};
    r.co2 = {true, 1600, "ok"};
    led_strip::update(r);

    const auto lvs = led_strip::levels();
    assert(lvs.temperature == led_logic::Level::Watch);
    assert(lvs.humidity == led_logic::Level::Normal);
    assert(lvs.co2 == led_logic::Level::Alert);

    // Bóng 3-4 vàng (#FFD400), 5-6 xanh lá (#22E05A), 7-8 đỏ (#FF2A2A)
    assert(stripPixels[2] == rgbHex(0xFF, 0xD4, 0x00));
    assert(stripPixels[4] == rgbHex(0x22, 0xE0, 0x5A));
    assert(stripPixels[6] == rgbHex(0xFF, 0x2A, 0x2A));

    // Tiến thời gian vượt mốc quay vòng 32-bit -> bóng 2 (mất mạng) đổi trạng thái nháy
    const uint32_t beforeLed1 = stripPixels[1];
    const int showsBefore = stripShowCalls;
    nowMs = static_cast<uint32_t>(nowMs + 600U); // xuyên qua 0xFFFFFFFF -> 0x00000158
    led_strip::tick();
    assert(stripPixels[1] != beforeLed1);
    assert(stripShowCalls == showsBefore + 1);
}

} // namespace

// ---------- Triển khai stub ----------
TestSerial Serial;
int TestSerial::available() const { return 0; }
int TestSerial::read() { return -1; }
uint32_t millis() { return nowMs; }

void Adafruit_NeoPixel::begin() { stripBeginCalled = true; }
void Adafruit_NeoPixel::setBrightness(uint8_t b) { stripBrightness = b; }
void Adafruit_NeoPixel::setPixelColor(uint16_t n, uint32_t color) {
    if (n < 8) stripPixels[n] = color;
}
void Adafruit_NeoPixel::show() { ++stripShowCalls; }

bool Preferences::begin(const char* name) {
    if (failPrefsBegin) return false;
    activeNamespace = name ? name : "";
    return true;
}

bool Preferences::isKey(const char* key) {
    const auto nsIt = nvs.find(activeNamespace);
    if (nsIt == nvs.end()) return false;
    return nsIt->second.find(key ? key : "") != nsIt->second.end();
}

std::size_t Preferences::getBytes(const char* key, void* value, std::size_t size) {
    const auto nsIt = nvs.find(activeNamespace);
    if (nsIt == nvs.end()) return 0;
    const auto keyIt = nsIt->second.find(key ? key : "");
    if (keyIt == nsIt->second.end() || keyIt->second.size() != size) return 0;
    std::memcpy(value, keyIt->second.data(), size);
    if (corruptReadBack && size > 0) {
        static_cast<unsigned char*>(value)[size - 1] ^= 0x01;
    }
    return size;
}

std::size_t Preferences::putBytes(const char* key, const void* value, std::size_t size) {
    ++putBytesCalls;
    if (failPrefsWrite) return 0;
    const auto* bytes = static_cast<const unsigned char*>(value);
    nvs[activeNamespace][key ? key : ""].assign(bytes, bytes + size);
    return size;
}

bool Preferences::remove(const char* key) {
    nvs[activeNamespace].erase(key ? key : "");
    return true;
}

int main() {
    testFreshBootSaveAndRebootPersistence();
    testCorruptAndWrongVersionFlashFallsBackToDefault();
    testWriteAndReadbackFailureRecovery();
    testOfflineTickAndLevelsGetter();
    std::cout << "PASS: LED strip adapter (Preferences persistence, readback, brightness, wrap-around)\n";
    return 0;
}
