declare global {
	interface Ai {
		run(model: string, input: unknown): Promise<unknown>;
	}
}

export {};
