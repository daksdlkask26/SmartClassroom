// REST API cấu hình thiết bị tạm thời: POST /api/device/interval { intervalS } → 202 { sentAt, intervalS }.
// Chỉ gửi lệnh MQTT không retained (lưu RAM trên ESP32; khởi động lại tự về mặc định 30s trong contract).
// Không tự sửa state.device().intervalS trước khi thiết bị báo lại trong topic `status`.
import { Router } from 'express';
import { sendError } from '../errors.js';

const DEFAULT_INTERVAL_OPTIONS_S = [5, 10, 15, 20, 30, 60];
const PUBLISH_TIMEOUT_MS = 5000;

/** Kiểm tra thân POST /api/device/interval. Trả { ok: true, cmd, intervalS } hoặc { ok: false, status, code, message }. */
export function parseIntervalBody(body, allowed = DEFAULT_INTERVAL_OPTIONS_S) {
  const options = Array.isArray(allowed) && allowed.length > 0 ? allowed : DEFAULT_INTERVAL_OPTIONS_S;
  const val = body?.intervalS;
  if (!Number.isInteger(val) || !options.includes(val)) {
    return {
      ok: false,
      status: 422,
      code: 'INVALID_INTERVAL',
      message: `Chu kỳ gửi chỉ nhận một trong các mức: ${options.join(', ')} giây`,
    };
  }
  return { ok: true, intervalS: val, cmd: { v: 1, intervalS: val } };
}

/**
 * @param {object} deps
 * @param {object} deps.config
 * @param {object} deps.state
 * @param {(cmd: object) => Promise} deps.publishConfigCmd
 * @param {() => Date} [deps.now]
 */
export function deviceRoutes({ config, state, publishConfigCmd, now = () => new Date() }) {
  const router = Router();
  const allowed = config.contract?.timing?.intervalOptionsS ?? DEFAULT_INTERVAL_OPTIONS_S;

  router.post('/device/interval', async (req, res) => {
    const r = parseIntervalBody(req.body, allowed);
    if (!r.ok) return sendError(res, r.status, r.code, r.message);

    if (!state.device().online) {
      return sendError(res, 409, 'DEVICE_OFFLINE', 'Thiết bị đang ngoại tuyến, chưa gửi được lệnh đổi chu kỳ');
    }

    try {
      await withTimeout(publishConfigCmd(r.cmd), PUBLISH_TIMEOUT_MS);
    } catch {
      return sendError(res, 503, 'MQTT_DOWN', 'Máy chủ chưa kết nối được broker MQTT');
    }

    res.status(202).json({ sentAt: now().toISOString(), intervalS: r.intervalS });
  });

  return router;
}

function withTimeout(promise, ms) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), ms); }),
  ]).finally(() => clearTimeout(timer));
}
