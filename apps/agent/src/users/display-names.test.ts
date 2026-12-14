import { describe, expect, it } from "vitest";
import { fakeD1 } from "../d1.test-helper";
import { displayNames, knownName, recordDisplayNames } from "./display-names";

function setup() {
	const { db, sqlite } = fakeD1();
	for (const userId of ["29:alice", "29:bob"]) {
		sqlite
			.prepare(
				"INSERT INTO user_links (platform, user_id, github_login, created_at) VALUES ('teams', ?, 'gh', 0)",
			)
			.run(userId);
	}
	return { db, sqlite };
}

describe("recordDisplayNames / displayNames", () => {
	it("登録済みのユーザーの名前だけを保存し、ID から引ける", async () => {
		const { db } = setup();
		await recordDisplayNames(db, "teams", [
			{ userId: "29:alice", name: " 山田 花子 " },
			{ userId: "29:stranger", name: "未登録" },
		]);
		expect(
			await displayNames(db, "teams", ["29:alice", "29:bob", "29:stranger"]),
		).toEqual(new Map([["29:alice", "山田 花子"]]));
	});

	it("名前が変わったら上書きし、空の名前では消さない", async () => {
		const { db } = setup();
		await recordDisplayNames(db, "teams", [
			{ userId: "29:alice", name: "山田 花子" },
		]);
		await recordDisplayNames(db, "teams", [
			{ userId: "29:alice", name: "鈴木 花子" },
		]);
		await recordDisplayNames(db, "teams", [{ userId: "29:alice", name: "  " }]);
		expect(await displayNames(db, "teams", ["29:alice"])).toEqual(
			new Map([["29:alice", "鈴木 花子"]]),
		);
	});

	it("他のプラットフォームの同じ ID には書かない", async () => {
		const { db, sqlite } = setup();
		sqlite
			.prepare(
				"INSERT INTO user_links (platform, user_id, github_login, created_at) VALUES ('slack', '29:alice', 'gh', 0)",
			)
			.run();
		await recordDisplayNames(db, "teams", [
			{ userId: "29:alice", name: "山田 花子" },
		]);
		expect(await displayNames(db, "slack", ["29:alice"])).toEqual(new Map());
	});

	it("100 人を超える ID も引ける", async () => {
		const { db, sqlite } = setup();
		const ids = Array.from({ length: 150 }, (_, index) => `29:user${index}`);
		for (const id of ids) {
			sqlite
				.prepare(
					"INSERT INTO user_links (platform, user_id, github_login, display_name, created_at) VALUES ('teams', ?, 'gh', ?, 0)",
				)
				.run(id, `name ${id}`);
		}
		expect((await displayNames(db, "teams", ids)).size).toBe(150);
	});
});

describe("knownName", () => {
	it("表示名があれば表示名、無ければ GitHub のログイン、未登録なら null を返す", async () => {
		const { db } = setup();
		await recordDisplayNames(db, "teams", [
			{ userId: "29:alice", name: "山田 花子" },
		]);

		expect(
			await knownName(db, { platform: "teams", userId: "29:alice" }),
		).toBe("山田 花子");
		expect(await knownName(db, { platform: "teams", userId: "29:bob" })).toBe(
			"gh",
		);
		expect(
			await knownName(db, { platform: "teams", userId: "29:stranger" }),
		).toBe(null);
	});

	it("引けなければ null を返す", async () => {
		const failing = {
			prepare() {
				throw new Error("D1 is down");
			},
		} as unknown as D1Database;

		expect(
			await knownName(failing, { platform: "slack", userId: "U1" }),
		).toBe(null);
	});
});
