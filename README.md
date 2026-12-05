# Smart Classroom - Nhóm 16

Đồ án môn Vật lý cho CNTT. ESP32 đo nhiệt độ, độ ẩm và chất lượng không khí bằng DHT22 và MQ-135, đồng thời điều khiển thanh LED WS2812. ESP32 gửi dữ liệu qua HiveMQ Cloud. Backend hiển thị số đo trên web, lưu lịch sử vào Firebase Firestore và có thể gửi cảnh báo Telegram khi bật bot.

**Hiện trạng:** website chạy trọn bộ ở chế độ giả lập (không cần phần cứng, broker hay Firebase). Firmware ESP32 hỗ trợ đọc ADC của MQ-135, làm nóng và hiệu chuẩn R₀ qua USB. [Đấu dây và hiệu chuẩn MQ-135](firmware/README.md#đấu-dây-và-kiểm-tra-adc)

## Bắt đầu nhanh

Cần **Node.js 22.9 trở lên**. Các ví dụ PowerShell dùng đường dẫn `D:\SmartClassroom`. Thay bằng thư mục dự án của bạn nếu lưu ở chỗ khác. Nếu PowerShell chặn `npm.ps1`, dùng `npm.cmd` thay cho `npm`.

### Chạy với ESP32, HiveMQ Cloud và Firebase Firestore

ESP32 DevKitC của dự án cần Wi-Fi **2,4 GHz**. Nếu router tách hai băng tần thành hai tên Wi-Fi, chọn tên mạng 2,4 GHz cho ESP32. Giữ kết nối Internet để ESP32 đồng bộ giờ qua NTP trước khi kết nối MQTT.

#### 1. Cài Arduino IDE và thư viện

Cài **Arduino IDE 2** và gói board **esp32 by Espressif Systems** trong **Boards Manager**. Tài liệu firmware dùng bản **3.3.12**. Chọn board **ESP32 Dev Module**. Nếu chưa thấy gói Espressif, thêm URL này vào **File → Preferences → Additional Boards Manager URLs** rồi mở lại Boards Manager. [Chỉ mục board Espressif](https://espressif.github.io/arduino-esp32/package_esp32_index.json)

Trong **Tools → Partition Scheme**, chọn **Minimal SPIFFS (1.9MB APP with OTA/128KB SPIFFS)**. Cài các thư viện dưới đây trong **Library Manager**, kể cả lúc chỉ gắn DHT22 để thử.

| Thư viện | Phiên bản | Dùng cho |
| --- | --- | --- |
| DHT sensor library (Adafruit) | 1.4.7 | Đọc DHT22 |
| Adafruit Unified Sensor | 1.1.15 | Phụ thuộc của thư viện DHT |
| PubSubClient | 2.8 | Kết nối MQTT |
| Adafruit NeoPixel | 1.15.6 | Điều khiển WS2812 |
| ArduinoJson (Benoit Blanchon) | 7.4.3 | Đọc lệnh JSON cho LED |
| WiFiManager (tzapu) | 2.0.17 | Cấu hình Wi-Fi qua portal ESP32 |

MQ-135 dùng ADC của ESP32. Khi gắn cảm biến, nối `AO` đến `GPIO34` qua cầu chia áp. DHT22 nối `DATA` vào `GPIO4`. [Sơ đồ chân và hướng dẫn đấu dây](firmware/README.md#sơ-đồ-chân-esp32-devkit-38-chân)

#### 2. Tạo file cấu hình

Nếu chưa có `firmware/include/secrets.h`, sao chép file mẫu. Điền thông tin MQTT ở bước 3. Tên và mật khẩu Wi-Fi 2,4 GHz được nhập qua portal của ESP32 sau khi nạp.

```powershell
cd D:\SmartClassroom
if (-not (Test-Path firmware/include/secrets.h)) {
    Copy-Item firmware/include/secrets.example.h firmware/include/secrets.h
}
notepad firmware/include/secrets.h
```

Cài phụ thuộc backend và tạo `server/.env` từ mẫu. Nếu `.env` đã có, `npm run env:update` bổ sung các biến còn thiếu và giữ các giá trị đã điền.

```powershell
cd D:\SmartClassroom\server
npm ci
npm run env:init
```

#### 3. Cấu hình HiveMQ Cloud

Tạo broker **HiveMQ Cloud Starter** trong console. Khi broker báo **Running**, mở **Configure → Overview** và sao chép hostname từ **TLS MQTT URL**. Tạo username và password trong **Access Management → Authentication → Credentials**. Gán role cho phép Publish, Subscribe và Retained Messages trên `smartclassroom/sc-01/#`. [Hướng dẫn HiveMQ Cloud](server/README.md#hivemq-cloud)

| Cổng HiveMQ Cloud | Giao thức | Dùng cho |
| --- | --- | --- |
| `8883` | MQTT qua TLS | ESP32 đặt `mqttPort = 8883` và backend dùng `mqtts://<hostname>:8883` |
| `8884` | MQTT qua WebSocket bảo mật | Thử kết nối bằng Web Client trong HiveMQ Console. Sao chép **TLS WebSocket URL** từ Overview |

Trình duyệt mở SmartClassroom ở `http://localhost:3000` và nhận dữ liệu qua WebSocket `/ws` của backend.

Điền `firmware/include/secrets.h` theo mẫu. Thay hostname minh họa bằng hostname của broker, chỉ lấy tên máy chủ từ URL.

```cpp
#pragma once

namespace secrets {
constexpr char mqttHost[] = "your-cluster.a01.euc1.aws.hivemq.cloud";
constexpr unsigned int mqttPort = 8883;
constexpr char mqttUsername[] = "USER_MQTT_ESP32";
constexpr char mqttPassword[] = "MAT_KHAU_MQTT_ESP32";
}
```

Trong `server/.env`, đặt các biến sau với cùng hostname và tài khoản MQTT của backend.

```dotenv
MODE=live
DEVICE_ID=sc-01
MQTT_URL=mqtts://your-cluster.a01.euc1.aws.hivemq.cloud:8883
MQTT_USER=USER_MQTT_BACKEND
MQTT_PASS="MAT_KHAU_MQTT_BACKEND"
```

Cổng `8883` chọn TLS và xác thực chứng chỉ broker trên ESP32.

#### 4. Lưu dữ liệu vào Firebase Firestore

Mở dự án trong [Firebase Console](https://console.firebase.google.com/) và tạo cơ sở dữ liệu **Firestore Database** nếu chưa có. Trong **Project settings → Service accounts**, tạo khóa riêng cho service account rồi lưu dưới tên `server/firebase/serviceAccountKey.json`. Lấy **Project ID** của Firebase tại **Project settings → General**.

Thêm các dòng sau vào `server/.env`. Dùng Project ID thật của Firebase. `HISTORY_PROVIDER=firestore` cho trang Lịch sử đọc dữ liệu Firestore. `PLUGINS_DISABLED=telegram` để dành bước bật bot cho sau.

```dotenv
FIREBASE_PROJECT_ID=your-firebase-project-id
GOOGLE_APPLICATION_CREDENTIALS=./firebase/serviceAccountKey.json
FIRESTORE_EMULATOR_HOST=
HISTORY_PROVIDER=firestore
PLUGINS_DISABLED=telegram
```

Giữ `server/.env`, khóa service account và `firmware/include/secrets.h` trên máy sử dụng. Các file này chứa thông tin xác thực.

#### 5. Chạy backend và nạp ESP32

Dừng backend cũ bằng `Ctrl+C` nếu đang chạy, rồi khởi động lại để đọc `server/.env`.

```powershell
cd D:\SmartClassroom\server
npm start
```

Kiểm tra [trạng thái backend](http://localhost:3000/api/health). Kết quả cần có `"mode":"live"` và `"mqtt":"connected"`. Trên máy tính chạy backend, mở [SmartClassroom](http://localhost:3000). Trên điện thoại cùng mạng, mở `http://<IP-máy-tính>:3000`.

Gom lại sketch từ thư mục gốc mỗi lần sửa `firmware/src/` hoặc `firmware/include/`, bao gồm khi đổi broker trong `secrets.h`.

```powershell
cd D:\SmartClassroom
node firmware/script/sync-sketch.cjs
```

Mở `firmware/smartclassroom/smartclassroom.ino` trong Arduino IDE, chọn **ESP32 Dev Module** và cổng COM của ESP32, sau đó bấm **Verify** rồi **Upload**. Khi gom sketch cho broker LAN, có thể bỏ qua cảnh báo `mqttUsername` và `mqttPassword` còn trống.

Nếu MQ-135 đang đếm 48 giờ làm nóng lần đầu, chờ ESP32 lưu mốc vào flash trước khi bấm **Upload**, vì thao tác nạp sẽ khởi động lại board.

Nếu ESP32 chưa lưu mạng Wi-Fi, kết nối điện thoại hoặc máy tính vào **`SmartClassroom-SC01`**, mở [portal cấu hình](http://192.168.4.1) rồi chọn mạng Wi-Fi **2,4 GHz** và nhập mật khẩu. Để đổi mạng sau này, khi ESP32 đang chạy, giữ **BOOT** khoảng 5 giây rồi thả. [Hướng dẫn portal Wi-Fi](firmware/README.md#wifi-id-10)

Mở **Serial Monitor ở 115200 baud**. Kiểm tra lần lượt `[wifi] đã kết nối`, `[mqtt] đã kết nối` và `[telemetry] đã gửi`. Khi `sensors.dht22` là `ok`, web sẽ hiển thị nhiệt độ và độ ẩm. Nếu MQ-135 báo `warming`, dùng lệnh `mq135 status` với chế độ xuống dòng **Newline** để xem tín hiệu ADC và trạng thái làm nóng hoặc hiệu chuẩn. [Hướng dẫn làm nóng và hiệu chuẩn MQ-135](firmware/README.md)

Nếu ESP32 đã vào Wi-Fi nhưng báo `[mqtt] loi -2`, kiểm tra hostname, cổng `8883` và kết nối Internet.

Sau khi backend nhận bản tin, mở **Firestore Database → Data → `devices` → `sc-01` → `readings`** để xem số đo gốc. Collection `hourly` chứa số liệu tổng hợp theo giờ. Có thể xem 20 bản ghi mới nhất từ PowerShell bằng lệnh sau.

```powershell
cd D:\SmartClassroom\server
npm run readings
```

### Bật Telegram sau

Backend gửi cảnh báo qua plugin Telegram khi đã cấu hình bot. Khi cần bật, tạo bot với **@BotFather**, đặt `TELEGRAM_BOT_TOKEN` và `TELEGRAM_BOT_USERNAME` trong `server/.env`, bỏ `telegram` khỏi `PLUGINS_DISABLED` rồi khởi động lại bằng `npm start`. Người nhận mở chat riêng với bot và gửi `/start`. [Hướng dẫn Telegram](server/README.md#bot-telegram-id-6-7)

### Thử với broker MQTT nội bộ

Cho máy tính và ESP32 dùng cùng mạng nội bộ tin cậy. Chạy `ipconfig` và lấy **IPv4 ở mục Wi-Fi** của máy tính. Trong `firmware/include/secrets.h`, đặt `mqttHost` thành IPv4 đó, `mqttPort = 1883` và để trống `mqttUsername` cùng `mqttPassword`.

Để chạy LAN với lịch sử trong bộ nhớ, đặt các dòng sau trong `server/.env`.

```dotenv
MODE=live
DEVICE_ID=sc-01
MQTT_URL=mqtt://127.0.0.1:1883
MQTT_USER=
MQTT_PASS=
HISTORY_PROVIDER=memory
PLUGINS_DISABLED=firestore,telegram
```

Dừng phiên `npm run dev` nếu đang chạy, rồi mở một cửa sổ PowerShell để chạy broker cho ESP32.

```powershell
cd D:\SmartClassroom\server
npm run broker -- --lan
```

Giữ cửa sổ broker mở và dùng cửa sổ khác để chạy backend, gom sketch và nạp ESP32 như bước 5. Nếu ESP32 báo `[mqtt] loi -2`, kiểm tra IP máy tính, tùy chọn `--lan` và quyền truy cập mạng **Private** của Node.js trong Windows Firewall.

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
