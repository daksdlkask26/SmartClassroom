#include "dht22_sensor.h"

#include <Arduino.h>
#include <array>
#include <cassert>
#include <cmath>
#include <initializer_list>
#include <iostream>
#include <limits>
#include <vector>

namespace {

using Frame = std::array<uint8_t, 5>;

struct Pulse {
    int level;
    uint32_t durationUs;
};

struct Waveform {
    std::vector<Pulse> pulses;
    int restingLevel;
};

constexpr uint8_t dataPin = 4;
constexpr Frame positiveReading{{0x02, 0xc6, 0x01, 0x3f, 0x08}};
constexpr Frame negativeReading{{0x02, 0xc6, 0x80, 0x36, 0x7e}};

std::vector<Waveform> waveforms;
std::vector<unsigned long> millisecondDelays;
std::vector<uint32_t> criticalDurations;
uint32_t now = 0;
uint32_t hostLowStartedAt = 0;
uint32_t releasedAt = 0;
uint32_t criticalStartedAt = 0;
uint32_t pulseEndsAt = 0;
std::size_t attemptCount = 0;
std::size_t pulseIndex = 0;
int dataMode = INPUT;
bool hostDroveLow = false;
bool interruptsDisabled = false;

Waveform sensorResponse(const Frame& frame, std::size_t bitCount = 40, bool slow = false) {
    Waveform waveform{{{HIGH, 36}, {LOW, 80}, {HIGH, 80}}, LOW};
    for (std::size_t bit = 0; bit < bitCount; ++bit) {
        const bool one = (frame[bit / 8] & (0x80 >> (bit % 8))) != 0;
        waveform.pulses.push_back({LOW, slow ? 110u : 50u});
        waveform.pulses.push_back({HIGH, slow ? (one ? 134u : 100u) : (one ? 70u : 26u)});
    }
    waveform.pulses.push_back({LOW, 50});
    waveform.restingLevel = bitCount == 40 ? HIGH : LOW;
    return waveform;
}

void start(std::initializer_list<Waveform> responses, uint32_t startUs = 0) {
    assert(!interruptsDisabled);
    waveforms.assign(responses);
    millisecondDelays.clear();
    criticalDurations.clear();
    now = startUs;
    attemptCount = 0;
    dataMode = INPUT;
    dht22_sensor::begin();
    assert(dataMode == INPUT_PULLUP);
}

void expectReading(float temperature, float humidity) {
    const auto reading = dht22_sensor::read();
    assert(reading.ok);
    assert(std::fabs(reading.temperature - temperature) < 0.01f);
    assert(std::fabs(reading.humidity - humidity) < 0.01f);
}

void expectAttempts(std::size_t count, uint32_t maxCriticalUs) {
    assert(!interruptsDisabled);
    assert(dataMode == INPUT_PULLUP);
    assert(attemptCount == count);
    assert(criticalDurations.size() == count);
    for (uint32_t duration : criticalDurations) {
        assert(duration < maxCriticalUs);
    }
    if (count == 1) {
        assert((millisecondDelays == std::vector<unsigned long>{1}));
    } else {
        assert((millisecondDelays == std::vector<unsigned long>{1, 2100, 1}));
    }
}

void decodesPositiveTemperatureAndHumidity() {
    start({sensorResponse(positiveReading)});
    expectReading(31.9f, 71.0f);
    expectAttempts(1, 10000);
}

void decodesSignedTemperatureAcrossClockWrap() {
    const uint32_t startUs = std::numeric_limits<uint32_t>::max() - 2500u;
    start({sensorResponse(negativeReading)}, startUs);
    expectReading(-5.4f, 71.0f);
    expectAttempts(1, 10000);
}

void retriesWithAValidFrameAfterBadChecksum() {
    Frame badChecksum = positiveReading;
    badChecksum[4] ^= 1;
    start({sensorResponse(badChecksum), sensorResponse(negativeReading)});
    expectReading(-5.4f, 71.0f);
    expectAttempts(2, 10000);
}

void rejectsStuckSignalsPromptly() {
    for (int level : {HIGH, LOW}) {
        const Waveform stuck{{}, level};
        start({stuck, stuck});
        assert(!dht22_sensor::read().ok);
        expectAttempts(2, 1000);
    }
}

void rejectsDropoutAfterTenBitsPromptly() {
    const Waveform dropout = sensorResponse(positiveReading, 10);
    start({dropout, dropout});
    assert(!dht22_sensor::read().ok);
    expectAttempts(2, 5000);
}

void rejectsReadingsOutsidePhysicalRanges() {
    const Frame invalidReadings[] = {
        {{0x03, 0xe9, 0x01, 0x3f, 0x2c}}, // 100.1% RH
        {{0x02, 0xc6, 0x03, 0x21, 0xec}}, // 80.1 °C
        {{0x02, 0xc6, 0x81, 0x91, 0xda}}, // -40.1 °C
    };
    for (const Frame& frame : invalidReadings) {
        const Waveform response = sensorResponse(frame);
        start({response, response});
        assert(!dht22_sensor::read().ok);
        expectAttempts(2, 10000);
    }
}

void acceptsReadingsAtPhysicalBoundaries() {
    const Frame minimum{{0x00, 0x00, 0x81, 0x90, 0x11}};
    const Frame maximum{{0x03, 0xe8, 0x03, 0x20, 0x0e}};
    start({sensorResponse(minimum)});
    expectReading(-40.0f, 0.0f);
    expectAttempts(1, 10000);
    start({sensorResponse(maximum)});
    expectReading(80.0f, 100.0f);
    expectAttempts(1, 10000);
}

void stopsSlowAlternatingPulsesAtFrameDeadline() {
    const Waveform slow = sensorResponse(positiveReading, 40, true);
    start({slow, slow});
    assert(!dht22_sensor::read().ok);
    expectAttempts(2, 5600);
    for (uint32_t duration : criticalDurations) {
        assert(duration > 5000);
    }
}

} // namespace

void pinMode(uint8_t pin, int mode) {
    assert(pin == dataPin);
    assert(!interruptsDisabled);
    assert(mode == INPUT_PULLUP || mode == OUTPUT);
    if (mode == OUTPUT) {
        assert(dataMode == INPUT_PULLUP);
        hostDroveLow = false;
    } else if (dataMode == OUTPUT) {
        assert(hostDroveLow);
        assert(now - hostLowStartedAt == 1200);
        assert(attemptCount < waveforms.size());
        releasedAt = now;
        pulseIndex = 0;
        const auto& pulses = waveforms[attemptCount++].pulses;
        pulseEndsAt = pulses.empty() ? 0 : pulses.front().durationUs;
    }
    dataMode = mode;
}

void digitalWrite(uint8_t pin, int value) {
    assert(pin == dataPin);
    assert(!interruptsDisabled);
    assert(dataMode == OUTPUT && value == LOW);
    hostDroveLow = true;
    hostLowStartedAt = now;
}

int digitalRead(uint8_t pin) {
    assert(pin == dataPin);
    assert(dataMode == INPUT_PULLUP);
    assert(interruptsDisabled);
    now += 2;
    const uint32_t elapsed = now - releasedAt;
    const auto& waveform = waveforms[attemptCount - 1];
    while (pulseIndex < waveform.pulses.size() && elapsed >= pulseEndsAt) {
        ++pulseIndex;
        if (pulseIndex < waveform.pulses.size()) {
            pulseEndsAt += waveform.pulses[pulseIndex].durationUs;
        }
    }
    return pulseIndex < waveform.pulses.size() ? waveform.pulses[pulseIndex].level
                                              : waveform.restingLevel;
}

void delay(unsigned long ms) {
    assert(!interruptsDisabled);
    millisecondDelays.push_back(ms);
    now += static_cast<uint32_t>(ms) * 1000u;
}

void delayMicroseconds(uint32_t us) {
    assert(!interruptsDisabled);
    now += us;
}

uint32_t micros() {
    return now;
}

void noInterrupts() {
    assert(!interruptsDisabled);
    assert(attemptCount > 0);
    assert(now - releasedAt == 30);
    interruptsDisabled = true;
    criticalStartedAt = now;
}

void interrupts() {
    assert(interruptsDisabled);
    interruptsDisabled = false;
    criticalDurations.push_back(now - criticalStartedAt);
}

int main() {
    decodesPositiveTemperatureAndHumidity();
    decodesSignedTemperatureAcrossClockWrap();
    retriesWithAValidFrameAfterBadChecksum();
    rejectsStuckSignalsPromptly();
    rejectsDropoutAfterTenBitsPromptly();
    rejectsReadingsOutsidePhysicalRanges();
    acceptsReadingsAtPhysicalBoundaries();
    stopsSlowAlternatingPulsesAtFrameDeadline();
    std::cout << "PASS: DHT22 pulse capture, decoding, retry, and timeouts\n";
}
