# Smart Classroom - Nhóm 16

Đồ án môn Vật lý cho CNTT: thiết bị IoT đặt trong phòng, đo độ ẩm, nhiệt độ, chất lượng không khí và báo về website, Telegram. Phần cứng gồm ESP32, DHT22, MQ-135 và thanh LED WS2812. Dữ liệu đi qua MQTT và có thể lưu trên Firestore.

**Hiện trạng:** website chạy trọn bộ ở chế độ giả lập (không cần phần cứng, broker hay Firebase). Firmware ESP32 hỗ trợ đọc ADC của MQ-135, làm nóng và hiệu chuẩn R₀ qua USB. [Đấu dây và hiệu chuẩn MQ-135](firmware/README.md#đấu-dây-và-kiểm-tra-adc)

## Bắt đầu nhanh

Cần **Node.js 22.9 trở lên**. Các ví dụ PowerShell dùng đường dẫn `D:\SmartClassroom`. Thay bằng thư mục dự án của bạn nếu lưu ở chỗ khác. Nếu PowerShell chặn `npm.ps1`, dùng `npm.cmd` thay cho `npm`.

### Chạy với ESP32 thật qua Wi-Fi 2,4 GHz

ESP32 DevKitC của dự án kết nối Wi-Fi **2,4 GHz**. Chọn mạng hoặc hotspot 2,4 GHz mà máy tính chạy broker có thể truy cập trong cùng mạng nội bộ. Nếu router tách hai băng tần thành hai tên Wi-Fi, chọn đúng tên mạng 2,4 GHz cho ESP32. Trên Windows, chạy `ipconfig` để lấy **IPv4 ở mục Wi-Fi** của máy tính, ví dụ `192.168.1.23`. Dùng broker cục bộ trong mạng riêng tin cậy. ESP32 cần truy cập máy chủ NTP để đồng bộ giờ trước khi kết nối MQTT.

#### 1. Cài Arduino IDE và thư viện

Cài **Arduino IDE 2** và gói board **esp32 by Espressif Systems** trong **Boards Manager**. Tài liệu firmware dùng bản **3.3.12**. Chọn board **ESP32 Dev Module**. Nếu chưa thấy gói Espressif, thêm URL này vào **File → Preferences → Additional Boards Manager URLs** rồi mở lại Boards Manager. [Chỉ mục board Espressif](https://espressif.github.io/arduino-esp32/package_esp32_index.json)

Trong **Library Manager**, cài các thư viện dưới đây. Sketch đầy đủ cần cả năm thư viện khi biên dịch, kể cả lúc chỉ gắn DHT22 để thử.

| Thư viện | Phiên bản | Dùng cho |
| --- | --- | --- |
| DHT sensor library (Adafruit) | 1.4.7 | Đọc DHT22 |
| Adafruit Unified Sensor | 1.1.15 | Phụ thuộc của thư viện DHT |
| PubSubClient | 2.8 | Kết nối MQTT |
| Adafruit NeoPixel | 1.15.6 | Điều khiển WS2812 |
| ArduinoJson (Benoit Blanchon) | 7.4.3 | Đọc lệnh JSON cho LED |

MQ-135 dùng ADC của ESP32. Khi gắn cảm biến, nối `AO` đến `GPIO34` qua cầu chia áp. DHT22 nối `DATA` vào `GPIO4`. [Sơ đồ chân và hướng dẫn đấu dây](firmware/README.md#sơ-đồ-chân-esp32-devkit-38-chân)

#### 2. Tạo và sửa `secrets.h`

Nếu chưa có `firmware/include/secrets.h`, sao chép file mẫu. Mở file thật để chỉnh, rồi giữ file này trên máy của bạn.

```powershell
cd D:\SmartClassroom
if (-not (Test-Path firmware/include/secrets.h)) {
    Copy-Item firmware/include/secrets.example.h firmware/include/secrets.h
}
notepad firmware/include/secrets.h
```

Thay tên và mật khẩu bằng thông tin của mạng Wi-Fi **2,4 GHz**. Điền `mqttHost` bằng IPv4 của **máy tính chạy broker**, ví dụ `192.168.1.23`, bỏ tiền tố `mqtt://`. Với broker cục bộ của dự án, đặt `mqttPort` là `1883` và để trống hai trường tài khoản MQTT.

```cpp
#pragma once

namespace secrets {
constexpr char wifiSsid[] = "TEN_WIFI_2_4_GHZ";
constexpr char wifiPassword[] = "MAT_KHAU_WIFI";
constexpr char mqttHost[] = "192.168.1.23";
constexpr unsigned int mqttPort = 1883;
constexpr char mqttUsername[] = "";
constexpr char mqttPassword[] = "";
}
```

Nếu `firmware/src/main.cpp` đang dùng `WiFiClientSecure` cho HiveMQ, đổi khai báo MQTT sang `WiFiClient` khi thử với broker LAN cổng `1883`.

```cpp
WiFiClient lanClient;
PubSubClient mqtt(lanClient);
```

Bỏ hai dòng `secureClient.setCACert(...)` và `secureClient.setHandshakeTimeout(...)` trong `setup()`. Trong `connectMqtt()`, thay nhánh `if (!ok)` bằng đoạn sau.

```cpp
if (!ok) {
    Serial.printf("[mqtt] loi %d\n", mqtt.state());
    return false;
}
```

#### 3. Chạy broker và web

Cài phụ thuộc và tạo `server/.env` nếu chưa có. `env:update` thêm các biến còn thiếu vào `.env` hiện có và giữ các giá trị đã điền.

```powershell
cd D:\SmartClassroom\server
npm ci
npm run env:init
```

Trong `server/.env`, đặt các giá trị sau để thử thiết bị thật với lịch sử lưu trong bộ nhớ.

```dotenv
PORT=3000
MODE=live
MQTT_URL=mqtt://127.0.0.1:1883
MQTT_USER=
MQTT_PASS=
DEVICE_ID=sc-01
HISTORY_PROVIDER=memory
HISTORY_SEED_HOURS=0
PLUGINS_DISABLED=firestore,telegram
```

Dừng phiên `npm run dev` nếu đang chạy. Trong cửa sổ PowerShell thứ nhất, chạy broker MQTT cho ESP32.

```powershell
cd D:\SmartClassroom\server
npm run broker -- --lan
```

Trong cửa sổ PowerShell thứ hai, chạy backend và web. Giữ cả hai cửa sổ mở.

```powershell
cd D:\SmartClassroom\server
npm start
```

Kiểm tra [trạng thái backend](http://localhost:3000/api/health). Kết quả cần có `"mode":"live"` và `"mqtt":"connected"`. Trên máy tính chạy backend, mở [SmartClassroom](http://localhost:3000). Trên điện thoại cùng mạng, mở `http://<IP-máy-tính>:3000`.

#### 4. Gom sketch, nạp và kiểm tra

Chạy lại lệnh này sau mỗi lần sửa `firmware/src/` hoặc `firmware/include/`, bao gồm khi đổi Wi-Fi trong `secrets.h`.

```powershell
cd D:\SmartClassroom
node firmware/script/sync-sketch.cjs
```

Mở `firmware/smartclassroom/smartclassroom.ino` trong Arduino IDE, chọn **ESP32 Dev Module** và cổng COM của ESP32, sau đó bấm **Verify** rồi **Upload**. Khi gom sketch cho broker LAN, có thể bỏ qua cảnh báo `mqttUsername` và `mqttPassword` còn trống.

Mở **Serial Monitor ở 115200 baud**. Kiểm tra lần lượt `[wifi] đã kết nối`, `[mqtt] đã kết nối` và `[telemetry] đã gửi`. Khi `sensors.dht22` là `ok`, web sẽ hiển thị nhiệt độ và độ ẩm. Nếu MQ-135 báo `warming`, dùng lệnh `mq135 status` với chế độ xuống dòng **Newline** để xem tín hiệu ADC và trạng thái làm nóng hoặc hiệu chuẩn. [Hướng dẫn làm nóng và hiệu chuẩn MQ-135](firmware/README.md)

Nếu ESP32 đã vào Wi-Fi nhưng báo `[mqtt] loi -2`, kiểm tra `mqttHost` còn khớp IPv4 của máy tính và broker đã chạy với `--lan`. Trên mạng tin cậy, kiểm tra Windows Firewall cho phép Node.js trên hồ sơ mạng **Private** và thử mở trang web qua IPv4 máy tính từ một thiết bị cùng mạng.

### Chạy web bằng dữ liệu giả lập

```powershell
cd D:\SmartClassroom\server
npm ci
npm run dev
```

Mở [SmartClassroom](http://localhost:3000). Lệnh `dev` chạy cả broker, backend và ESP32 giả lập, nên web sẽ hiện **GIẢ LẬP**.

Xem thêm [cấu hình backend, HiveMQ Cloud, Firestore và Telegram](server/README.md).

## Bản đồ thư mục

| Thư mục | Nội dung | Đọc khi |
| --- | --- | --- |
| [`server/`](server/README.md) | **Backend duy nhất**: MQTT → WebSocket, REST, plugin Firestore và Telegram, giả lập ESP32, kiểm thử | Làm backend, plugin, chạy thử |
| [`frontend/`](frontend/) | Giao diện web (HTML/CSS/JS thuần, không bước build), `server/` phục vụ tĩnh | Làm giao diện |
| [`contract/`](contract/README.md) | **Hợp đồng dữ liệu**: topic MQTT, JSON, REST, WebSocket, ngưỡng, lược đồ Firestore | Viết firmware hoặc đổi định dạng dữ liệu |
| [`firmware/`](firmware/README.md) | Mã ESP32 (nạp bằng Arduino IDE qua script gom file) và bộ kiểm thử MQ-135 | Làm firmware |
| [`design/`](design/) | Thiết kế Figma "Room Instrument": kế hoạch, quyết định, bàn giao, token CSS | Hỏi "vì sao giao diện thế này" |
| [`Docs/`](Docs/) | Thuyết minh (LaTeX và PDF), wireframe, prototype cũ, tài liệu của giảng viên | Viết báo cáo |
| [`tools/`](tools/) | Kiểm tra giao diện bằng Chrome, kiểm tra báo cáo, xuất wireframe, biên dịch báo cáo | Kiểm thử và build |

## Kiểm thử

```bash
cd server
npm test                    # nhanh, không cần mạng, Java hay tài khoản
npm run test:integration    # với Firestore Emulator thật, cần Java 21+
node ../tools/verify-web.cjs   # kiểm tra giao diện bằng Chrome (từ thư mục gốc: node tools/verify-web.cjs)
```

## Biên dịch báo cáo

Cần **XeLaTeX** và phông **Times New Roman** (không có thì dùng Liberation Serif hoặc TeX Gyre Termes).

```powershell
.\tools\build-proposal.ps1      # Windows (PowerShell), từ thư mục gốc
node tools/verify-proposal.cjs
```
```bash
cd Docs && latexmk -xelatex -jobname=16_24127261_24127542_24127581_PROPOSAL thuyet_minh.tex   # Linux
```

Kết quả: [PDF thuyết minh](Docs/16_24127261_24127542_24127581_PROPOSAL.pdf), nguồn [`Docs/thuyet_minh.tex`](Docs/thuyet_minh.tex). Tài liệu giao diện: [đặc tả](Docs/huong_dan_wireframe_v3.md), [chỉ mục wireframe](Docs/wireframe_v3_manifest.md), [prototype](Docs/prototype/README.md).

## Quy ước chung

- **Đổi định dạng dữ liệu** (tên topic, trường JSON, ngưỡng): mở PR sửa `contract/` và cần cả ba thành viên đồng ý.
- **Bí mật không bao giờ commit**: `.env`, khóa Firebase (`serviceAccountKey.json`), `secrets.h`, token Telegram. Chỉ commit file `*.example`.
- **Nhiều máy cùng nối HiveMQ thật**: chỉ **một** máy bật plugin Firestore và Telegram, máy khác đặt `PLUGINS_DISABLED=firestore,telegram`, nếu không mỗi bản tin bị ghi và báo nhiều lần.
- **Xuống dòng** thống nhất LF (`.gitattributes`), cả trên Windows.
- Chỉ commit PDF thuyết minh khi chốt bản nộp, tránh làm nặng lịch sử Git.
