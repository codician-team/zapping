/** 32 bytes as 64 lowercase hex characters. */
export type Hex32 = string;

/**
 * Bytes in a buffer of their own: `Uint8Array<ArrayBuffer>` in TypeScript 5.7 and later, which
 * `fetch` and `Blob` ask for, and plain `Uint8Array` before, where that type has no parameter.
 */
export type Bytes = ReturnType<Uint8Array["slice"]>;

export interface Identity {
  /** Keep this on the device that made it. It is all you need to have the identity back. */
  readonly secret: Hex32;
  /** Public: what goes on the list. */
  readonly commitment: Hex32;
}

/** A new identity, with a random secret. */
export function identity(): Identity;
/**
 * The identity that belongs to `secret`: 32 random bytes, as such or as hex. Never derive one
 * from a password: whoever guesses it can find out which entry is yours. Throws a `TypeError`
 * for anything else, `undefined` and `null` included.
 */
export function identity(secret: Hex32 | Uint8Array): Identity;

export interface ProveInput {
  /** The commitments, in the order everybody uses. At most 1,048,576. */
  list: readonly Hex32[];
  identity: Pick<Identity, "secret">;
  /** What the code is for: one identity has one code per scope. Taken exactly as given. */
  scope: string;
  /** What the proof signs. Taken exactly as given. */
  message: string;
}

export interface Membership {
  /** The same for every proof of this identity in this scope. */
  code: Hex32;
  /** About 295 KB. */
  proof: Bytes;
}

/**
 * Prove that `identity` is on `list`. Takes about a second and blocks: in a page, use
 * `proveInWorker` from "zapping/browser". Throws if the identity is not on the list or an
 * input is malformed.
 */
export function prove(input: ProveInput): Membership;

interface Claim {
  scope: string;
  message: string;
  code: Hex32;
  proof: Uint8Array;
}

export type VerifyInput =
  | (Claim & { list: readonly Hex32[]; root?: Hex32 })
  /** `root` must be one you computed with `rootOf` from a list you have checked. */
  | (Claim & { root: Hex32; list?: undefined });

/**
 * Does the proof hold? `false`, never an exception, for anything malformed. Every input has
 * one accepted form: a code in capitals, for example, is `false`.
 * It does not know whether `code` was used before: remember the codes of each scope.
 */
export function verify(input: VerifyInput): boolean;

/** The one value that stands for a whole list, order included. */
export function rootOf(list: readonly Hex32[]): Hex32;

/** The code `prove` would give, without the proof. */
export function codeFor(identity: Pick<Identity, "secret">, scope: string): Hex32;
