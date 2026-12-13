import adapter from "@sveltejs/adapter-static";
import { sveltekit } from "@sveltejs/kit/vite";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

// `npm run dev` here proxies the API to `wrangler dev` (repo root) on 8787.
const WORKER = "http://localhost:8787";

export default defineConfig({
	plugins: [
		tailwindcss(),
		sveltekit({
			// A single-page app: the Worker serves build/ as static assets and answers /api/* itself.
			adapter: adapter({ pages: "build", assets: "build", fallback: "index.html" }),
		}),
	],
	server: {
		proxy: {
			"/api/ws": { target: WORKER, ws: true },
			"/api": WORKER,
		},
	},
});
