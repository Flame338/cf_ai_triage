export const LEASE_MS = 24 * 3_600_000;
const RENEW_BELOW_MS = 23 * 3_600_000;

export function renewedLease(untilMs: number | null, nowMs: number): number | null {
	if (untilMs !== null && untilMs - nowMs >= RENEW_BELOW_MS) return null;
	return nowMs + LEASE_MS;
}

export interface AlarmStorage {
	getAlarm(): Promise<number | null>;
	setAlarm(scheduledTimeMs: number): Promise<void>;
}

export class Lease {
	private constructor(
		private readonly storage: AlarmStorage,
		private untilMs: number | null,
	) {}

	static async open(storage: AlarmStorage): Promise<Lease> {
		return new Lease(storage, await storage.getAlarm());
	}

	renew(): void {
		const next = renewedLease(this.untilMs, Date.now());
		if (next === null) return;
		this.untilMs = next;
		void this.storage.setAlarm(next);
	}

	clear(): void {
		this.untilMs = null;
	}
}
