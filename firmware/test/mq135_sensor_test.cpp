#include "mq135_sensor.h"

#include <Arduino.h>
#include <Preferences.h>

#include <cassert>
#include <cstring>
#include <iostream>
#include <limits>
#include <map>
#include <string>
#include <vector>

namespace {

constexpr uint32_t hourMs = 60UL * 60UL * 1000UL;
constexpr uint32_t burnInMs = 48UL * hourMs;
constexpr uint32_t saveStepMs = hourMs / 2;
constexpr uint32_t restartWarmupMs = 5UL * 60UL * 1000UL;
constexpr uint32_t flashRetryMs = 60000;
constexpr uint32_t sampleMs = 2000;
constexpr int calibrationBatches = 31;
constexpr int64_t epoch = 1700000000LL;
constexpr char calKey[] = "cal-v1";
constexpr char burnKey[] = "burn-v1";
constexpr char calibrateCommand[] = "mq135 calibrate 450 5.0 10000 10000 8200";

struct Checkpoint {
    uint32_t elapsedMs;
    uint32_t reserved;
    int64_t savedEpoch;
};
static_assert(sizeof(Checkpoint) == 16, "Checkpoint matches the NVS format");

uint32_t now = 0;
uint32_t adcMv = 0;
std::map<std::string, std::vector<unsigned char>> flash;
std::size_t writeAttempts = 0;
bool failWrite = false;
const char* failRemoveKey = nullptr;
bool storageAvailable = true;
bool rawAtGround = false;

void expectReading(const char* state, int ppm = -1) {
    const auto reading = mq135_sensor::read();
    assert(std::strcmp(reading.state, state) == 0);
    assert(reading.ok == (ppm >= 0));
    if (reading.ok) assert(reading.ppm == ppm);
}

void expectCheckpoint(uint32_t elapsedMs, int64_t savedEpoch = 0) {
    const auto stored = flash.find(burnKey);
    assert(stored != flash.end());
    assert(stored->second.size() == sizeof(Checkpoint));
    Checkpoint checkpoint{};
    std::memcpy(&checkpoint, stored->second.data(), sizeof checkpoint);
    assert(checkpoint.elapsedMs == elapsedMs);
    assert(checkpoint.reserved == 0);
    assert(checkpoint.savedEpoch == savedEpoch);
}

void seedCheckpoint(Checkpoint checkpoint) {
    const auto* bytes = reinterpret_cast<const unsigned char*>(&checkpoint);
    flash[burnKey].assign(bytes, bytes + sizeof checkpoint);
}

void expectBurnInMarker() {
    const auto stored = flash.find(calKey);
    assert(stored != flash.end());
    assert(stored->second == std::vector<unsigned char>(48, 0));
    assert(flash.count(burnKey) == 0);
}

void advance(uint32_t ms, int64_t epochS = 0) {
    now += ms;
    mq135_sensor::update(epochS);
}

void command(const char* line, int64_t epochS = 0) {
    mq135_sensor::handleCommand(line, epochS);
}

void boot(uint32_t mv, int64_t epochS = 0) {
    adcMv = mv;
    now = 0;
    mq135_sensor::begin();
    advance(0, epochS);
}

void calibrate(int batches = calibrationBatches) {
    command(calibrateCommand);
    for (int i = 0; i < batches; ++i) advance(sampleMs);
}

void checkpointsEveryHalfHourAcrossReboots() {
    flash.clear();
    writeAttempts = 0;
    for (uint32_t elapsed = 0; elapsed < burnInMs; elapsed += saveStepMs) {
        boot(900);
        advance(saveStepMs - sampleMs);
        assert(flash.count(calKey) == 0);
        if (elapsed == 0) assert(flash.count(burnKey) == 0);
        else expectCheckpoint(elapsed);

        advance(sampleMs);
        if (elapsed + saveStepMs < burnInMs) expectCheckpoint(elapsed + saveStepMs);
    }
    expectBurnInMarker();
    assert(writeAttempts == burnInMs / saveStepMs);
    flash.clear();
}

void needsContinuousBurnInAndSavesCalibrationAcrossBoots() {
    boot(0);
    advance(burnInMs);
    assert(flash.empty());
    expectReading("error");

    adcMv = 900;
    advance(sampleMs);
    advance(saveStepMs - 2 * sampleMs);
    adcMv = 0;
    advance(sampleMs);
    advance(10000);
    adcMv = 900;
    advance(sampleMs);
    advance(burnInMs / 2);
    calibrate();
    assert(flash.count(calKey) == 0);
    assert(!mq135_sensor::isCalibrating());
    expectCheckpoint(burnInMs / 2);
    expectReading("warming");

    advance(burnInMs / 2);
    expectBurnInMarker();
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
    advance(saveStepMs - 2 * sampleMs);
    adcMv = 0;
    advance(sampleMs);
    expectReading("error");
    adcMv = 140;
    advance(sampleMs);
    expectReading("error"); // Ngoài vùng ADC để tính ppm, vẫn có tín hiệu điện áp.
    expectCheckpoint(saveStepMs);
    advance(burnInMs - saveStepMs);
    expectBurnInMarker();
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
    advance(saveStepMs);
    failWrite = true;
    advance(burnInMs - saveStepMs);
    assert(flash.count(calKey) == 0);
    expectCheckpoint(saveStepMs);
    failWrite = false;
    advance(flashRetryMs - sampleMs);
    expectCheckpoint(saveStepMs);
    advance(sampleMs);
    expectBurnInMarker();
    boot(900);
    advance(restartWarmupMs);
    calibrate();
    expectReading("ok", 450);
}

void rejectsUnusableAdcAndFailedRecalibration() {
    const auto previous = flash;
    command("mq135 burnin 20");
    assert(flash == previous);
    adcMv = 2450;
    advance(sampleMs);
    expectReading("error");
    adcMv = 900;
    advance(sampleMs);
    expectReading("ok", 450);

    command("mq135 calibrate 450+5.0 10000 10000 8200");
    expectReading("ok", 450);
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

void equalDividerCalibrationPersistsAndEnforcesAdcLimit() {
    flash.clear();
    // Calibrate near the ADC ceiling to keep adjacent samples in the ppm range.
    boot(2449);
    advance(burnInMs);
    command("mq135 calibrate 450 5.0 10000 10000 10000");
    assert(mq135_sensor::isCalibrating());
    for (int i = 0; i < calibrationBatches; ++i) advance(sampleMs);
    assert(!mq135_sensor::isCalibrating());
    expectReading("ok", 450);

    const auto savedCalibration = flash;
    const char* const unsafeCommands[] = {
        "mq135 calibrate 450 5.0 10000 10000 11000",
        "mq135 calibrate 450 5.0 10000 10000 20000",
    };
    for (const char* line : unsafeCommands) {
        command(line);
        assert(!mq135_sensor::isCalibrating());
        expectReading("ok", 450);
        assert(flash == savedCalibration);
    }

    boot(2449);
    advance(restartWarmupMs);
    expectReading("ok", 450);

    adcMv = 2450;
    advance(sampleMs);
    expectReading("error");
    adcMv = 2451;
    advance(sampleMs);
    expectReading("error");
}

void losesOnlyUnsavedTimeWhenAoIsDisconnected() {
    flash.clear();
    boot(900);
    advance(saveStepMs);
    advance(saveStepMs - 2 * sampleMs);
    adcMv = 0;
    advance(sampleMs);
    advance(sampleMs);
    expectCheckpoint(saveStepMs);
    advance(10000 - sampleMs);
    expectCheckpoint(saveStepMs);
    expectReading("error");

    adcMv = 900;
    advance(sampleMs);
    advance(saveStepMs - sampleMs);
    expectCheckpoint(saveStepMs);
    advance(sampleMs);
    expectCheckpoint(2 * saveStepMs);
}

void preservesShortOutagesAndResetsAtTwoHoursEvenWithLateNtp() {
    for (const int64_t offS : {7199, 7200}) {
        flash.clear();
        boot(900, epoch);
        const int64_t savedEpoch = epoch + 1800;
        advance(saveStepMs, savedEpoch);
        expectCheckpoint(saveStepMs, savedEpoch);

        boot(900);
        advance(saveStepMs);
        expectCheckpoint(2 * saveStepMs); // The new offline save carries no epoch.
        const int64_t syncEpoch = savedEpoch + offS + 1802;
        advance(sampleMs, syncEpoch);
        if (offS == 7200) {
            assert(flash.empty());
            advance(saveStepMs - sampleMs, syncEpoch + 1798);
            assert(flash.empty());
            advance(sampleMs, syncEpoch + 1800);
            expectCheckpoint(saveStepMs, syncEpoch + 1800);
        } else {
            expectCheckpoint(2 * saveStepMs, syncEpoch);
            // Once checked, subsequent NTP corrections cannot clear this boot's progress.
            advance(sampleMs, syncEpoch + 7200);
            expectCheckpoint(2 * saveStepMs, syncEpoch);
        }
    }
}

void stampsOfflineCheckpointWhenNtpArrives() {
    flash.clear();
    boot(900);
    advance(saveStepMs);
    expectCheckpoint(saveStepMs);
    boot(900);
    advance(restartWarmupMs);
    expectCheckpoint(saveStepMs);
    advance(sampleMs, epoch);
    expectCheckpoint(saveStepMs, epoch);

    boot(900, epoch + 7200);
    assert(flash.empty());
}

void invalidatesColdOffCheckpointWhenRemovalFails() {
    flash.clear();
    seedCheckpoint({20 * hourMs, 0, epoch});
    failRemoveKey = burnKey;
    boot(900, epoch + 7200);
    expectCheckpoint(0);
    failRemoveKey = nullptr;

    boot(900);
    advance(28 * hourMs);
    assert(flash.count(calKey) == 0);
    expectCheckpoint(28 * hourMs);
}

void retriesColdOffRemovalWhenFlashRecoversWithoutAo() {
    flash.clear();
    seedCheckpoint({20 * hourMs, 0, epoch});
    failRemoveKey = burnKey;
    failWrite = true;
    boot(0, epoch + 7200);
    expectCheckpoint(20 * hourMs, epoch);
    failWrite = false;
    failRemoveKey = nullptr;

    advance(flashRetryMs - sampleMs);
    expectCheckpoint(20 * hourMs, epoch);
    advance(sampleMs);
    assert(flash.empty());
}

void restoresManualHoursAfterRebootAndFinishesBurnIn() {
    flash.clear();
    boot(900, epoch);
    command("mq135 burnin 20", epoch);
    expectCheckpoint(20 * hourMs, epoch);
    boot(900, epoch + 60);
    advance(28 * hourMs, epoch + 60 + 28 * 3600);
    expectBurnInMarker();
    calibrate();
    expectReading("ok", 450);
}

void manualCompletionStillRequiresFiveMinutesOfWarmup() {
    flash.clear();
    boot(900);
    command("mq135 burnin 20");
    advance(sampleMs);
    command("mq135 burnin 48");
    expectBurnInMarker();
    command(calibrateCommand);
    assert(!mq135_sensor::isCalibrating());
    advance(restartWarmupMs - 2 * sampleMs);
    command(calibrateCommand);
    assert(!mq135_sensor::isCalibrating());
    advance(sampleMs);
    calibrate();
    expectReading("ok", 450);
}

void rejectsInvalidHoursAndChangesToStoredBurnIn() {
    flash.clear();
    boot(900);
    for (const char* line : {"mq135 burnin", "mq135 burnin -1", "mq135 burnin 49",
                            "mq135 burnin abc", "mq135 burnin 20abc", "mq135 burnin nan",
                            "mq135 burnin inf", "mq135 burnin 20 1"}) {
        command(line);
        assert(flash.empty());
    }

    command("mq135 burnin 20.25 \t\r", epoch);
    expectCheckpoint(72900000, epoch);
    command("mq135 burnin 47.99999999");
    expectCheckpoint(burnInMs - 1);
    command("mq135 burnin 48");
    expectBurnInMarker();
    command("mq135 burnin 0");
    command("mq135 burnin 20");
    expectBurnInMarker();

    flash.clear();
    storageAvailable = false;
    boot(900);
    command("mq135 burnin 20");
    command("mq135 burnin 48");
    assert(flash.empty());
    storageAvailable = true;
}

void manualZeroClearsProgressAndRestartsSession() {
    flash.clear();
    boot(900);
    command("mq135 burnin 20");
    advance(restartWarmupMs);
    failRemoveKey = burnKey;
    command("mq135 burnin 0");
    expectCheckpoint(20 * hourMs);
    failRemoveKey = nullptr;
    command("mq135 burnin 0");
    assert(flash.empty());
    advance(saveStepMs - sampleMs);
    assert(flash.empty());
    advance(sampleMs);
    expectCheckpoint(saveStepMs);
}

void resetClearsBothKeysAndRetainsCalibrationIfRemovalFails() {
    flash.clear();
    boot(900);
    advance(burnInMs);
    calibrate();
    expectReading("ok", 450);
    const auto calibration = flash.at(calKey);
    seedCheckpoint({20 * hourMs, 0, epoch});
    boot(900, epoch + 7200);
    advance(restartWarmupMs, epoch + 7800);
    expectReading("ok", 450); // cal-v1 takes priority over stale burn-v1.
    expectCheckpoint(20 * hourMs, epoch);

    failRemoveKey = burnKey;
    command("mq135 reset");
    assert(flash.at(calKey) == calibration);
    expectCheckpoint(20 * hourMs, epoch);
    expectReading("ok", 450);
    failRemoveKey = calKey;
    command("mq135 reset");
    assert(flash.at(calKey) == calibration);
    expectReading("ok", 450);
    failRemoveKey = nullptr;

    seedCheckpoint({20 * hourMs, 0, epoch});
    command("mq135 reset");
    assert(flash.empty());
    expectReading("warming");
    advance(sampleMs, epoch + 7802);
    advance(saveStepMs, epoch + 9602);
    expectCheckpoint(saveStepMs, epoch + 9602);
}

void retriesFailedCheckpointWithoutLosingHeaterTime() {
    flash.clear();
    boot(900);
    advance(saveStepMs);
    failWrite = true;
    advance(saveStepMs);
    expectCheckpoint(saveStepMs);
    failWrite = false;
    const std::size_t before = writeAttempts;
    advance(flashRetryMs - sampleMs);
    assert(writeAttempts == before);
    expectCheckpoint(saveStepMs);
    advance(sampleMs);
    expectCheckpoint(2 * saveStepMs + flashRetryMs);
}

void failedManualWritesDoNotReplaceProgressOrRestartHeater() {
    flash.clear();
    boot(900);
    command("mq135 burnin 20");
    advance(restartWarmupMs);
    failWrite = true;
    command("mq135 burnin 30", epoch);
    command("mq135 burnin 48", epoch);
    command(calibrateCommand);
    assert(!mq135_sensor::isCalibrating());
    assert(flash.count(calKey) == 0);
    expectCheckpoint(20 * hourMs);
    failWrite = false;

    advance(saveStepMs - restartWarmupMs);
    expectCheckpoint(20 * hourMs + saveStepMs);
    command("mq135 burnin 30", epoch);
    expectCheckpoint(30 * hourMs, epoch);
}

void validatesPersistedRecordsAndClampsElapsedTime() {
    flash.clear();
    seedCheckpoint({20 * hourMs, 1, epoch});
    boot(900);
    advance(saveStepMs);
    expectCheckpoint(saveStepMs);

    seedCheckpoint({20 * hourMs, 0, -1});
    boot(900);
    advance(saveStepMs);
    expectCheckpoint(saveStepMs);

    flash[burnKey].pop_back();
    boot(900);
    advance(saveStepMs);
    expectCheckpoint(saveStepMs);

    seedCheckpoint({std::numeric_limits<uint32_t>::max(), 0, 0});
    boot(900);
    advance(flashRetryMs);
    expectBurnInMarker();
    command(calibrateCommand);
    assert(!mq135_sensor::isCalibrating());

    flash.clear();
    seedCheckpoint({20 * hourMs, 0, 0});
    boot(900);
    advance(std::numeric_limits<uint32_t>::max() - 1000);
    expectBurnInMarker();
}

} // namespace

TestSerial Serial;
int TestSerial::available() const { return 0; }
int TestSerial::read() { return -1; }
void pinMode(uint8_t pin, int mode) { assert(pin == 34 && mode == INPUT); }
void analogSetAttenuation(int attenuation) { assert(attenuation == ADC_11db); }
void analogReadResolution(uint8_t bits) { assert(bits == 12); }
uint16_t analogRead(uint8_t pin) { assert(pin == 34); return rawAtGround ? 0 : static_cast<uint16_t>(adcMv); }
uint32_t analogReadMilliVolts(uint8_t pin) { assert(pin == 34); return adcMv; }
void delayMicroseconds(uint32_t) {}
uint32_t millis() { return now; }

bool Preferences::begin(const char* name) {
    assert(std::strcmp(name, "mq135") == 0);
    return storageAvailable;
}
bool Preferences::isKey(const char* key) { return flash.count(key) != 0; }
std::size_t Preferences::getBytes(const char* key, void* value, std::size_t size) {
    const auto entry = flash.find(key);
    if (entry == flash.end() || entry->second.size() > size) return 0;
    std::memcpy(value, entry->second.data(), entry->second.size());
    return entry->second.size();
}
std::size_t Preferences::putBytes(const char* key, const void* value, std::size_t size) {
    ++writeAttempts;
    if (failWrite) return 0;
    const auto* bytes = static_cast<const unsigned char*>(value);
    flash[key].assign(bytes, bytes + size);
    return size;
}
bool Preferences::remove(const char* key) {
    if (failRemoveKey != nullptr && std::strcmp(key, failRemoveKey) == 0) return false;
    return flash.erase(key) != 0;
}

int main() {
    checkpointsEveryHalfHourAcrossReboots();
    needsContinuousBurnInAndSavesCalibrationAcrossBoots();
    rejectsUnusableAdcAndFailedRecalibration();
    equalDividerCalibrationPersistsAndEnforcesAdcLimit();
    retriesInitialBurnInMarkerAfterWriteFailure();
    rejectsCalibratedOffsetAtAdcGround();
    shortDropAndLowAdcReadingDoNotRestartBurnIn();
    losesOnlyUnsavedTimeWhenAoIsDisconnected();
    preservesShortOutagesAndResetsAtTwoHoursEvenWithLateNtp();
    stampsOfflineCheckpointWhenNtpArrives();
    invalidatesColdOffCheckpointWhenRemovalFails();
    retriesColdOffRemovalWhenFlashRecoversWithoutAo();
    restoresManualHoursAfterRebootAndFinishesBurnIn();
    manualCompletionStillRequiresFiveMinutesOfWarmup();
    rejectsInvalidHoursAndChangesToStoredBurnIn();
    manualZeroClearsProgressAndRestartsSession();
    resetClearsBothKeysAndRetainsCalibrationIfRemovalFails();
    retriesFailedCheckpointWithoutLosingHeaterTime();
    failedManualWritesDoNotReplaceProgressOrRestartHeater();
    validatesPersistedRecordsAndClampsElapsedTime();
    std::cout << "PASS: MQ-135 acquisition, burn-in persistence, warm-up and calibration lifecycle\n";
}
