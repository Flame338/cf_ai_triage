import type { ParseResult } from "../core/boundaries";

export async function readJson<T>(request: Request, decode: (value: unknown) => ParseResult<T>, options: { optional?: boolean } = {}): Promise<ParseResult<T>> {
	const text = await request.text();
	if (options.optional && text.trim() === "") return decode(undefined);
	try {
		return decode(JSON.parse(text));
	} catch {
		return { ok: false, error: "body must be JSON" };
	}
}
