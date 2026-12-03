import { describe, expect, it } from "vitest";
import SlackFormData from "./slack-form-data";

describe("SlackFormData", () => {
	it("sends a Buffer as a file part with its bytes and filename", async () => {
		const bytes = Buffer.from([0x89, 0x50, 0x00, 0xff]);
		const form = new SlackFormData();
		form.append("body", bytes, { filename: "a.png" });
		form.append("count", 1);

		const request = new Request("https://example.com", {
			method: "POST",
			body: form,
		});
		expect(request.headers.get("content-type")).toMatch(
			/^multipart\/form-data; ?boundary=/,
		);
		const sent = await request.formData();
		const file = sent.get("body") as File;
		expect(file.name).toBe("a.png");
		expect(Buffer.from(await file.arrayBuffer())).toEqual(bytes);
		expect(sent.get("count")).toBe("1");
	});

	it("names multipart without a boundary, for fetch to add", () => {
		expect(new SlackFormData().getHeaders()).toEqual({
			"content-type": "multipart/form-data",
		});
	});
});
