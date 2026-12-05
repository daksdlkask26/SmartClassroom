# Hợp đồng dữ liệu — Smart Classroom · Nhóm 16

**Phiên bản 0.5.0 · bản đề xuất · 05/12/2026** — chờ Thành và Tuấn xác nhận.

Tài liệu này quy định dữ liệu đi giữa **ESP32 ↔ MQTT ↔ Backend ↔ Trình duyệt**. Đây là chỗ duy nhất cả ba người cùng phụ thuộc, nên:

- Firmware (ID 1, 2, 3, 10), backend, plugin Firestore (ID 4, 5), plugin Telegram (ID 6, 7) và giao diện (ID 9) đều theo đúng tên topic, tên trường và hằng số ở đây.
- Muốn đổi thì mở PR sửa thư mục `contract/`, cần **cả ba người** đồng ý (mục 9).
- Hằng số (ngưỡng, thang đo, chu kỳ, bảng màu) chỉ nằm trong [`system.json`](system.json). Backend đọc file này, giao diện nhận qua `GET /api/config`. Firmware chép tay các số và phải sửa theo mỗi khi file này đổi.

| Tệp | Nội dung |
|---|---|
| [`system.json`](system.json) | Hằng số dùng chung |
| [`examples/`](examples/) | Mẫu từng loại bản tin, dùng để đối chiếu và làm dữ liệu kiểm thử |

Căn cứ: thuyết minh (mục 1.1–1.3, 2.3, 3.2) và bản bàn giao giao diện `design/HANDOFF.md` (§3.4, §3.5, §3.12, §6).

---

## 1. Quy ước chung

| Quy ước | Giá trị |
|---|---|
| Mã thiết bị | `sc-01` (giao diện hiển thị `SC-01`) |
| Tiền tố topic | `smartclassroom/{deviceId}/` |
| Định dạng | JSON UTF-8, một đối tượng mỗi bản tin |
| Phiên bản bản tin | Trường `"v": 1` ở mọi bản tin MQTT. Thay đổi làm hỏng tương thích thì tăng `v`. |
| Số | Số JSON, dấu chấm thập phân (`27.5`). Định dạng tiếng Việt (`27,5`) chỉ ở giao diện. |
| Giá trị không đọc được | `null`. **Không bao giờ gửi 0 thay cho lỗi.** |
| Màu | `#RRGGBB`, chữ hoa |
| Thời gian | Backend gắn `receivedAt` (ISO 8601, UTC) làm mốc chuẩn. Giao diện hiển thị theo giờ Việt Nam (UTC+7). |

---

## 2. Topic MQTT

| Topic | Chiều | QoS · retained | Khi nào |
|---|---|---|---|
| `smartclassroom/sc-01/telemetry` | ESP32 → Backend | QoS 0 · không | Mỗi `timing.intervalS` (30 giây) |
| `smartclassroom/sc-01/status` | ESP32 → Backend | QoS 0 · **retained** | Ngay sau khi kết nối MQTT, và khi WiFi hoặc chế độ LED đổi |
| `smartclassroom/sc-01/status` (LWT) | Broker → Backend | QoS 1 · **retained** | Broker tự gửi khi ESP32 rớt mạng đột ngột |
| `smartclassroom/sc-01/led/cmd` | Backend → ESP32 | QoS 1 · **không** | Khi người dùng bấm Áp dụng bảng màu, hoặc dùng chế độ Kiểm tra đèn |
| `smartclassroom/sc-01/config/cmd` | Backend → ESP32 | QoS 1 · **không** | Khi người dùng đổi tạm chu kỳ gửi telemetry trên trang Thiết bị (chỉ lưu RAM) |

Ghi chú:

- `PubSubClient` trên ESP32 chỉ **publish** được QoS 0, nhưng **subscribe** được QoS 1 và đặt được LWT QoS 1. Vì vậy `status` do ESP32 gửi là QoS 0 retained, còn LWT là QoS 1 retained.
- `led/cmd` **không** retained. Nếu retained, thiết bị khởi động lại có thể nhận lại lệnh kiểm tra cũ và kẹt ở chế độ kiểm tra. ESP32 tự lưu bảng màu vào flash (thuyết minh, ID 3).

### 2.1 `telemetry`: ESP32 → Backend

Mẫu: [`telemetry.normal.json`](examples/telemetry.normal.json), [`telemetry.humid-high.json`](examples/telemetry.humid-high.json), [`telemetry.dht-error.json`](examples/telemetry.dht-error.json), [`telemetry.mq-warming.json`](examples/telemetry.mq-warming.json)

```json
{
  "v": 1, "seq": 1234, "bootId": "a1b2c3d4", "uptimeS": 86400,
  "temperature": 27.5, "humidity": 64.5, "co2": 850,
  "sensors": { "dht22": "ok", "mq135": "ok" },
  "levels": { "temperature": "normal", "humidity": "normal", "co2": "normal" }
}
```

| Trường | Kiểu | Bắt buộc | Ý nghĩa | Ai gửi |
|---|---|---|---|---|
| `v` | số nguyên | có | Luôn là `1` | |
| `seq` | số nguyên ≥ 0 | có | Đếm tăng mỗi bản tin, về 0 khi khởi động lại | Thành (ID 1) |
| `bootId` | chuỗi 1–64 ký tự `A-Z a-z 0-9 _ -` | **không** | Mã ngẫu nhiên tạo **mỗi lần ESP32 khởi động** (ví dụ 8 ký tự hex từ `esp_random()`). Cùng `seq`, tạo mã bản ghi Firestore để bản tin của hai lần chạy không đè nhau (mục 8.1). Thiếu thì backend vẫn nhận, chỉ không chống trùng được | Thành (ID 1) |
| `uptimeS` | số nguyên ≥ 0 | có | Số giây từ lúc khởi động | Thành (ID 1) |
| `temperature` | số \| `null` | có | °C, một chữ số thập phân | Thành (ID 1, DHT22) |
| `humidity` | số \| `null` | có | %, một chữ số thập phân | Thành (ID 1, DHT22) |
| `co2` | số nguyên \| `null` | có | ppm **ước lượng** từ MQ-135 | Tuấn (ID 2) |
| `sensors.dht22` | `"ok"` \| `"error"` | có | Đọc DHT22 thất bại thì `"error"`, và `temperature`, `humidity` là `null` | Thành (ID 1) |
| `sensors.mq135` | `"warming"` \| `"ok"` \| `"error"` | có | Đang làm nóng hoặc chưa hiệu chuẩn thì `"warming"`, và `co2` là `null` | Tuấn (ID 2) |
| `levels.<thông số>` | `"normal"` \| `"watch"` \| `"alert"` \| `null` | **không** | Mức do firmware tính **có khoảng trễ**, đúng mức đèn đang hiển thị. `null` khi giá trị là `null`. | Uy (ID 3) |
| `ts` | số nguyên (Unix giây) | **không** | Chỉ gửi khi firmware có đồng bộ NTP | |

Backend xử lý như sau:

- JSON hỏng, thiếu `v` hoặc `v` khác `1`: **bỏ cả bản tin**, ghi log.
- Một trường sai kiểu hoặc ngoài khoảng `metrics.<…>.valid`: **chỉ trường đó** thành `null`, ghi log cảnh báo. Các trường khác vẫn dùng.
- Trường lạ: bỏ qua, không báo lỗi. Firmware có thể thêm trường để gỡ lỗi.
- Có `levels` thì giao diện hiện đúng mức đó (`levelsSource: "device"`). Thiếu thì backend tự tính theo mục 4 (`levelsSource: "server"`, không có khoảng trễ).

### 2.2 `status`: ESP32 → Backend (retained) và LWT

Mẫu: [`status.online.json`](examples/status.online.json), [`status.lwt-offline.json`](examples/status.lwt-offline.json)

```json
{ "v": 1, "online": true, "fw": "0.1.0", "intervalS": 30, "ssid": "Phong_A12", "rssi": -61, "ledMode": "auto" }
```
LWT, khai báo lúc `connect()`:
```json
{ "v": 1, "online": false }
```

| Trường | Kiểu | Bắt buộc | Ý nghĩa |
|---|---|---|---|
| `online` | boolean | có | `true` khi ESP32 tự gửi. `false` chỉ có trong LWT. |
| `fw` | chuỗi | không | Phiên bản firmware |
| `intervalS` | số nguyên | không | Chu kỳ gửi telemetry thực tế |
| `ssid` | chuỗi | không | Tên WiFi đang dùng (trang Thiết bị hiển thị) |
| `rssi` | số nguyên (dBm) | không | Cường độ sóng |
| `ledMode` | `"auto"` \| `"test"` | không | Chế độ đèn hiện tại |

Thiết bị bị coi là **ngoại tuyến** khi nhận LWT, hoặc khi quá `timing.offlineAfterS` (300 giây) không có telemetry. Có telemetry mới thì coi là trực tuyến trở lại.

### 2.3 `led/cmd`: Backend → ESP32

Mẫu: [`led-cmd.palette.json`](examples/led-cmd.palette.json), [`led-cmd.test.json`](examples/led-cmd.test.json), [`led-cmd.auto.json`](examples/led-cmd.auto.json)

| Lệnh | JSON | ESP32 làm gì |
|---|---|---|
| Áp dụng bảng màu | `{ "v":1, "mode":"auto", "palette": { "temperature":[n,w,a], "humidity":[n,w,a], "co2":[n,w,a] } }` | Lưu 9 màu vào flash, chuyển về chế độ tự động |
| Kiểm tra đèn | `{ "v":1, "mode":"test", "on":true, "color":"#00C9B7" }` | Cả thanh một màu (`on:false` thì tắt). Các cặp tạm không báo thông số. |
| Về tự động | `{ "v":1, "mode":"auto" }` | Quay lại tự động với bảng màu **đã lưu** |

- Thứ tự trong mảng là `levelOrder`: `[bình thường, cần chú ý, cảnh báo]`.
- Bóng 1–2 (hệ thống) có màu cố định, **không** nằm trong lệnh.
- Không có độ sáng. Không điều khiển từng bóng (thuyết minh, ID 3).
- **Không có xác nhận ngược.** Giao diện chỉ được ghi "Đã gửi …", không bao giờ ghi "đèn đã đổi" (HANDOFF §3.5).

### 2.4 `config/cmd`: Backend → ESP32

```json
{ "v": 1, "intervalS": 5 }
```

- `intervalS` phải là số nguyên nằm trong `timing.intervalOptionsS` (`[5, 10, 15, 20, 30, 60]`).
- **Không** retained và **chỉ lưu tạm trên RAM** của ESP32: khởi động lại tự quay về mặc định `timing.intervalS` (`30` giây) để tránh quên chế độ gửi nhanh gây tốn hạn mức ghi Firestore (20.000 lượt/ngày).
- **Tự động quay về 30 giây:** nếu `intervalS < 30`, sau `timing.fastIntervalMaxS` (`900` giây = **15 phút**) kể từ lệnh đổi gần nhất, thiết bị tự quay về `30` giây và publish lại `status` với `intervalS: 30`. Mức `≥ 30` (`30`, `60`) không tự quay về cho tới khi khởi động lại.
- Sau khi áp dụng, ESP32 publish lại `status` (retained) với `intervalS` mới để giao diện cập nhật đồng bộ. Khi đang chờ lâu hơn chu kỳ mới (ví dụ đổi `60` → `5` giây), rút ngắn lịch gửi kế tiếp ngay.
- Mốc "Dữ liệu cũ" hiệu lực trên giao diện: `max(timing.staleAfterS, intervalS × 3)` (giữ `90` giây cho `5–30s`, nâng thành `180` giây khi chọn `60s`).

---

## 3. Hằng số: `system.json`

| Khóa | Giá trị | Trạng thái |
|---|---|---|
| `timing.intervalS` | 30 giây | Đã chốt (HANDOFF) |
| `timing.intervalOptionsS` | `[5, 10, 15, 20, 30, 60]` giây (tạm trong RAM khi demo) | **Đề xuất** (0.5.0) |
| `timing.fastIntervalMaxS` | `900` giây (15 phút): tự quay về `30` giây khi chọn chu kỳ `< 30` giây | **Đề xuất** (0.5.0) |
| `timing.staleAfterS` | 90 giây: giao diện báo "DỮ LIỆU CŨ" | Đã chốt (thuyết minh, HANDOFF) |
| `timing.offlineAfterS` | 300 giây: coi là thiết bị ngoại tuyến | **Đề xuất** |
| `metrics.*.scale` | Thang gauge: độ ẩm 0–100, nhiệt độ 10–40, CO₂ 400–2000 | CO₂ cần xem lại sau hiệu chuẩn |
| `metrics.*.valid` | Khoảng hợp lệ, ngoài khoảng thì coi là lỗi đọc | Đề xuất |
| `levels` | Ngưỡng 3 mức (mục 4) | Chỉ độ ẩm đã chốt |
| `hysteresis` | ±0,5 °C · ±2 % · ±50 ppm, chỉ firmware dùng | Đề xuất (HANDOFF §3.5) |
| `telegram` | Cảnh báo khi độ ẩm < 30 hoặc > 85, nghỉ 30 phút | Đã chốt (thuyết minh) |
| `led.defaultPalette` | Xanh lá `#22E05A` · Vàng `#FFD400` · Đỏ `#FF2A2A` | Đã chốt (HANDOFF) |
| `led.namedColors` | 10 màu có tên | Đã chốt (tokens.css) |

---

## 4. Ngưỡng ba mức

Mỗi thông số là một dãy `bands` phủ kín trục số, không chồng lấn, không bỏ sót (thuyết minh mục 1.1). `min`/`max` mặc định là **bao gồm**. `minInclusive:false` hoặc `maxInclusive:false` là không bao gồm. Thiếu `min` nghĩa là âm vô cùng, thiếu `max` là dương vô cùng.

| Thông số | Cảnh báo | Cần chú ý | Bình thường | Cần chú ý | Cảnh báo |
|---|---|---|---|---|---|
| Nhiệt độ (°C) · *số tạm* | < 16 | 16 – < 20 | 20 – 30 | > 30 – 34 | > 34 |
| Độ ẩm (%) · **đã chốt 30/85** | < 30 | 30 – < 40 | 40 – 70 | > 70 – 85 | > 85 |
| CO₂ ước lượng (ppm) · *số tạm* | | | < 1000 | 1000 – < 1500 | ≥ 1500 |

Giá trị ranh giới dùng để kiểm thử (backend, firmware và giao diện phải ra cùng kết quả khi không tính khoảng trễ):

| Thông số | Giá trị → mức |
|---|---|
| Nhiệt độ | 15,9 → cảnh báo · 16 → chú ý · 19,9 → chú ý · 20 → bình thường · 30 → bình thường · 30,1 → chú ý · 34 → chú ý · 34,1 → cảnh báo |
| Độ ẩm | 29,9 → cảnh báo · 30 → chú ý · 39,9 → chú ý · 40 → bình thường · 70 → bình thường · 70,1 → chú ý · 85 → chú ý · 85,1 → cảnh báo |
| CO₂ | 999 → bình thường · 1000 → chú ý · 1499 → chú ý · 1500 → cảnh báo |

Ngưỡng độ ẩm của mức cảnh báo trùng quy tắc Telegram (< 30 % hoặc > 85 %). Web, đèn trên hộp và Telegram vì vậy luôn nói cùng một điều.

**Khoảng trễ (chỉ firmware):** khi đang ở một mức, chỉ chuyển sang mức khác khi giá trị vượt ranh giới thêm ít nhất `hysteresis`. Ví dụ đang "bình thường", nhiệt độ phải lên **> 30,5** mới thành "cần chú ý", và phải xuống **≤ 29,5** mới về "bình thường". Backend và web không dùng khoảng trễ, nên firmware cần gửi `levels` để hai bên khớp nhau.

---

## 5. WebSocket `/ws`: Backend → Trình duyệt

Phong bì chung: `{ "type": "...", "at": "<ISO>", "data": { ... } }`. Trình duyệt **không** gửi lệnh qua WebSocket. Lệnh đi qua REST (mục 6).

| `type` | Khi nào | `data` | Mẫu |
|---|---|---|---|
| `hello` | Ngay khi kết nối | `serverTime`, `mode` (`"sim"`/`"live"`), `config` (= `system.json`), `latest` (Reading hoặc `null`), `device`, `led`, `telegram` (`{ username }`: tên bot công khai, không có `@`; `null` khi bot chưa bật. **Không bao giờ có token**) | [`ws.hello.json`](examples/ws.hello.json) (trường `config` viết tắt) |
| `reading` | Mỗi bản tin hợp lệ | Reading = telemetry đã kiểm tra, cộng `receivedAt`, `levelsSource`; giữ `bootId` nếu có; bỏ `v`, `uptimeS` | [`ws.reading.json`](examples/ws.reading.json) |
| `device` | Trạng thái thiết bị đổi | `online`, `reason` (`"status"`: thiết bị tự báo · `"telemetry"`: suy ra từ bản tin vừa nhận · `"lwt"`: broker báo rớt mạng · `"timeout"`: quá `offlineAfterS` không có bản tin · `"unknown"`: chưa có thông tin), `lastSeenAt`, `fw`, `ssid`, `rssi`, `intervalS`, `ledMode` | trong `ws.hello.json` |
| `led` | Sau khi publish `led/cmd` thành công | `mode`, `palette`, `test` (`{on,color}` hoặc `null`), `sentAt` | trong `ws.hello.json` |

Giao diện tự suy ra trạng thái thanh trên cùng (HANDOFF §3.4): **ĐANG KẾT NỐI** (chưa có bản tin) · **TRỰC TUYẾN** (bản tin cuối ≤ 90 giây) · **DỮ LIỆU CŨ** (> 90 giây) · **THIẾT BỊ NGOẠI TUYẾN** (`device.online = false`) · **MẤT KẾT NỐI** (WebSocket đứt).

---

## 6. REST `/api`

| Phương thức · đường dẫn | Chủ | Thân / tham số | Trả về |
|---|---|---|---|
| `GET /api/health` | Uy | | `{ ok, mqtt: "connected"/"disconnected", mode, uptimeS }` |
| `GET /api/config` | Uy | | Nội dung `system.json` |
| `GET /api/state` | Uy | | Như `data` của `hello` |
| `GET /api/history` | **Tuấn (ID 5)** | `metric` = `humidity`/`temperature`/`co2`, `from`, `to` (ISO), `bucket` = `hour`/`day` | [`api.history.json`](examples/api.history.json), với `avg/min/max: null` và `n: 0` ở mốc trống |
| `POST /api/led/palette` | Uy (ID 3) | `{ "palette": { … } }` | `202 { sentAt }` |
| `POST /api/led/test` | Uy (ID 3) | `{ "mode":"test", "on":true, "color":"#…" }` hoặc `{ "mode":"auto" }` | `202 { sentAt }` |
| `POST /api/device/interval` | Uy (ID 9) | `{ "intervalS": 5\|10\|15\|20\|30\|60 }` | `202 { sentAt, intervalS }` |
| `GET /api/session` | Uy (ID 8, hiện là stub) | | `{ authEnabled: false, user: { username } }` |

Lỗi dùng chung một dạng ([`api.error.json`](examples/api.error.json)): `{ "error": { "code": "…", "message": "…" } }`

| Mã HTTP | `code` | Khi nào |
|---|---|---|
| 400 | `BAD_REQUEST` | Thiếu tham số, sai định dạng ngày |
| 409 | `DEVICE_OFFLINE` | Gửi lệnh LED khi thiết bị ngoại tuyến (giao diện khóa nút, HANDOFF ST-09) |
| 422 | `INVALID_PALETTE` / `INVALID_COLOR` / `INVALID_INTERVAL` | Thiếu màu, sai `#RRGGBB`, chu kỳ gửi ngoài danh sách cho phép |
| 503 | `MQTT_DOWN` | Backend chưa kết nối được broker |

`202 Accepted` nghĩa là **đã gửi lệnh**, không phải thiết bị đã làm theo.

### Khoảng truy vấn lịch sử

- Tính mẫu có giờ nhận `receivedAt >= from` và `receivedAt < to`. Dùng dấu `Z` hoặc độ lệch múi giờ cho tham số có giờ, với độ phân giải mili giây. Tham số chỉ có ngày `YYYY-MM-DD` được hiểu là 00:00 UTC.
- `bucket` mặc định là `hour`. Bỏ `to` để dùng giờ máy chủ. Bỏ `from` để lấy 24 giờ khi gom theo giờ hoặc 7 ngày khi gom theo ngày. Giới hạn tương ứng là 7 và 93 ngày.
- `points[].t` là đầu giờ hoặc đầu ngày Việt Nam (00:00 UTC+7), biểu diễn dưới dạng UTC. Trường `from` trong kết quả là đầu mốc gom đầu tiên, còn giá trị được tính trong đúng khoảng đã yêu cầu. `n` đếm số mẫu hợp lệ của chỉ số được chọn.

---

## 7. Ghi chú cho firmware (ESP32 · PubSubClient · ArduinoJson)

- **Kích thước gói:** `PubSubClient` mặc định chỉ có 256 byte cho cả topic và nội dung. Đã đo (trước khi thêm `bootId`): `telemetry` trường hợp dài nhất khoảng **255 byte**; thêm `bootId` 8 ký tự là khoảng **280 byte**, vượt bộ đệm mặc định 256, `led/cmd` bảng màu khoảng 193 byte. **Bắt buộc** gọi `client.setBufferSize(512)` trước `connect()`, nếu không bản tin sẽ bị âm thầm bỏ.
- **LWT:** `client.connect(clientId, user, pass, "smartclassroom/sc-01/status", 1, true, "{\"v\":1,\"online\":false}")`. Ngay sau khi kết nối, publish `status` online với `retained = true`.
- **Client ID** phải khác nhau giữa các thiết bị và backend, ví dụ ESP32 `sc-01-esp32`, backend `sc-backend-<ngẫu nhiên>`. Trùng ID thì broker ngắt kết nối cũ, hai bên đá nhau liên tục.
- **Subscribe** `smartclassroom/sc-01/led/cmd` với QoS 1 **sau mỗi lần kết nối lại**.
- **HiveMQ Cloud** bắt buộc TLS cổng 8883 (`WiFiClientSecure`). Khi thử nhanh có thể dùng `setInsecure()`, nhưng ghi chú lại để thay bằng chứng chỉ CA.
- Thông tin WiFi và MQTT đặt trong `secrets.h` (đã có trong `.gitignore`), commit bản `secrets.example.h`.

## 8. Ghi chú cho backend và plugin

- Khi chạy với HiveMQ thật, **chỉ một máy** được bật plugin ghi Firestore. Nếu cả ba laptop cùng chạy backend, mỗi bản tin sẽ bị ghi ba lần. Máy khác đặt `PLUGINS_DISABLED=firestore`.
- Tương tự, chỉ một máy bật plugin Telegram, để tránh gửi cảnh báo trùng.
- Chế độ giả lập dùng broker cục bộ, không ảnh hưởng HiveMQ thật.

### 8.1 Lược đồ Firestore (chức năng 4)

Mỗi **bản tin telemetry hợp lệ** là **một document** (chứa cả ba số đo), do `server/src/plugins/firestore.js` ghi khi nghe sự kiện `reading`.

```text
devices/{deviceId}/readings/{readingId}        MODE=live
devices/{deviceId}/readings_sim/{readingId}    MODE=sim (dữ liệu giả, tách riêng để không lẫn)
```

| Trường | Kiểu | Ghi chú |
|---|---|---|
| `receivedAt` | Timestamp | Giờ backend nhận bản tin (mốc chuẩn) |
| `storedAt` | Timestamp | Giờ máy chủ Firestore ghi (`serverTimestamp`) |
| `seq` | số nguyên \| `null` | Như bản tin |
| `bootId` | chuỗi \| `null` | `null` khi firmware chưa gửi |
| `temperature`, `humidity`, `co2` | số \| `null` | Như Reading |
| `sensors` | `{ dht22, mq135 }` | Trạng thái cảm biến |
| `levels`, `levelsSource` | như Reading | Mức lúc ghi |

- **`readingId`** = SHA-256 của `[deviceId, bootId, seq]` khi có `bootId`, để bản tin gửi lại (cùng `bootId` và `seq`) chỉ tạo **một** document (`create()` báo trùng thì bỏ qua). Thiếu `bootId` thì băm `[deviceId, receivedAt, seq]`, không chống trùng được nhưng không đè dữ liệu nào.
- Truy vấn theo khoảng thời gian chỉ cần chỉ mục đơn trên `receivedAt` (Firestore tự có), không cần chỉ mục ghép.
- Truy cập từ trình duyệt bị chặn hoàn toàn (`server/firebase/firestore.rules`); chỉ backend ghi và đọc qua Admin SDK.

### 8.2 Hạn mức Firestore

Provider đọc tổng hợp theo giờ và đọc bản ghi gốc ở tối đa hai giờ bị cắt bởi biên truy vấn. Kết quả đọc được chia sẻ giữa các chỉ số và các cách gom cùng khoảng trong 60 giây. Trang Giám sát gửi cùng khoảng 24 mốc tròn giờ cho cả ba chỉ số mỗi 5 phút. [Cấu hình và kiểm thử lịch sử](../server/README.md)

---

### 8.3 Bot Telegram (chức năng 6, 7)

Plugin `server/src/plugins/telegram.js`, nhận lệnh bằng long polling (không cần domain HTTPS cho webhook).

| Mục | Quy tắc |
|---|---|
| Lệnh | `/start` đăng ký nhận cảnh báo · `/stop` tạm dừng · `/trangthai` tình trạng thiết bị · `/doam` độ ẩm · `/nhietdo` nhiệt độ · `/khongkhi` CO₂ ước lượng. Nhận cả dạng `/doam@TenBot`. Chỉ trả lời trong chat riêng. Thứ tự này cũng là thứ tự trong menu lệnh của Telegram |
| Đăng ký (cần duyệt) | `/start` lần đầu tạo **yêu cầu chờ duyệt** và trả mã chat ID. Yêu cầu giữ `telegram.pendingMin` phút kể từ lúc người dùng gửi `/start`, tối đa `telegram.pendingMax` yêu cầu cùng chờ (đầy thì bot báo "thử lại sau"). Quản trị viên nhập mã trên trang Telegram của website để duyệt; quá hạn thì tự xoá và bot nhắn người dùng gửi lại. `/start` lặp khi đang chờ **không** kéo dài giờ. Tối đa `telegram.subscribersMax` người nhận chính thức |
| Tạm dừng | `/stop` = **tạm dừng**, người đó vẫn nằm trong danh sách (quản trị viên thấy nhãn TẠM DỪNG); `/start` lại thì bật lại ngay, không cần duyệt lại. `/stop` khi đang chờ thì huỷ yêu cầu |
| Bot nhắn người dùng khi | được duyệt · bị từ chối · yêu cầu hết hạn · bị xoá khỏi danh sách. Quản trị viên tạm dừng / bật lại thì **không** nhắn |
| Người chưa được duyệt | Chỉ nhận hướng dẫn và mã chat ID của chính họ; **không xem được số liệu**. Tin trả lời cho người chưa duyệt giới hạn một tin mỗi phút mỗi chat |
| Duyệt sẵn | `TELEGRAM_ALLOWED_CHAT_IDS` trong `server/.env` = danh sách duyệt sẵn: người trong đó gửi `/start` là vào thẳng danh sách nhận. Để trống = không ai được duyệt sẵn |
| Cảnh báo | Khi `humidity < telegram.humidityLow` hoặc `> telegram.humidityHigh` (đúng bằng ngưỡng thì không báo). `humidity = null` thì bỏ qua. Chỉ gửi cho người **đang nhận** |
| Nghỉ giữa hai lần | `telegram.cooldownMin` phút, **tính riêng từng người nhận**, từ lần gửi **thành công** gần nhất. Trong thời gian nghỉ không gửi gì cho người đó, kể cả khi độ ẩm về bình thường rồi vượt lại hoặc chuyển từ thấp sang cao. Lưu qua lần khởi động lại |
| Dữ liệu cũ | Theo đúng quy tắc của thanh trạng thái (mục 5): quá `timing.staleAfterS` hoặc `device.online = false` thì bot vẫn trả giá trị cuối, bỏ nhãn mức và ghi rõ "Dữ liệu cũ" |
| Mức trong tin | 🟢 TỐT · 🟡 CẦN CHÚ Ý · 🔴 CẢNH BÁO, lấy từ `levels` của bản tin (đồng bộ trang Giám sát), thiếu thì tính theo `system.json → levels`. Nhiệt độ và CO₂ chỉ **hiển thị mức**, bot không gửi cảnh báo cho hai thông số này |
| Định dạng tin | `parse_mode: HTML`, chỉ dùng thẻ `<b>`; Telegram từ chối định dạng thì tự gửi lại bản chữ thuần. `/doam`, `/nhietdo`: các dòng sát nhau. `/khongkhi`, `/trangthai`: mỗi dòng cách nhau một dòng trống |
| Giả lập | `MODE=sim`: mọi tin bot gửi bắt đầu bằng `[GIẢ LẬP]`. Nên dùng bot riêng cho giả lập |
| Lưu trữ | `server/data/telegram-<MODE>-<DEVICE_ID>.json` (phiên bản 2: người nhận kèm trạng thái, ghi chú, tên Telegram; hàng chờ; offset). Quyền file `0600`, thư mục `0700`. Có chat ID và tên người dùng nên **không commit**. File phiên bản 1 tự chuyển: mọi người nhận cũ thành "đang nhận" |
| Riêng tư | Log chỉ ghi chat ID rút gọn (4 số cuối), không ghi tên. Tên Telegram do người dùng tự đặt: server bỏ ký tự điều khiển và ký tự đảo chiều chữ, cắt 64 ký tự; trình duyệt luôn thoát HTML khi hiển thị |

Khung chat "ví dụ" trên trang Telegram của website dựng từ số liệu thật và **trùng nguyên văn** tin bot gửi
(`frontend/js/core/bot-preview.js` + `frontend/strings/vi.json` → `tg.msg.*`); `server/test/telegram-messages.test.js` so từng chuỗi giữa hai bên.

**API quản lý người nhận** (`/api/telegram/*`, chat ID luôn là chuỗi; lỗi dạng chuẩn mục 6):

| API | Việc | Lỗi |
|---|---|---|
| `GET /subscribers` | `{ now, limits: { pendingMin, pendingMax, subscribersMax }, pending[], subscribers[] }` | 403 `FORBIDDEN` |
| `GET /lookup/:chatId` | `{ pending }` — kiểm tra mã còn yêu cầu chờ không | 404 `NO_PENDING` · 409 `ALREADY_REGISTERED` · 400 `BAD_REQUEST` |
| `POST /approve` `{ chatId, label? }` | duyệt, bot nhắn người dùng → `{ subscriber, notified }` | 404 `NO_PENDING` · 409 `ALREADY_REGISTERED` · 409 `LIMIT` |
| `POST /reject` `{ chatId }` | từ chối → `{ notified }` | 404 `NO_PENDING` |
| `POST /pause` · `/resume` `{ chatId }` | tạm dừng / bật lại → `{ subscriber }` | 404 `NOT_FOUND` |
| `POST /remove` `{ chatId }` | xoá hẳn → `{ notified }` | 404 `NOT_FOUND` |

`notified = false` nghĩa là bot không nhắn được (người dùng đã chặn bot) nhưng việc đã làm vẫn có hiệu lực.

**Ai được gọi** (middleware `server/src/http/middleware/telegram-admin.js`; từ chối mặc định, mọi lỗi quyền đều là `403 FORBIDDEN` như nhau; độc lập với `requireAuth` vì hàm này hiện là hàm giữ chỗ cho qua tất cả):

1. Yêu cầu ghi phải là `POST` JSON, và `Origin` (nếu có) phải trùng `Host` (chống CSRF).
2. Đã đặt `TELEGRAM_ADMIN_TOKEN`: chỉ `Authorization: Bearer <token>` đúng được vào (so sánh thời gian cố định); sai quá 5 lần/phút thì khoá tạm (429).
3. `AUTH_ENABLED=true`: chỉ phiên quản trị (`isAdminSession` trong `middleware/auth.js`, ID 8 hoàn thiện); không còn lối tắt tại máy chủ.
4. Mặc định: chỉ từ chính máy chủ (địa chỉ nguồn loopback, `Host` là `localhost` / `127.0.0.1` / `[::1]`, không đi qua proxy `X-Forwarded-*`).

## 9. Quy trình thay đổi

1. Mở PR chỉ sửa `contract/` (và code liên quan nếu cần), ghi rõ lý do.
2. Cần cả ba người duyệt: Uy, Thành, Tuấn.
3. Cập nhật `contractVersion` trong `system.json` và bảng lịch sử bên dưới.
4. Thay đổi làm hỏng tương thích (đổi tên trường, đổi kiểu, bỏ trường bắt buộc) thì tăng `v` của bản tin, và backend phải đọc được cả bản cũ trong lúc chuyển đổi.
5. Đổi số trong `levels`, `hysteresis`, `timing` thì báo người viết firmware để sửa số tương ứng.

## 10. Câu hỏi cần chốt

| # | Câu hỏi | Đề xuất | Hỏi ai |
|---|---|---|---|
| C1 | Tên topic và các trường ở mục 2 | Như trên | Thành, Tuấn |
| C2 | Firmware gửi `seq`, `uptimeS`, `sensors` được không? | Được, chi phí nhỏ | Thành, Tuấn |
| C3 | `offlineAfterS` = 300 giây? | Có | Cả nhóm |
| C4 | Có đồng bộ NTP trên ESP32 không? | Không bắt buộc; backend gắn giờ | Thành |
| C5 | `metrics.*.valid` (khoảng hợp lệ) | Như `system.json` | Thành, Tuấn |
| C6 | Firmware gửi thêm `bootId` (0.2.0)? | Được: một chuỗi ngẫu nhiên tạo mỗi lần khởi động | Thành |
| C7 | Lược đồ Firestore mục 8.1: một document cho mỗi bản tin | Như trên | Tuấn |
| C8 | Bot Telegram mục 8.3: cooldown riêng từng người, không gửi trong thời gian nghỉ kể cả khi độ ẩm đổi chiều; có thêm `/stop` | Như trên | Thành |

## 11. Lịch sử

| Phiên bản | Ngày | Thay đổi |
|---|---|---|
| 0.1.0 | 17/11/2026 | Bản đề xuất đầu tiên (Uy) |
| 0.1.1 | 17/11/2026 | Thêm giá trị `reason: "telemetry"` cho tin `device` (chỉ thêm, không ảnh hưởng firmware) |
| 0.2.0 | 22/11/2026 | Thêm `bootId` tùy chọn vào `telemetry` và Reading; thêm mục 8.1 (lược đồ Firestore) và 8.2 (hạn mức). Chỉ thêm, bản tin cũ không có `bootId` vẫn hợp lệ |
| 0.3.0 | 26/11/2026 | Thêm `telegram: { username }` vào tin `hello` và `/api/state`; thêm mục 8.3 (bot Telegram). Chỉ thêm, không ảnh hưởng firmware |
| 0.4.0 | 29/11/2026 | Mục 8.3: đăng ký cần quản trị viên duyệt, `/stop` = tạm dừng, thêm `/nhietdo` `/khongkhi`, tin bot dạng HTML kèm mức TỐT / CẦN CHÚ Ý / CẢNH BÁO, API `/api/telegram/*`. `system.json → telegram` thêm `pendingMin`, `pendingMax`, `subscribersMax`; file dữ liệu bot lên phiên bản 2. Chỉ thêm, không ảnh hưởng firmware |
| 0.5.0 | 05/12/2026 | Thêm topic `configCmd` (`smartclassroom/{deviceId}/config/cmd`, không retained), `timing.intervalOptionsS` (`[5, 10, 15, 20, 30, 60]`), `timing.fastIntervalMaxS` (`900` giây = 15 phút tự về 30 giây khi `< 30s`) và `POST /api/device/interval` để đổi tạm chu kỳ gửi telemetry trên RAM (phục vụ demo; reboot tự về 30 giây). Chỉ thêm, tương thích ngược |
