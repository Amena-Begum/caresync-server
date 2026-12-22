/** Slots are stored as Dhaka wall-clock values: date "YYYY-MM-DD" and time "HH:mm". */
export const TIME_ZONE = "Asia/Dhaka";

export const toMinutes = (time: string) => {
  const [h, m] = time.split(":").map(Number);
  return h * 60 + m;
};

export function dhakaNow(at = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(at)
      .map((p) => [p.type, p.value]),
  );
  return { date: `${parts.year}-${parts.month}-${parts.day}`, minutes: Number(parts.hour) * 60 + Number(parts.minute) };
}

export function isPast(date: string, startMin: number) {
  const now = dhakaNow();
  return date < now.date || (date === now.date && startMin <= now.minutes);
}

/** Mongo condition for slots that have not started yet. */
export function upcomingFilter() {
  const now = dhakaNow();
  return { $or: [{ date: { $gt: now.date } }, { date: now.date, startMin: { $gt: now.minutes } }] };
}
