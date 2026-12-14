#include "led_strip.h"

#include <Adafruit_NeoPixel.h>
#include <Arduino.h>
#include <Preferences.h>

#include <cstring>

#include "pins.h"

// Trên ESP32, đèn được vẽ trong một task FreeRTOS riêng (xem startRenderTask()).
// Bản dựng kiểm thử trên máy tính không có FreeRTOS nên giữ cách vẽ tuần tự qua tick().
#if defined(ESP_PLATFORM)
#include <freertos/FreeRTOS.h>
#include <freertos/semphr.h>
#include <freertos/task.h>
#define LED_STRIP_USE_TASK 1
#else
#define LED_STRIP_USE_TASK 0
#endif

namespace led_strip {
namespace {

// Hằng số phần cứng tách rõ ở đầu file để dễ chỉnh khi lắp mạch thật (U6).
constexpr uint16_t kLedCount = static_cast<uint16_t>(led_logic::kLedCount);
constexpr neoPixelType kLedPixelFormat = NEO_GRB + NEO_KHZ800; // Đổi sang NEO_RGB nếu thanh LED dùng RGB
constexpr bool kLedReverseOrder = false;                       // Đổi true nếu thanh LED gắn ngược đầu dây
constexpr uint8_t kLedBrightness = 64;                         // ~25% để tránh sụt áp đường V5 khi bật 8 bóng trắng

// Namespace riêng cho LED, tuyệt đối không dùng chung với "mq135" hay WiFiManager.
constexpr char kPrefsNamespace[] = "sc_led";
constexpr char kPaletteKey[] = "pal-v1";
constexpr uint32_t kRecordMagic = 0x53434C44U; // "SCLD"
constexpr uint16_t kRecordVersion = 1;

struct StoredPalette {
    uint32_t magic;
    uint16_t version;
    uint16_t checksum;
    led_logic::Palette palette;
    uint8_t reserved; // Đệm rõ ràng để sizeof == 36 byte, không có byte padding ngầm
};
static_assert(sizeof(StoredPalette) == 36, "StoredPalette khong duoc co padding ngam");

Adafruit_NeoPixel strip(kLedCount, pins::ledData, kLedPixelFormat);
Preferences prefs;
led_logic::LedState state;
led_logic::StripPixels lastShown{};
bool hasShown = false;
bool storageReady = false;
bool storedPaletteLoaded = false;
bool lastFlashSaveOk = true;
bool paletteNeedsSave = false;

#if LED_STRIP_USE_TASK
// loop() có thể bị chặn rất lâu khi mất Internet: mqtt.connect() chờ DNS, TCP và bắt tay TLS (tới 20 s)
// rồi thử lại. Nếu vẽ đèn trong loop() thì bóng 1 và 2 đứng yên suốt thời gian đó (đo được 3-4 phút
// trên mạch ngày 14/12). Task riêng có mức ưu tiên cao hơn loopTask (mức 1) nên luôn chen vào để vẽ.
constexpr uint32_t kRenderPeriodMs = 20;
constexpr uint32_t kRenderTaskStackBytes = 3072;
constexpr UBaseType_t kRenderTaskPriority = 2;
#ifdef ARDUINO_RUNNING_CORE
constexpr BaseType_t kRenderTaskCore = ARDUINO_RUNNING_CORE;
#else
constexpr BaseType_t kRenderTaskCore = 1;
#endif
SemaphoreHandle_t stateMutex = nullptr;
TaskHandle_t renderTask = nullptr;
#endif

// Khóa trạng thái đèn dùng chung giữa loop() (lệnh MQTT, số đo, kết nối) và task vẽ đèn.
// Mutex không đệ quy: hàm công khai đã giữ khóa không được gọi hàm công khai khác.
// Trên máy tính không có task nên khóa không làm gì.
class StateLock {
public:
    StateLock() {
#if LED_STRIP_USE_TASK
        if (stateMutex != nullptr) {
            xSemaphoreTake(stateMutex, portMAX_DELAY);
        }
#endif
    }
    ~StateLock() {
#if LED_STRIP_USE_TASK
        if (stateMutex != nullptr) {
            xSemaphoreGive(stateMutex);
        }
#endif
    }
    StateLock(const StateLock&) = delete;
    StateLock& operator=(const StateLock&) = delete;
};

uint16_t computeChecksum(const StoredPalette& rec) {
    uint32_t hash = 2166136261U; // FNV-1a 32-bit rút gọn 16-bit
    const auto mix = [&hash](uint8_t byte) {
        hash ^= byte;
        hash *= 16777619U;
    };
    mix(static_cast<uint8_t>(rec.magic & 0xFF));
    mix(static_cast<uint8_t>((rec.magic >> 8) & 0xFF));
    mix(static_cast<uint8_t>((rec.magic >> 16) & 0xFF));
    mix(static_cast<uint8_t>((rec.magic >> 24) & 0xFF));
    mix(static_cast<uint8_t>(rec.version & 0xFF));
    mix(static_cast<uint8_t>((rec.version >> 8) & 0xFF));
    for (std::size_t m = 0; m < led_logic::kMetricCount; ++m) {
        for (std::size_t l = 0; l < led_logic::kLevelCount; ++l) {
            mix(rec.palette.colors[m][l].r);
            mix(rec.palette.colors[m][l].g);
            mix(rec.palette.colors[m][l].b);
        }
    }
    return static_cast<uint16_t>((hash >> 16) ^ (hash & 0xFFFF));
}

bool validRecord(const StoredPalette& rec) {
    return rec.magic == kRecordMagic
        && rec.version == kRecordVersion
        && rec.reserved == 0
        && rec.checksum == computeChecksum(rec);
}

bool loadStoredPalette(led_logic::Palette& out) {
    if (!storageReady || !prefs.isKey(kPaletteKey)) {
        return false;
    }
    StoredPalette rec{};
    const std::size_t got = prefs.getBytes(kPaletteKey, &rec, sizeof(rec));
    if (got != sizeof(rec) || !validRecord(rec)) {
        Serial.println("[led] hồ sơ bảng màu trong flash hỏng hoặc sai phiên bản, dùng bảng mặc định");
        return false;
    }
    out = rec.palette;
    return true;
}

bool savePaletteToFlash(const led_logic::Palette& pal) {
    if (!storageReady) {
        Serial.println("[led] flash chưa sẵn sàng, không lưu được bảng màu");
        return false;
    }
    StoredPalette rec{};
    rec.magic = kRecordMagic;
    rec.version = kRecordVersion;
    rec.palette = pal;
    rec.checksum = computeChecksum(rec);

    const std::size_t written = prefs.putBytes(kPaletteKey, &rec, sizeof(rec));
    if (written != sizeof(rec)) {
        Serial.println("[led] ghi bảng màu vào flash thất bại");
        return false;
    }

    // Đọc lại để xác nhận dữ liệu thực sự đã ghi nguyên vẹn.
    StoredPalette verify{};
    const std::size_t readBack = prefs.getBytes(kPaletteKey, &verify, sizeof(verify));
    if (readBack != sizeof(verify) || std::memcmp(&rec, &verify, sizeof(rec)) != 0) {
        Serial.println("[led] đọc lại bảng màu sau khi ghi không khớp");
        return false;
    }
    return true;
}

void pushToStrip(const led_logic::StripPixels& frame, bool force) {
    if (!force && hasShown && frame == lastShown) {
        return;
    }
    for (std::size_t i = 0; i < led_logic::kLedCount; ++i) {
        const std::size_t hwIdx = led_logic::physicalIndex(i, kLedReverseOrder);
        const led_logic::Rgb& c = frame.pixels[i];
        strip.setPixelColor(static_cast<uint16_t>(hwIdx), strip.Color(c.r, c.g, c.b));
    }
    strip.show();
    lastShown = frame;
    hasShown = true;
}

void renderNow(bool force) {
    const led_logic::StripPixels frame = state.renderAt(millis());
    pushToStrip(frame, force);
}

void persistPalette(bool retry) {
    lastFlashSaveOk = savePaletteToFlash(state.palette);
    if (lastFlashSaveOk) {
        paletteNeedsSave = false;
        storedPaletteLoaded = true;
        Serial.println(retry ? "[led/cmd] đã lưu lại bảng màu 9 màu vào flash"
                             : "[led/cmd] đã lưu bảng màu 9 màu vào flash");
    }
}

#if LED_STRIP_USE_TASK
void renderTaskMain(void*) {
    TickType_t lastWake = xTaskGetTickCount();
    const TickType_t period = pdMS_TO_TICKS(kRenderPeriodMs) > 0 ? pdMS_TO_TICKS(kRenderPeriodMs) : 1;
    for (;;) {
        {
            StateLock lock;
            renderNow(false); // chỉ gọi strip.show() khi khung hình đổi
        }
        vTaskDelayUntil(&lastWake, period);
    }
}

void startRenderTask() {
    if (renderTask != nullptr || stateMutex == nullptr) {
        if (stateMutex == nullptr) {
            Serial.println("[led] không tạo được mutex, vẽ đèn trong loop()");
        }
        return;
    }
    const BaseType_t ok = xTaskCreatePinnedToCore(renderTaskMain, "led", kRenderTaskStackBytes, nullptr,
                                                  kRenderTaskPriority, &renderTask, kRenderTaskCore);
    if (ok != pdPASS) {
        renderTask = nullptr;
        Serial.println("[led] không tạo được task vẽ đèn, vẽ đèn trong loop()");
        return;
    }
    Serial.println("[led] task vẽ đèn đã chạy, nhịp nháy không phụ thuộc loop()");
}
#endif

} // namespace

void begin() {
#if LED_STRIP_USE_TASK
    if (stateMutex == nullptr) {
        stateMutex = xSemaphoreCreateMutex();
    }
#endif
    {
        StateLock lock;
        state.reset();
        hasShown = false;
        storedPaletteLoaded = false;
        lastFlashSaveOk = true;
        paletteNeedsSave = false;

        storageReady = prefs.begin(kPrefsNamespace);
        if (!storageReady) {
            Serial.println("[led] không mở được Preferences (sc_led), dùng bảng mặc định");
        } else {
            led_logic::Palette loaded{};
            if (loadStoredPalette(loaded)) {
                state.setPalette(loaded);
                storedPaletteLoaded = true;
                Serial.println("[led] đã nạp bảng màu từ flash");
            } else {
                Serial.println("[led] dùng bảng màu mặc định");
            }
        }

        strip.begin();
        strip.setBrightness(kLedBrightness);
        renderNow(true);
    }
#if LED_STRIP_USE_TASK
    startRenderTask();
#endif
}

void update(const sc::Readings& readings) {
    StateLock lock;
    state.updateReadings(readings);
    renderNow(false);
}

void tick() {
#if LED_STRIP_USE_TASK
    if (renderTask != nullptr) {
        return; // task riêng đã vẽ mỗi 20 ms
    }
#endif
    StateLock lock;
    renderNow(false);
}

void setNetworkConnected(bool connected) {
    StateLock lock;
    state.setNetworkConnected(connected);
    renderNow(false);
}

void handleCommand(const std::uint8_t* payload, unsigned int length) {
    StateLock lock;
    const led_logic::CommandResult res = state.applyCommand(
        reinterpret_cast<const char*>(payload), static_cast<std::size_t>(length));

    switch (res) {
        case led_logic::CommandResult::Ignored:
            Serial.printf("[led/cmd] bỏ qua lệnh không hợp lệ (%u byte)\n", length);
            return;
        case led_logic::CommandResult::AppliedAuto:
            Serial.println("[led/cmd] về chế độ tự động (giữ bảng màu đã lưu)");
            break;
        case led_logic::CommandResult::AppliedTest:
            Serial.printf("[led/cmd] kiểm tra đèn (%s)\n", state.testOn ? "bật" : "tắt");
            break;
        case led_logic::CommandResult::AppliedPaletteUnchanged:
            if (!paletteNeedsSave) {
                lastFlashSaveOk = true;
                Serial.println("[led/cmd] bảng màu trùng bảng đang dùng, bỏ qua ghi flash");
                break;
            }
            // Lần ghi trước đó thất bại: thử ghi lại khi nhận lệnh lặp.
            persistPalette(true);
            break;
        case led_logic::CommandResult::AppliedPaletteChanged:
            paletteNeedsSave = true;
            persistPalette(false);
            break;
    }

    renderNow(false);
}

const char* mode() {
    StateLock lock;
    return state.modeName();
}

led_logic::Levels levels() {
    StateLock lock;
    return state.levels;
}

led_logic::Palette palette() {
    StateLock lock;
    return state.palette;
}

bool hasStoredPalette() {
    StateLock lock;
    return storedPaletteLoaded;
}

bool lastSaveOk() {
    StateLock lock;
    return lastFlashSaveOk;
}

} // namespace led_strip
