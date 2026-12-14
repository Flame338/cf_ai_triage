/** A visitor sandbox is deleted after a day without use. */
export const LEASE_MS = 24 * 3_600_000;
/** The alarm moves only once less than this is left, so a busy sandbox writes it at most once an hour. */
const RENEW_BELOW_MS = 23 * 3_600_000;

/** The new alarm time when the lease needs extending, or null when the current one is recent enough. */
export function renewedLease(untilMs: number | null, nowMs: number): number | null {
	if (untilMs !== null && untilMs - nowMs >= RENEW_BELOW_MS) return null;
	return nowMs + LEASE_MS;
}
