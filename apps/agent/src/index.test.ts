import { describe, expect, it } from "vitest";
import app from "./index";

describe("app", () => {
	it("GET / は Hello Hono! を返す", async () => {
		const res = await app.request("/");
		expect(res.status).toBe(200);
		expect(await res.text()).toBe("Hello Hono!");
	});
});
