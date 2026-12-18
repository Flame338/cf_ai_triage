import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { isRecord } from "../src/core/boundaries";
import { estimateNeurons } from "../src/core/budget";
import { DIAGNOSE_MAX_TOKENS, type ChatMessage, type ModelRunner } from "../src/core/diagnosis";
import {
	createOfflineMockRunner,
	evaluateDiagnosisSuite,
	evaluateKedbThresholds,
	formatEvalMarkdown,
	type DiagnosisSuiteResult,
	type EvalReport,
	type PromptVariant,
} from "../src/core/eval";
import { buildBaselineKedb, buildEvalCases } from "../src/core/eval-cases";
import { buildCorpus } from "../src/core/real-target";
import type { Overlap } from "../src/core/templates";

const DEFAULT_MODELS = ["@cf/meta/llama-3.3-70b-instruct-fp8-fast"];
const DEFAULT_NEURON_CAP = 5_000;
const KEDB_THRESHOLDS: readonly Overlap[] = [
	{ jaccard: 0.2, containment: 0.4 },
	{ jaccard: 0.3, containment: 0.5 },
	{ jaccard: 0.4, containment: 0.6 },
	{ jaccard: 0.5, containment: 0.7 },
	{ jaccard: 0.6, containment: 0.8 },
];
const PROMPT_VARIANTS: readonly PromptVariant[] = ["default", "strict_citations", "compact"];
const OFFLINE_MODES = ["accurate", "retry_once", "hallucinated_citation"] as const;

interface CliOptions {
	json: boolean;
	out: string | null;
	live: boolean;
	models: string[];
	neuronCap: number;
}

class NeuronCapError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "NeuronCapError";
	}
}

function parseArgs(argv: readonly string[]): CliOptions {
	let json = false;
	let out: string | null = null;
	let live = false;
	let models = [...DEFAULT_MODELS];
	let neuronCap = DEFAULT_NEURON_CAP;

	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === "--json") {
			json = true;
		} else if (arg === "--live") {
			live = true;
		} else if (arg === "--out") {
			const val = argv[++i];
			if (!val) throw new Error("--out requires a file path");
			out = val;
		} else if (arg === "--models") {
			const val = argv[++i];
			if (!val) throw new Error("--models requires a comma-separated list");
			models = val
				.split(",")
				.map((m) => m.trim())
				.filter((m) => m !== "");
			if (models.length === 0) throw new Error("--models must specify at least one model");
		} else if (arg === "--neuron-cap") {
			const raw = argv[++i];
			const n = Number(raw);
			if (!Number.isInteger(n) || n < 1) throw new Error(`--neuron-cap must be a positive integer, got ${raw ?? "(missing)"}`);
			neuronCap = n;
		} else {
			throw new Error(`Unknown argument: ${arg}`);
		}
	}
	return { json, out, live, models, neuronCap };
}

function createLiveRunner(
	accountId: string,
	apiToken: string,
	model: string,
	state: { neurons: number; cap: number },
): ModelRunner {
	const url = `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${model}`;
	return async (messages: ChatMessage[]) => {
		const next = estimateNeurons(messages, DIAGNOSE_MAX_TOKENS);
		if (state.neurons + next > state.cap) {
			throw new NeuronCapError(`Stopping before ${model} call: ${state.neurons + next} neurons would exceed cap ${state.cap}`);
		}
		state.neurons += next;
		const res = await fetch(url, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${apiToken}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({
				messages,
				max_tokens: DIAGNOSE_MAX_TOKENS,
				temperature: 0.2,
			}),
		});
		const payload: unknown = await res.json();
		if (!res.ok) {
			throw new Error(`Workers AI error (${res.status}) for ${model}: ${JSON.stringify(payload)}`);
		}
		if (isRecord(payload) && isRecord(payload.result)) {
			return payload.result.response;
		}
		return undefined;
	};
}

async function main(): Promise<void> {
	const opts = parseArgs(process.argv.slice(2));
	const cases = buildEvalCases();
	const baseline = buildBaselineKedb(cases);
	const kedbSweep = evaluateKedbThresholds(cases, baseline, KEDB_THRESHOLDS);
	const corpus = buildCorpus();
	const diagnosisSuites: DiagnosisSuiteResult[] = [];

	if (opts.live) {
		const accountId = process.env.CLOUDFLARE_ACCOUNT_ID?.trim() ?? "";
		const apiToken = process.env.CLOUDFLARE_API_TOKEN?.trim() ?? "";
		if (!accountId || !apiToken) {
			console.error("Error: --live mode requires CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN environment variables.");
			process.exit(1);
		}
		const state = { neurons: 0, cap: opts.neuronCap };
		try {
			for (const model of opts.models) {
				const runner = createLiveRunner(accountId, apiToken, model, state);
				for (const variant of PROMPT_VARIANTS) {
					diagnosisSuites.push(await evaluateDiagnosisSuite(cases, corpus, runner, variant, model));
				}
			}
		} catch (error) {
			if (error instanceof NeuronCapError) {
				console.error(`Warning: ${error.message}`);
			} else {
				throw error;
			}
		}
	} else {
		for (const mode of OFFLINE_MODES) {
			const runner = createOfflineMockRunner(mode);
			for (const variant of PROMPT_VARIANTS) {
				diagnosisSuites.push(await evaluateDiagnosisSuite(cases, corpus, runner, variant, `offline:${mode}`));
			}
		}
	}

	const report: EvalReport = {
		generatedAt: opts.live ? new Date().toISOString() : "2026-12-18T12:00:00.000Z",
		caseCount: cases.length,
		kedbSweep,
		diagnosisSuites,
	};

	const output = opts.json ? `${JSON.stringify(report, null, 2)}\n` : formatEvalMarkdown(report);
	if (opts.out !== null) {
		mkdirSync(dirname(opts.out), { recursive: true });
		writeFileSync(opts.out, output, "utf8");
	}
	process.stdout.write(output);
}

main().catch((error) => {
	console.error(error instanceof Error ? error.message : String(error));
	process.exit(1);
});
