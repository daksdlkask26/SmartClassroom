#pragma once

// Sao chép thành secrets.h và điền thông tin MQTT của thiết bị.
// WiFi KHÔNG khai báo ở đây: cấu hình qua portal của thiết bị (ID 10, xem README).
namespace secrets {

// HiveMQ Cloud: hostname ở mục Overview, ví dụ your-broker-host, chỉ gồm tên máy chủ.
constexpr char mqttHost[] = "";
constexpr unsigned int mqttPort = 8883;
constexpr char mqttUsername[] = "";
constexpr char mqttPassword[] = "";

} // namespace secrets
