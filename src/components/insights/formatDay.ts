const SHORT = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", timeZone: "UTC" });
const LONG = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/** Recording dates are plain calendar days, so they must not shift with the time zone. */
export function formatDay(date: string | undefined, short = false): string {
  if (!date) return "";
  const time = /^\d{4}-\d{2}-\d{2}$/.test(date) ? Date.parse(`${date}T00:00:00Z`) : NaN;
  return Number.isFinite(time) ? (short ? SHORT : LONG).format(time) : short ? "" : date;
}
