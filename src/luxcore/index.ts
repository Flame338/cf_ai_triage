// Thin wrapper over LuxCore's in-memory C API (luxcore_c.h), compiled by scripts/build-luxcore.sh.
//
// Every call copies its strings into linear memory with _malloc, and every allocation it makes,
// and every lux_text / lux_hits / lux_strings the C side hands back, is freed in a finally block.

import wasmModule from "./luxcore.wasm";
import createLuxCore, { type LuxCoreModule } from "./luxcore.mjs";

export type { LuxCoreModule };

export const LuxStatus = {
	OK: 0,
	INVALID_ARGUMENT: 1,
	NOT_FOUND: 2,
	OUT_OF_MEMORY: 3,
	INTERNAL_ERROR: 4,
	IO_ERROR: 5,
	INVALID_FORMAT: 6,
	INVALID_QUERY: 7,
	MISSING_POSITIONS: 8,
} as const;

export class LuxError extends Error {
	constructor(
		readonly status: number,
		message: string,
		/** UTF-8 byte offset into the query, for INVALID_QUERY from the *Query methods. */
		readonly errorOffset?: number,
	) {
		super(errorOffset === undefined ? message : `${message} at byte ${errorOffset}`);
		this.name = "LuxError";
	}
}

export interface Hit {
	key: string;
	score: number;
}

export interface SnippetOptions {
	/** Snippet length in bytes; LuxCore's default is 160. */
	length?: number;
	startMarker?: string;
	endMarker?: string;
	ellipsis?: string;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/**
 * Instantiates a fresh LuxCore module, with its own linear memory, from the WebAssembly.Module
 * Wrangler compiled at upload. Callers own the result: nothing here is shared between callers.
 */
export function instantiateLuxCore(): Promise<LuxCoreModule> {
	return createLuxCore({
		instantiateWasm(imports, receiveInstance) {
			const instance = new WebAssembly.Instance(wasmModule, imports);
			receiveInstance(instance, wasmModule);
			return instance.exports;
		},
	});
}

/** Linear memory in use: the heap size, and how far the allocator has handed out memory. */
export function heapStats(m: LuxCoreModule): { heapBytes: number; probe: number } {
	const probe = m._malloc(64);
	m._free(probe);
	return { heapBytes: m.HEAPU8.length, probe };
}

/** The allocations of one call into the module, all released together. */
class Frame {
	private readonly cleanups: (() => void)[] = [];

	constructor(private readonly m: LuxCoreModule) {}

	alloc(size: number): number {
		const ptr = this.m._malloc(Math.max(size, 1));
		if (ptr === 0) {
			throw new LuxError(LuxStatus.OUT_OF_MEMORY, "out of memory");
		}
		this.cleanups.push(() => this.m._free(ptr));
		return ptr;
	}

	/** A zeroed 32-bit out-parameter (a pointer, size_t or int). */
	slot(): number {
		const ptr = this.alloc(4);
		this.m.HEAPU32[ptr >>> 2] = 0;
		return ptr;
	}

	read(slot: number): number {
		return this.m.HEAPU32[slot >>> 2];
	}

	/** Copies a string in as UTF-8 and returns [pointer, byte length]. */
	string(value: string): [number, number] {
		const capacity = value.length * 3;
		const ptr = this.alloc(capacity);
		// Take HEAPU8 after _malloc: growing memory replaces the view.
		const { written } = encoder.encodeInto(value, this.m.HEAPU8.subarray(ptr, ptr + capacity));
		return [ptr, written];
	}

	defer(cleanup: () => void): void {
		this.cleanups.push(cleanup);
	}

	release(): void {
		for (let i = this.cleanups.length - 1; i >= 0; i--) {
			this.cleanups[i]();
		}
	}
}

export class LuxIndex {
	private ptr: number;

	private constructor(
		private readonly m: LuxCoreModule,
		ptr: number,
	) {
		this.ptr = ptr;
	}

	static create(m: LuxCoreModule, options: { positions?: boolean } = {}): LuxIndex {
		const out = withFrame(m, (f) => {
			const config = f.slot();
			m.HEAPU32[config >>> 2] = options.positions === false ? 0 : 1;
			const out = f.slot();
			check(m, m._lux_index_create_with(config, out));
			return f.read(out);
		});
		return new LuxIndex(m, out);
	}

	/** Frees the index. The object is unusable afterwards. */
	free(): void {
		if (this.ptr !== 0) {
			this.m._lux_index_free(this.ptr);
			this.ptr = 0;
		}
	}

	add(key: string, title: string, body: string): void {
		this.call((f, m, index) => {
			const [k, kl] = f.string(key);
			const [t, tl] = f.string(title);
			const [b, bl] = f.string(body);
			check(m, m._lux_index_add(index, k, kl, t, tl, b, bl));
		});
	}

	/** Returns whether a document with this key was there to remove. */
	remove(key: string): boolean {
		return this.call((f, m, index) => {
			const [k, kl] = f.string(key);
			const removed = f.slot();
			check(m, m._lux_index_remove(index, k, kl, removed));
			return f.read(removed) !== 0;
		});
	}

	size(): number {
		return this.call((f, m, index) => {
			const size = f.slot();
			check(m, m._lux_index_size(index, size));
			return f.read(size);
		});
	}

	/** A stored field ("title" or "body"), or null if the document or field is not there. */
	stored(key: string, field: string): string | null {
		return this.call((f, m, index) => {
			const [k, kl] = f.string(key);
			const [fi, fl] = f.string(field);
			const out = f.slot();
			const status = m._lux_index_stored(index, k, kl, fi, fl, out);
			if (status === LuxStatus.NOT_FOUND) return null;
			check(m, status);
			return takeText(f, m, f.read(out));
		});
	}

	/** Plain search: the query is a list of terms. */
	search(query: string, limit = 10): Hit[] {
		return this.call((f, m, index) => {
			const [q, ql] = f.string(query);
			const out = f.slot();
			check(m, m._lux_index_search(index, q, ql, limit, out));
			return takeHits(f, m, f.read(out));
		});
	}

	/** Search with LuxCore's query syntax; throws LuxError with errorOffset on a bad query. */
	searchQuery(query: string, limit = 10): Hit[] {
		return this.call((f, m, index) => {
			const [q, ql] = f.string(query);
			const out = f.slot();
			const offset = f.slot();
			check(m, m._lux_index_search_query(index, q, ql, limit, out, offset), f.read(offset));
			return takeHits(f, m, f.read(out));
		});
	}

	suggest(prefix: string, limit = 10): string[] {
		return this.call((f, m, index) => {
			const [q, ql] = f.string(prefix);
			const out = f.slot();
			check(m, m._lux_index_suggest(index, q, ql, limit, out));
			return takeStrings(f, m, f.read(out));
		});
	}

	/** A highlighted snippet of a stored field, or null if the document or field is not there. */
	snippet(key: string, field: string, query: string, options?: SnippetOptions): string | null {
		return this.snippetOf(key, field, query, options, false);
	}

	snippetQuery(key: string, field: string, query: string, options?: SnippetOptions): string | null {
		return this.snippetOf(key, field, query, options, true);
	}

	/** A highlighted snippet of text the caller holds, analysed like this index's documents. */
	snippetText(text: string, query: string, options?: SnippetOptions): string {
		return this.snippetTextOf(text, query, options, false);
	}

	snippetTextQuery(text: string, query: string, options?: SnippetOptions): string {
		return this.snippetTextOf(text, query, options, true);
	}

	debugStats(): string {
		return this.call((f, m, index) => {
			const out = f.slot();
			check(m, m._lux_index_debug_stats(index, out));
			return takeText(f, m, f.read(out));
		});
	}

	private snippetOf(key: string, field: string, query: string, options: SnippetOptions | undefined, parsed: boolean) {
		return this.call((f, m, index) => {
			const [k, kl] = f.string(key);
			const [fi, fl] = f.string(field);
			const [q, ql] = f.string(query);
			const opts = snippetOptions(f, m, options);
			const out = f.slot();
			let status: number;
			let errorOffset: number | undefined;
			if (parsed) {
				const offset = f.slot();
				status = m._lux_index_snippet_query(index, k, kl, fi, fl, q, ql, opts, out, offset);
				errorOffset = f.read(offset);
			} else {
				status = m._lux_index_snippet(index, k, kl, fi, fl, q, ql, opts, out);
			}
			if (status === LuxStatus.NOT_FOUND) return null;
			check(m, status, errorOffset);
			return takeText(f, m, f.read(out));
		});
	}

	private snippetTextOf(text: string, query: string, options: SnippetOptions | undefined, parsed: boolean) {
		return this.call((f, m, index) => {
			const [t, tl] = f.string(text);
			const [q, ql] = f.string(query);
			const opts = snippetOptions(f, m, options);
			const out = f.slot();
			if (parsed) {
				const offset = f.slot();
				check(m, m._lux_index_snippet_text_query(index, t, tl, q, ql, opts, out, offset), f.read(offset));
			} else {
				check(m, m._lux_index_snippet_text(index, t, tl, q, ql, opts, out));
			}
			return takeText(f, m, f.read(out));
		});
	}

	private call<T>(body: (f: Frame, m: LuxCoreModule, index: number) => T): T {
		if (this.ptr === 0) {
			throw new LuxError(LuxStatus.INVALID_ARGUMENT, "index already freed");
		}
		return withFrame(this.m, (f) => body(f, this.m, this.ptr));
	}
}

function withFrame<T>(m: LuxCoreModule, body: (f: Frame) => T): T {
	const frame = new Frame(m);
	try {
		return body(frame);
	} finally {
		frame.release();
	}
}

function check(m: LuxCoreModule, status: number, errorOffset?: number): void {
	if (status !== LuxStatus.OK) {
		const message = cString(m, m._lux_status_message(status));
		throw new LuxError(status, message, status === LuxStatus.INVALID_QUERY ? errorOffset : undefined);
	}
}

function utf8(m: LuxCoreModule, ptr: number, length: number): string {
	return decoder.decode(m.HEAPU8.subarray(ptr, ptr + length));
}

function cString(m: LuxCoreModule, ptr: number): string {
	const end = m.HEAPU8.indexOf(0, ptr);
	return utf8(m, ptr, end - ptr);
}

/** lux_snippet_options: size_t length, then (pointer, length) for start marker, end marker, ellipsis. */
function snippetOptions(f: Frame, m: LuxCoreModule, options: SnippetOptions | undefined): number {
	if (!options) return 0;
	const fields: [number, number][] = [options.startMarker, options.endMarker, options.ellipsis].map((text) =>
		text === undefined ? [0, 0] : f.string(text),
	);
	const ptr = f.alloc(7 * 4);
	const words = [options.length ?? 0, ...fields.flat()];
	m.HEAPU32.set(words, ptr >>> 2);
	return ptr;
}

function takeText(f: Frame, m: LuxCoreModule, text: number): string {
	f.defer(() => m._lux_text_free(text));
	return utf8(m, m._lux_text_data(text), m._lux_text_length(text));
}

function takeHits(f: Frame, m: LuxCoreModule, hits: number): Hit[] {
	f.defer(() => m._lux_hits_free(hits));
	const length = f.slot();
	const result: Hit[] = [];
	for (let i = 0, n = m._lux_hits_count(hits); i < n; i++) {
		const key = m._lux_hits_key(hits, i, length);
		result.push({ key: utf8(m, key, f.read(length)), score: m._lux_hits_score(hits, i) });
	}
	return result;
}

function takeStrings(f: Frame, m: LuxCoreModule, strings: number): string[] {
	f.defer(() => m._lux_strings_free(strings));
	const length = f.slot();
	const result: string[] = [];
	for (let i = 0, n = m._lux_strings_count(strings); i < n; i++) {
		const ptr = m._lux_strings_get(strings, i, length);
		result.push(utf8(m, ptr, f.read(length)));
	}
	return result;
}
