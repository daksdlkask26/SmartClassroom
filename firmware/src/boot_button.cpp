#include "boot_button.h"

namespace boot_button {

Event HoldDetector::update(bool pressed, uint32_t nowMs) {
    if (!pressed) {
        const bool confirmed = armed_;
        wasPressed_ = false;
        armed_ = false;
        return confirmed ? Event::Confirmed : Event::None;
    }
    if (!wasPressed_) {
        wasPressed_ = true;
        pressedAt_ = nowMs;
        return Event::None;
    }
    // Phép trừ số không dấu vẫn đúng khi millis() quay vòng (khoảng 49 ngày).
    if (!armed_ && nowMs - pressedAt_ >= kHoldMs) {
        armed_ = true;
        return Event::Armed;
    }
    return Event::None;
}

} // namespace boot_button
