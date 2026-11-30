import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { beforeEach, describe, expect, it } from "vitest";
import { D1UserRegistry } from "./users";

/** The part of D1 that D1UserRegistry uses, over node:sqlite with the D1 migrations applied. */
function d1(): D1Database {
	const db = new DatabaseSync(":memory:");
	const dir = join(import.meta.dirname, "../migrations");
	for (const file of readdirSync(dir).sort()) {
		db.exec(readFileSync(join(dir, file), "utf8"));
	}
	return {
		prepare(query: string) {
			return {
				bind(...params: SQLInputValue[]) {
					return {
						async first() {
							return db.prepare(query).get(...params) ?? null;
						},
					};
				},
			};
		},
	} as unknown as D1Database;
}

const u1 = { platform: "slack", userId: "U1" } as const;
const u2 = { platform: "slack", userId: "U2" } as const;

let users: D1UserRegistry;

beforeEach(() => {
	users = new D1UserRegistry(d1(), () => 7);
});

describe("D1UserRegistry", () => {
	it("登録した人だけが見つかる", async () => {
		expect(await users.find(u1)).toBe(null);
		await users.register({
			user: u1,
			githubLogin: "octocat",
			registeredBy: null,
		});
		expect(await users.find(u1)).toEqual({
			...u1,
			githubLogin: "octocat",
			registeredBy: null,
			createdAt: 7,
		});
		expect(await users.find({ platform: "slack", userId: "u1" })).toBe(null);
	});

	it("登録済みの人が登録し、登録し直すと GitHub のユーザー名だけ変わる", async () => {
		await users.register({
			user: u1,
			githubLogin: "octocat",
			registeredBy: null,
		});
		await users.register({
			user: u2,
			githubLogin: "@hubot",
			registeredBy: u1,
		});
		const changed = await users.register({
			user: u2,
			githubLogin: "hubot2",
			registeredBy: u1,
		});
		expect(changed).toEqual({
			...u2,
			githubLogin: "hubot2",
			registeredBy: u1,
			createdAt: 7,
		});
	});

	it("未登録の人による登録と、GitHub のユーザー名として正しくない名前は拒む", async () => {
		await expect(
			users.register({ user: u2, githubLogin: "hubot", registeredBy: u1 }),
		).rejects.toThrow(/登録されていない人/);
		for (const login of ["", "-a", "a-", "a--b", "a b", "a".repeat(40)]) {
			await expect(
				users.register({ user: u1, githubLogin: login, registeredBy: null }),
			).rejects.toThrow(/正しくありません/);
		}
		expect(await users.find(u2)).toBe(null);
	});
});
