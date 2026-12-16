import { z } from "zod";

/** `2026-07-20T10:00:00Z` or `…+05:30`: an absolute instant. */
const offsetDateTime = z.string().datetime({ offset: true });

/** `2026-07-20T10:00` / `…:00` / `…:00.000` with no offset: a wall-clock time. */
const NAIVE_DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?$/;

/** The user's timezone as set in the Social0 dashboard. */
export const DEFAULT_TIMEZONE = "default";

export function isValidIanaTimezone(timezone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

/**
 * Why a `scheduled_at` / `timezone` pair is ambiguous or invalid, or null when
 * it is fine. This mirrors how /v1 resolves the pair, and refuses the two
 * cases where it silently does something the caller probably did not mean:
 *
 * - A time without an offset and without `timezone` is read by the API in the
 *   user's dashboard timezone. An agent that converted to UTC and dropped the
 *   `Z` (the docs say to send UTC) posts hours off.
 * - A time with an offset is an absolute instant and the API ignores
 *   `timezone`. "09:00Z in America/New_York" is 09:00 UTC, not 9am New York.
 */
export function scheduleTimeIssue(scheduledAt: string, timezone: string | undefined): string | null {
  const value = scheduledAt.trim();
  if (timezone !== undefined && timezone !== DEFAULT_TIMEZONE && !isValidIanaTimezone(timezone)) {
    return `Unknown timezone "${timezone}". Use an IANA name such as America/New_York or Europe/London, or "default" for the user's Social0 timezone.`;
  }
  if (offsetDateTime.safeParse(value).success) {
    if (timezone !== undefined) {
      return `scheduled_at "${value}" already has a UTC offset, so timezone would be ignored. To mean a local time in ${timezone}, drop the offset (e.g. 2026-07-20T09:00:00); otherwise leave timezone out.`;
    }
    return null;
  }
  if (NAIVE_DATETIME.test(value)) {
    if (timezone === undefined) {
      return `scheduled_at "${value}" has no UTC offset, so the time is ambiguous. Add Z for UTC (${value}Z), add the offset (e.g. ${value}-05:00), or pass timezone: an IANA name such as America/New_York, or "default" for the user's Social0 timezone.`;
    }
    return null;
  }
  return `scheduled_at "${value}" is not an ISO 8601 datetime. Use e.g. 2026-07-20T09:00:00Z, 2026-07-20T09:00:00-05:00, or 2026-07-20T09:00:00 with timezone.`;
}
