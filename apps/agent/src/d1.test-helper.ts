import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

const migrationsDir = join(import.meta.dirname, "../migrations");

/**
 * An in-memory stand-in for the Worker's D1 database, with migrations/ applied, for tests under Node.
 *
 * Only the methods the code uses are provided (`prepare`, `batch`, and the statements' `bind`, `first`, `all`,
 * `run`); `sqlite` is the underlying database for setting up and inspecting rows directly.
 */
export function fakeD1(): { db: D1Database; sqlite: DatabaseSync } {
	const sqlite = new DatabaseSync(":memory:");
	for (const file of readdirSync(migrationsDir).sort()) {
		sqlite.exec(readFileSync(join(migrationsDir, file), "utf8"));
	}
	const statement = (query: string, params: SQLInputValue[]) => ({
		bind: (...values: SQLInputValue[]) => statement(query, values),
		first: async (column?: string) => {
			const row = sqlite.prepare(query).get(...params);
			if (row === undefined) {
				return null;
			}
			return column === undefined ? row : (row[column] ?? null);
		},
		all: async () => ({
			success: true,
			meta: {},
			results: sqlite.prepare(query).all(...params),
		}),
		run: async () => {
			const result = sqlite.prepare(query).run(...params);
			return {
				success: true,
				meta: { changes: Number(result.changes) },
				results: [],
			};
		},
	});
	const db = {
		prepare: (query: string) => statement(query, []),
		// D1 runs a batch as one transaction.
		batch: async (statements: ReturnType<typeof statement>[]) => {
			sqlite.exec("BEGIN");
			try {
				const results = [];
				for (const each of statements) {
					results.push(await each.all());
				}
				sqlite.exec("COMMIT");
				return results;
			} catch (error) {
				sqlite.exec("ROLLBACK");
				throw error;
			}
		},
	};
	return { db: db as unknown as D1Database, sqlite };
}
