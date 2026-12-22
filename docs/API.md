# The mint's interface

The live mint answers at `https://zapp.ing`. A local one (`npm run dev`) answers at `http://localhost:8787`.

| Request | What it does |
|---|---|
| `GET /api/state` | Tree sizes and roots, supply, rules, the mint's clock, and the seal (one hash over every root) |
| `GET /api/log?from=1` | The ordered transaction log, for replay |
| `GET /api/leaves?d=4` | The commitments in one tree |
| `GET /api/find?cm=…` · `GET /api/found?cm=a,b,…` | Whether commitments are in a tree, and where |
| `GET /api/proof?tx=…&i=…` | The zero-knowledge proof for one input of a transaction (binary, immutable) |
| `GET /api/spent?nf=…` | Whether a nullifier has been spent |
| `GET /api/request?id=…` | A payment code: its envelopes and how many are filled |
| `GET /api/jar?id=…` | A tip jar: free envelopes and the total received |
| `GET /api/ln` | The Lightning node: network, channels, what it can pay out, and whether it covers the supply |
| `POST /api/quote` · `GET /api/quote?id=…` | Pay in: get a Lightning invoice, then its state (`open`, `paid`, `issued`, `expired`) |
| `GET /api/payout?bolt11=…` | Pay out: what an invoice costs, fee reserve included |
| `GET /api/withdrawal?id=…` | A payout's state while the node pays it |
| `POST /api/tx` | `faucet`, `swap`, `burn`, `deposit` or `withdraw`, sent as `{ "body": "<JSON text>", "nonce": n }` |
| `POST /api/board` | Store a payment code (`request`) or add envelopes to a tip jar (`jar`) |

Every `POST` carries a proof-of-work stamp over the exact body text. The mint checks the stamp first, then the cheap checks (format, roots, nullifiers, conditions, the value rule, the supply cap, the turnstile) and the STARK proofs last. A proof is bound to its transaction, so it cannot be lifted onto another one.

