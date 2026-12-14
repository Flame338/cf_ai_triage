import { describe, expect, it } from "vitest";
import { effectKey, judge, type Effect, type RemediationTarget, type Since } from "../../src/core/effects";
import type { OutboxRow } from "../../src/store/outbox";

/** What a fix turns out to do: heal the system, leave the fault in place, or leave no logs at all. */
export type Outcome = "heals" | "persists" | "silent";

export interface Arranged {
	target: RemediationTarget;
	effect: Effect;
	since: Since;
}

/**
 * Everything the contract needs from one adapter. The simulator's harness runs on every `npm run check`;
 * a harness for the real adapter implements the same three calls against a staging Worker in a gated job.
 */
export interface ContractHarness {
	name: string;
	/** Opens an incident and applies a fix through applyRemediation, so its outbox row exists, arranged to end in `outcome`. */
	arrange(outcome: Outcome, runId: string): Promise<Arranged>;
	/** Returns once the target's logs for `since` are complete: at once for the simulator, after the allowed lateness for a real system. */
	settle(arranged: Arranged): Promise<void>;
	outbox(key: string): Promise<OutboxRow | null>;
}

const VERDICTS = { heals: "verified", persists: "failed", silent: "inconclusive" } as const;

export function describeRemediationTargetContract(harness: ContractHarness): void {
	describe(`RemediationTarget contract: ${harness.name}`, () => {
		it("performs an effect once, keyed by run and action, and settles its outbox row with the receipt", async () => {
			const arranged = await harness.arrange("heals", `${harness.name}-perform`);
			const first = await arranged.target.perform(arranged.effect);
			const second = await arranged.target.perform(arranged.effect);
			expect(first).toMatchObject({ key: effectKey(arranged.effect), status: "performed" });
			expect(second).toEqual(first);
			expect(await harness.outbox(first.key)).toMatchObject({ key: first.key, receipt: first });
		});

		it("answers not_yet only with a time after the fix, and a final observation once logs are complete", async () => {
			const arranged = await harness.arrange("heals", `${harness.name}-lateness`);
			await arranged.target.perform(arranged.effect);
			const early = await arranged.target.observe(arranged.since);
			if (early.status === "not_yet") expect(early.readyAtMs).toBeGreaterThan(arranged.since.appliedAtMs);
			else expect(early.status).toBe("observed");
			await harness.settle(arranged);
			const late = await arranged.target.observe(arranged.since);
			expect(late.status).toBe("observed");
			expect(await arranged.target.observe(arranged.since)).toEqual(late);
		});

		it.each(Object.entries(VERDICTS))("observes a fix that %s as %s", async (outcome, verdict) => {
			if (outcome !== "heals" && outcome !== "persists" && outcome !== "silent") throw new Error(outcome);
			const arranged = await harness.arrange(outcome, `${harness.name}-${outcome}`);
			await arranged.target.perform(arranged.effect);
			await harness.settle(arranged);
			expect(judge(await arranged.target.observe(arranged.since), arranged.since.appliedAtMs).verdict).toBe(verdict);
		});
	});
}
