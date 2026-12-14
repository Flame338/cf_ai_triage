import { describe, expect, it } from "vitest";
import { abbreviateRunId, holdChatCommand, isChatCommand, isConfirm, parseChatCommand, sentReply, waitingRunOf, type ChatCommand, type HeldCommand, type WaitingRun } from "../../src/core/command";
import { projectRun, type GuardCheck, type ProposalView } from "../../src/core/console";

const SCOPE: GuardCheck = { phase: "decide", name: "scope", passed: false, detail: "rollback_last_deploy affects the whole service.", createdAtMs: 1 };

const WAITING: WaitingRun[] = [
	{ id: "a1b2c3d4-run", actionId: "rollback_last_deploy", failedChecks: [SCOPE] },
	{ id: "f00d-0001", actionId: "terminate_idle_transactions", failedChecks: [] },
	{ id: "f00d-0002", actionId: "terminate_idle_transactions", failedChecks: [] },
];

function handle(message: string): ChatCommand | HeldCommand {
	const command = parseChatCommand(message);
	return command.kind === "command" ? holdChatCommand(command, WAITING) : command;
}

function holds(message: string): boolean {
	const result = handle(message);
	return "pending" in result && result.pending !== null;
}

describe("chat approval commands", () => {
	it("tells a command, a malformed command and confirm from a question", () => {
		expect(isChatCommand("approve a1b2")).toBe(true);
		expect(isChatCommand("/reject")).toBe(true);
		expect(isChatCommand("approve")).toBe(true);
		expect(isChatCommand("confirm")).toBe(true);
		expect(isChatCommand("yes approve it")).toBe(false);
		expect(isChatCommand("What's wrong right now?")).toBe(false);
	});

	it("does nothing for approval said in other words", () => {
		expect(parseChatCommand("yes approve it")).toEqual({ kind: "none" });
		expect(parseChatCommand("please approve a1b2")).toEqual({ kind: "none" });
		expect(holds("yes approve it")).toBe(false);
	});

	it("does nothing for approve or reject without a run id", () => {
		expect(parseChatCommand("approve")).toMatchObject({ kind: "malformed" });
		expect(parseChatCommand("Reject")).toMatchObject({ kind: "malformed" });
		expect(holds("approve")).toBe(false);
	});

	it("does nothing when the message says more than the command", () => {
		expect(parseChatCommand("approve a1b2 now")).toMatchObject({ kind: "malformed" });
		expect(parseChatCommand("approve it")).toEqual({ kind: "command", approved: true, prefix: "it" });
		expect(holds("approve it")).toBe(false);
	});

	it("does nothing for an id no waiting run has", () => {
		const held = handle("approve zzz");
		expect(held).toMatchObject({ pending: null, reply: expect.stringContaining("Nothing was held or sent") });
	});

	it("does nothing when the prefix matches more than one waiting run", () => {
		expect(handle("approve f00d")).toMatchObject({ pending: null, reply: expect.stringContaining("f00d-0001, f00d-0002") });
	});

	it("holds a unique match, case-insensitively, and echoes the run, the action and the failed checks", () => {
		const held = handle("APPROVE A1B2");
		expect(held).toMatchObject({ pending: { runId: "a1b2c3d4-run", approved: true } });
		const reply = "reply" in held ? held.reply : "";
		expect(reply).toContain("a1b2c3d4-run");
		expect(reply).toContain("rollback_last_deploy");
		expect(reply).toContain(`scope: ${SCOPE.detail}`);
		expect(reply).toContain('"confirm"');
	});

	it("holds a rejection too", () => {
		expect(handle("reject f00d-0002")).toMatchObject({ pending: { runId: "f00d-0002", approved: false } });
	});

	it("lets the slash form leave out the run id, holding the one waiting run", () => {
		expect(parseChatCommand("/approve")).toEqual({ kind: "command", approved: true, prefix: "" });
		expect(parseChatCommand("/Reject a1b2")).toEqual({ kind: "command", approved: false, prefix: "a1b2" });
		expect(holdChatCommand({ kind: "command", approved: false, prefix: "" }, WAITING.slice(0, 1))).toMatchObject({ pending: { runId: "a1b2c3d4-run", approved: false } });
		expect(holdChatCommand({ kind: "command", approved: true, prefix: "" }, [])).toEqual({ pending: null, reply: "No run is waiting for approval. Nothing was held or sent." });
		expect(handle("/approve")).toMatchObject({ pending: null, reply: expect.stringContaining("3 runs are waiting") });
	});

	it("keeps every other slash message away from the model", () => {
		for (const message of ["/deploy now", "/", "/approve a1b2 now", "/approves"]) expect(parseChatCommand(message), message).toMatchObject({ kind: "malformed" });
	});

	it("sends only on the exact word confirm", () => {
		expect(isConfirm("confirm")).toBe(true);
		for (const other of ["Confirm", "confirm it", "yes", "ok confirm"]) expect(isConfirm(other)).toBe(false);
	});

	it("says a sent approval is still re-checked before it applies", () => {
		expect(sentReply({ runId: "a1b2c3d4-run", approved: true })).toContain("re-checks live health");
	});

	it("abbreviates 64-character run ids to a unique prefix in hold, mismatch, collision, and sent replies", () => {
		const idA = "7f2c9a8b11111111222222223333333344444444555555556666666677777777";
		const idB = "7f2c9a8b22222222333333334444444455555555666666667777777788888888";
		expect(abbreviateRunId(idA)).toBe("7f2c9a8b");
		expect(abbreviateRunId(idA, [idA, idB])).toBe("7f2c9a8b1");
		expect(abbreviateRunId(idB, [idA, idB])).toBe("7f2c9a8b2");
		expect(abbreviateRunId("run-1")).toBe("run-1");

		const single: WaitingRun[] = [{ id: idA, actionId: "rollback_config", failedChecks: [SCOPE] }];
		const held = holdChatCommand({ kind: "command", approved: true, prefix: "7f2c9a8b" }, single);
		expect(held.pending).toEqual({ runId: idA, approved: true });
		expect(held.reply).toContain("7f2c9a8b");
		expect(held.reply).not.toContain(idA);

		const missed = holdChatCommand({ kind: "command", approved: true, prefix: "it" }, single);
		expect(missed.pending).toBeNull();
		expect(missed.reply).toContain("approve 7f2c9a8b");
		expect(missed.reply).not.toContain(idA);

		const pair: WaitingRun[] = [
			{ id: idA, actionId: "rollback_config", failedChecks: [] },
			{ id: idB, actionId: "rollback_config", failedChecks: [] },
		];
		const ambiguous = holdChatCommand({ kind: "command", approved: true, prefix: "7f2c" }, pair);
		expect(ambiguous.pending).toBeNull();
		expect(ambiguous.reply).toContain("7f2c9a8b1, 7f2c9a8b2");
		expect(ambiguous.reply).not.toContain(idA);

		const sent = sentReply({ runId: idA, approved: false });
		expect(sent).toContain("7f2c9a8b");
		expect(sent).not.toContain(idA);
	});
});

describe("waiting runs", () => {
	const proposal: ProposalView = { source: "kedb", knownErrorId: "ke-1", actionId: "rollback_last_deploy", overlap: { jaccard: 1, containment: 1 } };
	const kedb: GuardCheck = { phase: "kedb", name: "source", passed: true, detail: "kedb", createdAtMs: 0 };
	const passed: GuardCheck = { phase: "decide", name: "reversible", passed: true, detail: "reversible", createdAtMs: 1 };

	it("offers a run paused for a human, with only the checks that failed", () => {
		const run = projectRun("r-1", "waiting", [kedb, passed, SCOPE], proposal, 30);
		expect(waitingRunOf(run)).toEqual({ id: "r-1", actionId: "rollback_last_deploy", failedChecks: [SCOPE] });
	});

	it("offers no run that has already been answered or has ended", () => {
		const answered: GuardCheck = { phase: "approval", name: "human_approval", passed: true, detail: "oncall", createdAtMs: 2 };
		expect(waitingRunOf(projectRun("r-2", "running", [kedb, passed, SCOPE, answered], proposal, 30))).toBeNull();
		expect(waitingRunOf(projectRun("r-3", "complete", [kedb, passed, SCOPE], proposal, 30))).toBeNull();
	});
});
