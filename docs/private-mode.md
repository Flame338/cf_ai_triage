# Private mode

With `PRIVATE_MODE` set to `"on"` in `wrangler.jsonc`, Triage is a private tool instead of a public demo:

- **Cloudflare Access in front.** An Access application on the Worker's hostname makes everyone sign in first, and only the people its policy names get through.
- **The Worker checks too.** Every request must carry the `Cf-Access-Jwt-Assertion` header, an RS256 token signed by your team's keys at `<team domain>/cdn-cgi/access/certs`, for this application's audience, unexpired. Anything else gets `403`. So a route Access does not cover, such as a preview URL, still refuses strangers. Code: `src/core/access.ts` (token check) and `src/http/access.ts` (key fetch and cache, session).
- **One sandbox per person.** The sandbox id is a hash of the Access user id, so the same person sees the same incidents, KEDB and chat on every device. No cookie is set, and `SESSION_SECRET` is no longer used for sessions.
- **Fails closed.** A missing or malformed `ACCESS_TEAM_DOMAIN` or `ACCESS_AUD`, or any `PRIVATE_MODE` value other than `"off"`, answers `503`, never the public demo. Both names are in `secrets.required`, so `wrangler deploy` refuses to ship this config until they are set.

`"off"` restores the public demo exactly as before. Local dev (`.dev.vars`), the workers tests and the e2e run all use `"off"`.

## Turning it on

1. **Make the Access application.** In the Cloudflare dashboard, open Zero Trust. The first time, it asks for a team name and a plan; the Free plan covers up to 50 users. Then go to Access > Applications > Add an application > Self-hosted.
   - Domain: `cf-ai-triage.outkast.workers.dev`, with no path.
   - Policy: Action Allow, Include > Emails > your own email address.
   - Use this hostname application, not the Worker's own Access tab. A Worker-level policy refuses WebSocket upgrades with `403`, and the console's live log is a WebSocket (`/api/ws`).
   - From the moment you save it, the live site asks for a sign-in. The code on `main` works behind it unchanged.
2. **Copy two values.** The team domain, `https://<team>.cloudflareaccess.com`, where `<team>` is the team name you picked (Zero Trust settings show it, and so does the address of the sign-in page), and the application's Application Audience (AUD) Tag, a 64-character hex string on the application's settings.
3. **Set them as secrets** on the `cf-ai-triage` Worker, in Workers & Pages > cf-ai-triage > Settings > Variables and Secrets, type Secret, or from a terminal:
   ```sh
   npx wrangler secret put ACCESS_TEAM_DOMAIN
   npx wrangler secret put ACCESS_AUD
   ```
   Adding a secret deploys a new version with the current code; the public code ignores both.
4. **Merge the branch.** Workers Builds deploys each push to `main`, so the merge ships private mode. If either secret is missing, the deploy fails at the `secrets.required` check and the previous version keeps serving.
5. **Check it.** Open the site in a private window: you should see the Access sign-in, then the console. `curl -i https://cf-ai-triage.outkast.workers.dev/api/state` should answer with Access's redirect, not JSON.

## What stays reachable

- **Preview URLs** (`<version>-cf-ai-triage.outkast.workers.dev`) are not covered by the hostname application, so the Worker answers `403` there. To use previews, add the Worker-level Access policy for previews only (Workers & Pages > cf-ai-triage > Access > Previews only).
- **The checkout API** `cf-ai-triage-target` keeps its public `GET /p/<token>/price` route. It reveals nothing without a 128-bit token, and the console only shows a token inside your sandbox.
- **Rate limits and the AI budget** still apply, keyed by your sandbox.

## Turning it off

Set `PRIVATE_MODE` to `"off"` and deploy, then delete the Access application if you no longer want the sign-in.
