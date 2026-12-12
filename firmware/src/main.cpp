// Firmware ESP32: khung chung của nhóm. File này chỉ điều phối: kết nối Wi-Fi và MQTT,
// đọc cảm biến định kỳ, cập nhật thanh LED cục bộ (độc lập mạng) rồi ghép bản tin telemetry.
// Logic của từng thiết bị nằm trong file riêng:
//   - dht22_sensor.*   Thành (ID 1)
//   - mq135_sensor.*   Tuấn  (ID 2), phần toán ở mq135_algorithm.*
//   - led_strip.*      Uy    (ID 3), phần logic thuần ở led_logic.*
// Các module không gọi nhau: main.cpp đọc cảm biến rồi truyền kết quả sang module cần dùng.
// Định dạng bản tin theo contract/README.md mục 2. Hằng số theo contract/system.json.
//   - wifi_setup.*     Thành (ID 10) cấu hình WiFi qua portal, nút BOOT để đổi mạng

#include <Arduino.h>
#include <ArduinoJson.h>
#include <PubSubClient.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>

#include <cmath>
#include <cstdio>
#include <cstring>
#include <ctime>

#include "dht22_sensor.h"
#include "led_strip.h"
#include "mq135_sensor.h"
#include "pins.h"
#include "readings.h"
#include "root_ca.h"
#include "secrets.h"
#include "wifi_setup.h"

// build_info.h do script/sync-sketch.cjs sinh ra (mã commit và giờ dựng). Không có thì ghi "dev".
#if __has_include("build_info.h")
#include "build_info.h"
#endif
#ifndef BUILD_ID
#define BUILD_ID "dev"
#endif

namespace {

constexpr char kFirmwareVersion[] = "0.1.0";
constexpr char kDeviceId[] = "sc-01";
constexpr unsigned long kSensorIntervalMs = 5UL * 1000UL;       // Nhịp đọc cảm biến cục bộ cho LED (độc lập publish)
constexpr unsigned long kFirstSensorReadDelayMs = 2500UL;       // DHT22 cần ~2 giây sau khi cấp nguồn
constexpr uint16_t kDefaultTelemetryIntervalS = 30;             // timing.intervalS (reboot luôn quay về 30s)
constexpr uint16_t kAllowedIntervalsS[] = {5, 10, 15, 20, 30, 60}; // timing.intervalOptionsS
constexpr unsigned long kFastIntervalMaxMs = 900UL * 1000UL;    // timing.fastIntervalMaxS (15 phút tự về 30s)
constexpr unsigned int kMaxConfigPayloadBytes = 128;
constexpr unsigned long kFirstTelemetryDelayMs = 3000UL;
constexpr unsigned long kMqttRetryMinMs = 5UL * 1000UL;         // Backoff nối lại MQTT khi mất mạng: 5s -> 10s -> ... -> 60s
constexpr unsigned long kMqttRetryMaxMs = 60UL * 1000UL;
constexpr unsigned long kNtpWaitMs = 10UL * 1000UL;
constexpr time_t kMinValidEpoch = 1700000000; // 2023: coi như đã đồng bộ giờ
constexpr uint16_t kMqttBufferBytes = 512;    // mặc định 256 làm rơi bản tin (contract mục 7)

constexpr char kLwtPayload[] = "{\"v\":1,\"online\":false}";

constexpr bool kMqttUsesTls = secrets::mqttPort == 8883;
WiFiClient lanClient;
WiFiClientSecure secureClient;
PubSubClient mqtt(kMqttUsesTls ? static_cast<Client&>(secureClient) : static_cast<Client&>(lanClient));

char telemetryTopic[64];
char statusTopic[64];
char ledCmdTopic[64];
char configCmdTopic[64];
char clientId[32];
char bootId[9];

// Chu kỳ gửi telemetry hiện hành (chỉ lưu tạm trên RAM; khởi động lại tự về kDefaultTelemetryIntervalS = 30s).
// Nếu < 30s thì sau kFastIntervalMaxMs (15 phút) kể từ lệnh đổi gần nhất tự quay về 30s để bảo vệ quota Firestore.
uint16_t telemetryIntervalS = kDefaultTelemetryIntervalS;
bool fastIntervalActive = false;
unsigned long fastIntervalRevertAt = 0;

// Khởi tạo chưa hợp lệ cho tới lần đọc thật đầu tiên (không tô xanh giả).
sc::Readings latestReadings{{false, 0.0f, 0.0f}, {false, 0, "warming"}};
bool hasReadSensors = false;

uint32_t seq = 0;
unsigned long nextSensorReadAt = 0;
unsigned long nextTelemetryAt = 0;
unsigned long lastMqttAttemptAt = 0;
unsigned long mqttRetryDelayMs = kMqttRetryMinMs;
bool ntpStarted = false;
unsigned long ntpStartedAt = 0;
bool mqttWasConnected = false;
bool wifiWasConnected = false;
bool statusDirty = false;
char serialLine[128]{};
size_t serialLineLength = 0;

bool timeIsSynced() {
    return time(nullptr) >= kMinValidEpoch;
}

void dispatchSerialCommand(const char* line) {
    if (std::strcmp(line, "wifi reset") == 0) {
        wifi_setup::reset();
        return;
    }
    mq135_sensor::handleCommand(line, timeIsSynced() ? static_cast<int64_t>(time(nullptr)) : 0);
}

void pollSerial() {
    for (size_t i = 0; i < sizeof serialLine && Serial.available() > 0; ++i) {
        const int byte = Serial.read();
        if (byte < 0) break;
        if (byte == '\r' || byte == '\n') {
            if (serialLineLength > 0 && serialLineLength < sizeof serialLine) {
                while (serialLineLength > 0
                       && (serialLine[serialLineLength - 1] == ' ' || serialLine[serialLineLength - 1] == '\t')) {
                    --serialLineLength;
                }
                serialLine[serialLineLength] = '\0';
                const char* cmd = serialLine;
                while (*cmd == ' ' || *cmd == '\t') ++cmd;
                if (*cmd != '\0') {
                    dispatchSerialCommand(cmd);
                }
            } else if (serialLineLength == sizeof serialLine) {
                dispatchSerialCommand("");
            }
            serialLineLength = 0;
        } else if (serialLineLength < sizeof serialLine) {
            serialLine[serialLineLength++] = static_cast<char>(byte);
        }
    }
}

bool isDue(unsigned long now, unsigned long target) {
    return static_cast<long>(now - target) >= 0;
}

void jsonLevel(led_logic::Level level, char* out, size_t outSize) {
    const char* name = led_logic::levelName(level);
    if (name == nullptr) {
        std::snprintf(out, outSize, "null");
    } else {
        std::snprintf(out, outSize, "\"%s\"", name);
    }
}

bool isAllowedIntervalS(long value) {
    for (uint16_t opt : kAllowedIntervalsS) {
        if (value == static_cast<long>(opt)) {
            return true;
        }
    }
    return false;
}

void handleConfigCommand(const uint8_t* payload, unsigned int length) {
    if (payload == nullptr || length == 0 || length > kMaxConfigPayloadBytes) {
        Serial.printf("[config] bỏ lệnh: độ dài không hợp lệ (%u byte)\n", length);
        return;
    }
    JsonDocument doc;
    const DeserializationError err = deserializeJson(doc, payload, length);
    if (err || !doc.is<JsonObject>()) {
        Serial.println("[config] bỏ lệnh: JSON không hợp lệ");
        return;
    }
    const JsonVariantConst vField = doc["v"];
    if (!vField.is<long>() || vField.is<bool>() || vField.as<long>() != 1) {
        Serial.println("[config] bỏ lệnh: thiếu hoặc sai phiên bản v=1");
        return;
    }
    const JsonVariantConst iv = doc["intervalS"];
    if (!iv.is<long>() || iv.is<bool>()) {
        Serial.println("[config] bỏ lệnh: intervalS không phải số nguyên");
        return;
    }
    const long val = iv.as<long>();
    if (!isAllowedIntervalS(val)) {
        Serial.printf("[config] bỏ lệnh: intervalS=%ld ngoài danh sách cho phép\n", val);
        return;
    }

    const uint16_t nextS = static_cast<uint16_t>(val);
    const bool changed = (nextS != telemetryIntervalS);
    telemetryIntervalS = nextS;

    const unsigned long now = millis();
    if (telemetryIntervalS < kDefaultTelemetryIntervalS) {
        fastIntervalActive = true;
        fastIntervalRevertAt = now + kFastIntervalMaxMs;
    } else {
        fastIntervalActive = false;
    }

    // Nếu đang đợi lâu hơn chu kỳ mới (vd đổi 60s → 5s), rút ngắn lịch gửi kế tiếp ngay.
    const unsigned long nextMs = static_cast<unsigned long>(telemetryIntervalS) * 1000UL;
    if (static_cast<long>(nextTelemetryAt - now) > static_cast<long>(nextMs)) {
        nextTelemetryAt = now + nextMs;
    }
    if (changed) {
        statusDirty = true;
        if (fastIntervalActive) {
            Serial.printf("[config] đổi tạm chu kỳ gửi thành %u giây (RAM, tự về %u giây sau %lu phút hoặc khi reboot)\n",
                          static_cast<unsigned>(telemetryIntervalS),
                          static_cast<unsigned>(kDefaultTelemetryIntervalS),
                          kFastIntervalMaxMs / 60000UL);
        } else {
            Serial.printf("[config] đổi tạm chu kỳ gửi thành %u giây (RAM, reboot về %u giây)\n",
                          static_cast<unsigned>(telemetryIntervalS),
                          static_cast<unsigned>(kDefaultTelemetryIntervalS));
        }
    }
}

void onMqttMessage(char* topic, uint8_t* payload, unsigned int length) {
    if (std::strcmp(topic, ledCmdTopic) == 0) {
        const char* prevMode = led_strip::mode();
        led_strip::handleCommand(payload, length);
        // Đánh dấu gửi lại status.ledMode ở vòng loop() kế tiếp (tránh publish lồng trong callback).
        if (std::strcmp(prevMode, led_strip::mode()) != 0) {
            statusDirty = true;
        }
        return;
    }
    if (std::strcmp(topic, configCmdTopic) == 0) {
        handleConfigCommand(payload, length);
    }
}

// Ghi chuỗi đã thoát ký tự JSON vào out. Cắt bớt nếu quá dài.
void jsonEscape(const char* in, char* out, size_t outSize) {
    size_t pos = 0;
    for (; *in != '\0' && pos + 2 < outSize; ++in) {
        const char c = *in;
        if (c == '"' || c == '\\') {
            out[pos++] = '\\';
            out[pos++] = c;
        } else if (static_cast<unsigned char>(c) >= 0x20) {
            out[pos++] = c;
        }
    }
    out[pos] = '\0';
}

void buildIdentifiers() {
    std::snprintf(telemetryTopic, sizeof telemetryTopic, "smartclassroom/%s/telemetry", kDeviceId);
    std::snprintf(statusTopic, sizeof statusTopic, "smartclassroom/%s/status", kDeviceId);
    std::snprintf(ledCmdTopic, sizeof ledCmdTopic, "smartclassroom/%s/led/cmd", kDeviceId);
    std::snprintf(configCmdTopic, sizeof configCmdTopic, "smartclassroom/%s/config/cmd", kDeviceId);
    std::snprintf(clientId, sizeof clientId, "%s-esp32", kDeviceId);
    // Mã ngẫu nhiên mỗi lần khởi động, để Firestore không đè bản ghi của hai lần chạy cùng seq.
    std::snprintf(bootId, sizeof bootId, "%08lx", static_cast<unsigned long>(esp_random()));
}

// Chứng chỉ TLS có ngày hiệu lực, nên cần giờ đúng trước khi bắt tay với broker.
bool ensureTime(unsigned long now) {
    if (timeIsSynced()) {
        return true;
    }
    if (!ntpStarted) {
        configTime(0, 0, "pool.ntp.org", "time.google.com");
        ntpStarted = true;
        ntpStartedAt = now;
        Serial.println("[ntp] đang đồng bộ giờ...");
    } else if (now - ntpStartedAt > kNtpWaitMs) {
        Serial.println("[ntp] chưa có giờ, kiểm tra mạng có ra Internet không");
        ntpStartedAt = now;
    }
    return false;
}

bool publishStatusOnline() {
    char ssid[80];
    jsonEscape(WiFi.SSID().c_str(), ssid, sizeof ssid);
    char payload[320];
    const int n = std::snprintf(payload, sizeof payload,
                                "{\"v\":1,\"online\":true,\"fw\":\"%s\",\"intervalS\":%lu,"
                                "\"ssid\":\"%s\",\"rssi\":%d,\"ledMode\":\"%s\"}",
                                kFirmwareVersion, static_cast<unsigned long>(telemetryIntervalS), ssid, WiFi.RSSI(),
                                led_strip::mode());
    if (n <= 0 || static_cast<size_t>(n) >= sizeof payload) {
        return false;
    }
    return mqtt.publish(statusTopic, payload, true); // retained
}

bool connectMqtt() {
    Serial.printf("[mqtt] kết nối tới %s:%u...\n", secrets::mqttHost, secrets::mqttPort);
    // LWT: QoS 1, retained. Broker tự gửi khi ESP32 rớt mạng đột ngột.
    const bool ok = mqtt.connect(clientId, secrets::mqttUsername, secrets::mqttPassword,
                                 statusTopic, 1, true, kLwtPayload);
    if (!ok) {
        Serial.printf("[mqtt] loi %d\n", mqtt.state());
        return false;
    }
    Serial.println("[mqtt] đã kết nối");
    mqtt.subscribe(ledCmdTopic, 1);
    mqtt.subscribe(configCmdTopic, 1);
    if (!publishStatusOnline()) {
        Serial.println("[mqtt] gửi status thất bại");
        statusDirty = true;
    } else {
        statusDirty = false;
    }
    return true;
}

void ensureMqtt(unsigned long now) {
    if (mqtt.connected()) {
        return;
    }
    if (mqttWasConnected) {
        Serial.println("[mqtt] mất kết nối");
        mqttWasConnected = false;
    }
    // Kết nối TLS có thể chặn loop. Ưu tiên giữ nhịp lấy mẫu tham chiếu qua USB.
    if (secrets::mqttHost[0] == '\0' || mq135_sensor::isCalibrating()) {
        return;
    }
    if (lastMqttAttemptAt != 0 && now - lastMqttAttemptAt < mqttRetryDelayMs) {
        return;
    }
    lastMqttAttemptAt = now == 0 ? 1 : now;
    if (connectMqtt()) {
        mqttWasConnected = true;
        mqttRetryDelayMs = kMqttRetryMinMs;
        nextTelemetryAt = millis() + kFirstTelemetryDelayMs;
    } else {
        // Giãn dần chu kỳ thử lại (tối đa 60 giây) để tránh chặn nháy LED khi mất Internet.
        mqttRetryDelayMs = (mqttRetryDelayMs >= kMqttRetryMaxMs / 2)
            ? kMqttRetryMaxMs
            : (mqttRetryDelayMs * 2);
    }
}

void updateNetwork(unsigned long now) {
    wifi_setup::update(now);
    const bool wifiUp = WiFi.status() == WL_CONNECTED && !wifi_setup::portalActive();
    if (wifiUp != wifiWasConnected) {
        wifiWasConnected = wifiUp;
        if (wifiUp) {
            mqttRetryDelayMs = kMqttRetryMinMs;
            Serial.printf("[wifi] đã kết nối \"%s\", IP %s, sóng %d dBm\n", WiFi.SSID().c_str(),
                          WiFi.localIP().toString().c_str(), WiFi.RSSI());
        } else {
            Serial.println("[wifi] mất kết nối");
        }
    }
    if (!wifiUp) {
        return;
    }
    if (!ensureTime(now)) {
        return;
    }
    ensureMqtt(now);
}

void sampleSensors() {
    latestReadings.dht22 = dht22_sensor::read();
    latestReadings.co2 = mq135_sensor::read();
    hasReadSensors = true;
    led_strip::update(latestReadings);
}

void publishTelemetry() {
    const bool dhtOk = latestReadings.dht22.ok;
    const sc::Co2Reading& co2 = latestReadings.co2;
    const led_logic::Levels lvs = led_strip::levels();

    char temperatureText[16] = "null";
    char humidityText[16] = "null";
    if (dhtOk && std::isfinite(latestReadings.dht22.temperature)) {
        std::snprintf(temperatureText, sizeof temperatureText, "%.1f", latestReadings.dht22.temperature);
    }
    if (dhtOk && std::isfinite(latestReadings.dht22.humidity)) {
        std::snprintf(humidityText, sizeof humidityText, "%.1f", latestReadings.dht22.humidity);
    }
    char co2Text[16] = "null";
    if (co2.ok) {
        std::snprintf(co2Text, sizeof co2Text, "%d", co2.ppm);
    }
    char tsField[32] = "";
    if (timeIsSynced()) {
        std::snprintf(tsField, sizeof tsField, ",\"ts\":%lld", static_cast<long long>(time(nullptr)));
    }

    char tempLevelText[16];
    char humLevelText[16];
    char co2LevelText[16];
    jsonLevel(lvs.temperature, tempLevelText, sizeof tempLevelText);
    jsonLevel(lvs.humidity, humLevelText, sizeof humLevelText);
    jsonLevel(lvs.co2, co2LevelText, sizeof co2LevelText);

    // Nới bộ đệm cục bộ (448 < kMqttBufferBytes = 512) để đủ chỗ cho trường levels và ts.
    char payload[448];
    const int n = std::snprintf(
        payload, sizeof payload,
        "{\"v\":1,\"seq\":%lu,\"bootId\":\"%s\",\"uptimeS\":%lu,"
        "\"temperature\":%s,\"humidity\":%s,\"co2\":%s,"
        "\"sensors\":{\"dht22\":\"%s\",\"mq135\":\"%s\"},"
        "\"levels\":{\"temperature\":%s,\"humidity\":%s,\"co2\":%s}%s}",
        static_cast<unsigned long>(seq), bootId, millis() / 1000UL,
        temperatureText, humidityText, co2Text,
        dhtOk ? "ok" : "error", co2.state ? co2.state : "error",
        tempLevelText, humLevelText, co2LevelText,
        tsField);
    if (n <= 0 || static_cast<size_t>(n) >= sizeof payload) {
        Serial.println("[telemetry] bản tin quá dài, bỏ qua");
        return;
    }
    const bool sent = mqtt.publish(telemetryTopic, payload);
    Serial.printf("[telemetry] %s %s\n", sent ? "đã gửi" : "GỬI LỖI", payload);
    ++seq;
}

} // namespace

void setup() {
    Serial.begin(115200);
    delay(200);
    Serial.printf("\nSmart Classroom firmware %s, thiết bị %s, bản dựng %s\n", kFirmwareVersion,
                  kDeviceId, BUILD_ID);

    buildIdentifiers();
    dht22_sensor::begin();
    mq135_sensor::begin();
    led_strip::begin();

    if (secrets::mqttHost[0] == '\0') {
        Serial.println("[lỗi] secrets.h chưa điền mqttHost, xem include/secrets.example.h");
    }

    wifi_setup::begin(kDeviceId);
    if (kMqttUsesTls) {
        secureClient.setCACert(tls::rootCa);
        secureClient.setHandshakeTimeout(20);
    }
    mqtt.setServer(secrets::mqttHost, secrets::mqttPort);
    mqtt.setBufferSize(kMqttBufferBytes);
    mqtt.setKeepAlive(60);
    mqtt.setSocketTimeout(10);
    mqtt.setCallback(onMqttMessage);

    const unsigned long now = millis();
    nextSensorReadAt = now + kFirstSensorReadDelayMs;
    nextTelemetryAt = now + kFirstTelemetryDelayMs;
}

void loop() {
    const unsigned long now = millis();

    // 1. Nhịp cục bộ: luôn chạy đều dù mất WiFi, NTP hay MQTT.
    if (fastIntervalActive && isDue(now, fastIntervalRevertAt)) {
        fastIntervalActive = false;
        telemetryIntervalS = kDefaultTelemetryIntervalS;
        statusDirty = true;
        Serial.printf("[config] hết %lu phút chế độ gửi nhanh, tự quay về %u giây\n",
                      kFastIntervalMaxMs / 60000UL,
                      static_cast<unsigned>(kDefaultTelemetryIntervalS));
    }
    mq135_sensor::update(timeIsSynced() ? static_cast<int64_t>(time(nullptr)) : 0);
    pollSerial();
    if (isDue(now, nextSensorReadAt)) {
        sampleSensors();
        nextSensorReadAt = now + kSensorIntervalMs;
    }
    led_strip::tick();

    // 2. Nhịp mạng & publish: lỗi mạng chỉ hoãn gửi bản tin, không chặn cảm biến và LED.
    updateNetwork(now);
    const bool online = (WiFi.status() == WL_CONNECTED) && mqtt.connected();
    led_strip::setNetworkConnected(online);

    if (online) {
        mqtt.loop();
        if (statusDirty && publishStatusOnline()) {
            statusDirty = false;
        }
        if (hasReadSensors && isDue(now, nextTelemetryAt)) {
            publishTelemetry();
            nextTelemetryAt = now + static_cast<unsigned long>(telemetryIntervalS) * 1000UL;
        }
    }

    delay(10);
}
