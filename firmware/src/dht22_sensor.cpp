#include "dht22_sensor.h"

#include <Arduino.h>
#include <DHT.h>

#include <cmath>

#include "pins.h"

namespace dht22_sensor {
namespace {

DHT dht(pins::dhtData, DHT22);

} // namespace

void begin() {
    dht.begin();
}

sc::Dht22Reading read() {
    sc::Dht22Reading reading{false, 0.0f, 0.0f};
    for (int attempt = 0; attempt < 2; ++attempt) {
        const float humidity = dht.readHumidity();
        const float temperature = dht.readTemperature();
        if (!std::isnan(humidity) && !std::isnan(temperature)) {
            reading.ok = true;
            reading.temperature = temperature;
            reading.humidity = humidity;
            return reading;
        }
        if (attempt == 0) {
            delay(2100);
        }
    }
    return reading;
}

} // namespace dht22_sensor
