/**
 * Visit times are always Nairobi times (UTC+3 all year), whatever the computer or phone is set to:
 * a technician and the office must read the same hour.
 */
const ZONE = "Africa/Nairobi";
const DAY_MS = 86_400_000;

/** The Nairobi day of an instant, "2027-01-05". */
export const nairobiDay = (at: string | Date = new Date()) => new Date(new Date(at).getTime() + 3 * 3_600_000).toISOString().slice(0, 10);
export const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
/** The Monday of that week. */
export const weekStart = (day: string) => addDays(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7));

/** For a `datetime-local` field, and back. */
export const toLocalInput = (iso: string | null) => (iso ? new Date(new Date(iso).getTime() + 3 * 3_600_000).toISOString().slice(0, 16) : "");
export const fromLocalInput = (local: string) => (local ? new Date(`${local}:00+03:00`).toISOString() : null);

const fmt = (iso: string, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-GB", { timeZone: ZONE, ...o }).format(new Date(iso));
export const timeText = (iso: string) => fmt(iso, { hour: "2-digit", minute: "2-digit" });
export const dayText = (day: string, long = false) => fmt(`${day}T12:00:00+03:00`, { weekday: long ? "long" : "short", day: "numeric", month: "short" });

/** "Tue, 5 Jan, 09:00 to 11:00", with the second day named when it ends on another one. */
export function windowText(start: string | null, end: string | null): string | null {
  if (!start) return null;
  const from = `${dayText(nairobiDay(start))}, ${timeText(start)}`;
  if (!end) return from;
  return nairobiDay(end) === nairobiDay(start) ? `${from} to ${timeText(end)}` : `${from} to ${dayText(nairobiDay(end))}, ${timeText(end)}`;
}
