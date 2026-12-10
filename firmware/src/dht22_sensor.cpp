#include "dht22_sensor.h"

#include <Arduino.h>

#include <cmath>
#include <cstdint>

#ifdef ESP32
#include <driver/gpio.h>
#include <esp_timer.h>
#include <freertos/FreeRTOS.h>
#include <freertos/portmacro.h>
#endif

#include "pins.h"

namespace dht22_sensor {
namespace {

constexpr int bitCount = 40;
constexpr uint32_t frameTimeoutUs = 5500;

struct DataPulses {
    uint16_t lowUs[bitCount];
    uint16_t highUs[bitCount];
};

#ifdef ESP32
static portMUX_TYPE pulseMux = portMUX_INITIALIZER_UNLOCKED;
#endif

class InterruptGuard {
public:
    InterruptGuard() {
#ifdef ESP32
        portENTER_CRITICAL(&pulseMux);
#else
        noInterrupts();
#endif
    }

    ~InterruptGuard() {
#ifdef ESP32
        portEXIT_CRITICAL(&pulseMux);
#else
        interrupts();
#endif
    }

    InterruptGuard(const InterruptGuard&) = delete;
    InterruptGuard& operator=(const InterruptGuard&) = delete;
};

bool dataIsHigh() {
#ifdef ESP32
    // Tránh khóa của peripheral manager trong digitalRead() khi đã khóa ngắt.
    return gpio_get_level(static_cast<gpio_num_t>(pins::dhtData)) != 0;
#else
    return digitalRead(pins::dhtData) != 0;
#endif
}

uint32_t readMicros() {
#ifdef ESP32
    return static_cast<uint32_t>(esp_timer_get_time());
#else
    return micros();
#endif
}

bool waitForEdge(bool high, uint32_t timeoutUs, uint32_t frameStartedAt, uint32_t& edgeAt) {
    const uint32_t pulseStartedAt = edgeAt;
    for (;;) {
        const bool sampledHigh = dataIsHigh();
        const uint32_t now = readMicros();
        if (static_cast<uint32_t>(now - pulseStartedAt) > timeoutUs ||
            static_cast<uint32_t>(now - frameStartedAt) > frameTimeoutUs) {
            return false;
        }
        if (sampledHigh != high) {
            edgeAt = now;
            return true;
        }
    }
}

bool captureFrame(DataPulses& pulses) {
    pinMode(pins::dhtData, INPUT_PULLUP);
    delay(1);
    pinMode(pins::dhtData, OUTPUT);
    digitalWrite(pins::dhtData, LOW);
    delayMicroseconds(1200);
    pinMode(pins::dhtData, INPUT_PULLUP);
    delayMicroseconds(30);

    const InterruptGuard guard;
    const uint32_t frameStartedAt = readMicros();
    uint32_t edgeAt = frameStartedAt;
    if (!waitForEdge(true, 120, frameStartedAt, edgeAt) ||
        !waitForEdge(false, 160, frameStartedAt, edgeAt) ||
        !waitForEdge(true, 160, frameStartedAt, edgeAt)) {
        return false;
    }

    for (int bit = 0; bit < bitCount; ++bit) {
        const uint32_t lowStartedAt = edgeAt;
        if (!waitForEdge(false, 120, frameStartedAt, edgeAt)) {
            return false;
        }
        pulses.lowUs[bit] = static_cast<uint16_t>(edgeAt - lowStartedAt);

        const uint32_t highStartedAt = edgeAt;
        if (!waitForEdge(true, 150, frameStartedAt, edgeAt)) {
            return false;
        }
        pulses.highUs[bit] = static_cast<uint16_t>(edgeAt - highStartedAt);
    }
    return true;
}

bool decodeFrame(const DataPulses& pulses, sc::Dht22Reading& reading) {
    uint8_t bytes[5] = {};
    for (int bit = 0; bit < bitCount; ++bit) {
        const bool one = pulses.highUs[bit] > pulses.lowUs[bit];
        bytes[bit / 8] = static_cast<uint8_t>((bytes[bit / 8] << 1) | one);
    }

    const uint8_t checksum = static_cast<uint8_t>((bytes[0] + bytes[1] + bytes[2] + bytes[3]) & 0xff);
    if (checksum != bytes[4]) {
        return false;
    }

    const uint16_t humidityTenths = (static_cast<uint16_t>(bytes[0]) << 8) | bytes[1];
    const uint16_t temperatureTenths = (static_cast<uint16_t>(bytes[2] & 0x7fU) << 8) | bytes[3];
    const float humidity = humidityTenths * 0.1f;
    const float magnitude = temperatureTenths * 0.1f;
    const float temperature = (bytes[2] & 0x80U) != 0 ? -magnitude : magnitude;
    if (!std::isfinite(humidity) || humidity < 0.0f || humidity > 100.0f ||
        !std::isfinite(temperature) || temperature < -40.0f || temperature > 80.0f) {
        return false;
    }

    reading = {true, temperature, humidity};
    return true;
}

} // namespace

void begin() {
    pinMode(pins::dhtData, INPUT_PULLUP);
}

sc::Dht22Reading read() {
    sc::Dht22Reading reading{false, 0.0f, 0.0f};
    for (int attempt = 0; attempt < 2; ++attempt) {
        if (attempt != 0) {
            delay(2100);
        }
        DataPulses pulses;
        if (captureFrame(pulses) && decodeFrame(pulses, reading)) {
            return reading;
        }
    }
    return reading;
}

} // namespace dht22_sensor
