import { ACTION_IDS, isActionId, type ActionId } from "./actions";
import { HEALTH_STATUSES, POST_ACTION_SCENARIOS, VERDICTS, type HealthStatus, type PostActionScenario, type Verdict } from "./chaos";
import type { ProposalView } from "./console";
import type { Evidence } from "./diagnosis";
import { FAILURE_TYPES, KINDS, type FailureType, type Kind } from "./seed";
import { KNOWN_ERROR_STATUSES, type KnownErrorStatus } from "./templates";

export const MAX_QUERY_LENGTH = 256;
const DEFAULT_LIMIT = 5;
const MAX_LIMIT = 20;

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

export function isVerdict(value: unknown): value is Verdict {
	return typeof value === "string" && VERDICTS.some((v) => v === value);
}

export function isKnownErrorStatus(value: unknown): value is KnownErrorStatus {
	return typeof value === "string" && KNOWN_ERROR_STATUSES.some((s) => s === value);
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

/** Strings from the model are cut to this length so workflow step results stay small. */
const MAX_DIAGNOSIS_FIELD = 600;

export interface Diagnosis {
	actionId: ActionId;
	/** The model's own estimate, from 0 to 1. */
	confidence: number;
	summary: string;
	rootCause: string;
	rationale: string;
}

const DIAGNOSIS_TEXT_FIELDS = ["summary", "rootCause", "rationale"] as const;

/** Validates a parsed llama-diagnose reply: known actionId, confidence from 0 to 1, non-empty text fields. */
export function decodeDiagnosis(value: unknown): ParseResult<Diagnosis> {
	if (!isRecord(value)) {
		return { ok: false, error: "expected a JSON object" };
	}
	if (!isActionId(value.actionId)) {
		return { ok: false, error: `actionId ${JSON.stringify(value.actionId)} is not one of ${ACTION_IDS.join(", ")}` };
	}
	const confidence = value.confidence;
	if (typeof confidence !== "number" || !Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
		return { ok: false, error: `confidence must be a number from 0 to 1, got ${JSON.stringify(confidence)}` };
	}
	const text: Record<(typeof DIAGNOSIS_TEXT_FIELDS)[number], string> = { summary: "", rootCause: "", rationale: "" };
	for (const field of DIAGNOSIS_TEXT_FIELDS) {
		const raw = value[field];
		if (typeof raw !== "string" || raw.trim() === "") {
			return { ok: false, error: `${field} must be a non-empty string` };
		}
		text[field] = raw.trim().slice(0, MAX_DIAGNOSIS_FIELD);
	}
	return { ok: true, value: { actionId: value.actionId, confidence, ...text } };
}

/** Workers AI text models wrap their output as { response }; JSON mode may hand back an object there instead of a string. */
export function aiResponseField(output: unknown): unknown {
	return isRecord(output) ? output.response : undefined;
}

const MAX_APPROVER_LENGTH = 64;

/** The payload of a human approval event, from POST /api/remediations/:id/approval or a direct sendEvent. */
export interface ApprovalAnswer {
	approved: boolean;
	by: string;
}

export function decodeApprovalAnswer(value: unknown): ParseResult<ApprovalAnswer> {
	if (!isRecord(value)) {
		return { ok: false, error: "expected a JSON object" };
	}
	if (typeof value.approved !== "boolean") {
		return { ok: false, error: "approved must be true or false" };
	}
	const by = typeof value.by === "string" ? value.by.trim() : "";
	if (by === "" || by.length > MAX_APPROVER_LENGTH) {
		return { ok: false, error: `by must name the approver in 1 to ${MAX_APPROVER_LENGTH} characters` };
	}
	return { ok: true, value: { approved: value.approved, by } };
}

export function decodeKillSwitch(value: unknown): ParseResult<{ enabled: boolean }> {
	if (!isRecord(value) || typeof value.enabled !== "boolean") {
		return { ok: false, error: "expected { \"enabled\": true | false }" };
	}
	return { ok: true, value: { enabled: value.enabled } };
}

/** What a visitor may choose when starting a run. The sandbox never comes from the request body. */
export interface RemediationRequest {
	/** What the simulated system does after the fix; see buildPostActionLines. */
	scenario: PostActionScenario;
}

/** Workflow params: the visitor's choice plus the sandbox the run reads from and writes back to. */
export interface RemediationParams extends RemediationRequest {
	sandbox: string;
}

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** A sandbox id is a lowercase v4 UUID, as crypto.randomUUID() mints it. */
export function isSessionId(value: unknown): value is string {
	return typeof value === "string" && SESSION_ID.test(value);
}

/** The body of POST /api/remediations. A missing scenario means the fix heals. */
export function decodeRemediationRequest(value: unknown): ParseResult<RemediationRequest> {
	if (value === undefined || value === null) return { ok: true, value: { scenario: "heals" } };
	if (!isRecord(value)) return { ok: false, error: "expected a JSON object" };
	if (value.scenario === undefined) return { ok: true, value: { scenario: "heals" } };
	const scenario = POST_ACTION_SCENARIOS.find((s) => s === value.scenario);
	if (scenario === undefined) return { ok: false, error: `scenario must be one of ${POST_ACTION_SCENARIOS.join(", ")}` };
	return { ok: true, value: { scenario } };
}

/** Workflow params, decoded again in run() since a direct create can pass anything. A run without a sandbox has nowhere to write. */
export function decodeRemediationParams(value: unknown): ParseResult<RemediationParams> {
	if (!isRecord(value) || !isSessionId(value.sandbox)) return { ok: false, error: "sandbox must be a session id" };
	const request = decodeRemediationRequest({ scenario: value.scenario });
	if (!request.ok) return request;
	return { ok: true, value: { ...request.value, sandbox: value.sandbox } };
}

/** The AI_DAILY_NEURONS var: a positive whole number of estimated neurons per UTC day. */
export function decodeDailyNeurons(value: unknown): ParseResult<number> {
	const neurons = typeof value === "string" && value.trim() !== "" ? Number(value) : Number.NaN;
	if (!Number.isInteger(neurons) || neurons < 1) return { ok: false, error: `AI_DAILY_NEURONS must be a positive whole number, got ${JSON.stringify(value)}` };
	return { ok: true, value: neurons };
}

export const DEFAULT_STABILIZATION_SECONDS = 30;
const MAX_STABILIZATION_SECONDS = 3_600;

/** The VERIFY_STABILIZATION_SECONDS var: whole seconds from 0 to an hour. */
export function decodeStabilizationSeconds(value: unknown): ParseResult<number> {
	const seconds = typeof value === "string" && value.trim() !== "" ? Number(value) : typeof value === "number" ? value : Number.NaN;
	if (!Number.isInteger(seconds) || seconds < 0 || seconds > MAX_STABILIZATION_SECONDS) {
		return { ok: false, error: `VERIFY_STABILIZATION_SECONDS must be a whole number of seconds from 0 to ${MAX_STABILIZATION_SECONDS}, got ${JSON.stringify(value)}` };
	}
	return { ok: true, value: seconds };
}

const MAX_CHAT_MESSAGE_LENGTH = 500;

/** The body of POST /api/chat. */
/** The body of POST /api/chat. `approver` names who signs a "confirm"; without it chat signs as itself. */
export function decodeChatRequest(value: unknown): ParseResult<{ message: string; approver: string | null }> {
	const message = isRecord(value) && typeof value.message === "string" ? value.message.trim() : "";
	if (message === "" || message.length > MAX_CHAT_MESSAGE_LENGTH) {
		return { ok: false, error: `message must be a string of 1 to ${MAX_CHAT_MESSAGE_LENGTH} characters` };
	}
	if (!isRecord(value) || value.approver === undefined) return { ok: true, value: { message, approver: null } };
	const approver = typeof value.approver === "string" ? value.approver.trim() : "";
	if (approver === "" || approver.length > MAX_APPROVER_LENGTH) {
		return { ok: false, error: `approver must be 1 to ${MAX_APPROVER_LENGTH} characters` };
	}
	return { ok: true, value: { message, approver } };
}

/**
 * The body of POST /api/chat/stream: what the AI SDK chat transport sends ({ id, messages, trigger }) plus an optional approver.
 * Only the text of the last user message counts; the conversation itself lives in the Durable Object.
 */
export function decodeChatStreamRequest(value: unknown): ParseResult<{ message: string; approver: string | null }> {
	if (!isRecord(value) || !Array.isArray(value.messages)) return { ok: false, error: "messages must be an array of UI messages" };
	const last = value.messages.findLast((m): boolean => isRecord(m) && m.role === "user");
	const parts: unknown[] = isRecord(last) && Array.isArray(last.parts) ? last.parts : [];
	const message = parts.map((part) => (isRecord(part) && part.type === "text" && typeof part.text === "string" ? part.text : "")).join("");
	return decodeChatRequest({ message, approver: value.approver ?? undefined });
}

/** A text-mode model reply: a non-empty string. */
export function decodeModelText(raw: unknown): ParseResult<string> {
	if (typeof raw !== "string" || raw.trim() === "") return { ok: false, error: "the model returned no text" };
	return { ok: true, value: raw };
}

/** The cited_ids column: a JSON array of document ids; anything else reads as no citations. */
function parseJsonArray(column: string): unknown[] {
	try {
		const parsed: unknown = JSON.parse(column);
		return Array.isArray(parsed) ? parsed : [];
	} catch {
		return [];
	}
}

export function decodeCitedIds(column: string): string[] {
	return parseJsonArray(column).filter((id): id is string => typeof id === "string");
}

export function decodeSources(column: string): Evidence[] {
	const sources: Evidence[] = [];
	for (const item of parseJsonArray(column)) {
		if (!isRecord(item) || typeof item.id !== "string" || !isKind(item.kind) || typeof item.title !== "string" || typeof item.snippet !== "string") continue;
		sources.push({ id: item.id, kind: item.kind, failureType: isFailureType(item.failureType) ? item.failureType : null, title: item.title, snippet: item.snippet });
	}
	return sources;
}

function stringArray(value: unknown): string[] | null {
	return Array.isArray(value) && value.every((v): v is string => typeof v === "string") ? value : null;
}

/** The run_proposals column: JSON written by this Worker, decoded again because the schema is the only thing that vouches for it. */
export function decodeProposalView(value: unknown): ParseResult<ProposalView> {
	if (!isRecord(value)) return { ok: false, error: "expected a JSON object" };
	if (value.source === "kedb") {
		const { knownErrorId, actionId, overlap } = value;
		if (typeof knownErrorId !== "string" || knownErrorId === "") return { ok: false, error: "knownErrorId must be a non-empty string" };
		if (!isActionId(actionId)) return { ok: false, error: `actionId ${JSON.stringify(actionId)} is not one of ${ACTION_IDS.join(", ")}` };
		if (!isRecord(overlap) || typeof overlap.jaccard !== "number" || typeof overlap.containment !== "number") return { ok: false, error: "overlap must hold numeric jaccard and containment" };
		return { ok: true, value: { source: "kedb", knownErrorId, actionId, overlap: { jaccard: overlap.jaccard, containment: overlap.containment } } };
	}
	if (value.source !== "llama") return { ok: false, error: `source must be "kedb" or "llama", got ${JSON.stringify(value.source)}` };
	const evidence = stringArray(value.evidence);
	if (typeof value.query !== "string" || evidence === null) return { ok: false, error: "query must be a string and evidence an array of strings" };
	const { outcome } = value;
	if (!isRecord(outcome) || typeof outcome.attempts !== "number") return { ok: false, error: "outcome must hold a numeric attempts" };
	const { attempts } = outcome;
	if (outcome.status === "needs_human") {
		const errors = stringArray(outcome.errors);
		if (typeof outcome.reason !== "string" || errors === null) return { ok: false, error: "needs_human outcome must hold a reason string and an errors array of strings" };
		return { ok: true, value: { source: "llama", query: value.query, evidence, outcome: { status: "needs_human", reason: outcome.reason, errors, attempts } } };
	}
	if (outcome.status !== "proposed") return { ok: false, error: `outcome.status must be "proposed" or "needs_human", got ${JSON.stringify(outcome.status)}` };
	const { actionId, confidence, summary, rootCause, rationale } = outcome;
	if (!isActionId(actionId)) return { ok: false, error: `actionId ${JSON.stringify(actionId)} is not one of ${ACTION_IDS.join(", ")}` };
	if (typeof confidence !== "number" || !Number.isFinite(confidence) || confidence < 0 || confidence > 1) return { ok: false, error: `confidence must be a number from 0 to 1, got ${JSON.stringify(confidence)}` };
	if (typeof summary !== "string" || typeof rootCause !== "string" || typeof rationale !== "string") return { ok: false, error: "summary, rootCause and rationale must be strings" };
	return { ok: true, value: { source: "llama", query: value.query, evidence, outcome: { status: "proposed", actionId, summary, rootCause, rationale, confidence, attempts } } };
}
