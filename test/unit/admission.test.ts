import { describe, expect, it } from "vitest";
import { charge, estimateNeurons, secondsUntilNextUtcDay, utcDay } from "../../src/core/budget";
import { LEASE_MS, renewedLease } from "../../src/core/lease";
import { decodeDailyNeurons, decodeRemediationParams, decodeRemediationRequest, isSessionId } from "../../src/core/boundaries";

const HOUR = 3_600_000;
const SID = "00000000-0000-4000-8000-000000000001";

describe("AI budget arithmetic", () => {
	it("charges a call that fits and refuses one that would pass the cap, charging nothing", () => {
		expect(charge(0, 200, 8000)).toEqual({ ok: true, used: 200 });
		expect(charge(7800, 200, 8000)).toEqual({ ok: true, used: 8000 });
		expect(charge(7900, 200, 8000)).toEqual({ ok: false, used: 7900 });
	});

	it("counts per UTC day and retries at the next UTC midnight", () => {
		const t = Date.UTC(2026, 11, 14, 23, 59, 30);
		expect(utcDay(t)).toBe("2026-12-14");
		expect(utcDay(t + 60_000)).toBe("2026-12-15");
		expect(secondsUntilNextUtcDay(t)).toBe(30);
		expect(secondsUntilNextUtcDay(Date.UTC(2026, 11, 15))).toBe(86_400);
	});

	it("estimates a call from its prompt length and its full max_tokens", () => {
		const outputOnly = estimateNeurons([], 512);
		expect(outputOnly).toBe(Math.ceil(512 * 0.204805));
		const prompt = [{ role: "user" as const, content: "x".repeat(9_000) }];
		expect(estimateNeurons(prompt, 512)).toBe(Math.ceil(3_000 * 0.026668 + 512 * 0.204805));
		expect(estimateNeurons(prompt, 512)).toBeGreaterThan(outputOnly);
	});

	it("reads AI_DAILY_NEURONS as a positive whole number", () => {
		expect(decodeDailyNeurons("8000")).toEqual({ ok: true, value: 8000 });
		for (const bad of ["", "0", "-5", "1.5", "lots", undefined]) expect(decodeDailyNeurons(bad).ok).toBe(false);
	});
});

describe("sandbox lease", () => {
	it("starts a lease when there is none and moves it only once less than 23 hours are left", () => {
		const now = 1_000 * HOUR;
		expect(renewedLease(null, now)).toBe(now + LEASE_MS);
		expect(renewedLease(now + 24 * HOUR, now)).toBeNull();
		expect(renewedLease(now + 23 * HOUR, now)).toBeNull();
		expect(renewedLease(now + 23 * HOUR - 1, now)).toBe(now + LEASE_MS);
	});
});

describe("session ids and run params", () => {
	it("accepts only lowercase v4 UUIDs", () => {
		expect(isSessionId(SID)).toBe(true);
		expect(isSessionId(crypto.randomUUID())).toBe(true);
		for (const bad of ["ABCDEF00-0000-4000-8000-000000000001", "00000000-0000-1000-8000-000000000001", `${SID}x`, "sandbox", 42]) expect(isSessionId(bad)).toBe(false);
	});

	it("never takes a sandbox from the request body, and requires one in workflow params", () => {
		expect(decodeRemediationRequest({ scenario: "persists", sandbox: SID })).toEqual({ ok: true, value: { scenario: "persists" } });
		expect(decodeRemediationParams({ scenario: "persists", sandbox: SID })).toEqual({ ok: true, value: { scenario: "persists", sandbox: SID, target: "simulated" } });
		expect(decodeRemediationParams({ sandbox: SID })).toEqual({ ok: true, value: { scenario: "heals", sandbox: SID, target: "simulated" } });
		expect(decodeRemediationParams({ sandbox: SID, target: "service" })).toMatchObject({ ok: true, value: { target: "service" } });
		for (const target of ["Service", "cloudflare", 1, null]) expect(decodeRemediationParams({ sandbox: SID, target })).toMatchObject({ ok: true, value: { target: "simulated" } });
		expect(decodeRemediationRequest({ scenario: "heals", target: "service" })).toEqual({ ok: true, value: { scenario: "heals" } });
		expect(decodeRemediationParams({}).ok).toBe(false);
		expect(decodeRemediationParams({ sandbox: "triage" }).ok).toBe(false);
		expect(decodeRemediationParams({ sandbox: SID, scenario: "explodes" }).ok).toBe(false);
	});
});
