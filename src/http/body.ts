import type { ParseResult } from "../core/boundaries";

export async function readJson<T>(request: Request, decode: (value: unknown) => ParseResult<T>): Promise<ParseResult<T>> {
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return { ok: false, error: "body must be JSON" };
	}
	return decode(body);
}
