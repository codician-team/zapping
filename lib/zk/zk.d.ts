/* tslint:disable */
/* eslint-disable */

export function __wbg_reset_state(): void;

/**
 * Prove membership. `siblings` is the 20 siblings one after the other, leaf level first.
 * Throws if a length is wrong, if the entry of `s` and `rho` is not at `index` under
 * `root`, or if `code` is not theirs in the scope `t`.
 */
export function prove(s: Uint8Array | number[], rho: Uint8Array | number[], siblings: Uint8Array | number[], index: number, root: Uint8Array | number[], code: Uint8Array | number[], t: Uint8Array | number[], m: Uint8Array | number[]): Uint8Array;

/**
 * Does `proof` show membership under `root` with this code, scope tag and digest?
 * `false` for anything else, inputs of the wrong length included.
 */
export function verify(root: Uint8Array | number[], code: Uint8Array | number[], t: Uint8Array | number[], m: Uint8Array | number[], proof: Uint8Array | number[]): boolean;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly prove: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number) => [number, number, number, number];
    readonly verify: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number) => number;
    readonly __wbindgen_exn_store: (a: number) => void;
    readonly __externref_table_alloc: () => number;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __externref_table_dealloc: (a: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
