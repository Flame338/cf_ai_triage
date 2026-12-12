// Validates git commit messages against CLAUDE.md milestone trailer rules.
import { readFileSync } from "node:fs";

const file = process.argv[2];
if (!file) {
	console.error("Usage: node scripts/check-commit-msg.mjs <commit-msg-file>");
	process.exit(1);
}

const raw = readFileSync(file, "utf8");
const lines = raw
	.split(/\r?\n/)
	.filter((line) => !line.startsWith("#"));

while (lines.length > 0 && lines[lines.length - 1].trim() === "") {
	lines.pop();
}

const subject = lines[0]?.trim() ?? "";
// Chores (`chore:` / `chore(scope):`) carry no milestone or co-author trailers.
if (!subject || /^(Merge |Revert |fixup!|squash!|chore(\([^)]*\))?!?: )/.test(subject)) {
	process.exit(0);
}

const promptLine = lines[lines.length - 2] ?? "";
const coAuthorLine = lines[lines.length - 1] ?? "";
const promptOk = /^Prompt: M[0-8]$/.test(promptLine);
const coAuthorOk = /^Co-Authored-By: .+ <.+>$/.test(coAuthorLine);

if (!promptOk || !coAuthorOk) {
	console.error("[commit-msg] Missing or malformed milestone trailers.");
	console.error("  Fix: End the commit message with these exact two lines and no blank line between them:");
	console.error("    Prompt: M2");
	console.error("    Co-Authored-By: <Agent Name> <email>");
	console.error("  Replace M2 with the milestone (M0 through M8).");
	process.exit(1);
}
