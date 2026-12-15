import { env } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import type { AccessJwk } from "../../src/core/access";
import { clearAccessKeyCache, sandboxIdFor, type AccessDeps } from "../../src/http/access";
import { createHandler } from "../../src/index";

const BASE = "https://triage.test";
const TEAM = env.ACCESS_TEAM_DOMAIN;
const AUD = env.ACCESS_AUD;

function b64url(bytes: Uint8Array | string): string {
	const raw = typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes;
	return btoa(String.fromCharCode(...raw)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function signer(kid: string) {
	const pair = (await crypto.subtle.generateKey(
		{ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
		true,
		["sign", "verify"],
	)) as CryptoKeyPair;
	const exported = (await crypto.subtle.exportKey("jwk", pair.publicKey)) as JsonWebKey;
	const jwk: AccessJwk = { kid, kty: "RSA", n: exported.n ?? "", e: exported.e ?? "" };
	const sign = async (claims: Record<string, unknown>) => {
		const head = b64url(JSON.stringify({ alg: "RS256", kid }));
		const body = b64url(JSON.stringify(claims));
		const sig = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", pair.privateKey, new TextEncoder().encode(`${head}.${body}`)));
		return `${head}.${body}.${b64url(sig)}`;
	};
	return { jwk, sign };
}

function deps(keys: () => readonly AccessJwk[]) {
	const fetched: string[] = [];
	const access: AccessDeps = { fetchKeys: async (url) => (fetched.push(url), keys()), now: () => Date.now() };
	return { fetched, access };
}

const privateEnv = (overrides: Record<string, unknown> = {}) => ({ ...env, PRIVATE_MODE: "on", ...overrides }) as unknown as Env;
const unusedModel = () => async () => {
	throw new Error("the model must not be called");
};
const claims = (sub: string) => ({ iss: TEAM, aud: [AUD], sub, email: `${sub}@example.com`, exp: Math.floor(Date.now() / 1000) + 600 });

afterEach(() => clearAccessKeyCache());

describe("private mode", () => {
	it("refuses a request with no Access token, and sets no cookie", async () => {
		const { access } = deps(() => []);
		const res = await createHandler(unusedModel, undefined, access).fetch(new Request(`${BASE}/api/state`), privateEnv());
		expect(res.status).toBe(403);
		expect(res.headers.get("Set-Cookie")).toBeNull();
		expect(((await res.json()) as { error: string }).error).toMatch(/private/);
	});

	it("lets a signed-in user in, with the same sandbox on every request and no cookie", async () => {
		const key = await signer("k1");
		const { access, fetched } = deps(() => [key.jwk]);
		const handler = createHandler(unusedModel, undefined, access);
		const jwt = await key.sign(claims("steve"));
		for (let i = 0; i < 2; i++) {
			const res = await handler.fetch(new Request(`${BASE}/api/state`, { headers: { "Cf-Access-Jwt-Assertion": jwt } }), privateEnv());
			expect(res.status).toBe(200);
			expect(res.headers.get("Set-Cookie")).toBeNull();
		}
		expect(fetched).toEqual([`${TEAM}/cdn-cgi/access/certs`]);
		expect(await sandboxIdFor("steve")).toBe(await sandboxIdFor("steve"));
		expect(await sandboxIdFor("steve")).not.toBe(await sandboxIdFor("someone-else"));
	});

	it("ignores the public demo's session cookie: a cookie alone gets nowhere", async () => {
		const { access } = deps(() => []);
		const res = await createHandler(unusedModel, undefined, access).fetch(
			new Request(`${BASE}/api/state`, { headers: { Cookie: "__Host-triage_sid=anything" } }),
			privateEnv(),
		);
		expect(res.status).toBe(403);
	});

	it("fetches the keys again once when Access has rotated to a key it has not seen", async () => {
		const oldKey = await signer("old");
		const newKey = await signer("new");
		let published: readonly AccessJwk[] = [oldKey.jwk];
		const { access, fetched } = deps(() => published);
		const handler = createHandler(unusedModel, undefined, access);
		const visit = async (jwt: string) => handler.fetch(new Request(`${BASE}/api/state`, { headers: { "Cf-Access-Jwt-Assertion": jwt } }), privateEnv());
		expect((await visit(await oldKey.sign(claims("steve")))).status).toBe(200);
		published = [oldKey.jwk, newKey.jwk];
		expect((await visit(await newKey.sign(claims("steve")))).status).toBe(200);
		expect(fetched).toHaveLength(2);
	});

	it("answers 503 and says what is missing when the Access values are not set", async () => {
		const { access } = deps(() => []);
		const res = await createHandler(unusedModel, undefined, access).fetch(new Request(`${BASE}/api/state`), privateEnv({ ACCESS_AUD: "" }));
		expect(res.status).toBe(503);
		expect(((await res.json()) as { error: string }).error).toMatch(/ACCESS_AUD/);
	});

	it("treats an unknown PRIVATE_MODE value as private, never as public", async () => {
		const { access } = deps(() => []);
		const res = await createHandler(unusedModel, undefined, access).fetch(new Request(`${BASE}/api/state`), privateEnv({ PRIVATE_MODE: "yes" }));
		expect(res.status).toBe(503);
	});
});
