import { ACTION_IDS, ACTIONS } from "./actions";
import { aiResponseField, decodeDiagnosis, MAX_QUERY_LENGTH, parseAiJson, type Diagnosis } from "./boundaries";
import type { Health } from "./chaos";
import type { LogLine } from "./chaos";
import type { FailureType, Kind } from "./seed";
import { templateSet } from "./templates";

const DIAGNOSE_MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";

/** What collect-telemetry hands to the later steps; small enough to store as a step result. */
export interface Telemetry {
	health: Health;
	lineCount: number;
	levels: Record<string, number>;
	/** Services with WARN or ERROR lines, most first. */
	services: string[];
	/** The newest WARN and ERROR messages, without their timestamps. */
	samples: string[];
	/** The distinct templates of every WARN and ERROR line in the incident, not just the samples; the KEDB fingerprint. */
	templates: string[];
}

export interface Evidence {
	id: string;
	kind: Kind;
	failureType: FailureType | null;
	title: string;
	snippet: string;
}

export interface ChatMessage {
	role: "system" | "user" | "assistant";
	content: string;
}

/** One call to the model; returns the raw reply (a string, or an object in JSON mode). */
export type ModelRunner = (messages: ChatMessage[]) => Promise<unknown>;

export type DiagnoseOutcome =
	| { status: "proposed"; diagnosis: Diagnosis; attempts: number }
	| { status: "needs_human"; actionId: null; reason: string; attempts: number; errors: string[] };

const MAX_SAMPLES = 12;
const MAX_SAMPLE_LENGTH = 200;
const MAX_ATTEMPTS = 2;
export const DIAGNOSE_MAX_TOKENS = 512;
const MAX_ECHO_LENGTH = 1_500;

export function summarizeTelemetry(health: Health, lines: LogLine[]): Telemetry {
	const levels: Record<string, number> = {};
	const byService = new Map<string, number>();
	const samples: string[] = [];
	for (let i = lines.length - 1; i >= 0; i--) {
		const [service = "unknown", level = "INFO"] = lines[i].title.split(" ");
		levels[level] = (levels[level] ?? 0) + 1;
		if (level === "INFO") continue;
		byService.set(service, (byService.get(service) ?? 0) + 1);
		if (samples.length < MAX_SAMPLES) {
			samples.push(lines[i].body.replace(/^\S+ \S+ /, "").slice(0, MAX_SAMPLE_LENGTH));
		}
	}
	const services = [...byService].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([s]) => s);
	return { health, lineCount: lines.length, levels, services, samples, templates: templateSet(lines.map((line) => line.body)) };
}

/** A keyword query from the sampled messages: distinct words, no numbers, within the search limit. */
export function searchQueryFor(telemetry: Telemetry): string {
	const seen = new Set<string>();
	let query = "";
	for (const sample of telemetry.samples) {
		for (const word of sample.toLowerCase().match(/[a-z][a-z_]{3,}/g) ?? []) {
			if (seen.has(word) || query.length + word.length + 1 > MAX_QUERY_LENGTH) continue;
			seen.add(word);
			query = query === "" ? word : `${query} ${word}`;
		}
	}
	return query;
}

const DIAGNOSIS_JSON_SCHEMA = {
	type: "object",
	properties: {
		actionId: { type: "string", enum: ACTION_IDS },
		confidence: { type: "number", minimum: 0, maximum: 1 },
		summary: { type: "string", minLength: 1 },
		rootCause: { type: "string", minLength: 1 },
		rationale: { type: "string", minLength: 1 },
	},
	required: ["actionId", "confidence", "summary", "rootCause", "rationale"],
	additionalProperties: false,
} as const;

export function buildDiagnosisPrompt(telemetry: Telemetry, evidence: Evidence[]): ChatMessage[] {
	const actions = ACTION_IDS.map((id) => `- ${id}: ${ACTIONS[id].label}`).join("\n");
	const docs = evidence.map((e) => `[${e.id}] (${e.kind}) ${e.title}\n${e.snippet}`).join("\n\n");
	return [
		{
			role: "system",
			content:
				"You are the incident commander for a production web service. Diagnose the incident from the telemetry and the retrieved runbooks and postmortems, " +
				"then propose exactly one remediation. actionId must be one of these ids:\n" +
				actions +
				"\nconfidence is your probability, from 0 to 1, that the action resolves the incident. " +
				"summary is one sentence on what users see, rootCause names the most likely cause, " +
				"rationale is one or two sentences on which log evidence points to that cause and why the action fixes it, naming the supporting documents by id in square brackets. " +
				"Reply with only a JSON object with the keys actionId, confidence, summary, rootCause and rationale.",
		},
		{
			role: "user",
			content: `Telemetry:\n${JSON.stringify(telemetry)}\n\nRetrieved documents:\n${docs || "(none)"}`,
		},
	];
}

/**
 * Asks the model for a diagnosis and validates it. A rejected reply is sent back once with the error;
 * if the second reply fails too, no action is proposed and a human is asked. Errors thrown by the
 * runner (network, quota) propagate so the workflow step can retry them.
 */
export async function diagnose(run: ModelRunner, messages: ChatMessage[]): Promise<DiagnoseOutcome> {
	const conversation = [...messages];
	const errors: string[] = [];
	for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
		const raw = await run(conversation);
		const parsed = parseAiJson(raw, decodeDiagnosis);
		if (parsed.ok) {
			return { status: "proposed", diagnosis: parsed.value, attempts: attempt };
		}
		errors.push(parsed.error);
		conversation.push(
			{ role: "assistant", content: echo(raw) },
			{ role: "user", content: `That reply was rejected: ${parsed.error}. Reply again with only the JSON object, using one of the listed actionId values.` },
		);
	}
	return needsHuman(`the model gave no valid diagnosis in ${MAX_ATTEMPTS} attempts`, MAX_ATTEMPTS, errors);
}

export function needsHuman(reason: string, attempts: number, errors: string[]): DiagnoseOutcome {
	return { status: "needs_human", actionId: null, reason, attempts, errors };
}

/** Workers AI runner in JSON mode, constrained by DIAGNOSIS_JSON_SCHEMA. */
export function workersAiRunner(ai: Ai): ModelRunner {
	return async (messages) =>
		aiResponseField(
			await ai.run(DIAGNOSE_MODEL, {
				messages,
				response_format: { type: "json_schema", json_schema: DIAGNOSIS_JSON_SCHEMA },
				max_tokens: DIAGNOSE_MAX_TOKENS,
				temperature: 0.2,
			}),
		);
}

function echo(raw: unknown): string {
	const text = typeof raw === "string" ? raw : (JSON.stringify(raw) ?? String(raw));
	return text.slice(0, MAX_ECHO_LENGTH);
}
