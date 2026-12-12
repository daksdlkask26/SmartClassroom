#include "wifi_setup.h"

#include <Arduino.h>
#include <WiFi.h>
#include <WiFiManager.h>

#include <cctype>
#include <cstdio>
#include <vector>

#include "boot_button.h"
#include "pins.h"
#include "portal_page.h"

namespace wifi_setup {
namespace {

constexpr unsigned long kRetryMs = 20UL * 1000UL;   // nhịp thử nối lại mạng đã lưu
constexpr unsigned long kConnectTimeoutS = 20;      // portal chờ tối đa khi thử mạng vừa nhập

WiFiManager manager;
boot_button::HoldDetector button;
char portalName[40];
unsigned long lastAttemptAt = 0;
bool hasSavedNetwork = false;
bool restartRequested = false;

// "sc-01" -> "SmartClassroom-SC01", khớp portalName() của website.
void buildPortalName(const char* deviceId) {
    int pos = std::snprintf(portalName, sizeof portalName, "SmartClassroom-");
    for (; *deviceId != '\0' && pos + 1 < static_cast<int>(sizeof portalName); ++deviceId) {
        const unsigned char c = static_cast<unsigned char>(*deviceId);
        if (std::isalnum(c)) {
            portalName[pos++] = static_cast<char>(std::toupper(c));
        }
    }
    portalName[pos] = '\0';
}

// WiFiManager luôn mở cả trang nạp firmware (/update), xoá cấu hình, xem thông tin... kể cả khi không có trong menu.
// Portal không đặt mật khẩu nên chặn hết. Hàm này chạy trước khi thư viện đăng ký đường dẫn: đăng ký trước được ưu tiên.
void blockUnusedPages() {
    static const char* const kBlocked[] = {"/update", "/u", "/erase", "/info", "/param", "/paramsave",
                                           "/restart", "/exit", "/close"};
    for (const char* path : kBlocked) {
        manager.server->on(path, []() { manager.server->send(404, "text/plain", "Not found"); });
    }
}

void handleButton(unsigned long nowMs) {
    // Nút BOOT nối GND khi nhấn.
    switch (button.update(digitalRead(pins::bootButton) == LOW, nowMs)) {
        case boot_button::Event::Armed:
            Serial.println("[wifi] đã giữ đủ 5 giây, thả nút để xoá cấu hình");
            break;
        case boot_button::Event::Confirmed:
            reset();
            break;
        case boot_button::Event::None:
            break;
    }
}

} // namespace

void begin(const char* deviceId) {
    buildPortalName(deviceId);
    pinMode(pins::bootButton, INPUT_PULLUP);
    WiFi.mode(WIFI_STA);

    manager.setConfigPortalBlocking(false);
    manager.setConnectTimeout(kConnectTimeoutS);
    manager.setTitle("Smart Classroom");
    manager.setCustomHeadElement(portal_page::kHead);
    std::vector<const char*> menu{"wifi"};
    manager.setMenu(menu);
    manager.setWebServerCallback(blockUnusedPages);
    // Chỉ được gọi khi đã nối được mạng người dùng vừa nhập.
    manager.setSaveConfigCallback([]() { restartRequested = true; });

    hasSavedNetwork = manager.getWiFiIsSaved();
    if (hasSavedNetwork) {
        Serial.println("[wifi] nối mạng đã lưu...");
        WiFi.setAutoReconnect(true);
        WiFi.begin();
        lastAttemptAt = millis();
    } else {
        manager.startConfigPortal(portalName);
        Serial.printf("[wifi] chưa có mạng. Nối vào WiFi \"%s\" rồi mở http://192.168.4.1\n", portalName);
    }
}

void update(unsigned long nowMs) {
    handleButton(nowMs);

    if (manager.getConfigPortalActive()) {
        manager.process();
        if (restartRequested) {
            Serial.println("[wifi] đã lưu cấu hình, khởi động lại");
            delay(1000);
            ESP.restart();
        }
        return;
    }

    if (WiFi.status() == WL_CONNECTED) {
        lastAttemptAt = nowMs;
        return;
    }
    if (hasSavedNetwork && nowMs - lastAttemptAt >= kRetryMs) {
        lastAttemptAt = nowMs;
        Serial.println("[wifi] chưa nối được, thử lại (giữ BOOT 5 giây hoặc gõ \"wifi reset\" để đổi mạng)");
        WiFi.disconnect();
        WiFi.begin();
    }
}

bool portalActive() {
    return manager.getConfigPortalActive();
}

void reset() {
    Serial.println("[wifi] xoá mạng đã lưu, khởi động lại");
    Serial.flush();
    manager.resetSettings();
    delay(200);
    ESP.restart();
}

} // namespace wifi_setup
