import type { Membership, ProveInput } from "./index.js";

/**
 * `prove`, in a Web Worker that is started by the first call and serves all later ones, in
 * order. Rejects where `prove` throws, and if the worker cannot start.
 */
export function proveInWorker(input: ProveInput): Promise<Membership>;

/**
 * End the worker and give back its memory, about 180 MB. Proofs still under way are
 * rejected; the next `proveInWorker` starts a new worker.
 */
export function closeWorker(): void;
