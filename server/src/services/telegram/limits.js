// Hạn mức và ngưỡng của bot, đọc từ contract/system.json → telegram. Có giá trị mặc định để test dựng contract rút gọn.
export function telegramLimits(contract) {
  const tg = contract?.telegram ?? {};
  return {
    humidityLow: tg.humidityLow ?? 30,
    humidityHigh: tg.humidityHigh ?? 85,
    cooldownMin: tg.cooldownMin ?? 30,
    /** Yêu cầu đăng ký chờ duyệt được giữ bao nhiêu phút. */
    pendingMin: tg.pendingMin ?? 30,
    /** Tối đa bao nhiêu yêu cầu cùng chờ (chống làm tràn danh sách). */
    pendingMax: tg.pendingMax ?? 25,
    /** Tối đa bao nhiêu người nhận chính thức (đang nhận + tạm dừng). */
    subscribersMax: tg.subscribersMax ?? 20,
  };
}
