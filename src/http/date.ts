/** The console times run countdowns from this header, so the Worker sets it rather than leaving it to the edge, which `wrangler dev` lacks. */
export function withDate(response: Response): Response {
	if (response.webSocket !== null || response.headers.has("Date")) return response;
	const copy = new Response(response.body, response);
	copy.headers.set("Date", new Date().toUTCString());
	return copy;
}
