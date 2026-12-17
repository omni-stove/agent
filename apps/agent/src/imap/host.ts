/** Cloudflare's DNS over HTTPS, answering in JSON (`application/dns-json`). */
export const DOH_URL = "https://cloudflare-dns.com/dns-query";

const DOH_TIMEOUT_MS = 5_000;
const MAX_HOST_LENGTH = 253;
const DNS_NOERROR = 0;
const DNS_NXDOMAIN = 3;
const TYPE_A = 1;
const TYPE_AAAA = 28;

// Names that only mean something inside a network, or on the machine itself, never on the public DNS.
const LOCAL_NAMES = /(^|\.)(localhost|local|internal)$/;
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * Why {@link checkImapHost} refused a host:
 *
 * - `invalid`: not a DNS name (empty, too long, a URL, a port, characters a name cannot have).
 * - `literal`: an IP address written as the host, instead of a name.
 * - `local`: `localhost`, or a name under `.localhost`, `.local` or `.internal`.
 * - `not_allowed`: `IMAP_ALLOWED_HOSTS` is set and does not list it.
 * - `not_found`: the DNS has no A or AAAA record of it.
 * - `private`: one of its addresses is private, loopback, link-local, CGNAT, multicast or otherwise reserved.
 * - `lookup_failed`: the DNS over HTTPS could not be asked, or did not answer.
 */
export type ImapHostRefusal =
	| "invalid"
	| "literal"
	| "local"
	| "not_allowed"
	| "not_found"
	| "private"
	| "lookup_failed";

/** What {@link checkImapHost} found: the host in the form it is stored and connected to, or why it is refused. */
export type ImapHostCheck =
	| { ok: true; host: string }
	| { ok: false; reason: ImapHostRefusal };

/**
 * Checks that `input` names a public IMAP server the agent may connect to, so that a mailbox registration cannot make
 * the Worker reach into a private network or the machine it runs on.
 *
 * Only a DNS name is taken; it is looked up with DNS over HTTPS ({@link DOH_URL}) and refused when any of its A or AAAA
 * addresses is not a public unicast one ({@link isPublicAddress}). The check holds when it is made: the IMAP client
 * should check the address it connects to again, as the name may be pointed elsewhere later.
 *
 * Used by the IMAP form before it tries to sign in.
 *
 * @param input The host as the person typed it; case, surrounding spaces and a trailing dot are ignored, and an
 *   internationalized name is turned into its ASCII (punycode) form.
 * @param options `allowedHosts` from `IMAP_ALLOWED_HOSTS` (empty: any public host); `fetch` defaults to the global one,
 *   and tests pass a fake DNS.
 */
export async function checkImapHost(
	input: string,
	options: { allowedHosts: readonly string[]; fetch?: typeof fetch },
): Promise<ImapHostCheck> {
	const parsed = parseHost(input);
	if (!parsed.ok) {
		return parsed;
	}
	const { host } = parsed;
	if (
		options.allowedHosts.length > 0 &&
		!options.allowedHosts.some((allowed) => normalizeHost(allowed) === host)
	) {
		return { ok: false, reason: "not_allowed" };
	}
	const doFetch = options.fetch ?? ((url, init) => fetch(url, init));
	let answers: (string[] | null)[];
	try {
		answers = await Promise.all([
			lookup(doFetch, host, TYPE_A),
			lookup(doFetch, host, TYPE_AAAA),
		]);
	} catch (error) {
		console.warn(`looking up the IMAP host ${host} failed`, error);
		return { ok: false, reason: "lookup_failed" };
	}
	const addresses = answers.flatMap((answer) => answer ?? []);
	if (addresses.length === 0) {
		return { ok: false, reason: "not_found" };
	}
	if (!addresses.every(isPublicAddress)) {
		return { ok: false, reason: "private" };
	}
	return { ok: true, host };
}

/**
 * Parses the comma-separated `IMAP_ALLOWED_HOSTS` into the hosts it lists, in the form {@link checkImapHost} compares.
 *
 * @returns An empty list when `value` is unset or blank, which allows any public host.
 */
export function parseAllowedHosts(value: string | undefined): string[] {
	return (value ?? "")
		.split(",")
		.map(normalizeHost)
		.filter((host) => host !== "");
}

/**
 * Tells whether `address`, an IPv4 address in dotted decimal or an IPv6 address in its text form, is a public unicast
 * address: not private, loopback, link-local, CGNAT (100.64.0.0/10), multicast, documentation, benchmarking or
 * otherwise reserved. An IPv6 address outside 2000::/3 is never public, which also refuses IPv4-mapped and NAT64
 * addresses.
 *
 * @returns `false` for text that is not an address, so that a malformed DNS answer is refused.
 */
export function isPublicAddress(address: string): boolean {
	const v4 = parseIpv4(address);
	if (v4 !== null) {
		return isPublicIpv4(v4);
	}
	const v6 = parseIpv6(address);
	return v6 !== null && isPublicIpv6(v6);
}

function parseHost(input: string): ImapHostCheck {
	const trimmed = input.trim();
	if (trimmed === "") {
		return { ok: false, reason: "invalid" };
	}
	// A name never has a colon: `[::1]`, `::1` and `fe80::1%eth0` are addresses, and `imap.example.com:993` or a URL is
	// not a host, the port having its own field.
	if (trimmed.startsWith("[") || trimmed.includes(":")) {
		const bare = trimmed.replace(/^\[(.*)\]$/, "$1").replace(/%[^%]*$/, "");
		return {
			ok: false,
			reason: parseIpv6(bare) !== null ? "literal" : "invalid",
		};
	}
	if (/[\s/\\@?#%]/.test(trimmed)) {
		return { ok: false, reason: "invalid" };
	}
	let hostname: string;
	try {
		// The URL parser turns an internationalized name into punycode, and every way of writing an IPv4 address
		// (`127.1`, `0x7f.0.0.1`, `2130706433`) into dotted decimal.
		hostname = new URL(`https://${trimmed}/`).hostname;
	} catch {
		return { ok: false, reason: "invalid" };
	}
	const host = normalizeHost(hostname);
	if (parseIpv4(host) !== null) {
		return { ok: false, reason: "literal" };
	}
	if (LOCAL_NAMES.test(host)) {
		return { ok: false, reason: "local" };
	}
	const labels = host.split(".");
	if (
		host.length > MAX_HOST_LENGTH ||
		labels.length < 2 ||
		!labels.every((label) => LABEL.test(label)) ||
		/^[0-9]+$/.test(labels.at(-1) ?? "")
	) {
		return { ok: false, reason: "invalid" };
	}
	return { ok: true, host };
}

function normalizeHost(host: string): string {
	return host.trim().toLowerCase().replace(/\.+$/, "");
}

/**
 * Asks the DNS over HTTPS for the records of `type` of `host`.
 *
 * @returns The addresses, or `null` when the name does not exist.
 * @throws When the DNS cannot be reached or answers with an error other than NXDOMAIN.
 */
async function lookup(
	doFetch: typeof fetch,
	host: string,
	type: typeof TYPE_A | typeof TYPE_AAAA,
): Promise<string[] | null> {
	const url = new URL(DOH_URL);
	url.search = new URLSearchParams({
		name: host,
		type: type === TYPE_A ? "A" : "AAAA",
	}).toString();
	const response = await doFetch(url.href, {
		headers: { Accept: "application/dns-json" },
		signal: AbortSignal.timeout(DOH_TIMEOUT_MS),
	});
	if (!response.ok) {
		throw new Error(`DNS over HTTPS answered ${response.status}`);
	}
	const body = (await response.json()) as {
		Status?: unknown;
		Answer?: unknown;
	};
	if (body.Status === DNS_NXDOMAIN) {
		return null;
	}
	if (body.Status !== DNS_NOERROR) {
		throw new Error(`DNS over HTTPS answered status ${String(body.Status)}`);
	}
	if (!Array.isArray(body.Answer)) {
		return [];
	}
	// The answer also carries the CNAMEs the name goes through, which are not addresses.
	return body.Answer.flatMap((record: unknown) => {
		if (typeof record !== "object" || record === null) {
			return [];
		}
		const { type: recordType, data } = record as Record<string, unknown>;
		return recordType === type && typeof data === "string" ? [data] : [];
	});
}

function parseIpv4(text: string): number[] | null {
	const parts = text.split(".");
	if (
		parts.length !== 4 ||
		!parts.every((part) => /^(0|[1-9][0-9]{0,2})$/.test(part))
	) {
		return null;
	}
	const octets = parts.map(Number);
	return octets.every((octet) => octet <= 255) ? octets : null;
}

// Each [network, prefix length] is not public (IANA IPv4 Special-Purpose Address Registry, multicast and class E).
const IPV4_NOT_PUBLIC: readonly (readonly [string, number])[] = [
	["0.0.0.0", 8],
	["10.0.0.0", 8],
	["100.64.0.0", 10],
	["127.0.0.0", 8],
	["169.254.0.0", 16],
	["172.16.0.0", 12],
	["192.0.0.0", 24],
	["192.0.2.0", 24],
	["192.31.196.0", 24],
	["192.52.193.0", 24],
	["192.88.99.0", 24],
	["192.168.0.0", 16],
	["192.175.48.0", 24],
	["198.18.0.0", 15],
	["198.51.100.0", 24],
	["203.0.113.0", 24],
	["224.0.0.0", 4],
	["240.0.0.0", 4],
];

function ipv4Number(octets: readonly number[]): number {
	return octets.reduce((value, octet) => value * 256 + octet, 0);
}

function isPublicIpv4(octets: readonly number[]): boolean {
	const value = ipv4Number(octets);
	return IPV4_NOT_PUBLIC.every(([network, prefix]) => {
		const size = 2 ** (32 - prefix);
		const start = ipv4Number(parseIpv4(network) ?? []);
		return value < start || value >= start + size;
	});
}

/** Parses an IPv6 address into its eight 16-bit groups, taking `::` and a trailing dotted IPv4 part. */
function parseIpv6(text: string): number[] | null {
	if (!/^[0-9a-fA-F:.]+$/.test(text)) {
		return null;
	}
	let groupsText = text;
	const tail: number[] = [];
	if (text.includes(".")) {
		const lastColon = text.lastIndexOf(":");
		const v4 = lastColon < 0 ? null : parseIpv4(text.slice(lastColon + 1));
		if (v4 === null) {
			return null;
		}
		tail.push(
			((v4[0] ?? 0) << 8) | (v4[1] ?? 0),
			((v4[2] ?? 0) << 8) | (v4[3] ?? 0),
		);
		groupsText = text.slice(0, lastColon);
		// In `::1.2.3.4` the compressed run reaches the IPv4 part, and cutting at the last colon leaves half of it.
		if (groupsText.endsWith(":")) {
			groupsText += ":";
		}
	}
	const halves = groupsText.split("::");
	if (halves.length > 2) {
		return null;
	}
	const toGroups = (half: string): number[] | null => {
		if (half === "") {
			return [];
		}
		const parts = half.split(":");
		if (!parts.every((part) => /^[0-9a-fA-F]{1,4}$/.test(part))) {
			return null;
		}
		return parts.map((part) => Number.parseInt(part, 16));
	};
	const head = toGroups(halves[0] ?? "");
	const rest = halves.length === 2 ? toGroups(halves[1] ?? "") : [];
	if (head === null || rest === null) {
		return null;
	}
	const known = head.length + rest.length + tail.length;
	if (halves.length === 2) {
		if (known > 7) {
			return null;
		}
		return [...head, ...new Array<number>(8 - known).fill(0), ...rest, ...tail];
	}
	return known === 8 ? [...head, ...tail] : null;
}

function isPublicIpv6(groups: readonly number[]): boolean {
	const first = groups[0] ?? 0;
	const second = groups[1] ?? 0;
	// Only 2000::/3 is global unicast; everything else (::1, ::, IPv4-mapped, NAT64, fc00::/7, fe80::/10, ff00::/8, …)
	// is local, reserved or carries an IPv4 address that would have to be checked on its own. Within it, 2001::/23 holds
	// the IETF protocol assignments (Teredo among them), 2001:db8::/32 and 3fff::/20 are for documentation, and 6to4
	// (2002::/16) carries an IPv4 address.
	if ((first & 0xe000) !== 0x2000) {
		return false;
	}
	const protocolAssignments = first === 0x2001 && second < 0x0200;
	const documentation =
		(first === 0x2001 && second === 0x0db8) || (first & 0xfff0) === 0x3ff0;
	const sixToFour = first === 0x2002;
	return !protocolAssignments && !documentation && !sixToFour;
}
