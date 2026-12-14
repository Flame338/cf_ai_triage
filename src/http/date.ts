export function withDate(response: Response): Response {
	if (response.webSocket !== null || response.headers.has("Date")) return response;
	const copy = new Response(response.body, response);
	copy.headers.set("Date", new Date().toUTCString());
	return copy;
}
