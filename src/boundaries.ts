import { HEALTH_STATUSES, type HealthStatus } from "./chaos";
import { FAILURE_TYPES, KINDS, type FailureType, type Kind } from "./seed";

export const MAX_QUERY_LENGTH = 256;
export const DEFAULT_LIMIT = 5;
export const MAX_LIMIT = 20;

export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string };

export interface SearchQuery {
	query: string;
	limit: number;
	kind: Kind | null;
}

export function isKind(value: unknown): value is Kind {
	return typeof value === "string" && KINDS.some((k) => k === value);
}

export function isFailureType(value: unknown): value is FailureType {
	return typeof value === "string" && FAILURE_TYPES.some((f) => f === value);
}

export function isHealthStatus(value: unknown): value is HealthStatus {
	return typeof value === "string" && HEALTH_STATUSES.some((s) => s === value);
}

export function parseSearchQuery(params: URLSearchParams): ParseResult<SearchQuery> {
	const query = (params.get("q") ?? "").trim();
	if (query === "") {
		return { ok: false, error: "q is required" };
	}
	if (query.length > MAX_QUERY_LENGTH) {
		return { ok: false, error: `q is longer than ${MAX_QUERY_LENGTH} characters` };
	}

	const limitParam = params.get("limit");
	const limit = limitParam === null ? DEFAULT_LIMIT : Number(limitParam);
	if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
		return { ok: false, error: `limit must be an integer from 1 to ${MAX_LIMIT}` };
	}

	const kindParam = params.get("kind");
	if (kindParam === null) {
		return { ok: true, value: { query, limit, kind: null } };
	}
	if (!isKind(kindParam)) {
		return { ok: false, error: `kind must be one of ${KINDS.join(", ")}` };
	}
	return { ok: true, value: { query, limit, kind: kindParam } };
}

export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Decodes a Workers AI response (JSON string or object) at the model boundary.
 * Strips optional markdown code fences before JSON.parse so callers receive typed values.
 */
export function parseAiJson<T>(raw: unknown, decode: (value: unknown) => ParseResult<T>): ParseResult<T> {
	let parsed: unknown = raw;
	if (typeof raw === "string") {
		const trimmed = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
		try {
			parsed = JSON.parse(trimmed);
		} catch (error) {
			const detail = error instanceof Error ? error.message : String(error);
			return { ok: false, error: `invalid JSON from AI boundary: ${detail}` };
		}
	}
	return decode(parsed);
}
