/**
 * Every date and time shown to a user goes through here. The server runs in UTC (the container
 * has no TZ), so formatting without an explicit zone shows times 8 hours early in Singapore.
 * The zone defaults to Singapore and can be changed with APP_TIME_ZONE (an IANA name).
 */

export const DEFAULT_TIME_ZONE = "Asia/Singapore";

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(zone: string): Intl.DateTimeFormat | null {
  const cached = formatters.get(zone);
  if (cached) return cached;
  try {
    // hourCycle h23, not hour12: false, which prints midnight as "24:05" in some locales.
    const f = new Intl.DateTimeFormat("zh-CN", { timeZone: zone, month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    formatters.set(zone, f);
    return f;
  } catch {
    return null; // not a valid IANA zone name
  }
}

/** The configured zone, or the default when APP_TIME_ZONE is unset or not a valid zone name. */
export function appTimeZone(): string {
  const configured = process.env.APP_TIME_ZONE?.trim();
  return configured && formatterFor(configured) ? configured : DEFAULT_TIME_ZONE;
}

/** "12/7 16:30" in the app's time zone; "—" for a missing time. */
export function formatDateTime(d: Date | null | undefined): string {
  if (!d) return "—";
  return formatterFor(appTimeZone())!.format(d);
}
