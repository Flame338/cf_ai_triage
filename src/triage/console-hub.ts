import type { ConsoleEvent, ConsoleState } from "../core/console";
import type { Document } from "../core/seed";

export class ConsoleHub {
	constructor(private readonly ctx: DurableObjectState) {}

	accept(snapshot: ConsoleState): Response {
		const { 0: client, 1: server } = new WebSocketPair();
		this.ctx.acceptWebSocket(server);
		server.send(JSON.stringify({ type: "snapshot", state: snapshot } satisfies ConsoleEvent));
		return new Response(null, { status: 101, webSocket: client });
	}

	health(state: ConsoleState): void {
		this.send({ type: "health", health: state.health, docCount: state.docCount, byKind: state.byKind });
	}

	logs(lines: Document[]): void {
		if (lines.length === 0) return;
		this.send({ type: "logs", replace: false, lines: lines.map(({ id, failureType, title, body, createdAtMs }) => ({ id, failureType, title, body, createdAtMs })) });
	}

	send(event: ConsoleEvent): void {
		const message = JSON.stringify(event);
		for (const ws of this.ctx.getWebSockets()) {
			try {
				ws.send(message);
			} catch {
				// A socket that is closing cannot be written to; its close event cleans it up.
			}
		}
	}
}

export function closeSocket(ws: WebSocket, code?: number, reason?: string): void {
	try {
		if (code !== undefined && (code === 1000 || (code >= 3000 && code <= 4999))) ws.close(code, reason);
		else ws.close();
	} catch {
		// Already closed.
	}
}
