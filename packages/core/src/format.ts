export const r2 = (v: number) => Math.round(v * 100) / 100;

export function money(v: number, dp = 2) {
  return `$${Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp })}`;
}
export function sgn(v: number, dp = 2) {
  return (v >= 0 ? "+" : "−") + money(v, dp);
}
export function px(v: number, dp = 2) {
  return v.toLocaleString("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp });
}
export function fmtDur(h: number) {
  if (h < 0.95) return `${Math.max(5, Math.round(h * 12) * 5)}m`;
  if (h >= 23.5) return "1d";
  return `${Math.round(h * 2) / 2}h`;
}

export const BASE_MIN = 14 * 60 + 30;
/** Demo clock: t hours after the base minute-of-day, rounded to 5 minutes. */
let clockBase = BASE_MIN;
/** Set "now" for chart clocks (minutes after midnight, local). Live data sets this to the real time. */
export function setClockBase(min: number) {
  clockBase = min;
}
export const getClockBase = () => clockBase;
/** hh:mm for a minute-of-day (wraps around midnight). */
export function hhmm(minuteOfDay: number) {
  const m = ((Math.round(minuteOfDay) % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}
/** "+2h 10m" style offset from now, exact to the minute. */
export function relDur(h: number) {
  const mins = Math.round(Math.abs(h) * 60);
  const hh = Math.floor(mins / 60);
  const mm = mins % 60;
  const parts = [hh ? `${hh}h` : "", mm || !hh ? `${mm}m` : ""].filter(Boolean).join(" ");
  return `${h < 0 ? "−" : "+"}${parts}`;
}
export function clock(t: number, base = clockBase) {
  const m = base + Math.round((t * 60) / 5) * 5;
  const h = (((Math.floor(m / 60) % 24) + 24) % 24).toString().padStart(2, "0");
  return `${h}:${(((m % 60) + 60) % 60).toString().padStart(2, "0")}`;
}
