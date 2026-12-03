#pragma once

#include <cstdint>

using neoPixelType = uint16_t;

constexpr neoPixelType NEO_RGB = 0x06;
constexpr neoPixelType NEO_GRB = 0x52;
constexpr neoPixelType NEO_KHZ800 = 0x0000;

// Stub tối thiểu của Adafruit_NeoPixel cho kiểm thử C++ trên máy tính.
class Adafruit_NeoPixel {
public:
    Adafruit_NeoPixel(uint16_t count, int16_t pin, neoPixelType type)
        : count_(count), pin_(pin), type_(type) {}

    void begin();
    void setBrightness(uint8_t b);
    void setPixelColor(uint16_t n, uint32_t color);
    void show();

    static uint32_t Color(uint8_t r, uint8_t g, uint8_t b) {
        return (static_cast<uint32_t>(r) << 16)
            | (static_cast<uint32_t>(g) << 8)
            | static_cast<uint32_t>(b);
    }

    uint16_t count() const { return count_; }
    int16_t pin() const { return pin_; }
    neoPixelType type() const { return type_; }

private:
    uint16_t count_;
    int16_t pin_;
    neoPixelType type_;
};
