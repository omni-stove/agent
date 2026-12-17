import { expect } from "vitest";
import { DOH_URL } from "./host";

/** The records a fake DNS over HTTPS answers; a name it does not list is NXDOMAIN. */
export type Zone = Record<string, { A?: string[]; AAAA?: string[] }>;

/**
 * A fake of Cloudflare's DNS over HTTPS (JSON) for tests, answering from `zone` with a CNAME before the addresses, as
 * the real one may. `asked` records each question as `<name> <type>`.
 */
export function fakeDoh(zone: Zone): typeof fetch & { asked: string[] } {
	const asked: string[] = [];
	const fake = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(String(input));
		expect(url.origin + url.pathname).toBe(DOH_URL);
		expect(new Headers(init?.headers).get("Accept")).toBe(
			"application/dns-json",
		);
		const name = url.searchParams.get("name") ?? "";
		const type = url.searchParams.get("type");
		asked.push(`${name} ${type}`);
		const records = zone[name];
		if (records === undefined) {
			return Response.json({ Status: 3 });
		}
		const answers = type === "A" ? records.A : records.AAAA;
		return Response.json({
			Status: 0,
			Answer: [
				{ name, type: 5, TTL: 300, data: "alias.example.net." },
				...(answers ?? []).map((data) => ({
					name,
					type: type === "A" ? 1 : 28,
					TTL: 300,
					data,
				})),
			],
		});
	}) as typeof fetch & { asked: string[] };
	fake.asked = asked;
	return fake;
}
