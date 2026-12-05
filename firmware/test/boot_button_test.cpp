#include "boot_button.h"

#include <cassert>
#include <iostream>

using boot_button::Event;
using boot_button::HoldDetector;

int main() {
    { // Không nhấn, hoặc nhấn ngắn: không làm gì.
        HoldDetector b;
        assert(b.update(false, 0) == Event::None);
        assert(b.update(true, 100) == Event::None);
        assert(b.update(true, 5099) == Event::None);   // mới 4999 ms
        assert(b.update(false, 5100) == Event::None);
    }
    { // Giữ đủ 5 giây: báo một lần, thả ra mới xác nhận.
        HoldDetector b;
        assert(b.update(true, 1000) == Event::None);
        assert(b.update(true, 6000) == Event::Armed);
        assert(b.update(true, 9000) == Event::None);
        assert(b.update(false, 9010) == Event::Confirmed);
        assert(b.update(false, 9020) == Event::None);
    }
    { // Nhả giữa chừng thì đếm lại từ đầu.
        HoldDetector b;
        b.update(true, 0);
        b.update(false, 3000);
        b.update(true, 3100);
        assert(b.update(true, 6000) == Event::None);
        assert(b.update(true, 8100) == Event::Armed);
    }
    { // millis() quay vòng.
        HoldDetector b;
        b.update(true, 0xFFFFF000u);
        assert(b.update(true, 0x00000100u) == Event::None);   // 4352 ms
        assert(b.update(true, 0x00000400u) == Event::Armed);  // 5120 ms
    }
    std::cout << "boot_button: tat ca kiem thu dat\n";
    return 0;
}
