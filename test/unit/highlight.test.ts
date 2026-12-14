import { describe, expect, it } from "vitest";
import { highlightQuery } from "../../src/core/highlight";

describe("highlightQuery", () => {
	it("drops common words so snippets mark only the words that matter", () => {
		expect(highlightQuery("config.discount.toFixed is not a function")).toBe("config.discount.toFixed function");
		expect(highlightQuery("Did the fix work?")).toBe("fix work?");
	});

	it("keeps the query when every word is common", () => {
		expect(highlightQuery("is it the")).toBe("is it the");
	});
});
