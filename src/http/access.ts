import { ACCESS_JWT_HEADER, accessMode, decodeAccessKeys, certsUrl, verifyAccessJwt, type AccessCheck, type AccessConfig, type AccessJwk } from "../core/access";
import { isSessionId, type SessionId } from "../core/boundaries";
import type { SessionResult } from "./session";

/** Access rotates its signing keys every six weeks and publishes the next one early, so a short cache is enough. */
const KEYS_TTL_MS = 10 * 60_000;

type KeyCache = { url: string; keys: readonly AccessJwk[]; fetchedAt: number };
let cache: KeyCache | null = null;

export type AccessDeps = { fetchKeys: (url: string) => Promise<readonly AccessJwk[]>; now: () => number };
export const LIVE_ACCESS: AccessDeps = { fetchKeys: fetchCerts, now: () => Date.now() };

/** Anything but "off" counts as private, so a typo in PRIVATE_MODE closes the app instead of opening it. */
export function isPrivate(env: Env): boolean {
	const mode: string | undefined = env.PRIVATE_MODE;
	return mode !== undefined && mode !== "off";
}

/**
 * Private mode's session: the Access user is the visitor, so the same person gets the same sandbox on every device.
 * No cookie is set and no new-sandbox rate limit applies, because only people the Access policy lets in get this far.
 */
export async function resolvePrivateSession(request: Request, env: Env, deps: AccessDeps = LIVE_ACCESS): Promise<SessionResult> {
	const mode = accessMode(env.PRIVATE_MODE, env.ACCESS_TEAM_DOMAIN, env.ACCESS_AUD);
	if (mode.kind === "misconfigured") {
		console.error(JSON.stringify({ event: "access_misconfigured", problems: mode.problems }));
		return refuse(503, `private mode is not set up: ${mode.problems.join("; ")}`);
	}
	if (mode.kind === "public") throw new Error("resolvePrivateSession called with PRIVATE_MODE off");

	let check: AccessCheck;
	try {
		check = await checkToken(request.headers.get(ACCESS_JWT_HEADER), mode.config, deps);
	} catch (error) {
		console.error(JSON.stringify({ event: "access_keys_unavailable", error: error instanceof Error ? error.message : String(error) }));
		return refuse(503, "could not fetch Cloudflare Access signing keys; try again shortly");
	}
	if (!check.ok) {
		console.warn(JSON.stringify({ event: "access_denied", reason: check.reason }));
		return refuse(403, "this deployment is private; sign in through Cloudflare Access");
	}
	return { ok: true, session: { sid: await sandboxIdFor(check.identity.sub), setCookie: null } };
}

async function checkToken(token: string | null, config: AccessConfig, deps: AccessDeps): Promise<AccessCheck> {
	const url = certsUrl(config);
	const fresh = cache !== null && cache.url === url && deps.now() - cache.fetchedAt < KEYS_TTL_MS;
	const keys = fresh && cache !== null ? cache.keys : await refresh(url, deps);
	const first = await verifyAccessJwt(token, config, keys, deps.now());
	if (first.ok || first.reason !== "unknown_key" || !fresh) return first;
	// A key we have not seen: Access may have rotated since the cache filled.
	return verifyAccessJwt(token, config, await refresh(url, deps), deps.now());
}

async function refresh(url: string, deps: AccessDeps): Promise<readonly AccessJwk[]> {
	const keys = await deps.fetchKeys(url);
	cache = { url, keys, fetchedAt: deps.now() };
	return keys;
}

async function fetchCerts(url: string): Promise<readonly AccessJwk[]> {
	const response = await fetch(url);
	if (!response.ok) throw new Error(`${url} answered ${response.status}`);
	const keys = decodeAccessKeys(await response.json<unknown>());
	if (keys === null) throw new Error(`${url} returned no key set`);
	return keys;
}

/** Hashes the Access user id into a v4-shaped UUID, so the rest of the app keeps one session id format. */
export async function sandboxIdFor(sub: string): Promise<SessionId> {
	const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`access-user:${sub}`)));
	const bytes = digest.slice(0, 16);
	bytes[6] = (bytes[6]! & 0x0f) | 0x40;
	bytes[8] = (bytes[8]! & 0x3f) | 0x80;
	const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
	const id = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
	if (!isSessionId(id)) throw new Error(`derived ${id}, not a v4 UUID`);
	return id;
}

/** For tests: forget cached keys. */
export function clearAccessKeyCache(): void {
	cache = null;
}

function refuse(status: number, error: string): SessionResult {
	return { ok: false, response: Response.json({ error }, { status, headers: { "Cache-Control": "no-store" } }) };
}
