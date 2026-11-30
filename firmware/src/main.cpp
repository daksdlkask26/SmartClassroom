// Firmware ESP32: khung chung của nhóm. File này chỉ điều phối: nối WiFi, MQTT TLS tới HiveMQ,
// gọi từng module cảm biến rồi ghép bản tin. Logic của từng thiết bị nằm trong file riêng:
//   - dht22_sensor.*   Thành (ID 1)
//   - mq135_sensor.*   Tuấn  (ID 2), phần toán ở mq135_algorithm.*
//   - led_strip.*      Uy    (ID 3)
// Các module không gọi nhau: main.cpp đọc cảm biến rồi truyền kết quả sang module cần dùng.
// Định dạng bản tin theo contract/README.md mục 2. Hằng số theo contract/system.json.
// ID 10 (Thành) sẽ thay WiFi viết cứng trong secrets.h bằng WiFiManager.

#include <Arduino.h>
#include <PubSubClient.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>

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
constexpr unsigned long kTelemetryIntervalMs = 30UL * 1000UL; // timing.intervalS
constexpr unsigned long kFirstTelemetryDelayMs = 3000UL;      // DHT22 cần vài giây sau khi cấp nguồn
constexpr unsigned long kWifiRetryMs = 20UL * 1000UL;
constexpr unsigned long kMqttRetryMs = 5UL * 1000UL;
constexpr unsigned long kNtpWaitMs = 10UL * 1000UL;
constexpr time_t kMinValidEpoch = 1700000000; // 2023: coi như đã đồng bộ giờ
constexpr uint16_t kMqttBufferBytes = 512;    // mặc định 256 làm rơi bản tin (contract mục 7)

constexpr char kLwtPayload[] = "{\"v\":1,\"online\":false}";

WiFiClientSecure secureClient;
PubSubClient mqtt(secureClient);

char telemetryTopic[64];
char statusTopic[64];
char ledCmdTopic[64];
char clientId[32];
char bootId[9];

uint32_t seq = 0;
unsigned long nextTelemetryAt = 0;
unsigned long lastWifiAttemptAt = 0;
unsigned long lastMqttAttemptAt = 0;
bool ntpStarted = false;
unsigned long ntpStartedAt = 0;
bool mqttWasConnected = false;

void onMqttMessage(char* topic, uint8_t* payload, unsigned int length) {
    if (std::strcmp(topic, ledCmdTopic) == 0) {
        led_strip::handleCommand(payload, length);
    }
}

bool timeIsSynced() {
    return time(nullptr) >= kMinValidEpoch;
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
    std::snprintf(clientId, sizeof clientId, "%s-esp32", kDeviceId);
    // Mã ngẫu nhiên mỗi lần khởi động, để Firestore không đè bản ghi của hai lần chạy cùng seq.
    std::snprintf(bootId, sizeof bootId, "%08lx", static_cast<unsigned long>(esp_random()));
}

void ensureWifi() {
    if (WiFi.status() == WL_CONNECTED) {
        return;
    }
    const unsigned long now = millis();
    if (lastWifiAttemptAt != 0 && now - lastWifiAttemptAt < kWifiRetryMs) {
        return;
    }
    lastWifiAttemptAt = now == 0 ? 1 : now;
    Serial.printf("[wifi] kết nối tới \"%s\"...\n", secrets::wifiSsid);
    WiFi.disconnect();
    WiFi.begin(secrets::wifiSsid, secrets::wifiPassword);
}

// Chứng chỉ TLS có ngày hiệu lực, nên cần giờ đúng trước khi bắt tay với broker.
bool ensureTime() {
    if (timeIsSynced()) {
        return true;
    }
    if (!ntpStarted) {
        configTime(0, 0, "pool.ntp.org", "time.google.com");
        ntpStarted = true;
        ntpStartedAt = millis();
        Serial.println("[ntp] đang đồng bộ giờ...");
    }
    return false;
}

bool publishStatusOnline() {
    char ssid[80];
    jsonEscape(WiFi.SSID().c_str(), ssid, sizeof ssid);
    char payload[256];
    const int n = std::snprintf(payload, sizeof payload,
                                "{\"v\":1,\"online\":true,\"fw\":\"%s\",\"intervalS\":%lu,"
                                "\"ssid\":\"%s\",\"rssi\":%d,\"ledMode\":\"%s\"}",
                                kFirmwareVersion, kTelemetryIntervalMs / 1000UL, ssid, WiFi.RSSI(),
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
        char tlsError[100] = "";
        const int tlsCode = secureClient.lastError(tlsError, sizeof tlsError);
        Serial.printf("[mqtt] lỗi %d (PubSubClient), TLS %d: %s\n", mqtt.state(), tlsCode, tlsError);
        return false;
    }
    Serial.println("[mqtt] đã kết nối");
    mqtt.subscribe(ledCmdTopic, 1);
    if (!publishStatusOnline()) {
        Serial.println("[mqtt] gửi status thất bại");
    }
    return true;
}

void ensureMqtt() {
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
    const unsigned long now = millis();
    if (lastMqttAttemptAt != 0 && now - lastMqttAttemptAt < kMqttRetryMs) {
        return;
    }
    lastMqttAttemptAt = now == 0 ? 1 : now;
    if (connectMqtt()) {
        mqttWasConnected = true;
        nextTelemetryAt = millis() + kFirstTelemetryDelayMs;
    }
}

void publishTelemetry() {
    sc::Readings readings;
    readings.dht22 = dht22_sensor::read();
    readings.co2 = mq135_sensor::read();
    led_strip::update(readings);

    const bool dhtOk = readings.dht22.ok;
    const sc::Co2Reading& co2 = readings.co2;

    char temperatureText[12] = "null";
    char humidityText[12] = "null";
    if (dhtOk) {
        std::snprintf(temperatureText, sizeof temperatureText, "%.1f", readings.dht22.temperature);
        std::snprintf(humidityText, sizeof humidityText, "%.1f", readings.dht22.humidity);
    }
    char co2Text[12] = "null";
    if (co2.ok) {
        std::snprintf(co2Text, sizeof co2Text, "%d", co2.ppm);
    }
    char tsField[32] = "";
    if (timeIsSynced()) {
        std::snprintf(tsField, sizeof tsField, ",\"ts\":%lld", static_cast<long long>(time(nullptr)));
    }

    char payload[256];
    const int n = std::snprintf(
        payload, sizeof payload,
        "{\"v\":1,\"seq\":%lu,\"bootId\":\"%s\",\"uptimeS\":%lu,"
        "\"temperature\":%s,\"humidity\":%s,\"co2\":%s,"
        "\"sensors\":{\"dht22\":\"%s\",\"mq135\":\"%s\"}%s}",
        static_cast<unsigned long>(seq), bootId, millis() / 1000UL, temperatureText, humidityText,
        co2Text, dhtOk ? "ok" : "error", co2.state, tsField);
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

    WiFi.mode(WIFI_STA);
    WiFi.setAutoReconnect(true);
    secureClient.setCACert(tls::rootCa);
    secureClient.setHandshakeTimeout(10);
    mqtt.setServer(secrets::mqttHost, secrets::mqttPort);
    mqtt.setBufferSize(kMqttBufferBytes);
    mqtt.setKeepAlive(60);
    mqtt.setSocketTimeout(5);
    mqtt.setCallback(onMqttMessage);
}

void loop() {
    mq135_sensor::update();
    ensureWifi();
    if (WiFi.status() != WL_CONNECTED) {
        delay(50);
        return;
    }

    if (!ensureTime()) {
        if (millis() - ntpStartedAt > kNtpWaitMs) {
            Serial.println("[ntp] chưa có giờ, kiểm tra mạng có ra Internet không");
            ntpStartedAt = millis();
        }
        delay(200);
        return;
    }

    ensureMqtt();
    if (!mqtt.connected()) {
        delay(20);
        return;
    }
    mqtt.loop();

    if (static_cast<long>(millis() - nextTelemetryAt) >= 0) {
        publishTelemetry();
        nextTelemetryAt = millis() + kTelemetryIntervalMs;
    }
}
