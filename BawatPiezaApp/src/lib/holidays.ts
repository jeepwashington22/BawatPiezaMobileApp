/**
 * Holiday themes for the dashboard tile scene.
 *
 * Add or change a holiday by editing HOLIDAYS below: `from` / `to` are
 * [month, day] pairs (inclusive, month 1-12). A range may wrap over the new
 * year (e.g. Dec 31 -> Jan 2). The first match in the list wins.
 */

export type HolidayKind =
  | "christmas"
  | "newyear"
  | "valentines"
  | "halloween";

type Holiday = {
  kind: HolidayKind;
  label: string;
  from: readonly [number, number];
  to: readonly [number, number];
};

export const HOLIDAYS: readonly Holiday[] = [
  { kind: "newyear", label: "New Year", from: [12, 31], to: [1, 2] },
  { kind: "christmas", label: "Christmas", from: [12, 1], to: [12, 30] },
  { kind: "valentines", label: "Valentine's", from: [2, 13], to: [2, 14] },
  { kind: "halloween", label: "Halloween", from: [10, 25], to: [10, 31] },
];

export function holidayLabel(kind: HolidayKind): string {
  return HOLIDAYS.find((h) => h.kind === kind)?.label ?? kind;
}

/** Month / day of `timestamp` in the given IANA time zone (device zone if null). */
function localMonthDay(
  timestamp: number,
  timeZone: string | null,
): { month: number; day: number } {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: timeZone ?? undefined,
      month: "numeric",
      day: "numeric",
    }).formatToParts(new Date(timestamp));
    const month = Number(parts.find((p) => p.type === "month")?.value);
    const day = Number(parts.find((p) => p.type === "day")?.value);
    if (Number.isFinite(month) && Number.isFinite(day)) return { month, day };
  } catch {
    // invalid time zone: fall through to the device clock
  }
  const d = new Date(timestamp);
  return { month: d.getMonth() + 1, day: d.getDate() };
}

export function getActiveHoliday(
  timestamp: number,
  timeZone: string | null,
): HolidayKind | null {
  const { month, day } = localMonthDay(timestamp, timeZone);
  const value = month * 100 + day;
  for (const h of HOLIDAYS) {
    const from = h.from[0] * 100 + h.from[1];
    const to = h.to[0] * 100 + h.to[1];
    const inRange =
      from <= to ? value >= from && value <= to : value >= from || value <= to;
    if (inRange) return h.kind;
  }
  return null;
}