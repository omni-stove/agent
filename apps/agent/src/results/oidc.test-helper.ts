import { createSign, generateKeyPairSync, type KeyObject } from "node:crypto";
import { CachedJwks, GITHUB_ACTIONS_ISSUER, type JsonWebKeySet } from "./oidc";

/** A key pair standing in for one of GitHub Actions' OIDC signing keys. */
export interface TestSigningKey {
	kid: string;
	privateKey: KeyObject;
	/** The public key as it appears in a JWKS. */
	jwk: Record<string, unknown>;
}

/** Generates an RS256 key pair with ID `kid`. */
export function signingKey(kid: string): TestSigningKey {
	const { privateKey, publicKey } = generateKeyPairSync("rsa", {
		modulusLength: 2048,
	});
	return {
		kid,
		privateKey,
		jwk: {
			...publicKey.export({ format: "jwk" }),
			kid,
			alg: "RS256",
			use: "sig",
		},
	};
}

/** Returns a key set holding `keys`' public keys, as GitHub's JWKS endpoint would. */
export function keySet(...keys: TestSigningKey[]): JsonWebKeySet {
	return { keys: keys.map((key) => key.jwk) };
}

/** A {@link CachedJwks} serving `keys` in place of GitHub's, for handing to the result webhook. */
export function localKeys(...keys: TestSigningKey[]): CachedJwks {
	return new CachedJwks(async () => keySet(...keys));
}

function base64Url(value: string | Buffer): string {
	return Buffer.from(value).toString("base64url");
}

/**
 * Mints a token as GitHub Actions would for run `run_id` attempt `run_attempt` of `repository`, valid for five
 * minutes and meant for `aud`. `claims` overrides or (as `undefined`) removes claims; `header` overrides the
 * header's fields.
 */
export function actionsToken(
	key: TestSigningKey,
	options: {
		aud: string;
		repository?: string;
		runId?: string;
		runAttempt?: string;
		claims?: Record<string, unknown>;
		header?: Record<string, unknown>;
	},
): string {
	const now = Math.floor(Date.now() / 1000);
	const repository = options.repository ?? "omni-stove/agent";
	const header = { alg: "RS256", typ: "JWT", kid: key.kid, ...options.header };
	const payload = {
		iss: GITHUB_ACTIONS_ISSUER,
		aud: options.aud,
		sub: `repo:${repository}:ref:refs/heads/main`,
		repository,
		repository_owner: repository.split("/")[0],
		run_id: options.runId ?? "123",
		run_attempt: options.runAttempt ?? "1",
		iat: now,
		nbf: now - 5,
		exp: now + 300,
		...options.claims,
	};
	const input = `${base64Url(JSON.stringify(header))}.${base64Url(JSON.stringify(payload))}`;
	const signature = createSign("RSA-SHA256").update(input).sign(key.privateKey);
	return `${input}.${base64Url(signature)}`;
}
