import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import adapter from "@sveltejs/adapter-static";
import { sveltekit } from "@sveltejs/kit/vite";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

// `npm run dev` here proxies the API to `wrangler dev` (repo root) on 8787.
const WORKER = "http://localhost:8787";

const appHtml = readFileSync(new URL("./src/app.html", import.meta.url), "utf8");
const appHtmlScriptHashes = [...appHtml.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(([, body]) => `sha256-${createHash("sha256").update(body).digest("base64")}` as const);

export default defineConfig({
	plugins: [
		tailwindcss(),
		sveltekit({
			// A single-page app: the Worker serves build/ as static assets and answers /api/* itself.
			adapter: adapter({ pages: "build", assets: "build", fallback: "index.html" }),
			csp: {
				mode: "hash",
				directives: {
					"script-src": ["self", ...appHtmlScriptHashes],
					"object-src": ["none"],
					"base-uri": ["self"],
				},
			},
		}),
	],
	server: {
		proxy: {
			"/api/ws": { target: WORKER, ws: true },
			"/api": WORKER,
		},
	},
});
