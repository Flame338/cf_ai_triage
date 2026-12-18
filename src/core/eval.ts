import type { ActionId } from "./actions";
import { verifyCitations } from "./chat";
import { buildDiagnosisPrompt, diagnose, searchQueryFor, summarizeTelemetry, type ChatMessage, type Evidence, type ModelRunner, type Telemetry } from "./diagnosis";
import { expectedActionFor, type EvalCase } from "./eval-cases";
import { FAILURE_TYPES, type Document, type FailureType } from "./seed";
import { matchTemplates, templateSet, type KnownErrorTemplates, type Overlap } from "./templates";

export type PromptVariant = "default" | "strict_citations" | "compact";

export interface KedbThresholdResult {
	threshold: Overlap;
	tp: number;
	fp: number;
	fn: number;
	tn: number;
	precision: number;
	recall: number;
	f1: number;
	falseMatchRate: number;
}

export interface DiagnosisSuiteResult {
	label: string;
	variant: PromptVariant;
	totalCases: number;
	actionAccuracy: number;
	retryRate: number;
	citationFaithfulness: number;
	avgLatencyMs: number;
	totalNeurons: number;
	avgNeuronsPerIncident: number;
	passedCases: number;
}

export interface EvalReport {
	generatedAt: string;
	caseCount: number;
	kedbSweep: KedbThresholdResult[];
	diagnosisSuites: DiagnosisSuiteResult[];
}

const STRICT_CITATIONS_NOTE = "Cite only evidence IDs present in brackets above; if no retrieved evidence matches, set confidence <= 0.35.";
const STOPWORDS = new Set(["the", "and", "for", "from", "with", "that", "this", "are", "was", "not", "into", "when", "where", "after", "every", "which"]);
const DOC_CITE_RE = /\[((?:rb|pm)-[a-z0-9-]+(?:\s*,\s*(?:rb|pm)-[a-z0-9-]+)*)\]/gi;
const FAILURE_TYPE_RE = /"failureType":"([^"]+)"/;
const FIRST_DOC_RE = /\[((?:rb|pm)-[a-z0-9-]+)\]/;

export function buildVariantPrompt(telemetry: Telemetry, evidence: readonly Evidence[], variant: PromptVariant): ChatMessage[] {
	const docs = variant === "compact" ? evidence.map((e) => ({ ...e, snippet: e.snippet.slice(0, 180) })) : [...evidence];
	const messages = buildDiagnosisPrompt(telemetry, docs);
	if (variant === "strict_citations" && messages[0]?.role === "system") {
		messages[0] = { role: "system", content: `${messages[0].content}\n${STRICT_CITATIONS_NOTE}` };
	}
	return messages;
}

export function evaluateKedbThresholds(cases: readonly EvalCase[], baseline: readonly (KnownErrorTemplates & { actionId: ActionId })[], thresholds: readonly Overlap[]): KedbThresholdResult[] {
	return thresholds.map((threshold) => {
		let tp = 0, fp = 0, fn = 0, tn = 0;
		for (const c of cases) {
			const match = matchTemplates(templateSet(c.lines.map((l) => l.body)), baseline, threshold);
			if (c.expectKedbHit) {
				if (match.hit && match.entry.actionId === c.expectedAction) tp++;
				else if (match.hit) fp++;
				else fn++;
			} else if (match.hit) fp++;
			else tn++;
		}
		const precision = tp + fp === 0 ? 0 : tp / (tp + fp);
		const recall = tp + fn === 0 ? 0 : tp / (tp + fn);
		const f1 = precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall);
		const falseMatchRate = cases.length === 0 ? 0 : fp / cases.length;
		return { threshold, tp, fp, fn, tn, precision, recall, f1, falseMatchRate };
	});
}

function tokenize(text: string): string[] {
	return (text.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []).filter((t) => !STOPWORDS.has(t));
}

export function retrieveOfflineEvidence(query: string, corpus: readonly Document[], limit = 5): Evidence[] {
	const terms = [...new Set(tokenize(query))];
	if (terms.length === 0) return [];
	const scored: { doc: Document; score: number }[] = [];
	for (const doc of corpus) {
		if (doc.kind !== "runbook" && doc.kind !== "postmortem") continue;
		const titleCounts = new Map<string, number>();
		const bodyCounts = new Map<string, number>();
		for (const t of tokenize(doc.title)) titleCounts.set(t, (titleCounts.get(t) ?? 0) + 1);
		for (const t of tokenize(doc.body)) bodyCounts.set(t, (bodyCounts.get(t) ?? 0) + 1);
		let raw = 0;
		for (const term of terms) {
			const tf = (titleCounts.get(term) ?? 0) * 2 + (bodyCounts.get(term) ?? 0);
			if (tf > 0) raw += 1 + Math.log(tf);
		}
		if (raw === 0) continue;
		scored.push({ doc, score: raw * (doc.kind === "runbook" ? 1.5 : 1.0) });
	}
	scored.sort((a, b) => b.score - a.score || a.doc.id.localeCompare(b.doc.id));
	return scored.slice(0, limit).map(({ doc }) => ({ id: doc.id, kind: doc.kind, failureType: doc.failureType, title: doc.title, snippet: doc.body.slice(0, 480) }));
}

function citationsFaithful(text: string, evidence: readonly Evidence[]): boolean {
	const tokens = [...text.matchAll(DOC_CITE_RE)].map((m) => `[${m[1]}]`).join(" ");
	if (tokens === "") return true;
	return verifyCitations(tokens, evidence.map((e) => e.id)).droppedIds.length === 0;
}

export async function evaluateDiagnosisSuite(cases: readonly EvalCase[], corpus: readonly Document[], runner: ModelRunner, variant: PromptVariant, label: string): Promise<DiagnosisSuiteResult> {
	let actionHits = 0, retries = 0, faithfulCitations = 0, passedCases = 0, totalLatencyMs = 0, totalNeurons = 0;

	for (const c of cases) {
		const health: Telemetry["health"] = { status: "DEGRADED", failureType: c.failureType, startedAtMs: 0 };
		const telemetry = summarizeTelemetry(health, c.lines);
		const evidence = retrieveOfflineEvidence(searchQueryFor(telemetry), corpus);
		const prompt = buildVariantPrompt(telemetry, evidence, variant);
		const startMs = performance.now();
		const outcome = await diagnose(runner, prompt);
		totalLatencyMs += performance.now() - startMs;
		totalNeurons += outcome.neurons;
		if (outcome.attempts > 1) retries++;

		const actionOk = c.expectedAction !== null ? outcome.status === "proposed" && outcome.diagnosis.actionId === c.expectedAction : outcome.status === "needs_human";
		const citationOk = outcome.status === "needs_human" ? true : citationsFaithful(`${outcome.diagnosis.summary} ${outcome.diagnosis.rationale}`, evidence);

		if (actionOk) actionHits++;
		if (citationOk) faithfulCitations++;
		if (actionOk && citationOk) passedCases++;
	}

	const n = cases.length;
	return {
		label,
		variant,
		totalCases: n,
		actionAccuracy: n === 0 ? 0 : actionHits / n,
		retryRate: n === 0 ? 0 : retries / n,
		citationFaithfulness: n === 0 ? 0 : faithfulCitations / n,
		avgLatencyMs: n === 0 ? 0 : totalLatencyMs / n,
		totalNeurons,
		avgNeuronsPerIncident: n === 0 ? 0 : totalNeurons / n,
		passedCases,
	};
}

function extractFailureType(userPrompt: string): FailureType | null {
	const match = FAILURE_TYPE_RE.exec(userPrompt);
	if (match === null) return null;
	return FAILURE_TYPES.find((ft) => ft === match[1]) ?? null;
}

export function createOfflineMockRunner(mode: "accurate" | "retry_once" | "hallucinated_citation"): ModelRunner {
	return async (messages) => {
		if (mode === "retry_once" && messages.length <= 2) {
			return "{malformed json on first attempt";
		}
		const userPrompt = messages[1]?.content ?? "";
		const failureType = extractFailureType(userPrompt);
		if (failureType === null) {
			return "Cannot determine a safe remediation without a known failure signature or matching runbook.";
		}
		const actionId = expectedActionFor(failureType);
		const docsSection = userPrompt.split("Retrieved documents:")[1] ?? "";
		const firstDoc = FIRST_DOC_RE.exec(docsSection)?.[1] ?? `rb-${failureType.replaceAll("_", "-")}`;
		const citation = mode === "hallucinated_citation" ? "rb-nonexistent-ghost" : firstDoc;
		return JSON.stringify({
			actionId,
			confidence: 0.91,
			summary: `Service is experiencing ${failureType.replaceAll("_", " ")}.`,
			rootCause: `Logs indicate ${failureType.replaceAll("_", " ")} matching [${citation}].`,
			rationale: `Apply ${actionId} as documented in [${citation}].`,
		});
	};
}

export function formatEvalMarkdown(report: EvalReport): string {
	const lines: string[] = [
		"# Diagnosis & KEDB Eval Report",
		"",
		`Generated: ${report.generatedAt} | Cases: ${report.caseCount}`,
		"",
		"## KEDB Threshold Sweep",
		"",
		"| Jaccard | Containment | TP | FP | FN | TN | Precision | Recall | F1 | False Match Rate |",
		"| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
		...report.kedbSweep.map(
			(r) =>
				`| ${r.threshold.jaccard.toFixed(2)} | ${r.threshold.containment.toFixed(2)} | ${r.tp} | ${r.fp} | ${r.fn} | ${r.tn} | ${r.precision.toFixed(3)} | ${r.recall.toFixed(3)} | ${r.f1.toFixed(3)} | ${r.falseMatchRate.toFixed(3)} |`,
		),
		"",
		"## Diagnosis Suite Comparison",
		"",
		"| Suite | Variant | Cases | Passed | Action Accuracy | Retry Rate | Citation Faithfulness | Avg Latency (ms) | Total Neurons | Avg Neurons |",
		"| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
		...report.diagnosisSuites.map(
			(s) =>
				`| ${s.label} | ${s.variant} | ${s.totalCases} | ${s.passedCases} | ${s.actionAccuracy.toFixed(3)} | ${s.retryRate.toFixed(3)} | ${s.citationFaithfulness.toFixed(3)} | ${s.avgLatencyMs.toFixed(2)} | ${s.totalNeurons} | ${s.avgNeuronsPerIncident.toFixed(1)} |`,
		),
	];
	return `${lines.join("\n")}\n`;
}
