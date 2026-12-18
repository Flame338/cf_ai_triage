import { isSessionId, type SessionId } from "../core/boundaries";

const encoder = new TextEncoder();
const IV_LENGTH = 12;
// 12B IV + 16B UUID plaintext + 16B AES-GCM tag.
const MIN_TOKEN_BYTES = 44;

async function deriveAesKey(secret: string): Promise<CryptoKey> {
	const digest = await crypto.subtle.digest("SHA-256", encoder.encode(`mcp-cap-key-v1:${secret}`));
	return crypto.subtle.importKey("raw", digest, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

async function deriveIv(secret: string, sid: SessionId): Promise<Uint8Array> {
	const key = await crypto.subtle.importKey("raw", encoder.encode(`mcp-cap-iv-v1:${secret}`), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
	const mac = await crypto.subtle.sign("HMAC", key, encoder.encode(sid));
	return new Uint8Array(mac.slice(0, IV_LENGTH));
}

function uuidToBytes(sid: SessionId): Uint8Array {
	const hex = sid.replaceAll("-", "");
	const bytes = new Uint8Array(16);
	for (let i = 0; i < 16; i++) {
		bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
	}
	return bytes;
}

function bytesToUuid(bytes: Uint8Array): string {
	const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

function toBase64Url(bytes: Uint8Array): string {
	return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(text: string): Uint8Array | null {
	if (!/^[A-Za-z0-9_-]+$/.test(text) || text.length % 4 === 1) return null;
	const pad = "===".slice((text.length + 3) % 4);
	try {
		const binary = atob(text.replace(/-/g, "+").replace(/_/g, "/") + pad);
		const out = new Uint8Array(binary.length);
		for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
		return out;
	} catch {
		return null;
	}
}

/** Mints a deterministic, opaque capability token encoding `sid` with AES-256-GCM. */
export async function mintMcpToken(secret: string, sid: SessionId): Promise<string> {
	const [key, iv] = await Promise.all([deriveAesKey(secret), deriveIv(secret, sid)]);
	const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, uuidToBytes(sid)));
	const payload = new Uint8Array(iv.length + ciphertext.length);
	payload.set(iv, 0);
	payload.set(ciphertext, iv.length);
	return toBase64Url(payload);
}

/** Verifies and decrypts an MCP capability token back to its sandbox `SessionId`, or `null` if invalid. */
export async function resolveMcpToken(secret: string, token: string): Promise<SessionId | null> {
	const raw = fromBase64Url(token);
	if (raw === null || raw.length < MIN_TOKEN_BYTES) return null;
	try {
		const key = await deriveAesKey(secret);
		const iv = raw.slice(0, IV_LENGTH);
		const ciphertext = raw.slice(IV_LENGTH);
		const plain = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ciphertext));
		if (plain.length !== 16) return null;
		const sid = bytesToUuid(plain);
		return isSessionId(sid) ? sid : null;
	} catch {
		return null;
	}
}
