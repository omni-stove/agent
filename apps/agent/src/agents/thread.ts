import { Agent } from "agents";
import type { Env } from "../types";
import { migrateThreadSchema, type SqlRun } from "./thread-schema";

/**
 * The Agent that holds one chat thread's state: its requests and the planner's questions with their answers
 * (see {@link migrateThreadSchema} for the tables).
 *
 * It runs as a sub-agent of `IngressAgent`, named from the Chat SDK thread ID, and is reached only
 * through it; it has no binding of its own and must stay exported from the Worker entry. No handlers are wired
 * yet: this class only guarantees the schema is in place before anything else runs in the instance.
 */
export class ThreadAgent extends Agent<Env> {
	onStart(): void {
		const { storage } = this.ctx;
		const run: SqlRun = (query, ...bindings) =>
			storage.sql.exec(query, ...bindings).toArray();
		storage.transactionSync(() => migrateThreadSchema(run));
	}
}
