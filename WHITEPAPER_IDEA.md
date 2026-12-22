# Zapping: A Keyless, Hash-Only Federated Ecash Mint for Bitcoin

The Zapping project · zapp.ing

**Version 1.5, 22 December 2026. Design document. A working mint at zapp.ing runs the token rules of Section 5, with hash-only zero-knowledge spend proofs, and takes test-network bitcoin in and out over Lightning (Mutinynet). The federation is designed, not built. Nothing here is peer reviewed.**

## Abstract

Bitcoin ecash mints issue private bearer tokens by signing them with an elliptic-curve key. If that curve is ever broken, by a quantum computer or by new cryptanalysis, anyone can derive the key and print tokens the mint cannot tell from real ones. Splitting the key among a federation does not help, because the combined public key reveals the whole key. We propose a federated mint that has no issuance key. Tokens are hash commitments in a public append-only tree, a spend is a zero-knowledge proof of membership plus a one-time nullifier, and the federation's only job in issuance is to agree on the tree. Token soundness and privacy rest on one primitive, SHA-256, modelled as a random oracle; it is the hash Bitcoin mining already depends on. The concept dates to 1999. Our contribution is a design for a federation built for this purpose, with explicit rules for what happens when guardians or users misbehave; a break analysis of deployed ecash; and a migration path for existing mints. Costs are larger messages, wallets that must stay in sync with the tree, computational rather than unconditional privacy, and large hash-based signatures for guardians. The reserves stay under elliptic-curve keys until Bitcoin itself upgrades.

## 1. Motivation

In the first week of December 2026, the US National Security Agency urged faster adoption of post-quantum cryptography, and two AI labs said their unreleased models had found mathematical weaknesses in legacy internet cryptography, while stressing there was no immediate threat [19]. Bitcoin fell from about $61,000 on 1 December to about $40,900 on 5 December, its lowest level in nearly three years [15][19]. No quantum computer has been publicly shown to be capable of breaking Bitcoin's cryptography [16]. On 3 December nine Bitcoin developers, signing as individuals, made post-quantum signatures their top priority [17].

On 6 December the Ethereum Foundation warned that BN254, a curve used by many zero-knowledge systems, "should now be treated as insecure", also against ordinary computers [30]. The warning is not about the curves ecash uses. It does show how such news arrives: as a notice to withdraw, addressed to systems already in use.

The developers' statement covers coins on the blockchain. It does not cover ecash. Fedimint's issuance uses threshold blind signatures over BLS12-381 [26]. Cashu's specification moved its current keysets to blind signatures on the same curve on 5 December 2026, keeping secp256k1 for token secrets and spend signatures; earlier keysets use secp256k1 throughout [20]. At the commits we read on 8 December, neither mint implementation (Nutshell, CDK) contained the new scheme, and one wallet library (cashu-ts) did. Mints built on that software still sign with secp256k1. A July 2026 summary by Cashu's lead developer of what the project had built and explored listed the move from secp256k1 to pairing-based cryptography and anonymous credentials, and named no post-quantum work [9]. No post-quantum blind signature scheme is widely deployed [18].

A federation is the strongest custody model ecash has, and it is the hardest to make post-quantum by replacing the signature. It needs a blind signature that is also a threshold signature, and the first lattice-based one was published in 2025 [10]. Removing the signature removes that problem.

The December statements also argue for something stronger than swapping one algorithm for another. If weaknesses can appear without notice, the safest design is the one with the fewest assumptions.

## 2. How deployed ecash works

The Cashu specification defines two issuance schemes [20].

**Earlier keysets (secp256k1).** The mint holds a secret key k per denomination and publishes K = kG. The wallet picks a secret x, computes Y = hash_to_curve(x), and sends the blinded point B = Y + rG. The mint returns kB, and the wallet removes the blinding to get C = kY.

**Current keysets (BLS12-381, "v3").** The mint holds a scalar a per denomination and publishes K = a·g2. The wallet maps x to a point Y in the group G1 and sends B = rY. The mint returns aB, and the wallet computes C = r⁻¹·aB = aY. Anyone can check a token with the pairing equation e(C, g2) = e(Y, K). The secret x is itself a secp256k1 public key, and a spend must carry a Schnorr signature under it.

In both schemes the token is the pair (x, C), and the mint accepts any pair where C is a valid signature on x and x has not been spent.

Three facts matter for what follows:

- **Blinding is unconditional.** When r is uniformly random, B carries no information about Y in either scheme. No future computer can link issuance to spending.
- **Mints that support restore keep issuance records.** The restore specification requires the mint to store every blinded message with its signature [21]. In practice the endpoint acts as a record of every blind signature the mint has produced [6]. Support for restore is optional.
- **Wallets derive x and r from a seed for ordinary outputs only.** The derivation is BIP32 for the oldest keysets and HMAC-SHA256 keyed by the seed for the two newer versions [22]. In the three implementations we read (Nutshell, CDK, cashu-ts), outputs with spending conditions get a random blinding factor, and cashu-ts also offers fully random outputs for wallets without a seed [26].

**Fedimint** is a federation: a fixed group of guardians who run a consensus protocol, hold bitcoin in a shared on-chain wallet, and issue ecash together. Its token scheme has the same shape as Cashu's current one: multiplicative blinding on BLS12-381, with the signing key shared among the guardians and the aggregate public key in every client's configuration. The federation records each blinded message it signs and never deletes the record. Its client derives a note's spending key and its blinding key from one secret through HKDF [26]. Fedimint is modular: consensus, custody and Lightning are separate from the token scheme, which is one replaceable module among several.

## 3. Break analysis of deployed ecash

This section is the authors' own reasoning. It has been checked against the Cashu specifications and against the source code of Nutshell, CDK, cashu-ts and Fedimint as of 8 December 2026 [26]. That is a check by the authors, not an independent review, and no maintainer of those projects has seen it. Assume an adversary who can compute discrete logarithms on the curve the mint signs with: secp256k1 for earlier Cashu keysets, BLS12-381 for current ones and for Fedimint. Where the second curve of the current Cashu scheme matters, we say so.

**Finding 1: anyone can forge, and the mint cannot see it.** The adversary derives the signing key from the public key K, or from any single token, since the key is the discrete logarithm of C to the base Y. They can then produce a valid (x, C) for any x. The mint's check passes, and its records cannot separate forged tokens from honest ones, because blinding hides both. Jakobsson and Yung introduced the stolen-key version of this attack [23]. It is known as the bank robbery attack, and Sander and Ta-Shma designed against it [1]. Here no robbery is needed. Proof-of-liabilities reports can show an imbalance between issued and burned tokens [4], but only after the fact, and they cannot say which tokens are forged.

A threshold federation is no defence. Fedimint's aggregate public key is public, and its discrete logarithm is the full signing key, so the adversary needs no guardian.

In Cashu's current scheme, a break of secp256k1 alone does not allow forgery. It defeats key-locked tokens: anyone who sees a token locked to a key can derive that key from the secret and spend it. Bearer tokens already travel with their key.

**Finding 2: blinding factors cannot prove ownership.** A natural rescue is to ask holders to reveal r and show that their token matches a logged issuance. The adversary can do the same. For any logged B and any fresh Y', a matching blinding factor exists and the adversary can compute it: r' = dlog(B − Y') in the earlier scheme, and r' = the discrete logarithm of B to the base Y' in the current one. The property that makes ecash perfectly private also makes ownership unprovable after a break.

The mint also cannot tell which logged issuances have already been spent. A forger can therefore claim against every blinded message the mint has ever signed, not only the outstanding ones.

**Finding 3: seed-derived tokens can be rescued, within limits.** If a wallet derives x and r from a seed, the holder can prove in zero knowledge that both come from one seed and that the resulting blinded message is in the mint's log. A forger would need a seed whose outputs satisfy the same equation, which means inverting the hash. The same idea, called seed-lifting, has been proposed for Bitcoin, where a forger would need a colliding BIP-32 seed [14]. All three Cashu derivation versions qualify [22], and so does every note made by Fedimint's client. With N messages in the log, a forger's work falls by a factor of N, which leaves a wide margin for any realistic log. Three limits apply:

- **The proof must start from the seed.** A proof that only shows knowledge of x and r is worthless, because Finding 2 gives a forger a matching r for any x.
- **Only the wallet that blinded a token can rescue it, and only if it derived the blinding factor.** A token that was received and not yet swapped was blinded under the sender's seed. A token with spending conditions was blinded with a random factor in all three Cashu implementations we read, so today it cannot be rescued by anyone.
- **The proof is heavy.** It computes the scheme's curve operations inside the circuit: secp256k1 for earlier keysets, and both secp256k1 and BLS12-381 for current ones. The BIP32 derivation adds a curve multiplication of its own.

Tokens made with random blinding factors have no such path.

**Finding 4: no rescue is complete.** Before a break is noticed, forged tokens can be swapped for fresh ones with honestly derived secrets. Those pass any later rescue check. A rescue can stop forgery after it is declared; it cannot undo forgery before. Only a system where every spend is hash-sound from the start closes this.

## 4. Design goals and threat model

Goals:

1. No secret whose exposure lets anyone create valid tokens.
2. No single operator: a federation of guardians, with no threshold cryptography needed for issuance.
3. Token soundness and unlinkability from hash functions only.
4. Outstanding supply that anyone can count.
5. The same payment flow: Lightning in, instant private transfers, Lightning out. Wallets do take on the work of following the tree (Section 5).

The federation has n guardians, of whom at most f are faulty, with n ≥ 3f + 1. The adversary can break any elliptic-curve or pairing assumption, observe all network traffic, act as a user, and control up to f guardians. The federation is custodial: beyond f faulty guardians the guarantees weaken, and a colluding 2f + 1 can take the reserves outright, as in any federation today. Section 11 gives the thresholds and the guardrails. We do not defend against hash function breaks, a federation that refuses service, or theft of the reserve funds.

"Keyless" means no issuance key. Guardians still hold keys for consensus and for the on-chain reserves. In our federation design the consensus keys are hash-based; the reserve keys are Bitcoin's own (Section 6).

## 5. Construction

Let H be a domain-separated hash function. We propose SHA-256 throughout, so that commitments add no assumption beyond Bitcoin's own. Each tag is exactly 8 bytes and d is an 8-byte big-endian integer, so every field starts on a 32-bit word boundary inside SHA-256, which keeps the proof circuit simple.

**Notes.** A note has a denomination d (a power of two, public), a 256-bit secret s, a 256-bit blinder ρ, and a condition hash c (zero if unconditional).

```
commitment  cm = H("zap/note" ‖ d ‖ s ‖ ρ ‖ c)
nullifier   nf = H("zap/null" ‖ s)
node        n  = H("zap/node" ‖ left ‖ right)
```

**Tree.** For each epoch and denomination, the federation keeps an append-only Merkle tree of commitments and a set of spent nullifiers. Both are public. Epochs play the role keysets play in Cashu.

**Spend proof.** To spend from the tree for denomination d, a wallet publishes nf and a zero-knowledge proof of this statement:

> I know s, ρ, c and a Merkle path such that cm = H("zap/note" ‖ d ‖ s ‖ ρ ‖ c) is a leaf under root R, where d is the denomination of that tree; nf = H("zap/null" ‖ s); and condition c is satisfied. This proof is bound to the transaction it appears in.

R is any recent root. Fixing d to the tree's denomination means a commitment placed in the wrong tree can never be spent, so guardians do not need to check d when they append. Binding to the transaction stops an observer from lifting the proof onto a different one; Section 6 discusses how that binding is achieved inside a federation.

The proof system is transparent and hash-based, configured for zero knowledge. It may be a STARK or a system of the Ligero family, such as Google's Longfellow [28]. In both, soundness needs no elliptic-curve assumption: the underlying interactive protocol is information-theoretically sound, and making it non-interactive relies on the hash behaving as a random oracle [24][12]. Two conditions keep the hash-only claim true. The prover's internal hash, used for its own Merkle commitments and challenges, must also be SHA-256, where several widely used provers default to newer arithmetic hashes. And zero knowledge must be switched on, which is not the default in every prover. On 8 December 2026 three provers met both conditions with SHA-256: Binius64, Plonky3 and Longfellow [29]. The mint at zapp.ing uses Plonky3.

**Operations.**

| Operation | Wallet sends | Federation does |
|---|---|---|
| Mint | A deposit, output commitments | Appends commitments |
| Swap | Nullifiers and proofs, output commitments worth the inputs less the fee | Verifies, records nullifiers, appends outputs |
| Melt | Nullifiers and proofs, a withdrawal request | Verifies, records nullifiers, pays out |
| Send | Either hands over a note's opening, or swaps into commitments the receiver supplied | As swap |

When the receiver supplies the commitments, the sender never learns the new secrets, so the receiver does not need a second swap. A note handed over by its opening is not final: the sender still knows s and can spend it first, so the receiver must swap it, as with an ecash token today.

**Path retrieval.** A wallet needs the Merkle path for its leaf, and asking a guardian for one path reveals which leaf it holds. The baseline is to download the full leaf list for its denomination and epoch from any guardian or a mirror. Paths change as the tree grows, so the wallet must keep following new leaves until it spends. Wallets are therefore stateful in a way ecash wallets are not today. Epoch size sets both the download and the anonymity set, which is per denomination.

## 6. Federation

We specify our own federation, built for a keyless mint, and use an existing framework only to prototype it. The reason is concrete and comes from reading that framework's code, described at the end of this section. Section 11 sets out what happens when guardians or users misbehave.

**What guardians do.** Guardians run a Byzantine fault tolerant consensus that puts transactions in one agreed order. Each guardian verifies every spend proof itself, checks that the nullifier is new, and appends the output commitments. Every honest guardian therefore holds the same trees and the same nullifier set.

**No shared secret for issuance.** Today's federations sign tokens with a threshold key: a key generation ceremony at setup, a share held by each guardian, and signature shares combined for every token. Finding 1 shows that the threshold does not survive a curve break, and the post-quantum replacement is new lattice cryptography [10]. A keyless federation needs none of it. Agreeing on an append-only list is the whole issuance protocol.

**Design rules.** The federation follows five rules.

1. **Validity is checked, not voted.** A guardian accepts a spend because the proof verifies, not because other guardians say so. Faulty guardians can stall or reorder transactions, but they cannot make an honest guardian accept a spend without a valid proof.
2. **A proof is bound to its transaction by a hash.** A transaction has a body (nullifiers and output commitments) and witnesses (the proofs). Each proof takes the hash of the body as a public input. No signature is involved, so nothing about the binding depends on a curve.
3. **Guardians sign with hash-based signatures.** Consensus messages and epoch roots are signed with SLH-DSA, the stateless hash-based scheme standardised by NIST. Signatures are about 8 to 17 KB at the 128-bit level, against 64 bytes today. Which messages must carry one, and which can be authenticated more cheaply, is an open design question.
4. **Transactions are sized for proofs.** There is no small fixed cap. Bodies are kept in the ordered history; witnesses are stored beside it, so that they can later be aggregated or pruned without changing the history.
5. **Lightning through hash locks.** A Lightning gateway is an ordinary user of the federation. To pay out, a user locks a note that the gateway can claim by revealing the payment preimage, or that returns to the user after a timeout. To pay in, the gateway locks a note the same way in the other direction. Both use only the hash lock, time lock and owner lock of Section 8. In this simple form the receiver must be online to claim an incoming payment.

**What stays on elliptic curves.** The reserves are bitcoin in a multisignature wallet held by the guardians, and Bitcoin today offers only elliptic-curve signatures. Lightning itself is the same. Neither can be fixed by this design. The custody component is kept separate so that it can move to post-quantum Bitcoin scripts when they exist.

**How to build it.** We see three routes, in increasing order of work.

| Route | What it is | Result |
|---|---|---|
| Prototype | A module inside unmodified Fedimint | Tests proving time and guardian load; inherits the three limits below, and no proof fits its transactions |
| Our federation, from Fedimint's base | Fedimint's consensus and custody code, which is MIT-licensed, with rules 2 to 4 changed in its core | The design above, reusing custody code that is already in production use |
| Our federation, from nothing | New consensus, custody and client code | The design above, with the largest cost and the most risk in custody |

We propose the first route only as a quick experiment, since it has to verify proofs outside the ordered transaction, and the second to build the product. Custody is where federations lose money, and writing it again is hard to justify.

**Why not simply a Fedimint module.** Fedimint lets the token scheme be replaced: a module defines inputs, outputs and an audit of what it owes [26]. The keyless scheme maps onto that interface directly, with a commitment as an output and a nullifier with its proof as an input. But three things in Fedimint's core contradict the rules above.

1. **Transaction size.** A Fedimint transaction is capped at just under 50,000 bytes. Published benchmarks put a spend proof at roughly 140 to 450 KB (Section 12), so no proof fits. The workaround is to verify proofs outside the ordered transaction and record the result with small consensus items, which makes validity voted and breaks rule 1.
2. **Transaction authorisation.** Every input must name a secp256k1 public key, and a transaction is authorised by Schnorr signatures under those keys. The transaction's identifier covers its inputs, so a proof carried in an input cannot be bound to it directly. A module can have the proof commit to a one-time key that then signs the transaction. Forgery stays impossible, but after a curve break someone who sees a transaction before it is ordered could re-sign it with different outputs. This breaks rule 2.
3. **Guardian keys.** Guardians sign each session of consensus history with secp256k1 Schnorr signatures and authenticate to each other with elliptic-curve transport keys. After a curve break, an attacker could present forged signed history to a client or auditor who is syncing. This breaks rule 3.

A module is therefore hash-only in its token layer and no further. That is enough for a prototype and not enough for the claim in this paper's title.

**A single operator** is the case n = 1. The construction in Section 5 works unchanged as a stand-alone mint, and that may be the simplest way to benchmark it. We do not propose it as the product.

## 7. Public supply audit

Every leaf enters the tree through a deposit or a swap, and every exit is a nullifier. The federation's ordered transaction history is the log. Anyone who replays it can compute outstanding supply per denomination as leaves minus nullifiers.

Fedimint's guardians already audit assets against liabilities among themselves and halt if liabilities exceed assets. That audit cannot see forged tokens under a threshold signature scheme. Here it can, and outsiders can run the token side of it too.

A colluding quorum of 2f + 1 guardians can still append unbacked leaves, but they appear in the public count. Inflation cannot be hidden; it can only be declared. Whether the declared supply is backed is a proof-of-reserves question [3]. In a federation, value enters and leaves through on-chain transactions, so the count can be compared with the federation's holdings on Bitcoin. Section 11 defines a reserve statement, published at every epoch close, that lets anyone make the comparison.

The audit has a cost. To confirm that swaps created no value, an auditor must verify every spend proof in the history. At the proof sizes in Section 12, a million spends is roughly 140 to 450 GB, and every guardian stores it too. Aggregating proofs per epoch would shrink this and is listed as an open problem.

To stop a federation showing different trees to different users, roots are chained by epoch and anchored to Bitcoin. A proposed proof-of-liabilities specification for Cashu already uses epoch chaining and OpenTimestamps anchoring [5], and we adopt the same pattern.

## 8. Spending conditions without public keys

The condition hash c commits to a small script evaluated inside the proof:

- **Hash lock:** reveal p such that H(p) = h.
- **Time lock:** the federation's agreed time is past T.
- **Owner lock:** prove knowledge of a secret w with H(w) = a, without revealing w. The value a works as a reusable address with no elliptic curve.
- **AND / OR** of the above.

A Cashu proposal for Cairo spending conditions has the mint verify a STARK proof that a program ran correctly, with the proof made in the browser [8]. It is a proposal with a proving library, not deployed practice, but it suggests server-side verification is practical.

**Application: refundable bonds.** A sender locks a note that can be spent two ways. The slash path needs a preimage held by the host and an owner lock held by a neutral beneficiary. The refund path needs the sender's owner lock after time T. The host can slash but not collect, the beneficiary can collect but not slash, and the sender is refunded by default. Authority is split, and no public key is involved. A first use is a refundable stake on security reports and pull requests.

## 9. Migration for existing mints

A keyless federation is a new system. Existing mints and federations can add protection first.

1. **Keep issuance logs.** A Cashu mint that supports restore already stores every blinded message [21]. Nutshell and CDK both enable restore by default, keep the record across keyset rotation, and delete only rows that were never signed; Fedimint records every blinded message in consensus [26]. The remaining risk is an operator pruning the database by hand. Tokens whose blinding the holder can re-derive are then rescuable within the limits of Finding 3.
2. **Derive every blinding factor by hash.** Wallets compute r from a seed [22] or as r = H(x ‖ ρ), for every output, including outputs with spending conditions. Nothing changes on the wire and no bytes are added. The change is in wallets: today all three Cashu implementations use a random r for outputs with spending conditions. The factor must depend on x; r = H(ρ) alone would leave only birthday-level protection against the attack described below. After a declared break, redemption reveals x as today and adds a zero-knowledge proof that some logged blinded message was built from x with a hash-derived r. The existing list of spent secrets still prevents double spending. To let holders build that proof without revealing which message is theirs, the mint publishes the list of logged blinded messages, which reveal nothing on their own.
3. **Declare a break.** The operator or the guardians switch to proof-only redemption. The trigger is a governance decision; public signals such as movement of long-exposed coins can inform it.
4. **Move to keyless trees.** Users reissue into a keyless federation at their own pace.

A tempting alternative to step 2 is to have wallets attach a 32-byte commitment H(x ‖ ρ) to each blinded message for the mint to log. That is unsound. The mint signs blind, so it cannot check that the commitment is to the same x it is signing. A user could commit to a different x', spend x normally before the break, and redeem x' by membership proof afterwards, repeating this with every swap. Tying the proof to the blinded message does not help, because after a break a matching blinding factor exists for any x'. Deriving r by hash closes the gap: a second secret that fits the same blinded message would require inverting the hash.

Finding 4 bounds what steps 1–3 achieve. Tokens issued with a random blinding factor stay unrescuable, which is the argument for changing wallets early.

## 10. Security analysis

- **Unforgeability.** A valid spend without an unspent logged commitment requires a hash collision or preimage, or a break of the proof system's soundness. There is no issuance key to steal, and no threshold of guardians holds one.
- **Double spending.** Each note has one nullifier, and every honest guardian rejects repeats.
- **Unlinkability.** The proof reveals nothing about which leaf is spent. Hash commitments are binding under collision resistance and hiding in the random-oracle model. Both properties are computational. This is weaker than the unconditional blinding of today's ecash.
- **Strength of the proof in the running mint.** About 104 bits under the usual conjecture for proofs of this kind. Proven are about 59 bits by the established analysis, or 44 if the proof of work inside the proof is not counted [32]. That is enough for test coins and not for real money. A second statement built with the same tools reaches 100 proven bits for its weakest step, counting proof of work, with proofs twice as large (Section 16). A mint that holds real money should start from parameters like those.
- **Timing.** Spending soon after minting, in a small tree, narrows the anonymity set. This is true of all ecash.
- **Faulty guardians.** Up to f guardians can delay or reorder transactions. They cannot create tokens without a deposit or a valid proof. Beyond f the guarantees weaken: f + 1 can stall or attempt a split history, and a colluding 2f + 1 can append unbacked leaves, which are publicly countable, and take the reserves. Section 11 gives the thresholds and the federation's responses.

Not protected:

- **Reserves held under elliptic-curve keys.** This limits the whole proposal. Until Bitcoin moves to post-quantum keys, a curve break empties the federation's reserves however its tokens are issued. A keyless federation removes silent forgery; it is only as safe as Bitcoin's own migration.
- **Lightning.** The Lightning network relies on elliptic curves. Inside the federation, gateway swaps use only hash and time locks, so a break affects payments in flight on the Lightning side, not the token supply.
- **The prototype.** A module inside unmodified Fedimint inherits that software's curve assumptions for transaction authorisation and guardian signatures (Section 6).
- **Federation insolvency or exit, and transport security.**

## 11. Misbehaviour and guardrails

This section says who can do what, and what the federation does about it. With n = 3f + 1 guardians, three thresholds matter.

| Number of guardians acting together | What they can do |
|---|---|
| Up to f | Delay or reorder transactions. Nothing that touches funds or the token supply |
| f + 1 | Stall the federation by not taking part; pause new deposits. If they collude and can also split the network, sign two conflicting histories and spend the same note in each |
| 2f + 1 | Change the guardian set, upgrade the software, enter withdraw-only mode. If they collude, move the reserves and append unbacked leaves outright |

For n = 4 these are 1, 2 and 3 guardians. For n = 7 they are 2, 3 and 5. Nobody at any threshold can make an honest guardian accept a spend without a valid proof.

### Rules for guardians

**The manifest.** A federation is defined by a manifest that every guardian signs: the guardian list with each operator's public identity and hash-based public key, the reserve wallet's descriptor, the hash of the software release, the fee schedule, the supply cap and the epoch length. The hash of the manifest is the federation's identifier, and wallets pin it. A wallet shows the manifest to the user before first use and labels a federation as unverified if its guardians are anonymous or fewer than four. Independence cannot be proved by cryptography; it is made a public, signed claim that operators answer for.

**Changing guardians.** A reconfiguration is a transaction signed by 2f + 1 current guardians and ordered by consensus. It carries the new manifest and takes effect at the next epoch boundary. The reserves move to the new wallet in one on-chain transaction signed by the old set. Because issuance has no shared key, nothing else has to be redone. A guardian can be removed without its consent, and wallets follow the chain of manifests, each signed by the set before it.

**Fault proofs.** Every consensus message is signed, so three kinds of misbehaviour leave evidence anyone can check: two conflicting signed messages for the same slot, a signed proposal that contains an invalid transaction, and a signed epoch root that does not follow from replaying the history. On seeing a fault proof, honest guardians stop accepting proposals from that guardian at once and write the proof into the history. Removal follows by reconfiguration. A split history is the serious case: it cannot be produced without at least f + 1 guardians signing conflicting messages, so it always names its authors.

**Large withdrawals wait.** An on-chain withdrawal above a size set in the manifest is signed one epoch after it is ordered. Guardians and mirrors exchange signed roots in the meantime, so a split history surfaces as a fault proof before the bitcoin leaves.

**Supply cap.** The manifest fixes the largest total supply the federation will carry. Every honest guardian refuses a deposit that would exceed it. The cap bounds what any failure can cost, and it is the federation's statement of how much trust it is asking for.

**Reserve statement.** At each epoch close the guardians sign the epoch root, the supply per denomination, and the list of reserve outputs on Bitcoin with the derivation data for each. Anyone with a Bitcoin node checks that each output is unspent, that it pays to a script derived from the manifest's descriptor, and that the total is at least the supply. Scripts under that descriptor can only be spent by the guardian quorum, so the coins cannot be borrowed for the count. Liabilities are public by construction (Section 7), and this makes assets public too. The excess of reserves over supply is the fees collected so far, and guardians may withdraw only that excess, in a logged transaction.

**The turnstile.** For every tree, the number of nullifiers can never exceed the number of leaves. A spend that would break this is rejected, that tree is frozen, and the event is published. It cannot happen unless a hash or the proof system has failed, so it is the federation's alarm for exactly the failure the rest of the design cannot see. It guarantees that no more value leaves a tree than entered it.

**Pauses.** There are two switches, and neither can freeze funds.

- *Pause deposits:* f + 1 guardians. New value stops entering; swaps and withdrawals continue.
- *Withdraw-only mode:* 2f + 1 guardians. Only withdrawals are processed. It is the first step of an orderly shutdown, which then runs for a notice period stated in the manifest and ends with a final signed and anchored state.

Both expire after a fixed number of epochs unless renewed, and both are recorded in the history with their signatures. There is no switch that stops withdrawals while consensus is running.

**Time.** A time lock compares against the median of the guardians' clocks, agreed in consensus. With at most f faulty guardians the median always lies between two honest clocks.

**Upgrades.** A release is identified by its hash, and builds are reproducible so that anyone can confirm a guardian's binary matches the published source. A new release, a new circuit or a new prover takes effect only through reconfiguration, with at least one epoch of notice, and always starts a new epoch. Notes in older epochs stay spendable under the rules they were created with.

### Rules for users and outsiders

**Fees.** Every transaction pays a fee per input, set in the manifest, by making its outputs worth less than its inputs. The fee prices what a spend costs the federation: a proof of several hundred kilobytes stored by every guardian. Swapping one's own notes back and forth to fill storage therefore costs the attacker in proportion to the damage.

**Stamps.** A fee is only paid by a valid transaction, so invalid ones need a second defence. Each submission carries a small SHA-256 proof of work over the transaction body. Checking it takes microseconds; making it costs an honest phone a fraction of a second. Guardians raise the difficulty under load. This keeps the anti-spam mechanism inside the hash-only rule.

**Check before proposing.** A guardian verifies a transaction before it proposes it for ordering, cheap checks first: format, stamp, a recent root, an unspent nullifier, then the proof. A flood of invalid transactions therefore costs only the guardian that received it. A guardian that proposes an invalid transaction has signed a fault proof against itself.

**Gateways.** A Lightning gateway holds no special position. Every swap with one is a hash lock with a timeout (Section 6), so a gateway that disappears costs the user a delay and nothing else.

### Rules for wallets

Guardians see network addresses and timing even though they cannot see which note is spent. Wallets therefore:

- fetch the leaf list in bulk from a mirror or a guardian, and never ask for a single path;
- send transactions through Tor or an oblivious relay by default;
- wait a random interval between receiving a note and spending it, unless the user overrides it;
- verify every root against the guardians' signatures and the Bitcoin anchor before using it.

### If the federation disappears

The last anchored root and the public history outlive the guardians. A holder can prove ownership of an unspent note against that root with the same proof used for spending. This does not move any bitcoin, but it gives every holder a verifiable claim that a successor federation, the remaining guardians or a court can honour without trusting anyone's records.

### What these rules do not do

- **They do not stop 2f + 1 colluding guardians from taking the reserves, or f + 1 from attempting a split history.** No custodial design does. The cap limits the loss, the withdrawal delay and reserve statement expose it within one epoch, fault proofs name who did it, and the manifest says who is answerable.
- **They do not recover funds if more than f guardians are lost for good.** Guardians keep offline key backups, and n is chosen so that f is comfortable.
- **They do not prevent a forger with a broken proof system from spending other holders' notes.** The turnstile stops them taking more than was deposited and raises the alarm; it does not make the earlier holders whole.

## 12. Expected costs

The proof figures marked "measured" are for our own statement at tree depth 20, with Plonky3, on one thread of an Apple M4 Max laptop [32]. The rest are expectations, drawn from published benchmarks of neighbouring statements that a companion survey collects [29]. Nothing has been measured on a phone.

| Item | Deployed ecash | Keyless federation |
|---|---|---|
| Spend message | A few hundred bytes | Measured: about 145 KB per proof. Published for other provers: roughly 140–450 KB [27][28] |
| Wallet work per spend | Negligible | Measured: one proof, about 1 s in a browser's WebAssembly and 0.23 s in native code |
| Wallet memory while proving | Negligible | Measured: 172 MB in WebAssembly. Other provers: tens of MB to about 400 MB |
| Wallet state | Its own tokens | Its notes plus the leaf list, kept in sync |
| Guardian work per spend | One curve multiplication or pairing check | Measured: one proof verification, 1.4 ms in native code, by every guardian |
| Guardian storage | Small records | Every proof, on every guardian |
| Guardian signatures | 64 bytes | About 8–17 KB each |
| Fee and anti-spam | Optional fee | A fee per input and a small proof-of-work stamp on every submission |
| Setup | Key generation ceremony for the signing key | None for issuance |
| Privacy | Unconditional | Computational |
| Offline hand-off | Tiny token | Small note; proof made at spend |
| Supply audit | Internal; blind to forgery | Public; auditor verifies every proof |

Using SHA-256 inside the proof is slower than a proof-friendly hash. We accept that cost to avoid a younger assumption.

Our statement is 43 SHA-256 compressions at tree depth 20 and 67 at depth 32. Size and speed pull in different directions among the provers that qualify [29]:

- **Binius64** is the fastest in the Ethereum Foundation's client-side benchmark: 67 ms, 425 KB and 260 MB for 33 compressions in zero knowledge, at 96 bits of security [27].
- **Longfellow** has the smallest proofs: 138 KB, 134 ms and 42 MiB for a complete credential presentation, a statement of similar weight, and about 4 ms per SHA-256 compression on one core [28]. Its SHA-256-only version is not final.
- **Plonky3** had no published figure for SHA-256 in zero knowledge, so we measured it: 145 KB, 229 ms and 178 MB for our 43 compressions, on one thread, at 104 conjectured bits [32].

A recent survey gives 50–200 KB as a rough figure for STARK proofs [11]. That holds only for the smallest of these. No hash-based zero-knowledge prover in the published data is near 45 KB.

## 13. Related work and novelty

| Work | Contribution | Difference here |
|---|---|---|
| Sander and Ta-Shma, 1999 [1] | Signature-free ecash where the bank holds no secret | Practical proofs, a federation, break analysis |
| Fedimint [26] | Federated ecash with threshold blind signatures and replaceable modules | A federation with no issuance key and hash-based guardian signatures; Fedimint's code is the prototype vehicle and a possible base |
| Bank of Canada, 2023 [2] | Quantum-safe secret-free credentials from a Merkle tree and membership proofs | Money rather than credentials; Bitcoin setting |
| Lattice threshold blind signatures, 2025 [10] | First post-quantum threshold blind signature | Hash-only; no threshold cryptography for issuance |
| Note-and-nullifier pools [13], including a post-quantum one built on STARKs [25] | Merkle-tree notes spent by nullifier, on blockchains | A custodial federation; no chain of its own |
| Blind Spots in Blind Signatures, 2026 [7] | A system-level security analysis of deployed Chaumian ecash | Our analysis assumes the curve itself is broken |
| Google Longfellow [28] | Hash-based zero-knowledge proofs of SHA-256 and signatures, run on phones for identity credentials | A candidate proof system here; applied to money |
| Seed-lifting [14] | Rescue for Bitcoin coins | Applied to ecash tokens |

The keyless concept is 27 years old. We claim only the application to a Bitcoin federation, the analysis in Section 3, the migration path, and the federation design in Sections 6 and 11. A limited search on 8 December 2026 found no proposal or implementation of this design for Cashu or Fedimint; that does not establish priority.

## 14. Limitations and open problems

- The cost of hash-based guardian signatures in consensus, and which messages need them.
- How much of an existing federation's code, custody above all, can be reused safely once its core is changed.
- Receiving a Lightning payment while the receiver is offline.
- Private path retrieval without downloading the full leaf list.
- The choice of prover, and concrete post-quantum security parameters for it. The fastest published figures are at 96 bits. The running mint uses Plonky3 at 104 conjectured and about 59 proven bits, which is too little for real money.
- History growth, and whether per-epoch proof aggregation is worth its complexity.
- Hidden amounts, which need in-proof arithmetic and complicate the supply count.
- A penalty for guardians that a neutral party can enforce. Bitcoin offers no such party, so the design relies on public identity, the supply cap and fault proofs.
- Independent verifier implementations, so that one software bug cannot accept a false proof. There is a second one now, written separately in plain JavaScript [34], and it found a case the first had accepted: proofs carrying extra data that was ignored. Both come from this project, so one written by somebody else is still missing.
- Fee levels and stamp difficulty that deter abuse without burdening small payments.
- Whether phone-class proving is fast enough for tap-to-pay.
- The cost of the rescue proof in Section 9, which computes one or two foreign curves inside the circuit.
- Tokens the holder did not blind, which no rescue covers.
- Fedimint's newer mint module, which we examined only far enough to see that it also records issuances.

## 15. Evaluation plan

Hypotheses, with thresholds to be fixed before measurement:

- **H1.** A mid-range phone produces a spend proof in a few seconds. Published phone measurements of a comparable statement are under one second [28]; our statement has not been measured on a phone.
- **H2.** A proof of our exact statement, at the security level we fix, is at most 450 KB with every qualifying prover and at most 200 KB with at least one. The second half holds: 145 KB with Plonky3, at 104 conjectured bits. The other two provers have not been measured.
- **H3.** An independent auditor replaying the public history reproduces the federation's stated supply.
- **H4.** A seed-derivation rescue proof is feasible for at least one deployed wallet.
- **H5.** A four-guardian test federation processes keyless spends with verification taking tens of milliseconds per guardian.
- **H6.** Consensus with hash-based guardian signatures keeps up with the federation's normal transaction rate.
- **H7.** The proof-of-work stamp costs a mid-range phone under a quarter of a second, and a guardian rejects an invalid submission in under a millisecond when the stamp or format is wrong.

If H1 fails badly, the project narrows to desktop wallets and automated agents, or stops. Published data already shows that proofs exceed 45 KB, so a prototype inside unmodified Fedimint must use the weaker out-of-transaction verification described in Section 6, and only our own federation can carry proofs properly.

Milestones:

1. Publish this design and seek review from Fedimint and Cashu developers and from cryptographers.
2. Reference circuit and benchmarks on Binius64, Longfellow and Plonky3: proof size, memory, and proving time on a laptop and on a phone. Done for Plonky3 on a laptop.
3. Prototype: a keyless module and command-line client inside unmodified Fedimint, on a test federation whose guardians the authors run, on a test network.
4. Draft specification for hash-derived blinding factors and rescue proofs in existing mints.
5. Our federation: digest-bound transactions, proof-sized transactions, hash-based guardian signatures and the guardrails of Section 11, starting from Fedimint's code.
6. Independent guardians, an independent audit, then a public test federation with small limits.
7. The refundable-bond application.

## 16. Beyond money: anonymous polls

The spend proof of Section 5 says: one entry on this public list is mine, here is its one-time code, and I sign this message. Nothing in that sentence is about money. With a list of people instead of a list of notes, it is a vote.

Version 0.2 of the software runs anonymous polls at zapp.ing on the same proof, with no change to the circuit. A ballot is a note of denomination 1 whose condition field c holds the name of one poll, so that it is valid there and nowhere else. The transaction digest m is replaced by a hash of the exact question and the voter's encrypted answer. The nullifier stops a second vote. The list is closed before voting starts, so that everyone proves membership of the same set, and a result is published only when at least half the list has voted, and never fewer than three. Names, questions and answers are encrypted with a key that stays in the link and never reaches the server. Every participant recounts the poll from the proofs. The protocol, with what it does not protect against, is in the repository [31].

Anonymous group signals of this kind are not new. Semaphore made them practical, with elliptic-curve proofs a few hundred bytes long that a blockchain can check. A hash-only proof is about 145 KB and is not made for that. What it offers is the absence of a curve and of a setup ceremony. Polls also give the proof system more use, and more scrutiny, than test-network money can, before anyone relies on it for either.

In a poll, an entry on the list belongs to that poll alone. Version 0.3 adds a second statement that lifts this limit, as a library for other applications. One identity goes on a list once, and gives a separate one-time code in every scope: the code is SHA256(s ‖ t), where s is derived from the secret and t from the name of the scope. Nobody can connect two codes without the secret. This is the shape Semaphore made familiar, here from SHA-256 alone. It uses a larger field and more queries than the spend proof, for 100 proven bits in the weakest step (about 99 with all steps added up, 89 without counting proof of work) and 128 conjectured. The price is a proof of about 295 KB. The mint and the polls do not use it yet. Its specification is public, with test vectors [33], and an independent implementation of the hashing in Python agrees with them. No person outside the project has reviewed either statement.

The same ballots also serve the opposite purpose: names that are meant to be seen, but not one at a time. A group writes a statement and a number k. Everyone on the list publishes, next to their ballot, the hash of the one-time code that their signature would show, sealed together with their name under the key in the link; the hashes alone are then published once more, sorted. A signature is a proof with its code. The server takes it only if the hash of the code was published, says nothing until there are k, and then releases them together, and the group matches codes to names. So nobody can sign with a code that opens to nobody and expose the others. The server alone cannot name a signer, and neither can the members; the server and one member together can. The idea is not new [35][36], and stronger designs share the trust among several servers. What a single server, no account and nothing but hashes and AES can offer is written down with its limits [37].

## 17. Conclusion

Ecash gives Bitcoin its strongest privacy and its quietest failure mode, and a federation gives it its strongest custody. A keyless federation removes the one secret whose loss is invisible, and with it the need for threshold cryptography in issuance. The price is larger messages, heavier wallets, computational privacy and large guardian signatures, and the reserves remain only as safe as Bitcoin's own keys. The idea is old; proof systems have only recently made it practical. Published benchmarks suggest it is fast enough. How small the proofs can be made, and at what security level, is the empirical question this project is designed to answer.

## References

1. Sander, Ta-Shma. [Auditable, Anonymous Electronic Cash (Extended Abstract)](https://www.cs.tau.ac.il/%7Eamnon/Papers/ST.crypto99.pdf). CRYPTO 1999, LNCS 1666, pp. 555–572.
2. Kazmi, Minwalla. [Anonymous Credentials: Secret-Free and Quantum-Safe](https://www.bankofcanada.ca/wp-content/uploads/2023/09/swp2023-50.pdf). Bank of Canada Staff Working Paper 2023-50.
3. Grunspan, Pérez-Marco. [Proof of reserves and non-double spends for Chaumian Mints](https://arxiv.org/abs/2306.12783). arXiv 2306.12783, June 2023. Withdrawn by the authors, who report an error.
4. calle. [A Proof of Liabilities Scheme for Ecash Mints](https://gist.github.com/callebtc/ed5228d1d8cbaade0104db5d1cf63939).
5. A proposed Cashu proof-of-liabilities specification, as posted and discussed on [Stacker News](https://stacker.news/items/1452462), 2026. It is a proposal, not part of the Cashu specifications.
6. conduition. [Vulnerabilities in the Cashu ECash Protocol](https://conduition.io/code/cashu-disclosure/).
7. Chen, Zhang, Cheng. [Blind Spots in Blind Signatures: A System-Level Security Analysis of Deployed Chaumian Ecash](https://eprint.iacr.org/2026/2174). ePrint 2026/2174.
8. Cashu. [Bringing Zero Knowledge Proofs to Cashu](https://blog.cashu.space/bringing-zero-knowledge-proofs-to-cashu/).
9. calle (@callebtc). [Post on X](https://x.com/callebtc/status/2075609440091554107), 10 July 2026.
10. Faller, Niot, Reichle. [Lattice-based Threshold Blind Signatures](https://eprint.iacr.org/2025/1566). ePrint 2025/1566.
11. Chatzigiannis, Alamati, Chakraborty, Le. [SoK: Stablecoins in the Quantum Era](https://arxiv.org/abs/2610.02435). arXiv 2610.02435, October 2026.
12. StarkWare. [Why Starknet's proving layer is post-quantum](https://quantum.starkware.co/foundations).
13. Ray. [ANNULAR: Post-Quantum Private Transactions from Isogenies with Recursive Batch Verification](https://eprint.iacr.org/2026/2596). ePrint 2026/2596.
14. Ivezic. [Fixing Bitcoin: The Post-Quantum Migration Technical Roadmap](https://postquantum.com/quantum-threat-crypto/fixing-bitcoin-pqc-migration/). May 2026.
15. AbitGreedy. [Why Is Crypto Crashing? The December 2026 Sell-Off Explained](https://www.abitgreedy.com/crypto-crash-december-2026). 6 December 2026.
16. Hollerith. [Bitcoin slips below $47,000 as quantum computing risk lingers](https://finance.yahoo.com/markets/crypto/article/bitcoin-slips-below-47000-as-computing-risk-lingers-145643902.html). Yahoo Finance, 7 December 2026.
17. Poinsot, Fields, Sanders, Nick, Corallo, Ford, Murch, Wuille, Ruffing. [Joint statement on post-quantum signature prioritization](https://delvingbitcoin.org/t/joint-statement-on-post-quantum-signature-prioritization/3166). Delving Bitcoin, 3 December 2026.
18. Spark. [Blind Signature glossary](https://www.spark.money/glossary/blind-signature).
19. Gupta. [Bitcoin briefly tops $48,000 as AI labs calm encryption panic, but choppy trading ahead](https://www.cnbc.com/2026/12/07/bitcoin-rebounds-ai-encryption.html). CNBC, 7 December 2026.
20. Cashu. [NUT-00: Notation, Utilization, and Terminology](https://github.com/cashubtc/nuts/blob/main/00.md). As of 5 December 2026.
21. Cashu. [NUT-09: Restore signatures](https://github.com/cashubtc/nuts/blob/main/09.md).
22. Cashu. [NUT-13: Deterministic Secrets](https://github.com/cashubtc/nuts/blob/main/13.md), with the [legacy version](https://github.com/cashubtc/nuts/blob/main/legacy/13.md) for earlier keysets.
23. Jakobsson, Yung. [Revokable and versatile electronic money (extended abstract)](https://doi.org/10.1145/238168.238191). 3rd ACM Conference on Computer and Communications Security, 1996, pp. 76–87.
24. Ben-Sasson, Bentov, Horesh, Riabzev. [Scalable, transparent, and post-quantum secure computational integrity](https://eprint.iacr.org/2018/046). ePrint 2018/046.
25. [Neptune Cash](https://neptune.cash/).
26. Source code read on 8 December 2026: [Nutshell](https://github.com/cashubtc/nutshell) at eca2716, [CDK](https://github.com/cashubtc/cdk) at 7380b1f, [cashu-ts](https://github.com/cashubtc/cashu-ts) at ef1c6f2, [Fedimint](https://github.com/fedimint/fedimint) at 3643a20.
27. Ethereum Foundation. [Client-side proving benchmarks](https://ethproofs.org/csp-benchmarks). Results of 2 November 2026; code at [privacy-ethereum/csp-benchmarks](https://github.com/privacy-ethereum/csp-benchmarks).
28. Google. [Longfellow ZK](https://github.com/google/longfellow-zk), with its [benchmarks](https://github.com/google/longfellow-zk/blob/main/docs/content/en/docs/benchmarks.md) and [version 2 performance table](https://github.com/google/longfellow-zk/blob/main/rust/README.md); Frigo, shelat. [Anonymous credentials from ECDSA](https://eprint.iacr.org/2024/2010). ePrint 2024/2010; IACR Communications in Cryptology 3(1), 2026.
29. Zapping: Spend-Proof Survey and Estimate. Companion document, `PROVER_SURVEY.md`, 8 December 2026.
30. Drake, Sanso. [A security warning about the BN254 curve](https://blog.ethereum.org/2026/12/06/bn254-security-warning). Ethereum Foundation Blog, 6 December 2026.
31. Zapping: [Anonymous polls](https://github.com/codician-team/zapping/blob/main/docs/POLLS.md). Protocol and limits, December 2026.
32. Zapping: [Spend proof: measured results](https://github.com/codician-team/zapping/blob/main/prover/RESULTS.md). Parameters, measurements and the security calculation, December 2026.
33. Zapping: [Membership proof specification](https://github.com/codician-team/zapping/blob/main/docs/MEMBERSHIP.md), December 2026.
34. Zapping: [A second verifier](https://github.com/codician-team/zapping/blob/main/verifier/verify.js), December 2026.
35. Breuer. [SeCritMass: threshold secret petitions](https://arxiv.org/abs/2408.01255). arXiv 2408.01255, 2024.
36. Kuykendall, Krawczyk, Rabin. [Cryptography for #MeToo](https://petsymposium.org/popets/2019/popets-2019-0054.php). Proceedings on Privacy Enhancing Technologies, 2019(3).
37. Zapping: [Nobody goes first](https://github.com/codician-team/zapping/blob/main/docs/FIRST.md). Protocol and limits, December 2026.
