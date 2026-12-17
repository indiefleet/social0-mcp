/** A `Z` or numeric offset after the time: an absolute instant. */
const HAS_OFFSET = /T.*(Z|[+-]\d{2}(:?\d{2})?)$/;

/** `…+default`: wall time in the user's dashboard timezone. */
const DEFAULT_SUFFIX = /\+default$/i;

/**
 * How /v1 will read a `scheduled_at` / `timezone` pair: the `timezone` worth
 * sending, and a warning for the reply when the reading may not be what the
 * caller meant. Nothing is refused here; /v1 rejects what it cannot parse.
 */
export function scheduleTime(
  scheduledAt: string,
  timezone: string | undefined,
): { timezone?: string; warning?: string } {
  const value = scheduledAt.trim();
  const ignored = (why: string) =>
    timezone ? { warning: `timezone "${timezone}" was ignored: scheduled_at "${value}" ${why}.` } : {};

  if (DEFAULT_SUFFIX.test(value)) return ignored("ends in +default, so it is in the user's dashboard timezone");
  if (HAS_OFFSET.test(value)) return ignored("already has Z or a UTC offset, so it is that exact instant");
  if (timezone) return { timezone };
  return {
    warning: `scheduled_at "${value}" has no UTC offset and no timezone was given, so it was read in the user's Social0 dashboard timezone. If you meant another zone, reschedule with Z, an offset, or timezone.`,
  };
}
