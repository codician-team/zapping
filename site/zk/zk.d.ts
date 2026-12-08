/* tslint:disable */
/* eslint-disable */

/**
 * Proof format and security parameters, as a JSON string.
 */
export function info(): string;

/**
 * The nullifier `SHA256("zap/null" || s)` as lowercase hex, for convenience.
 */
export function nullifier(s_hex: string): string;

/**
 * Prove a spend. `json` holds `s, rho, c, d, siblings[20], index, root, m`
 * (32-byte values as 64 lowercase hex characters; `d` and `index` as integers).
 * Throws if the input is malformed or the note is not under `root`.
 */
export function prove(json: string): Uint8Array;

/**
 * Verify a spend proof. `json` holds `root, nf, d, c, m`. Returns `false` for a proof
 * that does not verify; throws only if `json` is malformed.
 */
export function verify(json: string, proof: Uint8Array | number[]): boolean;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly info: () => [number, number];
    readonly nullifier: (a: number, b: number) => [number, number, number, number];
    readonly prove: (a: number, b: number) => [number, number, number, number];
    readonly verify: (a: number, b: number, c: number, d: number) => [number, number, number];
    readonly __wbindgen_exn_store: (a: number) => void;
    readonly __externref_table_alloc: () => number;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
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
