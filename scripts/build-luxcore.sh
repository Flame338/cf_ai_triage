#!/usr/bin/env bash
# Builds LuxCore into a WebAssembly reactor for Workers: src/luxcore/luxcore.{mjs,wasm}.
#
#   LUXCORE_DIR  LuxCore checkout (default F:/LuxCore)
#   EMSDK        emsdk root        (default F:/emsdk), Emscripten 4.0.0 like LuxCore's CI
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
luxcore="${LUXCORE_DIR:-F:/LuxCore}"
emsdk="${EMSDK:-F:/emsdk}"
out="$root/src/luxcore"
work="$root/build/luxcore"

emsdk_unix="$(cygpath -u "$emsdk" 2>/dev/null || echo "$emsdk")"  # PATH needs /f/... in Git Bash
export PATH="$emsdk_unix/upstream/emscripten:$emsdk_unix/upstream/bin:$PATH"
export EM_CONFIG="$emsdk/.emscripten"

# Only the in-memory C API. lux_index_save / lux_index_load / lux_index_load_with are left
# out, so the linker drops Index::save / Index::load and with them SaveFile and MappedFile.
exports=(
  _malloc _free
  _lux_status_message
  _lux_index_create _lux_index_create_with _lux_index_free
  _lux_index_add _lux_index_prepare _lux_index_commit _lux_prepared_free
  _lux_index_remove _lux_index_size
  _lux_index_stored
  _lux_index_search _lux_index_search_query
  _lux_index_snippet _lux_index_snippet_query
  _lux_index_snippet_text _lux_index_snippet_text_query
  _lux_index_suggest _lux_index_debug_stats
  _lux_hits_count _lux_hits_key _lux_hits_score _lux_hits_free
  _lux_strings_count _lux_strings_get _lux_strings_free
  _lux_text_data _lux_text_length _lux_text_free
)
joined="$(IFS=,; echo "${exports[*]}")"

# LuxCore's CI flags, minus -sNODERAWFS=1.
flags=(-std=c++20 -DNDEBUG -fwasm-exceptions -I"$luxcore/include" -I"$luxcore/api")

link=(
  -sALLOW_MEMORY_GROWTH=1 -sMAXIMUM_MEMORY=67108864
  --no-entry
  -sFILESYSTEM=0
  -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=createLuxCore
  -sENVIRONMENT=web
  -sDYNAMIC_EXECUTION=0
  -sINCOMING_MODULE_JS_API=instantiateWasm
  -sEXPORTED_FUNCTIONS="$joined"
  -sEXPORTED_RUNTIME_METHODS=HEAPU8,HEAPU32
)

mkdir -p "$work" "$out"
objs=()
for src in "$luxcore"/src/*.cpp; do
  obj="$work/$(basename "${src%.cpp}").o"
  em++ "${flags[@]}" -Oz -c "$src" -o "$obj"
  objs+=("$obj")
done

em++ "${flags[@]}" -Oz "${objs[@]}" "${link[@]}" -o "$work/luxcore.mjs"
wasm-opt -Oz --enable-exception-handling --enable-bulk-memory --enable-nontrapping-float-to-int \
  --enable-sign-ext --enable-mutable-globals \
  "$work/luxcore.wasm" -o "$out/luxcore.wasm"
cp "$work/luxcore.mjs" "$out/luxcore.mjs"

raw=$(wc -c < "$out/luxcore.wasm")
gz=$(gzip -9 -c "$out/luxcore.wasm" | wc -c)
echo "luxcore.wasm: $raw bytes raw, $gz bytes gzip -9"
