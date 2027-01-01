/** Whole hours on the ISP's own clock. `from` 20 and `to` 7 is 20:00 up to, but not including, 07:00. */
export interface QuietHours {
  from: number;
  to: number;
}

const hourAndMinute = (d: Date, timeZone: string) => {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(d);
  const part = (type: string) => Number(parts.find((p) => p.type === type)!.value);
  return { hour: part('hour'), minute: part('minute') };
};

/** The one place that decides whether it is too late or too early. The same hour twice means no quiet hours. */
export function inQuietHours(d: Date, timeZone: string, q: QuietHours): boolean {
  if (q.from === q.to) return false;
  const { hour } = hourAndMinute(d, timeZone);
  return q.from < q.to ? hour >= q.from && hour < q.to : hour >= q.from || hour < q.to;
}

/** When the quiet hours that `d` falls in are over; null outside them. */
export function quietHoursEnd(d: Date, timeZone: string, q: QuietHours): Date | null {
  if (!inQuietHours(d, timeZone, q)) return null;
  const { hour, minute } = hourAndMinute(d, timeZone);
  const minutes = ((q.to - hour + 24) % 24) * 60 - minute;
  return new Date(Math.floor(d.getTime() / 60_000) * 60_000 + minutes * 60_000);
}
