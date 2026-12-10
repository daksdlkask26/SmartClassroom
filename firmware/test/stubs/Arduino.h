#pragma once

#include <cstdint>

enum { INPUT, ADC_11db, INPUT_PULLUP, OUTPUT };
enum { LOW, HIGH };
void pinMode(uint8_t pin, int mode);
int digitalRead(uint8_t pin);
void digitalWrite(uint8_t pin, int value);
void analogSetAttenuation(int attenuation);
void analogReadResolution(uint8_t bits);
uint16_t analogRead(uint8_t pin);
uint32_t analogReadMilliVolts(uint8_t pin);
void delay(unsigned long ms);
void delayMicroseconds(uint32_t us);
uint32_t micros();
void noInterrupts();
void interrupts();
uint32_t millis();

struct TestSerial {
    int available() const;
    int read();
    void print(const char*) {}
    void println(const char*) {}
    void printf(const char*, ...) {}
};

extern TestSerial Serial;
