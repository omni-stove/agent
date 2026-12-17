import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeDoh, type Zone } from "./doh.test-helper";
import { checkImapHost, isPublicAddress, parseAllowedHosts } from "./host";

const zone: Zone = {
	"imap.example.com": { A: ["93.184.216.34"], AAAA: ["2606:2800:220:1::1"] },
	"intranet.example.com": { A: ["10.0.0.5"] },
	"loop6.example.com": { AAAA: ["::1"] },
	"mixed.example.com": { A: ["93.184.216.34", "192.168.1.10"] },
	"cgnat.example.com": { A: ["100.64.1.1"] },
	"metadata.example.com": { A: ["169.254.169.254"] },
	"mapped.example.com": { AAAA: ["::ffff:127.0.0.1"] },
	"empty.example.com": {},
	"mail.example.jp": { A: ["203.104.1.1"] },
};

afterEach(() => {
	vi.restoreAllMocks();
});

function check(host: string, allowedHosts: string[] = []) {
	return checkImapHost(host, { allowedHosts, fetch: fakeDoh(zone) });
}

describe("checkImapHost", () => {
	it("公開アドレスだけに解決される名前を、小文字にし末尾の点を除いて受ける", async () => {
		expect(await check(" IMAP.Example.COM. ")).toEqual({
			ok: true,
			host: "imap.example.com",
		});
	});

	it.each([
		["127.0.0.1"],
		["[::1]"],
		["::1"],
		["fe80::1%eth0"],
		["127.1"],
		["2130706433"],
		["0x7f.0.0.1"],
	])("IP アドレスの直書き %s を断る", async (host) => {
		const fake = fakeDoh(zone);
		expect(
			await checkImapHost(host, { allowedHosts: [], fetch: fake }),
		).toEqual({ ok: false, reason: "literal" });
		expect(fake.asked).toEqual([]);
	});

	it.each([
		["localhost"],
		["foo.internal"],
		["printer.local"],
		["app.localhost"],
	])("内側だけの名前 %s を断る", async (host) => {
		expect(await check(host)).toEqual({ ok: false, reason: "local" });
	});

	it.each([
		[""],
		["imap"],
		["imap.example.com:993"],
		["https://imap.example.com"],
		["user@imap.example.com"],
		["imap..example.com"],
		["-imap.example.com"],
		["imap.example.com/inbox"],
	])("名前でない %j を断る", async (host) => {
		expect(await check(host)).toEqual({ ok: false, reason: "invalid" });
	});

	it.each([
		["intranet.example.com"],
		["loop6.example.com"],
		["mixed.example.com"],
		["cgnat.example.com"],
		["metadata.example.com"],
		["mapped.example.com"],
	])("内側のアドレスに解決される %s を断る", async (host) => {
		expect(await check(host)).toEqual({ ok: false, reason: "private" });
	});

	it("A も AAAA も無い名前と、無い名前は見つからないとして断る", async () => {
		expect(await check("empty.example.com")).toEqual({
			ok: false,
			reason: "not_found",
		});
		expect(await check("nowhere.example.com")).toEqual({
			ok: false,
			reason: "not_found",
		});
	});

	it("DNS が答えないときは引けなかったとして断る", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const failing = (async () =>
			new Response("busy", { status: 503 })) as unknown as typeof fetch;
		expect(
			await checkImapHost("imap.example.com", {
				allowedHosts: [],
				fetch: failing,
			}),
		).toEqual({ ok: false, reason: "lookup_failed" });
		const servfail = (async () =>
			Response.json({ Status: 2 })) as unknown as typeof fetch;
		expect(
			await checkImapHost("imap.example.com", {
				allowedHosts: [],
				fetch: servfail,
			}),
		).toEqual({ ok: false, reason: "lookup_failed" });
	});

	it("IMAP_ALLOWED_HOSTS があれば、そこに無い host を DNS を引く前に断る", async () => {
		const allowed = parseAllowedHosts(" Mail.Example.JP. , ,");
		expect(allowed).toEqual(["mail.example.jp"]);
		const fake = fakeDoh(zone);
		expect(
			await checkImapHost("imap.example.com", {
				allowedHosts: allowed,
				fetch: fake,
			}),
		).toEqual({ ok: false, reason: "not_allowed" });
		expect(fake.asked).toEqual([]);
		expect(await check("mail.example.jp", allowed)).toEqual({
			ok: true,
			host: "mail.example.jp",
		});
	});

	it("IMAP_ALLOWED_HOSTS にあっても、内側のアドレスに解決されれば断る", async () => {
		expect(
			await check("intranet.example.com", ["intranet.example.com"]),
		).toEqual({ ok: false, reason: "private" });
	});
});

describe("isPublicAddress", () => {
	it.each([
		["93.184.216.34", true],
		["8.8.8.8", true],
		["2606:4700:4700::1111", true],
		["2001:4860:4860::8888", true],
		["10.0.0.5", false],
		["172.16.0.1", false],
		["172.31.255.255", false],
		["172.32.0.1", true],
		["192.168.0.1", false],
		["127.0.0.1", false],
		["0.0.0.0", false],
		["100.64.0.1", false],
		["100.127.255.255", false],
		["100.128.0.1", true],
		["169.254.169.254", false],
		["192.0.2.1", false],
		["198.18.0.1", false],
		["224.0.0.1", false],
		["255.255.255.255", false],
		["::1", false],
		["::", false],
		["::ffff:127.0.0.1", false],
		["::ffff:8.8.8.8", false],
		["64:ff9b::1.2.3.4", false],
		["fc00::1", false],
		["fd12:3456::1", false],
		["fe80::1", false],
		["ff02::1", false],
		["2001:db8::1", false],
		["2001::1", false],
		["2002:c000:0204::1", false],
		["3fff::1", false],
		["1.2.3", false],
		["01.2.3.4", false],
		["1::2::3", false],
		["not an address", false],
	])("%s は %s", (address, expected) => {
		expect(isPublicAddress(address)).toBe(expected);
	});
});
