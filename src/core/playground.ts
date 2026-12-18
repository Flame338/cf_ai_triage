import { isFailureType, isRecord, type ParseResult } from "./boundaries";
import { burstIdPrefix } from "./chaos";
import type { Document, FailureType } from "./seed";
import { matchTemplates, templateSet, type KnownErrorTemplates, type TemplateMatch } from "./templates";

export const CUSTOM_RUNBOOK_PREFIX = "rb-custom-";
export const CUSTOM_RUNBOOK_ID = /^rb-custom-[a-z0-9][a-z0-9-]{0,47}$/;
export const MAX_CUSTOM_RUNBOOKS = 10;
export const MAX_RUNBOOK_TITLE = 120;
export const MAX_RUNBOOK_BODY = 4_000;
export const MAX_CUSTOM_BURST_LINES = 20;
export const MAX_CUSTOM_LINE_LENGTH = 300;
export const MAX_SERVICE_NAME = 40;

const DEFAULT_SERVICE_NAME = "custom-service";
const SERVICE_NAME = /^[a-z0-9][a-z0-9._-]*$/i;
const MAX_ID_REST = 48;

export function isCustomRunbookId(id: string): boolean {
	return CUSTOM_RUNBOOK_ID.test(id);
}

export function slugifyRunbookId(title: string, suffix: string): string {
	const cleanSuffix =
		suffix
			.toLowerCase()
			.replace(/[^a-z0-9-]/g, "")
			.replace(/^-+|-+$/g, "") || "0";
	const words = title.toLowerCase().match(/[a-z0-9]+/g);
	const base = words ? words.join("-") : "runbook";
	const maxSlug = Math.max(1, MAX_ID_REST - cleanSuffix.length - 1);
	const slug = base.slice(0, maxSlug).replace(/-+$/, "") || "runbook".slice(0, maxSlug);
	return `${CUSTOM_RUNBOOK_PREFIX}${slug}-${cleanSuffix}`;
}

function decodeOptionalFailureType(value: unknown): ParseResult<FailureType | null> {
	if (value === undefined || value === null || value === "") return { ok: true, value: null };
	if (!isFailureType(value)) return { ok: false, error: "failureType must be a known failure type or null" };
	return { ok: true, value };
}

export interface RunbookInput {
	title: string;
	body: string;
	failureType: FailureType | null;
}

export function decodeRunbookInput(value: unknown): ParseResult<RunbookInput> {
	if (!isRecord(value)) return { ok: false, error: "expected a JSON object" };
	const title = typeof value.title === "string" ? value.title.trim() : "";
	if (title === "" || title.length > MAX_RUNBOOK_TITLE) {
		return { ok: false, error: `title must be 1 to ${MAX_RUNBOOK_TITLE} characters` };
	}
	const body = typeof value.body === "string" ? value.body.trim() : "";
	if (body === "" || body.length > MAX_RUNBOOK_BODY) {
		return { ok: false, error: `body must be 1 to ${MAX_RUNBOOK_BODY} characters` };
	}
	const failureType = decodeOptionalFailureType(value.failureType);
	if (!failureType.ok) return failureType;
	return { ok: true, value: { title, body, failureType: failureType.value } };
}

export interface CustomBurstInput {
	service: string;
	lines: string[];
	failureType: FailureType | null;
}

export function decodeCustomBurstInput(value: unknown): ParseResult<CustomBurstInput> {
	if (!isRecord(value)) return { ok: false, error: "expected a JSON object" };
	let service = DEFAULT_SERVICE_NAME;
	if (value.service !== undefined && value.service !== null) {
		if (typeof value.service !== "string") return { ok: false, error: "service must be a string" };
		service = value.service.trim();
		if (service === "" || service.length > MAX_SERVICE_NAME || !SERVICE_NAME.test(service)) {
			return { ok: false, error: `service must be 1 to ${MAX_SERVICE_NAME} characters matching ${SERVICE_NAME.source}` };
		}
	}
	if (!Array.isArray(value.lines) || value.lines.length === 0 || value.lines.length > MAX_CUSTOM_BURST_LINES) {
		return { ok: false, error: `lines must contain 1 to ${MAX_CUSTOM_BURST_LINES} non-blank strings` };
	}
	const lines: string[] = [];
	for (const entry of value.lines) {
		if (typeof entry !== "string") return { ok: false, error: "each log line must be a string" };
		const trimmed = entry.trim();
		if (trimmed === "" || trimmed.length > MAX_CUSTOM_LINE_LENGTH) {
			return { ok: false, error: `each log line must be 1 to ${MAX_CUSTOM_LINE_LENGTH} characters` };
		}
		lines.push(trimmed);
	}
	const failureType = decodeOptionalFailureType(value.failureType);
	if (!failureType.ok) return failureType;
	return { ok: true, value: { service, lines, failureType: failureType.value } };
}

function toLogLevel(raw: string): "INFO" | "WARN" | "ERROR" {
	if (raw === "INFO") return "INFO";
	if (raw === "WARN") return "WARN";
	return "ERROR";
}

export function normalizeCustomLogLine(raw: string, service: string, atMs: number): { level: "INFO" | "WARN" | "ERROR"; title: string; body: string } {
	const withTs = /^\S+\s+(INFO|WARN|ERROR)\s+(.+)$/.exec(raw);
	if (withTs !== null) {
		const level = toLogLevel(withTs[1]);
		return { level, title: `${service} ${level}`, body: raw };
	}
	const withLevel = /^(INFO|WARN|ERROR)\s+(.+)$/.exec(raw);
	if (withLevel !== null) {
		const level = toLogLevel(withLevel[1]);
		return { level, title: `${service} ${level}`, body: `${new Date(atMs).toISOString()} ${raw}` };
	}
	return { level: "ERROR", title: `${service} ERROR`, body: `${new Date(atMs).toISOString()} ERROR ${raw}` };
}

export function buildCustomBurstDocs(input: CustomBurstInput, burst: number, nowMs: number): Document[] {
	const prefix = burstIdPrefix(burst);
	return input.lines.map((line, i) => {
		const createdAtMs = nowMs + i;
		const normalized = normalizeCustomLogLine(line, input.service, createdAtMs);
		return {
			id: `${prefix}${String(i + 1).padStart(2, "0")}`,
			kind: "log",
			failureType: input.failureType,
			title: normalized.title,
			body: normalized.body,
			createdAtMs,
		};
	});
}

export interface TemplatePreview {
	normalizedLines: string[];
	templates: string[];
	match: TemplateMatch<KnownErrorTemplates>;
}

export function previewCustomBurst(input: CustomBurstInput, entries: readonly KnownErrorTemplates[], nowMs: number): TemplatePreview {
	const normalizedLines = input.lines.map((line, i) => normalizeCustomLogLine(line, input.service, nowMs + i).body);
	const templates = templateSet(normalizedLines);
	const slimEntries = entries.map(({ id, templates: entryTemplates }) => ({ id, templates: entryTemplates }));
	return { normalizedLines, templates, match: matchTemplates(templates, slimEntries) };
}
