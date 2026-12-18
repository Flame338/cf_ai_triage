import type { ChaosResult } from "../core/console";
import {
	buildCustomBurstDocs,
	CUSTOM_RUNBOOK_PREFIX,
	isCustomRunbookId,
	MAX_CUSTOM_RUNBOOKS,
	previewCustomBurst,
	slugifyRunbookId,
	type CustomBurstInput,
	type RunbookInput,
	type TemplatePreview,
} from "../core/playground";
import type { Document } from "../core/seed";
import { selectKnownErrors } from "../remediation/kedb";
import { countCustomRunbooks, deleteCustomRunbooks, deleteDocument, selectDocument, selectRunbooks, writeDocument } from "../store/documents";
import { openIncident, touchedByOpened } from "./incident";
import type { WritePath } from "./write-path";

export type PlaygroundCommand =
	| { type: "list_runbooks" }
	| { type: "create_runbook"; input: RunbookInput }
	| { type: "update_runbook"; id: string; input: RunbookInput }
	| { type: "delete_runbook"; id: string }
	| { type: "clear_runbooks" }
	| { type: "preview_burst"; input: CustomBurstInput }
	| { type: "inject_burst"; input: CustomBurstInput };

export type PlaygroundReply =
	| { kind: "runbooks"; runbooks: Document[] }
	| { kind: "runbook"; status: 200 | 201; runbook: Document }
	| { kind: "deleted"; id: string }
	| { kind: "cleared"; deleted: number }
	| { kind: "preview"; preview: TemplatePreview }
	| { kind: "burst"; result: ChaosResult }
	| { kind: "error"; status: 400 | 404 | 409; error: string };

export function runPlayground(writes: WritePath, read: <T>(q: (sql: SqlStorage) => T) => T, command: PlaygroundCommand, nowMs: number): PlaygroundReply {
	switch (command.type) {
		case "list_runbooks":
			return { kind: "runbooks", runbooks: read(selectRunbooks) };
		case "create_runbook": {
			return writes.mutate<PlaygroundReply>(
				(sql) => {
					if (countCustomRunbooks(sql, CUSTOM_RUNBOOK_PREFIX) >= MAX_CUSTOM_RUNBOOKS) {
						return { kind: "error", status: 409, error: `at most ${MAX_CUSTOM_RUNBOOKS} custom runbooks allowed; delete one first` };
					}
					const id = slugifyRunbookId(command.input.title, crypto.randomUUID().slice(0, 6));
					const runbook: Document = { id, kind: "runbook", failureType: command.input.failureType, title: command.input.title, body: command.input.body, createdAtMs: nowMs };
					writeDocument(sql, runbook);
					return { kind: "runbook", status: 201, runbook };
				},
				(reply) => (reply.kind === "runbook" ? { index: { upsert: [reply.runbook], remove: [] }, announce: [] } : {}),
			);
		}
		case "update_runbook": {
			if (!isCustomRunbookId(command.id)) {
				return { kind: "error", status: 400, error: "only custom runbooks (rb-custom-*) can be edited" };
			}
			return writes.mutate<PlaygroundReply>(
				(sql) => {
					const existing = selectDocument(sql, command.id);
					if (existing === null || existing.kind !== "runbook") {
						return { kind: "error", status: 404, error: `unknown custom runbook: ${command.id}` };
					}
					const runbook: Document = {
						id: command.id,
						kind: "runbook",
						failureType: command.input.failureType,
						title: command.input.title,
						body: command.input.body,
						createdAtMs: existing.createdAtMs,
					};
					writeDocument(sql, runbook);
					return { kind: "runbook", status: 200, runbook };
				},
				(reply) => (reply.kind === "runbook" ? { index: { upsert: [reply.runbook], remove: [] }, announce: [] } : {}),
			);
		}
		case "delete_runbook": {
			if (!isCustomRunbookId(command.id)) {
				return { kind: "error", status: 400, error: "only custom runbooks (rb-custom-*) can be deleted" };
			}
			return writes.mutate<PlaygroundReply>(
				(sql) => (deleteDocument(sql, command.id) ? { kind: "deleted", id: command.id } : { kind: "error", status: 404, error: `unknown custom runbook: ${command.id}` }),
				(reply) => (reply.kind === "deleted" ? { index: { upsert: [], remove: [reply.id] }, announce: [] } : {}),
			);
		}
		case "clear_runbooks": {
			const ids = writes.mutate(
				(sql) => deleteCustomRunbooks(sql, CUSTOM_RUNBOOK_PREFIX),
				(removed) => (removed.length > 0 ? { index: { upsert: [], remove: removed }, announce: [] } : {}),
			);
			return { kind: "cleared", deleted: ids.length };
		}
		case "preview_burst": {
			const entries = read((sql) => selectKnownErrors(sql, true));
			return { kind: "preview", preview: previewCustomBurst(command.input, entries, nowMs) };
		}
		case "inject_burst": {
			const { result, state } = writes.commit(
				(sql) => openIncident(sql, command.input.failureType, nowMs, (burst) => buildCustomBurstDocs(command.input, burst, nowMs)),
				touchedByOpened,
			);
			if (!result.ok) return { kind: "burst", result };
			if (state === null) throw new Error("expected console state after opening incident");
			return { kind: "burst", result: { ok: true, burst: result.burst, lines: result.docs.length, state } };
		}
	}
}
