import { describe, expect, it } from "vitest";
import { decodeChatStreamRequest } from "../../src/core/boundaries";

const user = (text: string) => ({ id: "u", role: "user", parts: [{ type: "text", text }] });

describe("decodeChatStreamRequest", () => {
	it("reads the text of the last user message and the optional approver", () => {
		const body = { id: "c", trigger: "submit-message", messages: [user("old"), { id: "a", role: "assistant", parts: [{ type: "text", text: "reply" }] }, user("  what now?  ")], approver: "ada" };
		expect(decodeChatStreamRequest(body)).toEqual({ ok: true, value: { message: "what now?", approver: "ada" } });
		expect(decodeChatStreamRequest({ messages: [user("hi")] })).toEqual({ ok: true, value: { message: "hi", approver: null } });
	});

	it("joins text parts and ignores other parts", () => {
		const parts = [{ type: "text", text: "a" }, { type: "data-grounding", data: {} }, { type: "text", text: "b" }];
		expect(decodeChatStreamRequest({ messages: [{ role: "user", parts }] })).toMatchObject({ ok: true, value: { message: "ab" } });
	});

	it("rejects bodies without a usable user message or with a bad approver", () => {
		for (const body of [undefined, {}, { messages: {} }, { messages: [] }, { messages: [{ role: "assistant", parts: [] }] }, { messages: [user("   ")] }, { messages: [user("hi")], approver: 3 }]) {
			expect(decodeChatStreamRequest(body).ok, JSON.stringify(body)).toBe(false);
		}
	});
});
