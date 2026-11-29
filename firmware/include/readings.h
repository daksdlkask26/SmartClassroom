#pragma once

// Kiểu dữ liệu trung gian giữa các module. main.cpp đọc từng cảm biến rồi truyền kết quả đi,
// nên các module không cần #include lẫn nhau (ví dụ led_strip chỉ cần Readings, không cần DHT22).
namespace sc {

// Khi ok = false thì temperature và humidity không dùng được (telemetry gửi null).
struct Dht22Reading {
    bool ok;
    float temperature; // °C
    float humidity;    // %
};

// state là "ok" | "warming" | "error" (contract mục 2.1). Khi ok = false thì ppm không dùng được.
struct Co2Reading {
    bool ok;
    int ppm;
    const char* state;
};

struct Readings {
    Dht22Reading dht22;
    Co2Reading co2;
};

} // namespace sc
