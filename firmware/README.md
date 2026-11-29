# Firmware ESP32

Thư mục này dành cho mã chạy trên ESP32 DevKitC, viết theo kiểu Arduino và nạp bằng Arduino IDE qua một script gom file (xem [Cách nạp](#cách-nạp)). Mô-đun MQ-135 thực hiện phần tính toán và kiểm thử giả lập của ID 2 trong [thuyết minh](../Docs/thuyet_minh.tex).

## Ước lượng CO₂ từ MQ-135 (ID 2)

[`mq135_algorithm.h`](include/mq135_algorithm.h) và [`mq135_algorithm.cpp`](src/mq135_algorithm.cpp) dùng C++11. Mô-đun nhận một lô điện áp đã hiệu chuẩn tại chân ADC theo đơn vị V. Khi nối với Arduino-ESP32, đổi giá trị mV từ `analogReadMilliVolts()` bằng phép chia `1000.0`. Cấu hình `Circuit` lấy điện áp nguồn $V_C$, điện trở tải của module, hai điện trở chia áp và khoảng đo tuyến tính của ADC trên mạch thực tế. [Tài liệu ADC của Espressif](https://docs.espressif.com/projects/arduino-esp32/en/latest/api/adc.html)

1. Lấy trung bình các mẫu đầu vào rồi khôi phục $V_{out} = \overline{V_{ADC}}(R_1 + R_2)/R_2$. Khi AO lấy tại nút giữa $R_S$ và $R_L$, cầu chia áp mắc song song với tải. Dùng $R_{L,eff} = R_L \parallel (R_1 + R_2)$ và $R_S = R_{L,eff}(V_C - V_{out})/V_{out}$. [Sơ đồ nguyên lý trong Phụ lục A](../Docs/Phu_luc_A_MQ135.pdf)
2. Tính $C = a(R_S/R_0)^{-b}$. Truyền $a, b > 0$ và $R_0$ theo Ω của thiết bị khi tạo `Estimator`. Bộ kiểm thử dùng một đường tổng hợp có kết quả tính tay và đường tham khảo của GeorgK. Khi lắp mạch, cần chọn hệ số cho module thực tế. Ví dụ, tài liệu Winsen MQ-135 nêu đặc tuyến cho hydro, amoniac và toluen. [Hệ số GeorgK](https://github.com/GeorgK/MQ135/blob/master/MQ135.h) · [Tài liệu Winsen](https://www.winsen-sensor.com/manual/mq135.html)
3. Giữ tối đa 3 giá trị ppm liên tiếp để lấy trung bình trượt, sau đó làm tròn. Khi một lô có mẫu bão hòa, giá trị không hữu hạn hoặc ppm nằm ngoài khoảng hợp lệ của hợp đồng, `update()` trả `Error` và bắt đầu lại bộ lọc từ lô hợp lệ tiếp theo.

Khi làm nóng hoặc chưa có $R_0$ (truyền `0`), `update()` trả `Warming`. Khi tạo telemetry, ánh xạ `Ok` thành `sensors.mq135: "ok"` và `co2` bằng `Estimate::ppm`. Với `Warming` hoặc `Error`, gửi `"warming"` hoặc `"error"` và `co2: null`. Khi nạp $R_0$ mới, khởi tạo lại đối tượng. MQ-135 nhạy với nhiều loại khí nên ppm biểu thị xu hướng tham khảo.

### Chạy kiểm thử trên máy tính

Từ thư mục `firmware/` với `g++` hỗ trợ C++11. Các ca kiểm thử bao gồm điện trở tải song song, ADC có nhiễu, lượng tử hóa 1 mV, trung bình trượt, làm tròn và dữ liệu lỗi.

```bash
mkdir -p build
g++ -std=c++11 -Wall -Wextra -Werror -pedantic -Iinclude src/mq135_algorithm.cpp test/mq135_test.cpp -o build/mq135-test
./build/mq135-test
```

Trên Windows PowerShell, dùng các lệnh sau.

```powershell
New-Item -ItemType Directory -Path build -Force | Out-Null
g++ -std=c++11 -Wall -Wextra -Werror -pedantic -Iinclude src/mq135_algorithm.cpp test/mq135_test.cpp -o build/mq135-test.exe
.\build\mq135-test.exe
```

## Quy ước bắt buộc

Firmware phải theo [`contract/README.md`](../contract/README.md), nhất là mục 7.

- Topic, trường JSON và hằng số lấy từ [`contract/system.json`](../contract/system.json).
- `client.setBufferSize(512)` trước khi `connect()`.
- Khai báo LWT trên `status` (QoS 1, retained) và publish `status` online (retained) sau mỗi lần kết nối.
- Client ID riêng, ví dụ `sc-01-esp32`.
- Gửi `bootId` (chuỗi ngẫu nhiên tạo mỗi lần khởi động, ví dụ từ `esp_random()`) trong mọi `telemetry`.

## Bí mật và HiveMQ Cloud

Khi ghép WiFi và MQTT, sao chép [`include/secrets.example.h`](include/secrets.example.h) thành `include/secrets.h` và điền thông tin thật. `secrets.h` đã được Git bỏ qua. Lấy hostname của broker trong **Overview** và tài khoản MQTT của thiết bị trong **Access Management**. Dùng hostname với cổng `8883` và xác thực CA qua `WiFiClientSecure`. Backend dùng cùng broker và mã thiết bị, cấu hình theo [hướng dẫn server](../server/README.md#hivemq-cloud).

## Sơ đồ chân (ESP32 DevKit 38 chân)

Chốt chung cho cả nhóm, định nghĩa trong [`include/pins.h`](include/pins.h). Đổi chân thì sửa file đó và bảng này.

| Thiết bị | ID | Người làm | Chân | Trạng thái |
|---|---|---|---|---|
| DHT22 (DATA) | 1 | Thành | **G4** | Đã dùng trong `main.cpp`. Nguồn 3V3, cần điện trở kéo lên 4,7-10 kΩ nếu module 4 chân trần |
| Nút BOOT | 10 | Thành | **G0** | Có sẵn trên board |
| MQ-135 (AO) | 2 | Tuấn | **G34** | Đề xuất. ADC1, chỉ đọc vào, **bắt buộc chia áp** vì AO có thể lên tới 5 V |
| WS2812 (DIN) | 3 | Uy | **G18** | Đề xuất. Cấp nguồn 5 V (chân V5) |

Không dùng: `SD0`..`SD3`, `CMD`, `CLK` (GPIO 6-11, nối bộ nhớ flash). Tránh: G2, G5, G12, G15 (chân khởi động), `TXD`/`RXD` (cổng USB). Chân analog phải thuộc ADC1 (G32-G39) vì WiFi luôn bật. Board chỉ có một chân `3V3` và một chân `V5`, nên dùng breadboard làm thanh nguồn chung.

## Chia file và người phụ trách

Mỗi thiết bị có file riêng để ba người sửa song song, ít xung đột Git. `main.cpp` chỉ điều phối: đọc từng cảm biến rồi **truyền kết quả** sang module cần dùng. Các module không `#include` lẫn nhau, chỉ dùng chung kiểu dữ liệu trong [`readings.h`](include/readings.h).

| File | Việc | Người phụ trách | Trạng thái |
|---|---|---|---|
| [`src/main.cpp`](src/main.cpp) | Khung chung: WiFi, NTP, MQTT TLS, `telemetry`, `status`, LWT | Chung (Thành giữ) | Xong, chưa thử trên mạch |
| [`dht22_sensor.*`](src/dht22_sensor.cpp) | Đọc DHT22 (ID 1) | Thành | Xong, chưa thử trên mạch |
| [`mq135_sensor.*`](src/mq135_sensor.cpp) | Đọc ADC MQ-135, gọi `mq135_algorithm` (ID 2) | Tuấn | **Chỗ trống**: luôn báo `warming`, `co2: null` |
| [`mq135_algorithm.*`](src/mq135_algorithm.cpp) | Toán ước lượng CO₂, kiểm thử trên máy tính (ID 2) | Tuấn | Xong |
| [`led_strip.*`](src/led_strip.cpp) | Thanh LED WS2812, lệnh `led/cmd` (ID 3) | Uy | **Chỗ trống**: chỉ ghi log |

Quy ước để tránh xung đột:

- `src/` và `include/` **để phẳng**, không tạo thư mục con, và tên file không được trùng nhau (script gom file sẽ báo lỗi).
- Thêm thiết bị mới thì tạo cặp `<tên>.h` trong `include/` và `<tên>.cpp` trong `src/`, rồi thêm một dòng gọi trong `main.cpp`.
- Mỗi người làm trên nhánh riêng (ví dụ `firmware/dht22`) và chỉ sửa file của mình. `main.cpp`, `pins.h` là file chung, sửa ít và gọn.

Chưa gửi `levels` trong `telemetry`: backend tự tính, và Uy sẽ thêm khi làm ID 3 (contract mục 2.1).

## Cách nạp

Arduino IDE chỉ mở được thư mục phẳng có file `.ino`, còn repo tách `src/` và `include/`. Script [`script/sync-sketch.cjs`](script/sync-sketch.cjs) gom file thành thư mục `firmware/smartclassroom/` (Git bỏ qua) để mở bằng Arduino IDE. Cần Node.js 22 trở lên (đã cần cho server).

**Cài một lần:**

1. Arduino IDE 2, thêm board **esp32 by Espressif Systems** phiên bản **3.3.12** (bản đã biên dịch thử), chọn **ESP32 Dev Module**.
2. Cài thư viện bằng Library Manager: **DHT sensor library** (1.4.7), **Adafruit Unified Sensor** (1.1.15), **PubSubClient** (2.8). Cùng phiên bản với bản đã biên dịch thử.
3. Sao chép `include/secrets.example.h` thành `include/secrets.h`, điền WiFi và HiveMQ. **Không gửi hay nén thư mục có `secrets.h` cho người khác.**
4. Windows: nếu máy không nhận board, cài driver CP210x của Silicon Labs. Linux: cần thuộc nhóm `dialout`.

**Mỗi lần nạp:**

1. Chạy script gom file:
   - Linux, macOS: `firmware/script/sync.sh`
   - Windows: `firmware\script\sync.bat`
   - Hoặc trực tiếp: `node firmware/script/sync-sketch.cjs`
2. Mở `firmware/smartclassroom/smartclassroom.ino` bằng Arduino IDE, chọn đúng cổng.
3. Đóng Serial Monitor, bấm Upload. Nếu kẹt ở `Connecting......`, giữ nút **BOOT** trên board đến khi bắt đầu ghi.
4. Mở Serial Monitor ở 115200 baud, xem log `[wifi]`, `[ntp]`, `[mqtt]`, `[telemetry]`. Dòng đầu in `bản dựng <mã commit> <giờ>` để biết board đang chạy bản nào (`-dirty` là có thay đổi chưa commit).

**Quan trọng:** luôn sửa code ở `src/` và `include/`, **không sửa trong `smartclassroom/`**. Thư mục đó bị ghi đè mỗi lần chạy script và Git không theo dõi, nên sửa ở đó là mất. Script phát hiện file bị sửa tay và dừng lại để hỏi (`--force` để ghi đè). File lạ như `sketch.json` (Arduino IDE lưu board và cổng) được giữ nguyên.

Đã kiểm tra: script chạy trên Linux, sketch sinh ra biên dịch được cho `esp32:esp32:esp32` không cảnh báo, và bản tin sinh ra qua `parseTelemetry`, `parseStatus` của backend. **Chưa kiểm tra**: trên mạch thật (chưa nối DHT22, chưa có tài khoản HiveMQ), trên Windows và macOS, và trên giao diện Arduino IDE.

## Cấu trúc

```text
firmware/
├── include/
│   ├── dht22_sensor.h
│   ├── led_strip.h
│   ├── mq135_algorithm.h
│   ├── mq135_sensor.h
│   ├── pins.h
│   ├── readings.h
│   ├── root_ca.h
│   └── secrets.example.h   (sao chép thành secrets.h, Git bỏ qua)
├── script/
│   ├── sync-sketch.cjs     gom file thành smartclassroom/
│   ├── sync.bat            Windows
│   └── sync.sh             Linux, macOS
├── smartclassroom/         do script sinh ra, Git bỏ qua
├── src/
│   ├── dht22_sensor.cpp
│   ├── led_strip.cpp
│   ├── main.cpp
│   ├── mq135_algorithm.cpp
│   └── mq135_sensor.cpp
├── test/mq135_test.cpp
└── platformio.ini          chưa kiểm tra, nhóm dùng Arduino IDE
```
