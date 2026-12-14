export const LEASE_MS = 24 * 3_600_000;
const RENEW_BELOW_MS = 23 * 3_600_000;

export function renewedLease(untilMs: number | null, nowMs: number): number | null {
	if (untilMs !== null && untilMs - nowMs >= RENEW_BELOW_MS) return null;
	return nowMs + LEASE_MS;
}
