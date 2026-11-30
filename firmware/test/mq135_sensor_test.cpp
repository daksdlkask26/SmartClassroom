#include "mq135_sensor.h"

#include <Arduino.h>
#include <Preferences.h>

#include <cassert>
#include <cstring>
#include <iostream>
#include <string>
#include <vector>

namespace {

constexpr uint32_t burnInMs = 48UL * 60UL * 60UL * 1000UL;
constexpr uint32_t restartWarmupMs = 10UL * 60UL * 1000UL;
constexpr uint32_t sampleMs = 2000;
constexpr int calibrationBatches = 31;

uint32_t now = 0;
uint32_t adcMv = 0;
std::string serialInput;
std::vector<unsigned char> flash;
bool failWrite = false;
bool rawAtGround = false;

void expectReading(const char* state, int ppm = -1) {
    const auto reading = mq135_sensor::read();
    assert(std::strcmp(reading.state, state) == 0);
    assert(reading.ok == (ppm >= 0));
    if (reading.ok) assert(reading.ppm == ppm);
}

void advance(uint32_t ms) {
    now += ms;
    mq135_sensor::update();
}

void command(const char* line) {
    serialInput += line;
    serialInput += "\r\n";
    advance(0);
}

void boot(uint32_t mv) {
    adcMv = mv;
    now = 0;
    mq135_sensor::begin();
    advance(0);
}

void calibrate(int batches = calibrationBatches) {
    command("mq135 calibrate 450 5.0 10000 10000 8200");
    for (int i = 0; i < batches; ++i) advance(sampleMs);
}

void needsContinuousBurnInAndSavesCalibrationAcrossBoots() {
    boot(0);
    advance(burnInMs);
    assert(flash.empty());
    expectReading("error");

    adcMv = 900;
    advance(sampleMs);
    advance(burnInMs / 2);
    adcMv = 0;
    advance(sampleMs);
    advance(10000);
    adcMv = 900;
    advance(sampleMs);
    advance(burnInMs / 2);
    calibrate();
    assert(flash.empty());
    expectReading("warming");

    advance(burnInMs / 2);
    assert(!flash.empty());
    boot(900);
    advance(restartWarmupMs);
    expectReading("warming");
    calibrate(calibrationBatches - 1);
    expectReading("warming");
    advance(sampleMs);
    expectReading("ok", 450);

    boot(900);
    advance(restartWarmupMs - sampleMs);
    expectReading("warming");
    advance(sampleMs);
    expectReading("ok", 450);
}

void shortDropAndLowAdcReadingDoNotRestartBurnIn() {
    flash.clear();
    boot(900);
    advance(burnInMs / 2);
    adcMv = 0;
    advance(sampleMs);
    expectReading("error");
    adcMv = 140;
    advance(sampleMs);
    expectReading("error"); // Ngoài vùng ADC để tính ppm, vẫn có tín hiệu điện áp.
    advance(burnInMs / 2);
    assert(!flash.empty());
}

void rejectsCalibratedOffsetAtAdcGround() {
    flash.clear();
    rawAtGround = true;
    boot(165);
    expectReading("error");
    advance(burnInMs);
    assert(flash.empty());
    rawAtGround = false;
}

void retriesInitialBurnInMarkerAfterWriteFailure() {
    flash.clear();
    boot(900);
    failWrite = true;
    advance(burnInMs);
    assert(flash.empty());
    failWrite = false;
    advance(60000);
    assert(!flash.empty());
    boot(900);
    advance(restartWarmupMs);
    calibrate();
    expectReading("ok", 450);
}

void rejectsUnusableAdcAndFailedRecalibration() {
    const auto previous = flash;
    adcMv = 2450;
    advance(sampleMs);
    expectReading("error");
    adcMv = 900;
    advance(sampleMs);
    expectReading("ok", 450);

    command("mq135 calibrate 450+5.0 10000 10000 8200");
    expectReading("ok", 450);
    command("mq135 calibrate 450 5.0 10000 10000 10000");
    expectReading("ok", 450); // Cầu 1:2 vượt dải ưu tiên 2,45 V ở VCC tối đa.
    command("mq135 calibrate 500 5.0 10000 10000 8200");
    expectReading("warming");
    assert(mq135_sensor::isCalibrating());
    for (int i = 0; i < calibrationBatches; ++i) {
        adcMv = i % 2 ? 900 : 1000;
        advance(sampleMs);
    }
    assert(!mq135_sensor::isCalibrating());
    assert(flash == previous);
    adcMv = 900;
    advance(sampleMs);
    expectReading("ok", 450);

    failWrite = true;
    command("mq135 calibrate 500 5.0 10000 10000 8200");
    for (int i = 0; i < calibrationBatches; ++i) advance(sampleMs);
    failWrite = false;
    advance(sampleMs);
    assert(flash == previous);
    expectReading("ok", 450);

    command("mq135 reset");
    assert(flash.empty());
    boot(900);
    advance(restartWarmupMs);
    expectReading("warming");
}

} // namespace

TestSerial Serial;
int TestSerial::available() const { return static_cast<int>(serialInput.size()); }
int TestSerial::read() {
    const char c = serialInput.front();
    serialInput.erase(0, 1);
    return c;
}
void pinMode(uint8_t pin, int mode) { assert(pin == 34 && mode == INPUT); }
void analogSetAttenuation(int attenuation) { assert(attenuation == ADC_11db); }
void analogReadResolution(uint8_t bits) { assert(bits == 12); }
uint16_t analogRead(uint8_t pin) { assert(pin == 34); return rawAtGround ? 0 : static_cast<uint16_t>(adcMv); }
uint32_t analogReadMilliVolts(uint8_t pin) { assert(pin == 34); return adcMv; }
void delayMicroseconds(uint32_t) {}
uint32_t millis() { return now; }

bool Preferences::begin(const char*) { return true; }
bool Preferences::isKey(const char*) { return !flash.empty(); }
std::size_t Preferences::getBytes(const char*, void* value, std::size_t size) {
    if (flash.size() != size) return 0;
    std::memcpy(value, flash.data(), size);
    return size;
}
std::size_t Preferences::putBytes(const char*, const void* value, std::size_t size) {
    if (failWrite) return 0;
    const auto* bytes = static_cast<const unsigned char*>(value);
    flash.assign(bytes, bytes + size);
    return size;
}
bool Preferences::remove(const char*) { flash.clear(); return true; }

int main() {
    needsContinuousBurnInAndSavesCalibrationAcrossBoots();
    rejectsUnusableAdcAndFailedRecalibration();
    retriesInitialBurnInMarkerAfterWriteFailure();
    rejectsCalibratedOffsetAtAdcGround();
    shortDropAndLowAdcReadingDoNotRestartBurnIn();
    std::cout << "PASS: MQ-135 firmware acquisition, warm-up and calibration lifecycle\n";
}
