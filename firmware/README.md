# Firmware ESP32

Thư mục này dành cho mã chạy trên ESP32 DevKitC, viết theo kiểu Arduino và nạp bằng Arduino IDE qua một script gom file (xem [Cách nạp](#cách-nạp)). Mô-đun MQ-135 đọc ADC, hiệu chuẩn R₀ và gửi CO₂ ước lượng theo ID 2 trong [thuyết minh](../Docs/thuyet_minh.tex).

## Đọc nhiệt độ và độ ẩm từ DHT22 (ID 1)

Firmware đọc xung DHT22 trực tiếp trên GPIO4 và đo độ rộng xung bằng đồng hồ micro giây của ESP32. Vùng khóa ngắt thoát ngay khi xung đầu tiên quá hạn và có giới hạn khoảng 5,5 ms để tránh kích hoạt watchdog ngắt (IWDT). Nếu đọc lỗi, firmware thử lại một lần sau 2,1 giây. [Mã đọc DHT22](src/dht22_sensor.cpp)

## Ước lượng CO₂ từ MQ-135 (ID 2)

### Đấu dây và kiểm tra ADC

- Cấp nguồn 5 V ổn định cho MQ-135 và nối chung GND với ESP32. Đo $V_C$ tại module khi hệ thống đang chạy, thử cả lúc LED bật và tắt để kiểm tra độ sụt áp. Khoảng dùng để hiệu chuẩn là **4,9–5,1 V**. Giữ ESP32 và heater cấp điện cùng lúc để bộ đếm làm nóng phản ánh thời gian sử dụng. Nếu ESP32 lấy nguồn USB và MQ-135 lấy 5 V riêng, nối chung GND và để chân `V5` của ESP32 tách khỏi nguồn 5 V đó. [Tài liệu Winsen MQ135](https://www.winsen-sensor.com/manual/mq135.html) · [Cách cấp nguồn cho DevKitC](https://docs.espressif.com/projects/esp-dev-kits/en/latest/esp32/esp32-devkitc/user_guide.html#power-supply-options)
- Nối **AO → R₁ (10 kΩ) → GPIO34 (ADC1)** và **GPIO34 → R₂ (8,2 kΩ) → GND**. Dùng điện trở 1% và tụ 100 nF từ GPIO34 xuống GND, đặt gần ESP32. Cầu chia áp khuyến nghị này đưa 5,1 V tại AO xuống khoảng 2,30 V tại ADC. Cầu chia áp 10 kΩ / 10 kΩ (tối đa 2,55 V) cũng được hỗ trợ. Firmware vẫn chỉ chấp nhận mẫu ADC dưới 2,45 V. MQ-135 có thể đưa 5 V ra AO nên phải lắp cầu chia áp trước khi nối với GPIO34. [Dải ADC khuyến nghị cho ESP32](https://docs.espressif.com/projects/esp-idf/en/v4.2/esp32/api-reference/peripherals/adc.html) · [Giảm nhiễu ADC](https://docs.espressif.com/projects/esp-idf/en/stable/esp32/api-reference/peripherals/adc/adc_calibration.html)
- Công thức dùng AO lấy trực tiếp ở nút giữa $R_S$ và $R_L$. Xác định $R_L$ theo sơ đồ hoặc điện trở trên **module đang lắp**. Đo giá trị $R_L$, R₁ và R₂ khi đã tắt nguồn, tách một đầu điện trở nếu các nhánh khác ảnh hưởng phép đo. Điện trở tinh chỉnh ngưỡng DO phục vụ đầu ra số của module.
- Mở Serial Monitor **115200 baud**, chọn xuống dòng **Newline** hoặc **Both NL & CR**, nhập `mq135 status`. So sánh mV in ra với đồng hồ đo giữa GPIO34 và GND. Firmware dùng `analogReadMilliVolts()` ở mức suy hao 11 dB, chấp nhận mẫu trong khoảng **trên 150 đến dưới 2450 mV**. Nếu điện áp đo bằng đồng hồ nằm trong dải nhưng firmware báo 0 mV, kiểm tra log lỗi hiệu chuẩn ADC và eFuse của ESP32. [API ADC Arduino-ESP32](https://docs.espressif.com/projects/arduino-esp32/en/latest/api/adc.html)
- Kiểm tra ADC trong không khí thoáng trước khi chờ đủ 48 giờ. Nếu tín hiệu sát 150 mV, kiểm tra $V_C$, GND và AO. Module có $R_L$ nhỏ có thể cần tăng điện trở tải theo sơ đồ của module để ADC làm việc trong vùng tuyến tính. Sau khi chỉnh tải, đo lại GPIO34 trong điều kiện sử dụng và dùng $R_L$ mới khi hiệu chuẩn.

### Làm nóng và hiệu chuẩn R₀

1. **Lần đầu**, cấp nguồn để tích lũy đủ **48 giờ** burn-in kể từ khi firmware nhận tín hiệu AO. Firmware lưu tiến độ vào flash mỗi **30 phút** và lưu mốc hoàn tất. Khi ESP32 khởi động lại hoặc mất tín hiệu AO ít nhất **10 giây**, firmware tiếp tục từ mốc đã lưu. Ở lần đồng bộ NTP đầu tiên của mỗi lần khởi động, firmware ước tính thời gian tắt nguồn từ giờ lưu mốc và thời gian ESP32 đã chạy. Nếu ước tính **từ 2 giờ trở lên**, tiến độ chưa hoàn tất tự về 0. Nếu mốc lưu chưa có giờ NTP, firmware giữ tiến độ và bổ sung giờ sau khi đồng bộ. Cần **5 phút** làm nóng liên tục trong lần khởi động hiện tại trước khi dùng R₀ đã lưu hoặc hiệu chuẩn. [Thời gian làm nóng sau bảo quản](https://www.winsen-sensor.com/manual/mq135.html)
2. Đặt module ở nơi thoáng với nồng độ ổn định. Đặt một máy đo **NDIR** gần module để lấy ppm tham chiếu tại cùng thời điểm. Giữ điều kiện nhiệt độ, độ ẩm và luồng gió gần với lúc thiết bị vận hành. `mq135 status` cho biết mV và số giây làm nóng còn lại. Có thể thực hiện qua USB khi chưa cấu hình WiFi hoặc MQTT.
3. Nhập lệnh theo thứ tự `mq135 calibrate <ppm_tham_chiếu> <Vc_V> <RL_Ω> <R1_Ω> <R2_Ω>`. Ví dụ, với các giá trị **minh họa** 450 ppm, 5,02 V, 10 kΩ, 10 kΩ và 8,2 kΩ, nhập `mq135 calibrate 450 5.02 10000 10000 8200`. Dùng dấu chấm cho phần thập phân và thay cả năm số bằng số đo của mạch và môi trường thực tế.
4. Giữ module ở cùng vị trí trong khoảng một phút. Khi đạt 31 lô và độ trải $R_S$ (`max − min`) không vượt quá 5% trung bình, firmware ghi R₀ cùng các thông số mạch vào flash và in `Da luu R0`. Nếu phép thử thất bại, có thể chạy lại lệnh sau khi tín hiệu ổn định. Bản hiệu chuẩn trước đó vẫn sử dụng được sau khi kết thúc lần thử.
5. Khi thay module, dùng `mq135 reset` để xóa hiệu chuẩn, mốc hoàn tất và tiến độ burn-in. Khi thay cầu chia áp hoặc nguồn trên cùng một module, đo lại các giá trị và chạy lại `mq135 calibrate`.

Trong lúc burn-in còn dở, dùng `mq135 burnin <gio>` để lưu số giờ module đã làm nóng (0–48, dùng dấu chấm cho số lẻ). Ví dụ, `mq135 burnin 20` lưu mốc 20 giờ, `mq135 burnin 0` xóa tiến độ và `mq135 burnin 48` lưu mốc hoàn tất ngay. Hiệu chuẩn vẫn cần đủ 5 phút làm nóng trong lần khởi động hiện tại.

[`mq135_algorithm.cpp`](src/mq135_algorithm.cpp) lấy trung bình 16 mẫu cho mỗi lô, khôi phục $V_{out}=\overline{V_{ADC}}(R_1+R_2)/R_2$ và tính $R_S=R_{L,eff}(V_C-V_{out})/V_{out}$ với $R_{L,eff}=R_L \parallel (R_1+R_2)$. Tại mốc tham chiếu, $R_0=\overline{R_S}(C_0/a)^{1/b}$. Khi chạy, firmware dùng $C=a(R_S/R_0)^{-b}$, lấy trung bình trượt ba lô rồi làm tròn. Bộ hệ số CO₂ lấy từ đường cong tham khảo GeorgK. MQ-135 phản ứng với nhiều loại khí nên kết quả biểu thị xu hướng chất lượng không khí. [Hệ số GeorgK](https://github.com/GeorgK/MQ135/blob/master/MQ135.h) · [Đặc tuyến MQ-135 của Winsen](https://www.winsen-sensor.com/manual/mq135.html)

### Nghiệm thu với mạch thật

1. Chạy backend ở `MODE=live` với cùng broker HiveMQ và mã `sc-01` của firmware. Khi bật **Giám sát**, kiểm tra **TRỰC TUYẾN** và đúng chế độ thiết bị thật. [Cấu hình HiveMQ](../server/README.md#hivemq-cloud)
2. Khi đang làm nóng hoặc chờ R₀, kiểm tra `/api/state` có `sensors.mq135: "warming"` và `co2: null`. Sau hiệu chuẩn, kiểm tra `"ok"`, ppm trên đồng hồ và giá trị `co2` trong `[telemetry]` cùng khớp. Chờ một chu kỳ gửi bản tin (30 giây) sau khi trạng thái đổi.
3. Khởi động lại và chờ thời gian làm nóng để xác nhận dùng được R₀ lưu trong flash. Tắt nguồn, ngắt AO và giữ R₂ nối GPIO34 xuống GND, rồi cấp nguồn lại để kiểm tra `"error"` và gauge trống. Lặp phép đo với NDIR ở vài mức thông gió để đánh giá sai số và độ lặp lại trong hộp sản phẩm.

### Chạy kiểm thử trên máy tính

Từ thư mục `firmware/` với `g++` hỗ trợ C++11. Hai bộ kiểm thử bao gồm phép tính và vòng đời làm nóng, hiệu chuẩn, đọc lại flash sau khi khởi động và giữ R₀ khi lần hiệu chuẩn mới thất bại.

```bash
mkdir -p build
g++ -std=c++11 -Wall -Wextra -Werror -pedantic -Iinclude src/mq135_algorithm.cpp test/mq135_test.cpp -o build/mq135-test
./build/mq135-test
g++ -std=c++11 -Wall -Wextra -Werror -pedantic -Itest/stubs -Iinclude src/mq135_algorithm.cpp src/mq135_sensor.cpp test/mq135_sensor_test.cpp -o build/mq135-sensor-test
./build/mq135-sensor-test
```

Trên Windows PowerShell, dùng các lệnh sau.

```powershell
New-Item -ItemType Directory -Path build -Force | Out-Null
g++ -std=c++11 -Wall -Wextra -Werror -pedantic -Iinclude src/mq135_algorithm.cpp test/mq135_test.cpp -o build/mq135-test.exe
.\build\mq135-test.exe
g++ -std=c++11 -Wall -Wextra -Werror -pedantic -Itest/stubs -Iinclude src/mq135_algorithm.cpp src/mq135_sensor.cpp test/mq135_sensor_test.cpp -o build/mq135-sensor-test.exe
.\build\mq135-sensor-test.exe
```

## Quy ước bắt buộc

Firmware phải theo [`contract/README.md`](../contract/README.md), nhất là mục 7.

- Topic, trường JSON và hằng số lấy từ [`contract/system.json`](../contract/system.json).
- `client.setBufferSize(512)` trước khi `connect()`.
- Khai báo LWT trên `status` (QoS 1, retained) và publish `status` online (retained) sau mỗi lần kết nối.
- Client ID riêng, ví dụ `sc-01-esp32`.
- Gửi `bootId` (chuỗi ngẫu nhiên tạo mỗi lần khởi động, ví dụ từ `esp_random()`) trong mọi `telemetry`.

## Bí mật và HiveMQ Cloud

Khi ghép MQTT, sao chép [`include/secrets.example.h`](include/secrets.example.h) thành `include/secrets.h` và điền thông tin thật. `secrets.h` đã được Git bỏ qua. Lấy hostname của broker trong **Overview** và tài khoản MQTT của thiết bị trong **Access Management**. Dùng hostname với cổng `8883` và xác thực CA qua `WiFiClientSecure`. Backend dùng cùng broker và mã thiết bị, cấu hình theo [hướng dẫn server](../server/README.md#hivemq-cloud).

## Sơ đồ chân (ESP32 DevKit 38 chân)

Chốt chung cho cả nhóm, định nghĩa trong [`include/pins.h`](include/pins.h). Đổi chân thì sửa file đó và bảng này.

| Thiết bị | ID | Người làm | Chân | Trạng thái |
|---|---|---|---|---|
| DHT22 (DATA) | 1 | Thành | **G4** | Đã dùng trong `main.cpp`. Nguồn 3V3, cần điện trở kéo lên 4,7-10 kΩ nếu module 4 chân trần |
| Nút BOOT | 10 | Thành | **G0** | Có sẵn trên board |
| MQ-135 (AO) | 2 | Tuấn | **G34** | ADC1, chỉ đọc vào, **bắt buộc chia áp** vì AO có thể lên tới 5 V |
| WS2812 (DIN) | 3 | Uy | **G18** | Đã dùng trên mạch (14/12). Cấp nguồn 5 V (chân V5) |

Không dùng: `SD0`..`SD3`, `CMD`, `CLK` (GPIO 6-11, nối bộ nhớ flash). Tránh: G2, G5, G12, G15 (chân khởi động), `TXD`/`RXD` (cổng USB). Chân analog phải thuộc ADC1 (G32-G39) vì WiFi luôn bật. Board chỉ có một chân `3V3` và một chân `V5`, nên dùng breadboard làm thanh nguồn chung.

## Chia file và người phụ trách

Mỗi thiết bị có file riêng để ba người sửa song song, ít xung đột Git. `main.cpp` chỉ điều phối: đọc từng cảm biến rồi **truyền kết quả** sang module cần dùng. Các module không `#include` lẫn nhau, chỉ dùng chung kiểu dữ liệu trong [`readings.h`](include/readings.h).

| File | Việc | Người phụ trách | Trạng thái |
|---|---|---|---|
| [`src/main.cpp`](src/main.cpp) | Khung chung: WiFi, NTP, MQTT TLS, `telemetry`, `status`, LWT | Chung (Thành giữ) | Đã thử trên mạch (5/12): MQTT TLS tới HiveMQ, `telemetry` lên web |
| [`wifi_setup.*`](src/wifi_setup.cpp), [`boot_button.*`](src/boot_button.cpp) | Portal WiFi, nút BOOT xoá cấu hình (ID 10) | Thành | Đã thử trên mạch (5/12): giữ BOOT, mở portal, lưu mạng, tự nối. Chưa thử: sai mật khẩu, chặn `/update`, mất sóng |
| [`dht22_sensor.*`](src/dht22_sensor.cpp) | Đọc DHT22 (ID 1) | Thành | Đã thử trên mạch (5/12): đọc được, số lên web |
| [`mq135_sensor.*`](src/mq135_sensor.cpp) | ADC, làm nóng, hiệu chuẩn R₀ và lưu flash (ID 2) | Tuấn | Chạy trong `loop()` kể cả khi mạng chưa kết nối |
| [`mq135_algorithm.*`](src/mq135_algorithm.cpp) | Toán ước lượng CO₂, kiểm thử trên máy tính (ID 2) | Tuấn | Xong |
| [`led_strip.*`](src/led_strip.cpp) | Thanh LED WS2812, lưu `Preferences` (`sc_led`), lệnh `led/cmd` (ID 3) | Uy | Đã thử trên mạch (14/12): thứ tự và màu 8 bóng (`NEO_GRB`), đổi bảng màu từ web và lưu flash qua khởi động lại, mất/có lại Internet, bật/tắt nguồn trong hộp. Nhịp nháy chạy trong task FreeRTOS riêng (20 ms) nên không đứng khi `loop()` bị chặn lúc mất mạng |
| [`led_logic.*`](src/led_logic.cpp) | Logic thuần LED: ngưỡng, hysteresis, parser `led/cmd`, nhịp nháy (ID 3) | Uy | Xong, có kiểm thử C++ (`script/test-led.cjs`) |

Quy ước để tránh xung đột:

- `src/` và `include/` **để phẳng**, không tạo thư mục con, và tên file không được trùng nhau (script gom file sẽ báo lỗi).
- Thêm thiết bị mới thì tạo cặp `<tên>.h` trong `include/` và `<tên>.cpp` trong `src/`, rồi thêm một dòng gọi trong `main.cpp`.
- Mỗi người làm trên nhánh riêng (ví dụ `firmware/dht22`) và chỉ sửa file của mình. `main.cpp`, `pins.h` là file chung, sửa ít và gọn.

`telemetry` đã gửi kèm trường `levels` có khoảng trễ (hysteresis) tính từ `led_strip` để web hiển thị khớp màu LED trên hộp (`null` khi chưa có số đo hợp lệ). Lưu ý: hysteresis có thể giữ mức LED cũ sát ranh giới, trong khi bot Telegram so trực tiếp độ ẩm với 30/85 %.

## WiFi (ID 10)

Thiết bị không ghi cứng WiFi trong code.

1. Lần đầu (hoặc sau khi xoá), ESP32 phát WiFi `SmartClassroom-SC01`. Nối điện thoại hoặc máy tính vào đó, trang cấu hình tự mở (hoặc vào `http://192.168.4.1`), chọn mạng 2,4 GHz và nhập mật khẩu.
2. Nối được thì mạng được lưu trong flash, thiết bị tự khởi động lại và từ đó tự nối. Mất sóng thì thử lại mỗi 20 giây.
3. Đổi mạng: khi thiết bị **đang chạy**, giữ nút **BOOT** khoảng 5 giây rồi thả — hoặc mở Serial Monitor (115200 baud, Newline) và gõ `wifi reset`. Đừng giữ BOOT lúc cấp nguồn (board sẽ vào chế độ nạp code). Lệnh này chỉ xóa WiFi đã lưu, không xóa mốc burn-in / R₀ của MQ-135.

Giới hạn: không dùng được WiFi cần đăng nhập qua trang web hoặc WPA2-Enterprise. Portal không đặt mật khẩu, nên chỉ mở khi cần cấu hình.

Giao diện portal nằm ở [`design/prototypes/portal-wifi.head.html`](../design/prototypes/portal-wifi.head.html), xem thử bằng [`portal-wifi.html`](../design/prototypes/portal-wifi.html). Sửa xong chạy `node firmware/script/make-portal-header.cjs` để sinh lại `include/portal_page.h`. Các trang khác của WiFiManager (`/update`, `/erase`, `/info`...) bị chặn.

Logic giữ nút có kiểm thử trên máy tính, chạy từ thư mục `firmware/`:

```bash
mkdir -p build
g++ -std=c++11 -Wall -Wextra -Werror -pedantic -Iinclude src/boot_button.cpp test/boot_button_test.cpp -o build/boot-button-test
./build/boot-button-test
```

## Cách nạp

Arduino IDE chỉ mở được thư mục phẳng có file `.ino`, còn repo tách `src/` và `include/`. Script [`script/sync-sketch.cjs`](script/sync-sketch.cjs) gom file thành thư mục `firmware/smartclassroom/` (Git bỏ qua) để mở bằng Arduino IDE. Cần Node.js 22 trở lên (đã cần cho server).

**Cài một lần:**

1. Arduino IDE 2, thêm board **esp32 by Espressif Systems** phiên bản **3.3.12** (bản đã biên dịch thử), chọn **ESP32 Dev Module**. Ở **Tools → Partition Scheme** chọn **Minimal SPIFFS (1.9MB APP with OTA/128KB SPIFFS)**: thêm WiFiManager thì phân vùng mặc định gần đầy.
2. Cài thư viện bằng Library Manager: **PubSubClient** (2.8), **Adafruit NeoPixel** (1.15.6), **ArduinoJson** (7.4.3), **WiFiManager** của tzapu (2.0.17). Cùng phiên bản với bản đã biên dịch thử.
3. Sao chép `include/secrets.example.h` thành `include/secrets.h`, điền HiveMQ (WiFi cấu hình qua [portal](#wifi-id-10)). **Không gửi hay nén thư mục có `secrets.h` cho người khác.**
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

Script gom sketch đã được kiểm tra trên Linux và Windows. Firmware MQ-135 đã được biên dịch cho ESP32 Dev Module với PlatformIO trên Windows. Các bước xác nhận điện áp ADC, sai số và kết nối HiveMQ nằm ở mục [Nghiệm thu với mạch thật](#nghiệm-thu-với-mạch-thật).

## Cấu trúc

```text
firmware/
├── include/
│   ├── boot_button.h
│   ├── dht22_sensor.h
│   ├── led_logic.h
│   ├── led_strip.h
│   ├── mq135_algorithm.h
│   ├── mq135_sensor.h
│   ├── pins.h
│   ├── portal_page.h      (sinh từ design/prototypes, không sửa tay)
│   ├── readings.h
│   ├── root_ca.h
│   ├── wifi_setup.h
│   └── secrets.example.h   (sao chép thành secrets.h, Git bỏ qua)
├── script/
│   ├── make-portal-header.cjs  sinh include/portal_page.h
│   ├── sync-sketch.cjs     gom file thành smartclassroom/
│   ├── sync.bat            Windows
│   ├── sync.sh             Linux, macOS
│   └── test-led.cjs        biên dịch và chạy test C++ LED, MQ-135 và DHT22
├── smartclassroom/         do script sinh ra, Git bỏ qua
├── src/
│   ├── dht22_sensor.cpp
│   ├── led_logic.cpp
│   ├── led_strip.cpp
│   ├── boot_button.cpp
│   ├── main.cpp
│   ├── mq135_algorithm.cpp
│   ├── mq135_sensor.cpp
│   └── wifi_setup.cpp
├── test/                   kiểm thử C++ trên máy tính
└── platformio.ini          cấu hình biên dịch cho ESP32 Dev Module
```
