// The console imports the Worker's wire types from src/core/. Two of those modules also hold the Workers AI
// runners, which name the Workers `Ai` binding; this stand-in lets them typecheck without the Workers globals.
declare global {
	interface Ai {
		run(model: string, input: unknown): Promise<unknown>;
	}
}

export {};
