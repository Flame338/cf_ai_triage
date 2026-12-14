import { HEALTH_STATUSES, VERDICTS } from "../core/chaos";
import { KINDS } from "../core/seed";
import { KNOWN_ERROR_STATUSES } from "../core/templates";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS documents (
	id           TEXT PRIMARY KEY,
	kind         TEXT NOT NULL CHECK (kind IN (${KINDS.map((k) => `'${k}'`).join(", ")})),
	failure_type TEXT,
	title        TEXT NOT NULL,
	body         TEXT NOT NULL,
	created_at   INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS incidents (
	id           TEXT PRIMARY KEY,
	status       TEXT NOT NULL,
	failure_type TEXT,
	summary      TEXT NOT NULL,
	opened_at    INTEGER NOT NULL,
	resolved_at  INTEGER
);
CREATE TABLE IF NOT EXISTS guard_checks (
	id          INTEGER PRIMARY KEY AUTOINCREMENT,
	incident_id TEXT REFERENCES incidents (id),
	check_name  TEXT NOT NULL,
	passed      INTEGER NOT NULL CHECK (passed IN (0, 1)),
	detail      TEXT,
	created_at  INTEGER NOT NULL,
	run_id      TEXT,
	phase       TEXT
);
CREATE TABLE IF NOT EXISTS remediations (
	run_id      TEXT PRIMARY KEY,
	incident_id TEXT NOT NULL REFERENCES incidents (id),
	action_id   TEXT NOT NULL,
	approved_by TEXT NOT NULL,
	applied_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS remediations_by_incident ON remediations (incident_id);
CREATE TABLE IF NOT EXISTS controls (
	id          INTEGER PRIMARY KEY CHECK (id = 1),
	kill_switch INTEGER NOT NULL DEFAULT 0 CHECK (kill_switch IN (0, 1))
);
CREATE TABLE IF NOT EXISTS known_errors (
	id             TEXT PRIMARY KEY,
	failure_type   TEXT,
	action_id      TEXT NOT NULL,
	status         TEXT NOT NULL CHECK (status IN (${KNOWN_ERROR_STATUSES.map((s) => `'${s}'`).join(", ")})),
	verified_count INTEGER NOT NULL DEFAULT 0,
	failed_count   INTEGER NOT NULL DEFAULT 0,
	created_at     INTEGER NOT NULL,
	updated_at     INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS known_error_templates (
	known_error_id TEXT NOT NULL REFERENCES known_errors (id),
	template       TEXT NOT NULL,
	PRIMARY KEY (known_error_id, template)
);
CREATE TABLE IF NOT EXISTS verifications (
	run_id         TEXT PRIMARY KEY,
	incident_id    TEXT REFERENCES incidents (id),
	verdict        TEXT NOT NULL CHECK (verdict IN (${VERDICTS.map((v) => `'${v}'`).join(", ")})),
	known_error_id TEXT,
	lines          INTEGER NOT NULL,
	failing        INTEGER NOT NULL,
	created_at     INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS health (
	id           INTEGER PRIMARY KEY CHECK (id = 1),
	status       TEXT NOT NULL CHECK (status IN (${HEALTH_STATUSES.map((s) => `'${s}'`).join(", ")})),
	failure_type TEXT,
	started_at   INTEGER NOT NULL,
	bursts       INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS run_proposals (
	run_id     TEXT PRIMARY KEY,
	proposal   TEXT NOT NULL,
	created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS chat_messages (
	id         INTEGER PRIMARY KEY AUTOINCREMENT,
	role       TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
	content    TEXT NOT NULL,
	cited_ids     TEXT NOT NULL DEFAULT '[]',
	dropped_ids   TEXT NOT NULL DEFAULT '[]',
	sources       TEXT NOT NULL DEFAULT '[]',
	held_run_id   TEXT,
	held_approved INTEGER CHECK (held_approved IN (0, 1)),
	created_at    INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sandbox_runs (
	run_id     TEXT PRIMARY KEY,
	created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS chat_pending (
	id         INTEGER PRIMARY KEY CHECK (id = 1),
	run_id     TEXT NOT NULL,
	approved   INTEGER NOT NULL CHECK (approved IN (0, 1)),
	created_at INTEGER NOT NULL
);
`;

/** Columns added after a table first shipped; CREATE TABLE IF NOT EXISTS leaves existing tables alone. */
const ADDED_COLUMNS = [
	["guard_checks", "run_id", "TEXT"],
	["guard_checks", "phase", "TEXT"],
	["chat_messages", "dropped_ids", "TEXT NOT NULL DEFAULT '[]'"],
	["chat_messages", "sources", "TEXT NOT NULL DEFAULT '[]'"],
	["chat_messages", "held_run_id", "TEXT"],
	["chat_messages", "held_approved", "INTEGER CHECK (held_approved IN (0, 1))"],
] as const;

// Columns go before tables: SQLite fails every later insert into a table whose foreign key names a dropped table, with "no such table".
const DROPPED_COLUMNS = [["guard_checks", "message_id"]] as const;
const DROPPED_TABLES = ["messages"] as const;

const hasColumn = (sql: SqlStorage, table: string, column: string) => sql.exec<{ name: string }>(`PRAGMA table_info(${table})`).toArray().some((c) => c.name === column);

export function migrate(sql: SqlStorage, nowMs: number): void {
	sql.exec(SCHEMA);
	for (const [table, column, type] of ADDED_COLUMNS) {
		if (!hasColumn(sql, table, column)) sql.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
	}
	for (const [table, column] of DROPPED_COLUMNS) {
		if (hasColumn(sql, table, column)) sql.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`);
	}
	for (const table of DROPPED_TABLES) sql.exec(`DROP TABLE IF EXISTS ${table}`);
	// One row per check per phase of a run, so a retried step overwrites its rows instead of adding more.
	sql.exec("CREATE UNIQUE INDEX IF NOT EXISTS guard_checks_by_run ON guard_checks (run_id, phase, check_name)");
	// A KEDB miss used to be stored as a failed check; it is the normal way into the slow path.
	sql.exec("UPDATE guard_checks SET passed = 1 WHERE phase = 'kedb' AND passed = 0");
	sql.exec("INSERT OR IGNORE INTO controls (id, kill_switch) VALUES (1, 0)");
	sql.exec("INSERT OR IGNORE INTO health (id, status, failure_type, started_at) VALUES (1, 'HEALTHY', NULL, ?)", nowMs);
}
