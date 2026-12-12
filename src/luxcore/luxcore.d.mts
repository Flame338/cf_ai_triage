// Types for the Emscripten glue that scripts/build-luxcore.sh generates next to this file.
// Pointers and size_t are both 32-bit numbers in wasm32.

type Ptr = number;
type Status = number;

export interface LuxCoreModule {
	readonly HEAPU8: Uint8Array;
	readonly HEAPU32: Uint32Array;

	_malloc(size: number): Ptr;
	_free(ptr: Ptr): void;

	_lux_status_message(status: Status): Ptr;

	_lux_index_create(out: Ptr): Status;
	_lux_index_create_with(config: Ptr, out: Ptr): Status;
	_lux_index_free(index: Ptr): void;

	_lux_index_add(index: Ptr, key: Ptr, keyLen: number, title: Ptr, titleLen: number, body: Ptr, bodyLen: number): Status;
	_lux_index_prepare(index: Ptr, title: Ptr, titleLen: number, body: Ptr, bodyLen: number, flags: number, out: Ptr): Status;
	_lux_index_commit(index: Ptr, key: Ptr, keyLen: number, prepared: Ptr): Status;
	_lux_prepared_free(prepared: Ptr): void;
	_lux_index_remove(index: Ptr, key: Ptr, keyLen: number, removed: Ptr): Status;
	_lux_index_size(index: Ptr, size: Ptr): Status;

	_lux_index_stored(index: Ptr, key: Ptr, keyLen: number, field: Ptr, fieldLen: number, out: Ptr): Status;
	_lux_index_search(index: Ptr, query: Ptr, queryLen: number, limit: number, out: Ptr): Status;
	_lux_index_search_query(index: Ptr, query: Ptr, queryLen: number, limit: number, out: Ptr, errorOffset: Ptr): Status;
	_lux_index_snippet(index: Ptr, key: Ptr, keyLen: number, field: Ptr, fieldLen: number, query: Ptr, queryLen: number, options: Ptr, out: Ptr): Status;
	_lux_index_snippet_query(index: Ptr, key: Ptr, keyLen: number, field: Ptr, fieldLen: number, query: Ptr, queryLen: number, options: Ptr, out: Ptr, errorOffset: Ptr): Status;
	_lux_index_snippet_text(index: Ptr, text: Ptr, textLen: number, query: Ptr, queryLen: number, options: Ptr, out: Ptr): Status;
	_lux_index_snippet_text_query(index: Ptr, text: Ptr, textLen: number, query: Ptr, queryLen: number, options: Ptr, out: Ptr, errorOffset: Ptr): Status;
	_lux_index_suggest(index: Ptr, query: Ptr, queryLen: number, limit: number, out: Ptr): Status;
	_lux_index_debug_stats(index: Ptr, out: Ptr): Status;

	_lux_hits_count(hits: Ptr): number;
	_lux_hits_key(hits: Ptr, position: number, length: Ptr): Ptr;
	_lux_hits_score(hits: Ptr, position: number): number;
	_lux_hits_free(hits: Ptr): void;

	_lux_strings_count(strings: Ptr): number;
	_lux_strings_get(strings: Ptr, position: number, length: Ptr): Ptr;
	_lux_strings_free(strings: Ptr): void;

	_lux_text_data(text: Ptr): Ptr;
	_lux_text_length(text: Ptr): number;
	_lux_text_free(text: Ptr): void;
}

export interface LuxCoreModuleOptions {
	instantiateWasm(
		imports: WebAssembly.Imports,
		receiveInstance: (instance: WebAssembly.Instance, module: WebAssembly.Module) => void,
	): WebAssembly.Exports | Record<string, never>;
}

export default function createLuxCore(options: LuxCoreModuleOptions): Promise<LuxCoreModule>;
