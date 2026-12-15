import { describe, expect, it } from "vitest";
import { accessMode, normalizeTeamDomain, verifyAccessJwt, type AccessConfig, type AccessJwk } from "../../src/core/access";

const TEAM = "https://triage-test.cloudflareaccess.com";
const AUD = "a".repeat(64);
const CONFIG: AccessConfig = { teamDomain: TEAM, audience: AUD };
const NOW = Date.UTC(2026, 11, 15, 12);
const NOW_S = NOW / 1000;

async function keyPair(kid: string) {
	const pair = (await crypto.subtle.generateKey(
		{ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
		true,
		["sign", "verify"],
	)) as CryptoKeyPair;
	const exported = (await crypto.subtle.exportKey("jwk", pair.publicKey)) as JsonWebKey;
	const jwk: AccessJwk = { kid, kty: "RSA", n: exported.n ?? "", e: exported.e ?? "" };
	return { privateKey: pair.privateKey, jwk };
}

function b64url(bytes: Uint8Array | string): string {
	const raw = typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes;
	return btoa(String.fromCharCode(...raw)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function token(privateKey: CryptoKey, kid: string, claims: Record<string, unknown>, alg = "RS256"): Promise<string> {
	const head = b64url(JSON.stringify({ alg, kid, typ: "JWT" }));
	const body = b64url(JSON.stringify(claims));
	const sig = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", privateKey, new TextEncoder().encode(`${head}.${body}`)));
	return `${head}.${body}.${b64url(sig)}`;
}

const GOOD = { iss: TEAM, aud: [AUD], sub: "user-1", email: "me@example.com", exp: NOW_S + 3600, nbf: NOW_S - 10 };

describe("private mode settings", () => {
	it("is public when PRIVATE_MODE is off or unset, and private only with both Access values", () => {
		expect(accessMode(undefined, undefined, undefined)).toEqual({ kind: "public" });
		expect(accessMode("off", "", "")).toEqual({ kind: "public" });
		expect(accessMode("on", "triage-test", AUD)).toEqual({ kind: "private", config: CONFIG });
	});

	it("refuses rather than guesses when anything is missing or mistyped", () => {
		expect(accessMode("yes", TEAM, AUD).kind).toBe("misconfigured");
		const both = accessMode("on", undefined, "short");
		expect(both.kind === "misconfigured" && both.problems).toHaveLength(2);
	});

	it("takes the team domain in any of its usual spellings, and nothing outside cloudflareaccess.com", () => {
		for (const text of ["triage-test", "triage-test.cloudflareaccess.com", `${TEAM}/`, ` ${TEAM} `]) expect(normalizeTeamDomain(text)).toBe(TEAM);
		for (const text of ["", "https://evil.example.com", "https://triage-test.cloudflareaccess.com.evil.com", "http://x.cloudflareaccess.com/a"]) expect(normalizeTeamDomain(text)).toBeNull();
	});
});

describe("Access JWT", () => {
	it("accepts a token Access signed for this app and returns the user", async () => {
		const { privateKey, jwk } = await keyPair("k1");
		const check = await verifyAccessJwt(await token(privateKey, "k1", GOOD), CONFIG, [jwk], NOW);
		expect(check).toEqual({ ok: true, identity: { sub: "user-1", email: "me@example.com" } });
		const single = await verifyAccessJwt(await token(privateKey, "k1", { ...GOOD, aud: AUD }), CONFIG, [jwk], NOW);
		expect(single.ok).toBe(true);
	});

	it("names each way a token can fail", async () => {
		const { privateKey, jwk } = await keyPair("k1");
		const other = await keyPair("k1");
		const cases: [string | null, string][] = [
			[null, "missing"],
			["not-a-jwt", "malformed"],
			[await token(privateKey, "k1", GOOD, "HS256"), "malformed"],
			[await token(privateKey, "k2", GOOD), "unknown_key"],
			[await token(other.privateKey, "k1", GOOD), "bad_signature"],
			[await token(privateKey, "k1", { ...GOOD, iss: "https://other.cloudflareaccess.com" }), "wrong_issuer"],
			[await token(privateKey, "k1", { ...GOOD, aud: ["b".repeat(64)] }), "wrong_audience"],
			[await token(privateKey, "k1", { ...GOOD, exp: NOW_S }), "expired"],
			[await token(privateKey, "k1", { ...GOOD, nbf: NOW_S + 60 }), "not_yet_valid"],
			[await token(privateKey, "k1", { ...GOOD, sub: "" }), "no_user"],
		];
		for (const [jwt, reason] of cases) expect(await verifyAccessJwt(jwt, CONFIG, [jwk], NOW)).toEqual({ ok: false, reason });
	});

	it("rejects a token whose payload was changed after signing", async () => {
		const { privateKey, jwk } = await keyPair("k1");
		const [head, , sig] = (await token(privateKey, "k1", GOOD)).split(".");
		const forged = `${head}.${b64url(JSON.stringify({ ...GOOD, sub: "someone-else" }))}.${sig}`;
		expect(await verifyAccessJwt(forged, CONFIG, [jwk], NOW)).toEqual({ ok: false, reason: "bad_signature" });
	});
});
