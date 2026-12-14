import { isSessionId } from "../core/boundaries";
import { tooManyRequests } from "./admission";

/** `__Host-` makes browsers refuse the cookie unless it is Secure, host-only and Path=/, so no subdomain can plant one. */
export const SESSION_COOKIE = "__Host-triage_sid";
const SESSION_MAX_AGE_S = 7 * 86_400;

export type Session = { sid: string; setCookie: string | null };

/**
 * The visitor's sandbox id, read only from a cookie this Worker signed. Anything else (no cookie, a bare
 * UUID, a bad signature) gets a new id from crypto.randomUUID(), which SANDBOX_LIMITER caps per IP; no
 * header or query parameter can name a sandbox. Returns a Response when the request must stop here.
 */
export async function resolveSession(request: Request, env: Env): Promise<Session | Response> {
	if (!env.SESSION_SECRET) {
		console.error(JSON.stringify({ event: "session_secret_missing" }));
		return Response.json({ error: "this deployment has no SESSION_SECRET; set it with wrangler secret put SESSION_SECRET" }, { status: 500 });
	}
	const key = await hmacKey(env.SESSION_SECRET);
	const sid = await verifiedSid(key, readCookie(request.headers.get("Cookie"), SESSION_COOKIE));
	if (sid !== null) return { sid, setCookie: null };

	const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
	const { success } = await env.SANDBOX_LIMITER.limit({ key: ip });
	if (!success) return tooManyRequests("too many new sandboxes from this address; keep your cookie or retry in a minute");
	const fresh = crypto.randomUUID();
	return { sid: fresh, setCookie: `${SESSION_COOKIE}=${await sign(key, fresh)}; Path=/; Max-Age=${SESSION_MAX_AGE_S}; HttpOnly; Secure; SameSite=Lax` };
}

/** The cookie value for `sid`: `<sid>.<base64url HMAC-SHA256(sid)>`. */
export async function sessionCookieValue(secret: string, sid: string): Promise<string> {
	return sign(await hmacKey(secret), sid);
}

/** Adds the Set-Cookie of a newly minted session. A WebSocket upgrade is rebuilt, since its headers are immutable. */
export function withSession(response: Response, session: Session): Response {
	if (session.setCookie === null) return response;
	if (response.webSocket !== null) {
		const headers = new Headers(response.headers);
		headers.append("Set-Cookie", session.setCookie);
		return new Response(null, { status: response.status, headers, webSocket: response.webSocket });
	}
	const copy = new Response(response.body, response);
	copy.headers.append("Set-Cookie", session.setCookie);
	return copy;
}

function hmacKey(secret: string): Promise<CryptoKey> {
	return crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

async function sign(key: CryptoKey, sid: string): Promise<string> {
	const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(sid));
	return `${sid}.${toBase64Url(new Uint8Array(mac))}`;
}

/** The sid in a signed cookie value, or null. crypto.subtle.verify compares in constant time. */
async function verifiedSid(key: CryptoKey, value: string | null): Promise<string | null> {
	if (value === null) return null;
	const dot = value.indexOf(".");
	const sid = value.slice(0, dot);
	const mac = fromBase64Url(value.slice(dot + 1));
	if (dot === -1 || !isSessionId(sid) || mac === null) return null;
	return (await crypto.subtle.verify("HMAC", key, mac, new TextEncoder().encode(sid))) ? sid : null;
}

function readCookie(header: string | null, name: string): string | null {
	for (const part of (header ?? "").split(";")) {
		const eq = part.indexOf("=");
		if (eq !== -1 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
	}
	return null;
}

function toBase64Url(bytes: Uint8Array): string {
	return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(text: string): Uint8Array | null {
	if (!/^[A-Za-z0-9_-]{43}$/.test(text)) return null;
	const binary = atob(text.replace(/-/g, "+").replace(/_/g, "/") + "=");
	return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}
