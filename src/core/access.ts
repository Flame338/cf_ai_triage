/**
 * Private mode: every request must carry a Cloudflare Access JWT for this app.
 * Access signs the token with RS256 and sends it in the Cf-Access-Jwt-Assertion header; the keys live at
 * `<team domain>/cdn-cgi/access/certs`. This module checks a token against a key set it is handed; fetching
 * and caching the keys is the router's job (src/http/access.ts).
 * https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/
 */

import { isRecord } from "./boundaries";

export const ACCESS_JWT_HEADER = "Cf-Access-Jwt-Assertion";

export type AccessConfig = { teamDomain: string; audience: string };
export type AccessIdentity = { sub: string; email: string | null };
export type AccessJwk = { kid: string; kty: "RSA"; n: string; e: string };

export type AccessMode =
	| { kind: "public" }
	| { kind: "private"; config: AccessConfig }
	| { kind: "misconfigured"; problems: string[] };

/** "unknown_key" means the token names a key the set lacks, so the caller may fetch the keys again once. */
export type AccessFailure = "missing" | "malformed" | "unknown_key" | "bad_signature" | "wrong_issuer" | "wrong_audience" | "expired" | "not_yet_valid" | "no_user";
export type AccessCheck = { ok: true; identity: AccessIdentity } | { ok: false; reason: AccessFailure };

/** PRIVATE_MODE is "on" or "off"; anything else is refused rather than guessed, so a typo cannot open the app. */
export function accessMode(privateMode: string | undefined, teamDomain: string | undefined, audience: string | undefined): AccessMode {
	if (privateMode === undefined || privateMode === "off") return { kind: "public" };
	if (privateMode !== "on") return { kind: "misconfigured", problems: [`PRIVATE_MODE must be "on" or "off", not ${JSON.stringify(privateMode)}`] };
	const problems: string[] = [];
	const domain = normalizeTeamDomain(teamDomain ?? "");
	if (domain === null) problems.push("ACCESS_TEAM_DOMAIN must be your team domain, like https://your-team.cloudflareaccess.com");
	const aud = (audience ?? "").trim();
	if (!/^[0-9a-f]{64}$/.test(aud)) problems.push("ACCESS_AUD must be the Access application's 64-character Application Audience (AUD) tag");
	if (domain === null || problems.length > 0) return { kind: "misconfigured", problems };
	return { kind: "private", config: { teamDomain: domain, audience: aud } };
}

/** Accepts "team", "team.cloudflareaccess.com" or "https://team.cloudflareaccess.com/" and returns the issuer form. */
export function normalizeTeamDomain(text: string): string | null {
	const trimmed = text.trim().replace(/^https:\/\//, "").replace(/\/+$/, "");
	const host = trimmed.includes(".") ? trimmed : `${trimmed}.cloudflareaccess.com`;
	return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.cloudflareaccess\.com$/.test(host) ? `https://${host}` : null;
}

export function certsUrl(config: AccessConfig): string {
	return `${config.teamDomain}/cdn-cgi/access/certs`;
}

/** Reads the body of `<team domain>/cdn-cgi/access/certs`, keeping only the RSA keys a token could name. */
export function decodeAccessKeys(body: unknown): AccessJwk[] | null {
	if (!isRecord(body) || !Array.isArray(body.keys)) return null;
	const keys: AccessJwk[] = [];
	for (const key of body.keys) {
		if (isRecord(key) && key.kty === "RSA" && typeof key.kid === "string" && typeof key.n === "string" && typeof key.e === "string") {
			keys.push({ kid: key.kid, kty: "RSA", n: key.n, e: key.e });
		}
	}
	return keys;
}

export async function verifyAccessJwt(token: string | null, config: AccessConfig, keys: readonly AccessJwk[], nowMs: number): Promise<AccessCheck> {
	if (token === null || token === "") return fail("missing");
	const [headerText, payloadText, signatureText, extra] = token.split(".");
	if (headerText === undefined || payloadText === undefined || signatureText === undefined || extra !== undefined) return fail("malformed");
	const header = decodeJson(headerText);
	const payload = decodeJson(payloadText);
	const signature = fromBase64Url(signatureText);
	if (header === null || payload === null || signature === null || header.alg !== "RS256" || typeof header.kid !== "string") return fail("malformed");

	const jwk = keys.find((key) => key.kid === header.kid);
	if (jwk === undefined) return fail("unknown_key");
	let valid = false;
	try {
		const key = await crypto.subtle.importKey("jwk", { kty: "RSA", n: jwk.n, e: jwk.e }, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
		valid = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, signature, new TextEncoder().encode(`${headerText}.${payloadText}`));
	} catch {
		return fail("bad_signature");
	}
	if (!valid) return fail("bad_signature");

	if (payload.iss !== config.teamDomain) return fail("wrong_issuer");
	const aud = payload.aud;
	if (!(aud === config.audience || (Array.isArray(aud) && aud.includes(config.audience)))) return fail("wrong_audience");
	const nowS = Math.floor(nowMs / 1000);
	if (typeof payload.exp !== "number" || payload.exp <= nowS) return fail("expired");
	if (typeof payload.nbf === "number" && payload.nbf > nowS) return fail("not_yet_valid");
	// A service token carries no user; private mode is for people, each with their own sandbox.
	if (typeof payload.sub !== "string" || payload.sub === "") return fail("no_user");
	return { ok: true, identity: { sub: payload.sub, email: typeof payload.email === "string" ? payload.email : null } };
}

function fail(reason: AccessFailure): AccessCheck {
	return { ok: false, reason };
}

function decodeJson(part: string): Record<string, unknown> | null {
	const bytes = fromBase64Url(part);
	if (bytes === null) return null;
	try {
		const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
		return isRecord(value) ? value : null;
	} catch {
		return null;
	}
}

function fromBase64Url(text: string): Uint8Array | null {
	if (!/^[A-Za-z0-9_-]*$/.test(text)) return null;
	try {
		const binary = atob(text.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (text.length % 4)) % 4));
		return Uint8Array.from(binary, (c) => c.charCodeAt(0));
	} catch {
		return null;
	}
}
