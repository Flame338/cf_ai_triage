// Claude Code UserPromptSubmit hook: appends each prompt to PROMPTS.md.
// Stdout would be added to the model's context and exit code 2 would block the prompt,
// so this prints nothing on stdout and fails with exit code 1.
import { execFileSync } from "node:child_process";
import { appendFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const logPath = join(root, "PROMPTS.md");

// Claude Code also runs this hook for messages it generates itself.
const GENERATED = /^<(agent-message|task-notification|cross-session-message|side-sessions-event|ci-monitor-event)\b/;

// Token shapes that are recognisable on sight. A secret with no prefix and no name next to it gets through.
const SECRETS = [
	/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g,
	/\bgh[pousr]_[A-Za-z0-9]{20,}/g,
	/\bgithub_pat_[A-Za-z0-9_]{20,}/g,
	/\bsk-[A-Za-z0-9_-]{20,}/g,
	/\bcf(?:k|ut|at)_[A-Za-z0-9_-]{20,}/g,
	/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
	/\bAIza[0-9A-Za-z_-]{35}/g,
	/\bxox[abprs]-[0-9A-Za-z-]{10,}/g,
	/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
	/(?<=\bBearer\s+)[A-Za-z0-9._~+/-]{20,}=*/g,
	/(?<=(?:api[_-]?key|token|secret|password|passwd)["']?\s*[:=]\s*["']?)(?=[^\s"'<>]*\d)[^\s"'<>]{8,}/gi,
];

const redact = (text) => SECRETS.reduce((result, pattern) => result.replace(pattern, "[REDACTED]"), text);

function localTime(date) {
	const pad = (n) => String(n).padStart(2, "0");
	const offset = -date.getTimezoneOffset();
	const zone = `${offset < 0 ? "-" : "+"}${pad(Math.floor(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)}`;
	const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
	return `${day} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())} ${zone}`;
}

function currentCommit() {
	try {
		return execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
	} catch {
		return "none";
	}
}

async function main() {
	let input = "";
	process.stdin.setEncoding("utf8");
	for await (const chunk of process.stdin) input += chunk;

	// `timestamp` and `commit` are not sent by Claude Code. They let old prompts be backfilled.
	const { prompt, session_id: session, timestamp, commit } = JSON.parse(input);
	const text = prompt.replace(/^(\s*<system-reminder>[\s\S]*?<\/system-reminder>)+\s*/, "");
	if (!text.trim() || GENERATED.test(text.trimStart())) return;

	const clean = redact(text);
	const longestRun = Math.max(0, ...(clean.match(/`+/g) ?? []).map((run) => run.length));
	const fence = "`".repeat(Math.max(3, longestRun + 1));
	const when = localTime(timestamp ? new Date(timestamp) : new Date());

	try {
		writeFileSync(logPath, "# Prompts\n\nWritten by `.claude/hooks/log-prompt.mjs`. Obvious tokens are redacted.\n", { flag: "wx" });
	} catch (error) {
		if (error.code !== "EEXIST") throw error;
	}
	appendFileSync(logPath, `\n## ${when}\n\nSession \`${session}\` · commit \`${commit ?? currentCommit()}\`\n\n${fence}text\n${clean}\n${fence}\n`);
}

main().catch((error) => {
	console.error(`Prompt not logged: ${error.message}`);
	process.exitCode = 1;
});
