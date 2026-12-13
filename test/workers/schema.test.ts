import { env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { migrate } from "../../src/store/schema";
import { selectGuardChecks, writeGuardChecks } from "../../src/store/audit";

const tables = (sql: SqlStorage) => sql.exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'").toArray().map((r) => r.name);
const columns = (sql: SqlStorage, table: string) => sql.exec<{ name: string }>(`PRAGMA table_info(${table})`).toArray().map((r) => r.name);

describe("schema migration", () => {
	it("upgrades a store that still has the retired messages table and keeps its guard checks", async () => {
		const stub = env.MY_DURABLE_OBJECT.getByName("schema-upgrade");
		await runInDurableObject(stub, (_instance, state) => {
			const sql = state.storage.sql;
			// The shape every store had before messages was retired.
			sql.exec("CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, incident_id TEXT NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL, created_at INTEGER NOT NULL)");
			sql.exec("CREATE INDEX messages_by_incident ON messages (incident_id, id)");
			sql.exec("ALTER TABLE guard_checks ADD COLUMN message_id INTEGER REFERENCES messages (id)");
			writeGuardChecks(sql, "run-old", "decide", null, [{ name: "kill_switch_off", passed: true, detail: "before" }], 1);

			state.storage.transactionSync(() => migrate(sql, 2));
			state.storage.transactionSync(() => migrate(sql, 3));

			expect(tables(sql)).not.toContain("messages");
			expect(columns(sql, "guard_checks")).not.toContain("message_id");
			writeGuardChecks(sql, "run-new", "decide", null, [{ name: "kill_switch_off", passed: false, detail: "after" }], 4);
			expect(selectGuardChecks(sql, "run-old").map((c) => c.detail)).toEqual(["before"]);
			expect(selectGuardChecks(sql, "run-new").map((c) => c.detail)).toEqual(["after"]);
		});
	});
});
