#include "mq135_sensor.h"

#include <Arduino.h>
#include <Preferences.h>

#include <array>
#include <cctype>
#include <cmath>
#include <cstdlib>
#include <cstring>

#include "mq135_algorithm.h"
#include "pins.h"

namespace mq135_sensor {
namespace {

constexpr char kNamespace[] = "mq135";
constexpr char kCalibrationKey[] = "cal-v1";
constexpr char kBurnInProgressKey[] = "burn-v1";
constexpr char kBurnInCommand[] = "mq135 burnin ";
constexpr char kCalibrateCommand[] = "mq135 calibrate ";
constexpr char kUsage[] = "mq135 status | mq135 burnin <gio> | mq135 calibrate <ppm> <Vc_V> <RL_ohm> <R1_ohm> <R2_ohm> | mq135 reset | wifi reset";
constexpr mq135::Curve kCurve{116.6020682, 2.769034857}; // GeorgK, đường cong tham khảo CO₂
constexpr sc::Co2Reading kWarming{false, 0, "warming"};
constexpr sc::Co2Reading kError{false, 0, "error"};
constexpr double kMinAdcVolts = 0.150;
constexpr double kMaxAdcVolts = 2.450;
constexpr double kMaxSupplyVolts = 5.1;
constexpr double kMaxDividerOutputVolts = 2.60;
constexpr uint16_t kGroundRawFloor = 8; // bỏ nhiễu gần mã 0 ở độ phân giải 12 bit
constexpr uint32_t kBurnInMs = 48UL * 60UL * 60UL * 1000UL;
constexpr uint32_t kBurnInSaveStepMs = 30UL * 60UL * 1000UL;
constexpr int64_t kMinValidEpoch = 1700000000LL;
constexpr int64_t kBurnInMaxOffS = 2LL * 60LL * 60LL;
constexpr uint32_t kWarmupMs = 10UL * 60UL * 1000UL;
constexpr uint32_t kSignalLossMs = 10000;
constexpr uint32_t kFlashRetryMs = 60000;
constexpr uint32_t kSampleIntervalMs = 2000;
constexpr uint32_t kCalibrationTimeoutMs = 5UL * 60UL * 1000UL;
constexpr std::size_t kAdcSamples = 16;
constexpr std::size_t kCalibrationBatches = 31; // 60 giây từ lô đầu đến lô cuối

struct Calibration {
    double referencePpm;
    double supplyVolts;
    double loadOhms;
    double dividerTopOhms;
    double dividerBottomOhms;
    double r0Ohms;
};
static_assert(sizeof(Calibration) == 48, "Calibration phai tuong thich voi cal-v1");

struct BurnInProgress {
    uint32_t elapsedMs;
    uint32_t reserved;
    int64_t savedEpoch; // 0 khi chua dong bo NTP
};
static_assert(sizeof(BurnInProgress) == 16, "BurnInProgress khong duoc co padding ngam");

enum class BurnIn { Pending, AwaitingFlash, Stored };

struct Sensor {
    Calibration saved{};
    Calibration pending{};
    mq135::Estimator estimator{{}, kCurve, 0.0};
    std::array<double, kCalibrationBatches> calibrationRs{};
    std::size_t calibrationCount = 0;
    uint32_t calibrationStartedAt = 0;

    uint32_t lastSampleAt = 0;
    uint32_t heaterStartedAt = 0;
    uint32_t lowSignalAt = 0;
    uint32_t lastBurnInWriteAt = 0;
    uint32_t burnInBaseMs = 0;
    uint32_t savedBurnInMs = 0;
    int64_t savedBurnInEpoch = 0;
    int64_t bootBurnInEpoch = 0;
    double adcVolts = 0.0;
    bool sampled = false;
    bool hasSignal = false;
    bool lowSignal = false;
    bool coldOffChecked = false;
    bool expiredCheckpointPending = false;
    BurnIn burnIn = BurnIn::Pending;
    bool warmed = false;
    bool storageReady = false;
    sc::Co2Reading reading = kWarming;
};

Preferences preferences;
Sensor sensor;

bool positiveFinite(double value) {
    return value > 0.0 && std::isfinite(value);
}

bool validCalibrationInput(const Calibration& c) {
    const double divider = c.dividerTopOhms + c.dividerBottomOhms;
    return positiveFinite(c.referencePpm) && c.referencePpm <= 10000.0
        && c.supplyVolts >= 4.9 && c.supplyVolts <= kMaxSupplyVolts
        && positiveFinite(c.loadOhms) && positiveFinite(c.dividerTopOhms)
        && positiveFinite(c.dividerBottomOhms) && std::isfinite(divider)
        && kMaxSupplyVolts * (c.dividerBottomOhms / divider) <= kMaxDividerOutputVolts;
}

mq135::Circuit circuitFor(const Calibration& c) {
    return {c.supplyVolts, c.loadOhms, c.dividerTopOhms, c.dividerBottomOhms,
            kMinAdcVolts, kMaxAdcVolts};
}

void useCalibration(const Calibration& c) {
    sensor.saved = c;
    sensor.estimator = mq135::Estimator(circuitFor(c), kCurve, c.r0Ohms);
}

bool save(const Calibration& calibration) {
    return preferences.putBytes(kCalibrationKey, &calibration, sizeof calibration)
        == sizeof calibration;
}

bool saveBurnInProgress(uint32_t elapsedMs, int64_t savedEpoch) {
    const BurnInProgress progress{elapsedMs, 0, savedEpoch};
    return preferences.putBytes(kBurnInProgressKey, &progress, sizeof progress) == sizeof progress;
}

bool removeIfPresent(const char* key) {
    return !preferences.isKey(key) || preferences.remove(key);
}

bool clearBurnInProgress() {
    if (removeIfPresent(kBurnInProgressKey)) return true;
    Serial.println("[mq135] Khong xoa duoc tien do burn-in trong flash.");
    return false;
}

bool invalidateExpiredCheckpoint() {
    // Nếu chưa xóa được key, lưu mốc 0 để lần khởi động sau bỏ qua tiến độ cũ.
    return clearBurnInProgress() || saveBurnInProgress(0, 0);
}

void markBurnInStored() {
    sensor.burnIn = BurnIn::Stored;
    sensor.burnInBaseMs = sensor.savedBurnInMs = kBurnInMs;
    sensor.savedBurnInEpoch = 0;
    sensor.expiredCheckpointPending = false;
    clearBurnInProgress();
}

bool isBurnInMarker(const Calibration& c) {
    return c.referencePpm == 0.0 && c.supplyVolts == 0.0 && c.loadOhms == 0.0
        && c.dividerTopOhms == 0.0 && c.dividerBottomOhms == 0.0 && c.r0Ohms == 0.0;
}

void loadBurnInProgress() {
    if (sensor.burnIn != BurnIn::Pending || !sensor.storageReady || !preferences.isKey(kBurnInProgressKey)) {
        return;
    }
    BurnInProgress stored{};
    const auto got = preferences.getBytes(kBurnInProgressKey, &stored, sizeof stored);
    if (got != sizeof stored || stored.reserved != 0 || stored.savedEpoch < 0) return;
    if (stored.elapsedMs >= kBurnInMs) {
        sensor.burnInBaseMs = sensor.savedBurnInMs = kBurnInMs;
        sensor.savedBurnInEpoch = stored.savedEpoch;
        sensor.burnIn = BurnIn::AwaitingFlash;
    } else if (stored.elapsedMs > 0) {
        sensor.burnInBaseMs = sensor.savedBurnInMs = stored.elapsedMs;
        sensor.bootBurnInEpoch = sensor.savedBurnInEpoch = stored.savedEpoch;
        Serial.printf("[mq135] Da nap tien do burn-in: %.1f / 48.0 gio\n", stored.elapsedMs / 3600000.0);
    }
}

void restartBurnIn(uint32_t now, uint32_t elapsedMs, int64_t savedEpoch) {
    sensor.burnInBaseMs = sensor.savedBurnInMs = elapsedMs;
    sensor.savedBurnInEpoch = savedEpoch;
    sensor.bootBurnInEpoch = 0;
    sensor.expiredCheckpointPending = false;
    sensor.heaterStartedAt = now;
    sensor.lastBurnInWriteAt = now;
}

void checkColdOff(uint32_t now, int64_t epochS) {
    if (sensor.coldOffChecked || epochS < kMinValidEpoch) return;
    sensor.coldOffChecked = true;
    if (sensor.burnIn != BurnIn::Pending || sensor.savedBurnInMs == 0) return;

    // Giữ giờ của mốc trước reboot nếu đã lưu thêm tiến độ trong lúc chờ NTP.
    const int64_t checkpointEpoch = sensor.bootBurnInEpoch >= kMinValidEpoch
        ? sensor.bootBurnInEpoch : sensor.savedBurnInEpoch;
    if (checkpointEpoch >= kMinValidEpoch) {
        const int64_t offS = (epochS - checkpointEpoch) - static_cast<int64_t>(now / 1000UL);
        if (offS >= kBurnInMaxOffS) {
            restartBurnIn(now, 0, 0);
            sensor.expiredCheckpointPending = !invalidateExpiredCheckpoint();
            Serial.println("[mq135] Ngat nguon qua lau (>= 2 gio), tu dong reset burn-in 48 gio.");
            return;
        }
    }
    if (sensor.savedBurnInEpoch == 0 && sensor.storageReady
        && saveBurnInProgress(sensor.savedBurnInMs, epochS)) {
        sensor.savedBurnInEpoch = epochS;
    }
}

uint32_t totalBurnInMs(uint32_t now) {
    if (sensor.burnIn != BurnIn::Pending) return kBurnInMs;
    const uint32_t session = sensor.hasSignal ? now - sensor.heaterStartedAt : 0;
    const uint32_t remaining = kBurnInMs - sensor.burnInBaseMs;
    return sensor.burnInBaseMs + (session < remaining ? session : remaining);
}

void updateHeater(uint32_t now, bool hasAoSignal) {
    // R2 kéo ADC về đất khi rời AO. Mã ADC thô tránh nhầm offset hiệu chuẩn với tín hiệu.
    if (!hasAoSignal) {
        if (!sensor.lowSignal) sensor.lowSignalAt = now;
        sensor.lowSignal = true;
        if (now - sensor.lowSignalAt >= kSignalLossMs) {
            sensor.hasSignal = false;
            sensor.warmed = false;
            sensor.burnInBaseMs = sensor.savedBurnInMs;
        }
        return;
    }
    sensor.lowSignal = false;
    if (!sensor.hasSignal) {
        sensor.hasSignal = true;
        sensor.heaterStartedAt = now;
    }
    const uint32_t elapsed = now - sensor.heaterStartedAt;
    if (sensor.burnIn == BurnIn::Pending && totalBurnInMs(now) >= kBurnInMs) {
        sensor.burnIn = BurnIn::AwaitingFlash;
        sensor.lastBurnInWriteAt = now - kFlashRetryMs;
        Serial.println("[mq135] Da du 48 gio burn-in. Kiem tra ADC truoc khi hieu chuan R0.");
    }
    sensor.warmed = sensor.warmed || (sensor.burnIn != BurnIn::Pending && elapsed >= kWarmupMs);
}

void persistBurnIn(uint32_t now, int64_t epochS) {
    if (!sensor.storageReady || now - sensor.lastBurnInWriteAt < kFlashRetryMs) return;

    if (sensor.burnIn == BurnIn::AwaitingFlash) {
        sensor.lastBurnInWriteAt = now;
        if (save({})) markBurnInStored();
        else Serial.println("[mq135] Loi luu moc burn-in vao flash. Se thu lai sau 60 giay.");
        return;
    }
    if (sensor.burnIn == BurnIn::Pending && sensor.hasSignal && !sensor.lowSignal) {
        const uint32_t total = totalBurnInMs(now);
        if (total < kBurnInMs && total >= sensor.savedBurnInMs + kBurnInSaveStepMs) {
            sensor.lastBurnInWriteAt = now;
            const int64_t validEpoch = epochS >= kMinValidEpoch ? epochS : 0;
            if (saveBurnInProgress(total, validEpoch)) {
                sensor.savedBurnInMs = total;
                sensor.savedBurnInEpoch = validEpoch;
                sensor.expiredCheckpointPending = false;
            }
        }
    }
    if (sensor.expiredCheckpointPending) {
        sensor.lastBurnInWriteAt = now;
        sensor.expiredCheckpointPending = !invalidateExpiredCheckpoint();
    }
}

bool collectCalibration(const std::array<double, kAdcSamples>& adc, bool adcInRange, uint32_t now) {
    double rs = 0.0;
    if (!adcInRange || !sensor.warmed || now - sensor.calibrationStartedAt >= kCalibrationTimeoutMs
        || !mq135::resistanceFromAdcSamples(circuitFor(sensor.pending), adc.data(), adc.size(), rs)) {
        Serial.println("[mq135] Huy hieu chuan: ADC, lam nong hoac thoi gian lay mau khong dat.");
        sensor.pending = {};
        return false;
    }
    sensor.calibrationRs[sensor.calibrationCount++] = rs;
    if (sensor.calibrationCount < sensor.calibrationRs.size()) return false;

    Calibration result = sensor.pending;
    sensor.pending = {};
    if (!mq135::r0FromReference(kCurve, result.referencePpm, sensor.calibrationRs.data(),
                               sensor.calibrationRs.size(), result.r0Ohms)) {
        Serial.println("[mq135] Hieu chuan that bai: RS chua on dinh. Thu lai o noi thoang.");
        return false;
    }
    if (!save(result)) {
        Serial.println("[mq135] Hieu chuan that bai: khong ghi duoc R0 vao flash.");
        return false;
    }
    useCalibration(result);
    markBurnInStored();
    Serial.printf("[mq135] Da luu R0 = %.1f ohm tai %.1f ppm tham chieu.\n",
                  result.r0Ohms, result.referencePpm);
    return true;
}

void sample(uint32_t now, int64_t epochS) {
    checkColdOff(now, epochS);
    std::array<double, kAdcSamples> adc{};
    double sumVolts = 0.0;
    const bool hasAoSignal = analogRead(pins::mq135Analog) > kGroundRawFloor;
    bool adcInRange = hasAoSignal;
    for (double& volts : adc) {
        volts = analogReadMilliVolts(pins::mq135Analog) / 1000.0;
        sumVolts += volts;
        adcInRange = adcInRange && volts > kMinAdcVolts && volts < kMaxAdcVolts;
        delayMicroseconds(250);
    }
    sensor.adcVolts = sumVolts / adc.size();
    updateHeater(now, hasAoSignal);
    persistBurnIn(now, epochS);
    // Lô tham chiếu chỉ dùng để báo ppm ngay nếu R0 mới vừa được lưu.
    if (isCalibrating() && !collectCalibration(adc, adcInRange, now)) {
        sensor.reading = adcInRange ? kWarming : kError;
        return;
    }
    const auto estimate = sensor.estimator.update(adcInRange ? adc.data() : nullptr, adc.size(), sensor.warmed);
    if (!adcInRange || !sensor.storageReady || estimate.status == mq135::Status::Error) {
        sensor.reading = kError;
    } else if (estimate.status == mq135::Status::Ok) {
        sensor.reading = {true, estimate.ppm, "ok"};
    } else {
        sensor.reading = kWarming;
    }
}

uint32_t secondsRemaining(uint32_t elapsed, uint32_t required) {
    return elapsed < required ? (required - elapsed + 999U) / 1000U : 0;
}

void printStatus(uint32_t now) {
    Serial.printf("[mq135] %s | ADC %.0f mV\n", sensor.reading.state, sensor.adcVolts * 1000.0);
    if (!sensor.storageReady) Serial.println("[mq135] Khong mo duoc bo nho hieu chuan");
    else if (sensor.burnIn == BurnIn::AwaitingFlash) Serial.println("[mq135] Moc burn-in dang cho ghi vao flash");
    if (!sensor.hasSignal) {
        Serial.printf("[mq135] Cho tin hieu AO tren GPIO%u\n", static_cast<unsigned>(pins::mq135Analog));
    } else if (!sensor.warmed) {
        const bool needsBurnIn = sensor.burnIn == BurnIn::Pending;
        const uint32_t required = needsBurnIn ? kBurnInMs : kWarmupMs;
        const uint32_t elapsed = needsBurnIn ? totalBurnInMs(now) : now - sensor.heaterStartedAt;
        const uint32_t secondsLeft = secondsRemaining(elapsed, required);
        Serial.printf("[mq135] %s: con %lu giay\n", needsBurnIn ? "Burn-in" : "On dinh sau khi bat",
                      static_cast<unsigned long>(secondsLeft));
    } else if (isCalibrating()) {
        Serial.printf("[mq135] Dang hieu chuan: %u/%u lo mau\n", static_cast<unsigned>(sensor.calibrationCount),
                      static_cast<unsigned>(kCalibrationBatches));
    } else if (sensor.saved.r0Ohms == 0.0) {
        Serial.println("[mq135] Cho hieu chuan R0");
    }
    if (sensor.saved.r0Ohms > 0.0) {
        Serial.printf("[mq135] R0 %.1f ohm | moc %.1f ppm\n", sensor.saved.r0Ohms, sensor.saved.referencePpm);
    }
    if (sensor.reading.ok) Serial.printf("[mq135] CO2 uoc luong %d ppm\n", sensor.reading.ppm);
}

bool parseCalibration(const char* args, Calibration& c) {
    double* fields[] = {&c.referencePpm, &c.supplyVolts, &c.loadOhms, &c.dividerTopOhms, &c.dividerBottomOhms};
    for (auto* field : fields) {
        char* end = nullptr;
        *field = std::strtod(args, &end);
        if (end == args || (*end != ' ' && *end != '\t' && *end != '\0')) return false;
        args = end;
    }
    while (*args == ' ' || *args == '\t') ++args;
    return *args == '\0' && validCalibrationInput(c);
}

void setBurnInHours(const char* args, uint32_t now, int64_t epochS) {
    char* end = nullptr;
    const double hours = std::strtod(args, &end);
    const bool parsed = end != args;
    while (std::isspace(static_cast<unsigned char>(*end))) ++end;
    if (!parsed || *end != '\0' || !std::isfinite(hours) || hours < 0.0 || hours > 48.0) {
        Serial.println("[mq135] So gio burn-in phai nam trong 0-48.");
        return;
    }
    if (!sensor.storageReady || isCalibrating() || sensor.burnIn != BurnIn::Pending) {
        Serial.println("[mq135] Khong the doi tien do burn-in. Xem mq135 status.");
        return;
    }

    if (hours >= 48.0) {
        if (!save({})) {
            Serial.println("[mq135] Khong ghi duoc moc burn-in vao flash.");
            return;
        }
        markBurnInStored();
        sensor.coldOffChecked = true;
        sensor.warmed = sensor.warmed || (sensor.hasSignal && now - sensor.heaterStartedAt >= kWarmupMs);
        Serial.println("[mq135] Da luu moc burn-in 48 gio.");
    } else if (hours == 0.0) {
        if (!clearBurnInProgress()) return;
        restartBurnIn(now, 0, 0);
        sensor.coldOffChecked = true;
        Serial.println("[mq135] Da xoa tien do burn-in. Bat dau lai burn-in 48 gio.");
    } else {
        const auto roundedMs = static_cast<uint32_t>(std::llround(hours * 3600.0 * 1000.0));
        const uint32_t targetMs = roundedMs < kBurnInMs ? roundedMs : kBurnInMs - 1;
        const int64_t validEpoch = epochS >= kMinValidEpoch ? epochS : 0;
        if (!saveBurnInProgress(targetMs, validEpoch)) {
            Serial.println("[mq135] Khong ghi duoc tien do burn-in vao flash.");
            return;
        }
        restartBurnIn(now, targetMs, validEpoch);
        sensor.coldOffChecked = validEpoch >= kMinValidEpoch;
        Serial.printf("[mq135] Da luu burn-in: %.2f / 48.0 gio. Con %lu giay.\n",
                      targetMs / 3600000.0,
                      static_cast<unsigned long>(secondsRemaining(targetMs, kBurnInMs)));
    }
}

void handleCommandAt(const char* line, uint32_t now, int64_t epochS) {
    if (std::strcmp(line, "mq135 status") == 0) {
        printStatus(now);
    } else if (std::strcmp(line, "mq135 reset") == 0) {
        // Xóa tiến độ trước để một lỗi xóa không làm mất hồ sơ hiệu chuẩn đang dùng.
        if (!sensor.storageReady || !removeIfPresent(kBurnInProgressKey) || !removeIfPresent(kCalibrationKey)) {
            Serial.println("[mq135] Khong xoa duoc du lieu MQ-135");
            return;
        }
        useCalibration({});
        sensor.pending = {};
        sensor.burnIn = BurnIn::Pending;
        restartBurnIn(0, 0, 0);
        sensor.coldOffChecked = false;
        sensor.warmed = false;
        sensor.hasSignal = false;
        sensor.lowSignal = false;
        sensor.reading = kWarming;
        Serial.println("[mq135] Da xoa hieu chuan. Bat dau lai burn-in 48 gio.");
    } else if (std::strncmp(line, kBurnInCommand, sizeof kBurnInCommand - 1) == 0) {
        setBurnInHours(line + sizeof kBurnInCommand - 1, now, epochS);
    } else if (std::strncmp(line, kCalibrateCommand, sizeof kCalibrateCommand - 1) == 0) {
        Calibration candidate{};
        if (!parseCalibration(line + sizeof kCalibrateCommand - 1, candidate)) {
            Serial.println("[mq135] Tham so sai. Kiem tra ppm, Vc 4.9-5.1 V, RL va cau chia ap.");
            Serial.println(kUsage);
        } else if (!sensor.warmed || !sensor.storageReady || isCalibrating()) {
            Serial.println("[mq135] Chua the bat dau hieu chuan. Xem mq135 status.");
        } else {
            sensor.pending = candidate;
            sensor.calibrationCount = 0;
            sensor.calibrationStartedAt = now;
            sensor.estimator.update(nullptr, 0, false);
            sensor.reading = kWarming;
            Serial.println("[mq135] Dang lay mau tham chieu trong khoang 1 phut...");
        }
    } else {
        Serial.println(kUsage);
    }
}

} // namespace

void begin() {
    sensor = Sensor{};
    pinMode(pins::mq135Analog, INPUT);
    analogReadResolution(12);
    analogSetAttenuation(ADC_11db); // đặt trước khi ADC1 đăng ký kênh GPIO34

    sensor.storageReady = preferences.begin(kNamespace);
    if (sensor.storageReady && preferences.isKey(kCalibrationKey)) {
        Calibration stored{};
        if (preferences.getBytes(kCalibrationKey, &stored, sizeof stored) == sizeof stored) {
            if (isBurnInMarker(stored)) {
                sensor.burnIn = BurnIn::Stored;
            } else if (positiveFinite(stored.r0Ohms) && validCalibrationInput(stored)) {
                sensor.burnIn = BurnIn::Stored;
                useCalibration(stored);
            }
        }
    }
    loadBurnInProgress();
    Serial.println(kUsage);
}

void update(int64_t epochS) {
    const uint32_t now = millis();
    if (!sensor.sampled || now - sensor.lastSampleAt >= kSampleIntervalMs) {
        sensor.sampled = true;
        sensor.lastSampleAt = now;
        sample(now, epochS);
    }
}

void handleCommand(const char* line, int64_t epochS) {
    if (line == nullptr) {
        Serial.println(kUsage);
        return;
    }
    handleCommandAt(line, millis(), epochS);
}

bool isCalibrating() {
    return sensor.pending.referencePpm > 0.0;
}

sc::Co2Reading read() {
    return sensor.reading;
}

} // namespace mq135_sensor
