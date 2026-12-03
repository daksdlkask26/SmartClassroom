// Bộ giới hạn số lần đăng nhập sai theo khóa (IP / username) trong bộ nhớ (ID 8).
// Dùng Map có giới hạn số khóa và hàm now tiêm được để kiểm thử không cần chờ thời gian thật.

/**
 * @param {{ maxAttempts?: number, windowMs?: number, maxKeys?: number, now?: () => number }} [opts]
 */
export function createLoginLimiter({
  maxAttempts = 5,
  windowMs = 5 * 60 * 1000,
  maxKeys = 1000,
  now = () => Date.now(),
} = {}) {
  const entries = new Map();

  function activeEntry(key, t) {
    const entry = entries.get(key);
    if (!entry) return null;
    if (entry.resetAt <= t) {
      entries.delete(key);
      return null;
    }
    return entry;
  }

  function prune(t) {
    for (const [k, v] of entries) {
      if (v.resetAt <= t) entries.delete(k);
    }
    while (entries.size >= maxKeys) {
      const oldest = entries.keys().next().value;
      if (oldest === undefined) break;
      entries.delete(oldest);
    }
  }

  return {
    /** Kiểm tra khóa hiện có bị chặn hay chưa (không tăng bộ đếm). */
    check(key) {
      const t = now();
      const entry = activeEntry(String(key ?? ''), t);
      if (!entry) {
        return { allowed: true, remaining: maxAttempts, retryAfterS: 0 };
      }
      const allowed = entry.count < maxAttempts;
      return {
        allowed,
        remaining: Math.max(0, maxAttempts - entry.count),
        retryAfterS: allowed ? 0 : Math.max(1, Math.ceil((entry.resetAt - t) / 1000)),
      };
    },

    /** Ghi nhận một lần đăng nhập sai; quá maxAttempts trong windowMs thì chặn. */
    recordFailure(key) {
      const k = String(key ?? '');
      const t = now();
      let entry = activeEntry(k, t);
      if (!entry) {
        if (entries.size >= maxKeys) prune(t);
        entry = { count: 0, resetAt: t + windowMs };
        entries.set(k, entry);
      }
      entry.count += 1;
      const allowed = entry.count < maxAttempts;
      return {
        allowed,
        count: entry.count,
        remaining: Math.max(0, maxAttempts - entry.count),
        retryAfterS: allowed ? 0 : Math.max(1, Math.ceil((entry.resetAt - t) / 1000)),
      };
    },

    /** Xóa đếm lỗi cho một khóa (ví dụ sau khi đăng nhập đúng). */
    reset(key) {
      entries.delete(String(key ?? ''));
    },

    /** Xóa toàn bộ bộ đếm. */
    clear() {
      entries.clear();
    },

    /** Số khóa đang theo dõi trong bộ nhớ. */
    size() {
      return entries.size;
    },
  };
}
