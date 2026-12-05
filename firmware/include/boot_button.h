#pragma once

#include <cstdint>

// ID 10: nhận biết thao tác giữ nút BOOT. Logic thuần, không phụ thuộc Arduino để kiểm thử trên máy tính.
namespace boot_button {

constexpr uint32_t kHoldMs = 5000;

enum class Event : uint8_t {
    None,       // chưa có gì
    Armed,      // vừa giữ đủ 5 giây (báo người dùng thả nút), trả về đúng một lần
    Confirmed,  // đã thả nút sau khi đủ 5 giây: lúc này mới xoá cấu hình
};

class HoldDetector {
public:
    // pressed: nút đang bị nhấn. nowMs: millis().
    Event update(bool pressed, uint32_t nowMs);

private:
    bool wasPressed_ = false;
    bool armed_ = false;
    uint32_t pressedAt_ = 0;
};

} // namespace boot_button
