import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it } from "vitest";
import {
	migrateThreadSchema,
	type SqlRun,
	type SqlValue,
} from "../agents/thread-schema";
import { ThreadLocaleStore } from "./thread-locale";

let store: ThreadLocaleStore;

beforeEach(() => {
	const db = new DatabaseSync(":memory:");
	const run: SqlRun = (query, ...bindings) =>
		db.prepare(query).all(...(bindings as string[])) as Record<
			string,
			SqlValue
		>[];
	migrateThreadSchema(run);
	store = new ThreadLocaleStore(run);
});

describe("ThreadLocaleStore", () => {
	it("新しいスレッドの言語は決まっていない", () => {
		expect(store.get()).toBeNull();
	});

	it("言語は1回だけ決まり、後から別の言語を渡しても変わらない", () => {
		expect(store.decide("en")).toBe("en");
		expect(store.decide("ja")).toBe("en");
		expect(store.get()).toBe("en");
	});
});
