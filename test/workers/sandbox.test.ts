import { SELF, env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { ConsoleState } from "../../src/index";
import { SESSION_COOKIE } from "../../src/http/session";
import type { SessionId } from "../../src/core/boundaries";
import { sandbox, sessionId, signed, visit } from "./session";

const BASE = "https://triage.test";
const A = sessionId("00000000-0000-4000-8000-00000000000a");
const B = sessionId("00000000-0000-4000-8000-00000000000b");
const C = sessionId("00000000-0000-4000-8000-00000000000c");

async function stateOf(sid: SessionId): Promise<ConsoleState> {
	return (await visit(`${BASE}/api/state`, undefined, sid)).json();
}

function sidIn(setCookie: string | null): string | null {
	return setCookie?.match(new RegExp(`${SESSION_COOKIE}=([0-9a-f-]{36})\\.`))?.[1] ?? null;
}

describe("visitor sandboxes", () => {
	it("keeps each sid's state, chat and kill switch to itself", async () => {
		expect((await visit(`${BASE}/api/chaos/oom_memory_leak`, { method: "POST" }, A)).status).toBe(200);
		expect((await visit(`${BASE}/api/kill-switch`, { method: "POST", body: JSON.stringify({ enabled: true }) }, A)).status).toBe(200);

		const a = await stateOf(A);
		const b = await stateOf(B);
		expect(a.health.status).toBe("DEGRADED");
		expect(a.killSwitch).toBe(true);
		expect(b.health.status).toBe("HEALTHY");
		expect(b.killSwitch).toBe(false);
		expect(b.logs).toEqual([]);
		expect(b.byKind.runbook).toBe(a.byKind.runbook);
		expect(b.byKind.runbook).toBeGreaterThan(0);

		expect((await visit(`${BASE}/api/reset`, { method: "POST" }, B)).status).toBe(200);
		expect((await stateOf(A)).health.status).toBe("DEGRADED");
	});

	it("mints a signed __Host- cookie for a visitor without one, and uses it from then on", async () => {
		const first = await SELF.fetch(`${BASE}/api/state`);
		expect(first.status).toBe(200);
		const cookie = first.headers.get("Set-Cookie");
		expect(cookie).toMatch(new RegExp(`^${SESSION_COOKIE}=`));
		expect(cookie).toContain("HttpOnly");
		expect(cookie).toContain("Secure");
		expect(cookie).toContain("SameSite=Lax");
		expect(cookie).toContain("Path=/");
		const sid = sidIn(cookie);
		expect(sid).not.toBeNull();

		const again = await SELF.fetch(`${BASE}/api/state`, { headers: { Cookie: cookie!.split(";")[0] } });
		expect(again.headers.get("Set-Cookie")).toBeNull();
	});

	it("ignores an unsigned, forged or header-supplied sandbox id and mints a fresh one", async () => {
		await visit(`${BASE}/api/chaos/db_pool_exhaustion`, { method: "POST" }, A);
		const valid = (await signed(`${BASE}/api/state`, undefined, A)).headers.get("Cookie")!;
		const mac = valid.slice(valid.indexOf(".") + 1);
		const attempts: Record<string, string>[] = [
			{ Cookie: `${SESSION_COOKIE}=${A}` },
			{ Cookie: `${SESSION_COOKIE}=${B}.${mac}` },
			{ Cookie: `${SESSION_COOKIE}=${A}.${mac.slice(0, -2)}AA` },
			{ Cookie: `triage_sid=${A}.${mac}` },
			{ "X-Sandbox-Id": A, "X-Triage-Sid": A },
		];
		for (const headers of attempts) {
			const res = await SELF.fetch(`${BASE}/api/state?sid=${A}&sandbox=${A}`, { headers });
			const minted = sidIn(res.headers.get("Set-Cookie"));
			expect(minted).not.toBeNull();
			expect(minted).not.toBe(A);
			expect(((await res.json()) as ConsoleState).health.status).toBe("HEALTHY");
		}
	});

	it("only lets the sandbox that started a run read or answer it, from the moment POST returns", async () => {
		const res = await visit(`${BASE}/api/remediations`, { method: "POST" }, C);
		expect(res.status).toBe(202);
		const { id } = (await res.json()) as { id: string };

		expect((await visit(`${BASE}/api/remediations/${id}`, undefined, A)).status).toBe(404);
		const answer = { method: "POST", body: JSON.stringify({ approved: true, by: "intruder" }) };
		expect((await visit(`${BASE}/api/remediations/${id}/approval`, answer, A)).status).toBe(404);
		expect(await sandbox(A).runStartedAt(id)).toBeNull();

		expect(await sandbox(C).runStartedAt(id)).toBeTypeOf("number");
		expect((await visit(`${BASE}/api/remediations/${id}`, undefined, C)).status).toBe(200);
	});

	it("answers 404 to a run id the Workflows binding knows but this sandbox never recorded", async () => {
		await env.REMEDIATION_WORKFLOW.create({ id: "unrecorded-1", params: { sandbox: C } });
		expect((await visit(`${BASE}/api/remediations/unrecorded-1`, undefined, C)).status).toBe(404);
	});
});
