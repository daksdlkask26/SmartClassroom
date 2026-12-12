#pragma once

// ID 10 (Thành): cấu hình WiFi qua portal của thư viện WiFiManager, không ghi cứng WiFi trong code.
//   - Chưa lưu mạng nào: phát WiFi riêng (ví dụ "SmartClassroom-SC01") kèm trang cấu hình 192.168.4.1.
//     Nối được mạng vừa nhập thì lưu vào flash và tự khởi động lại.
//   - Đã lưu: tự nối lại, mất sóng thì thử lại định kỳ, không tự mở portal.
//   - Giữ nút BOOT khoảng 5 giây rồi thả: xoá mạng đã lưu và khởi động lại.
// Portal chạy nền nên cảm biến và LED vẫn hoạt động trong lúc chờ cấu hình.
namespace wifi_setup {

// Gọi một lần trong setup(). deviceId (ví dụ "sc-01") quyết định tên WiFi của portal.
void begin(const char* deviceId);

// Gọi mỗi vòng loop(): xử lý nút BOOT, portal và việc thử nối lại.
void update(unsigned long nowMs);

// true khi đang chờ người dùng cấu hình.
bool portalActive();

// Xoá mạng đã lưu (không ảnh hưởng dữ liệu MQ-135 / LED trong flash) rồi khởi động lại.
void reset();

} // namespace wifi_setup
