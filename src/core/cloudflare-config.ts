import { isRecord, type ParseResult } from "./boundaries";

export interface CloudflareConfig {
	accountId: string;
	apiToken: string;
	scriptName: string;
}

/** Reads the real target's settings from the Worker's env; none are bound in wrangler.jsonc, so this fails until an operator adds them. */
export function decodeCloudflareConfig(env: unknown): ParseResult<CloudflareConfig> {
	const read = (name: string) => {
		const value = isRecord(env) ? env[name] : undefined;
		return typeof value === "string" && value !== "" ? value : null;
	};
	const accountId = read("CLOUDFLARE_ACCOUNT_ID");
	const apiToken = read("CLOUDFLARE_API_TOKEN");
	const scriptName = read("REMEDIATION_TARGET_SCRIPT");
	if (accountId === null || apiToken === null || scriptName === null) {
		return { ok: false, error: "the cloudflare target needs CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN and REMEDIATION_TARGET_SCRIPT" };
	}
	return { ok: true, value: { accountId, apiToken, scriptName } };
}

