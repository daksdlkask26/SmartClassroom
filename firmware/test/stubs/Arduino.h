#pragma once

#include <cstdint>

enum { INPUT, ADC_11db };
void pinMode(uint8_t pin, int mode);
void analogSetAttenuation(int attenuation);
void analogReadResolution(uint8_t bits);
uint16_t analogRead(uint8_t pin);
uint32_t analogReadMilliVolts(uint8_t pin);
void delayMicroseconds(uint32_t us);
uint32_t millis();

struct TestSerial {
    int available() const;
    int read();
    void print(const char*) {}
    void println(const char*) {}
    void printf(const char*, ...) {}
};

extern TestSerial Serial;
