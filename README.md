<p align="center">
  <a href="https://zapp.ing"><img src="docs/images/banner.png" alt="Zapping: cash with no key to steal. Keyless, hash-only ecash for Bitcoin." width="100%"></a>
</p>

<h1 align="center">Zapping</h1>

<p align="center">
  <b>Keyless, hash-only ecash for Bitcoin.</b><br>
  Private Bitcoin cash that nobody can counterfeit, even if today's elliptic-curve cryptography breaks.
</p>

<p align="center">
  <a href="https://zapp.ing"><img alt="Live at zapp.ing" src="https://img.shields.io/badge/live-zapp.ing-1b1340?style=flat-square"></a>
  <a href="https://github.com/codician-team/zapping/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/codician-team/zapping/actions/workflows/ci.yml/badge.svg"></a>
  <a href="LICENSE"><img alt="MIT licence" src="https://img.shields.io/badge/licence-MIT-0b7566?style=flat-square"></a>
  <img alt="Status: test sats on Mutinynet, no real bitcoin" src="https://img.shields.io/badge/status-test%20sats%20on%20Mutinynet-d21d57?style=flat-square">
  <img alt="Zero-knowledge: hash-only STARK (Plonky3)" src="https://img.shields.io/badge/ZK-hash--only%20STARK-0b7566?style=flat-square">
  <a href="https://zapp.ing/app/"><img alt="Installable app" src="https://img.shields.io/badge/app-installable%20PWA-7c5cff?style=flat-square"></a>
  <a href="WHITEPAPER_IDEA.md"><img alt="Whitepaper 1.2" src="https://img.shields.io/badge/whitepaper-1.2-564c85?style=flat-square"></a>
</p>

<p align="center">
  <a href="https://zapp.ing">Website</a> ·
  <a href="https://zapp.ing/play/">Wallet</a> ·
  <a href="https://zapp.ing/use-cases/">Use cases</a> ·
  <a href="https://zapp.ing/widgets/">Tip widgets</a> ·
  <a href="https://zapp.ing/audit/">Public audit</a> ·
  <a href="https://zapp.ing/app/">Get the app</a> ·
  <a href="WHITEPAPER_IDEA.md">Whitepaper</a> (<a href="Zapping-Whitepaper.pdf">PDF</a>)
</p>

---

## What is Zapping?

Bitcoin ecash mints such as [Cashu](https://cashu.space) and [Fedimint](https://fedimint.org) give people private, instant Bitcoin payments. Every one of them works by **signing tokens with a secret key**. If the elliptic curve behind that key is ever broken, by a quantum computer or by new mathematics, anyone can work out the key and print tokens the mint cannot tell from real ones. Sharing the key among several operators does not help: the public key alone gives the whole secret away.

**Zapping removes the key.** Every token is a sealed entry, a SHA-256 commitment, on a public append-only list. To spend one you prove that one entry is yours without saying which, and reveal a one-time code so it can never be spent twice. Nothing secret exists that could make new tokens, and anyone can count exactly how many tokens exist.

The idea of ecash with no issuing secret dates back to 1999. Zapping applies it to Bitcoin with Lightning, specifies a federation of operators with explicit rules for misbehaviour, and gives existing mints a migration path. It is open source and live at **[zapp.ing](https://zapp.ing)**.

> **Status:** the mint, the wallet, the app, a public audit, eight working use cases, embeddable Lightning tip widgets and **zero-knowledge spends** are live with **test sats on Bitcoin's Mutinynet test network**, in and out over Lightning. Zapping is open-source software offered as is, with no custody and no warranty. Do not use it with real money. See [What works today](#what-works-today).

## Contents

- [Why keyless](#why-keyless)
- [How it works](#how-it-works)
- [Screenshots](#screenshots)
- [What works today](#what-works-today)
- [Use cases](#use-cases)
- [The app](#the-app)
- [Architecture](#architecture)
- [The mint's interface](#the-mints-interface)
- [Run it yourself](#run-it-yourself)
- [Roadmap](#roadmap)
- [FAQ](#faq)
- [Related projects and prior art](#related-projects-and-prior-art)
- [Contributing, security and citing](#contributing-security-and-citing)

## Why keyless

| | Signed ecash today (Cashu, Fedimint) | Zapping |
|---|---|---|
| How a token is made | The mint signs it with a secret key | Your wallet seals a hash commitment onto a public list |
| If the elliptic curve breaks | Anyone can forge tokens, invisibly | No key exists; forging needs a SHA-256 break |
| Sharing among operators | Threshold key: still breaks with the curve | Operators only agree on a list |
| Counting the money | Insiders only, and blind to forgeries | Anyone, at any time |
| Privacy | Unconditional blinding | Zero-knowledge proof (hash-only STARK) |
| Size of a payment | A few hundred bytes | About 140 to 450 KB once proofs are on |

The full argument, the break analysis of deployed ecash, the federation design and the honest costs are in the [whitepaper](WHITEPAPER_IDEA.md).

## How it works

```mermaid
flowchart LR
  subgraph Wallet["Your wallet (browser or app)"]
    S["Pick secrets s, ρ"] --> C["Seal: cm = H(note ‖ d ‖ s ‖ ρ ‖ c)"]
  end
  C -->|"add the envelope"| L[("Public list<br/>Merkle tree per denomination")]
  L -->|"anyone can count"| A["Auditor: replay everything"]
  P["Spend: prove one entry is mine,<br/>reveal nf = H(null ‖ s)"] -->|"checked"| M{"Mint"}
  M -->|"nf already seen?"| R["Refuse: double spend"]
  M -->|"new"| N[("Spent codes")]
```

1. **Seal.** Your wallet picks two random numbers and hashes them into a commitment, a sealed envelope. The mint adds it to its public list. Only you know what is inside.
2. **Prove.** To spend, you prove that one envelope on the list is yours, without saying which. Your browser does it with a zero-knowledge proof built only from SHA-256, in about a second.
3. **Cancel.** You also reveal a one-time code derived from your secret. The mint records it, so the same envelope can never be spent twice.

Spending conditions are sealed into the note too: hash locks (the same lock Lightning uses), one-time owner keys, time locks, and any combination. That is what makes refundable deposits and Lightning swaps possible without public-key signatures.

## Screenshots

<table>
  <tr>
    <td width="50%"><a href="https://zapp.ing"><img src="docs/images/home-desktop.png" alt="Home page: an engraved seal drawn from the mint's live hash, with the count of notes sealed"></a><br><sub><b>Home.</b> The engraving is drawn from the mint's live hash and changes whenever anyone pays.</sub></td>
    <td width="50%"><a href="https://zapp.ing/audit/"><img src="docs/images/audit-desktop.png" alt="Audit page: the traced plate in register with the mint's seal, verdict Everything adds up"></a><br><sub><b>Public audit.</b> Your browser replays the whole history and brings its seal into register with the mint's.</sub></td>
  </tr>
  <tr>
    <td><a href="https://zapp.ing/play/"><img src="docs/images/wallet-desktop.png" alt="Wallet page with engraved notes and a journal of what happened"></a><br><sub><b>Wallet.</b> Each note is engraved from its own commitment; the journal explains every step.</sub></td>
    <td><a href="https://zapp.ing/use-cases/"><img src="docs/images/use-cases-desktop.png" alt="Use cases page with eight live demos"></a><br><sub><b>Use cases.</b> Eight demos running on the live mint.</sub></td>
  </tr>
  <tr>
    <td><a href="https://zapp.ing/widgets/"><img src="docs/images/widgets-desktop.png" alt="Widgets page: a tip button, a card and an engraved banknote, each payable from any Lightning wallet"></a><br><sub><b>Tip widgets.</b> One line of code puts a Lightning tip button, card or banknote on any site.</sub></td>
    <td><a href="https://zapp.ing/app/"><img src="docs/images/app-desktop.png" alt="App page: install the wallet from the site"></a><br><sub><b>The app.</b> Installs from zapp.ing on phones and computers.</sub></td>
  </tr>
</table>

<p align="center">
  <img src="docs/images/home-phone.png" alt="Home on a phone" width="23%">
  <img src="docs/images/wallet-phone.png" alt="Wallet on a phone" width="23%">
  <img src="docs/images/use-cases-phone.png" alt="Use cases on a phone" width="23%">
  <img src="docs/images/app-phone.png" alt="App install page on a phone" width="23%">
</p>

## What works today

| | Part | Status |
|---|---|---|
| ✅ | **Mint** | Live on Cloudflare. SHA-256 commitments, a Merkle tree per denomination, nullifiers, a turnstile (never more spends than entries), a supply cap, proof-of-work stamps against spam. |
| ✅ | **Wallet** | Live. Notes stay in your browser. Hand over notes by link, ask to be paid with a payment code, burn. |
| ✅ | **Spending conditions** | Live. Hash locks, owner locks, time locks, all/any, enforced by the mint. |
| ✅ | **Eight use cases** | Live. Tip button for any site, lucky envelopes for a group chat, riddles with sats behind them, café payment codes, pocket money that unlocks weekly, cash on paper, splitting a bill, refundable deposits. |
| ✅ | **Tip widgets** | Live. A button, a card or an engraved banknote on any website; visitors tip from any Lightning wallet, tips land privately in the owner's jar. See [zapp.ing/widgets](https://zapp.ing/widgets/). |
| ✅ | **Public audit** | Live. Replays every transaction in your browser and compares roots, supply and the seal. |
| ✅ | **App** | Installable on phones and computers, opens offline. |
| ✅ | **Zero-knowledge spend proofs** | Live. Every spend is a hash-only Plonky3 STARK (SHA-256 only), proved in the browser in about a second and verified by the mint and the public audit. See [prover/SOUNDNESS.md](prover/SOUNDNESS.md). |
| ✅ | **Lightning on Bitcoin's test network** | Live on Mutinynet through our own LDK node: pay in from any Lightning wallet, pay out to any invoice. Notes are held, not spent, until a payout succeeds. The mint never gives more than the node holds. |
| 📐 | **Federation** | Several guardians instead of one operator, with fault proofs, pauses and a reserve statement. Specified in the whitepaper; not built. |
| ⛔ | **Real bitcoin** | Not before test-network bitcoin runs end to end and the code has been reviewed. |
| ⛔ | **Independent review** | Nobody outside the project has reviewed this yet. |

## Use cases

Each one runs on the live mint at **[zapp.ing/use-cases](https://zapp.ing/use-cases/)**.

| Use case | What happens | Try it |
|---|---|---|
| **A tip button for your site or stream** | Put a Lightning tip button, card or banknote on any page with one line of code. Visitors pay from any Lightning wallet; each tip lands in envelopes only you can open. | [Tip widget](https://zapp.ing/use-cases/#tip) |
| **A lucky envelope for the group chat** | Seal some sats into uneven shares and post one link. The first people to open it each catch one share. | [Lucky envelope](https://zapp.ing/use-cases/#lucky) |
| **A riddle with sats behind it** | Lock sats with the hash of the answer. Whoever solves it claims them; the mint checks a hash of the answer, never the answer itself. Unsolved after a week, the sats go back to you. | [Riddle](https://zapp.ing/use-cases/#riddle) |
| **Buying a coffee** | The café shows a payment code for the exact price. The customer scans and pays; the café sees "Paid" and nothing about who paid. | [Café checkout](https://zapp.ing/use-cases/#coffee) |
| **Pocket money that unlocks weekly** | Fund several weeks of allowance at once. Each week's share is time-locked and opens on its day; the mint refuses it even a minute early. | [Pocket money](https://zapp.ing/use-cases/#pocket) |
| **Cash on paper** | Print an engraved banknote with a QR code. Whoever scans it first takes the sats. | [Paper cash](https://zapp.ing/use-cases/#paper) |
| **Paying a friend back** | Split the bill and send a link. The payment lands straight in your wallet and cannot be taken back. | [Split a bill](https://zapp.ing/use-cases/#friend) |
| **A deposit you get back** | Lock a small deposit to message a busy person. If it is spam the host can release it, but only to a charity. The mint refuses every other move. | [Refundable deposit](https://zapp.ing/use-cases/#deposit) |

### Tip widgets for any website

```html
<script src="https://zapp.ing/embed.js" data-jar="YOUR_JAR_ID" data-style="card" async></script>
```

Choose `button`, `card` or `note` (an engraved banknote), in `paper` or `ink`, with your own amounts and label. Open a jar and copy your line at **[zapp.ing/widgets](https://zapp.ing/widgets/)**. The widget is one iframe from zapp.ing: it reads nothing from your page and sets no cookies.

## The app

The wallet is an installable web app (PWA): no app store. Open [zapp.ing/play](https://zapp.ing/play/) and choose **Install** in Chrome or Edge, or **Share → Add to Home Screen** on iPhone. It gets its own icon, opens full screen and still opens with no connection. Details: [zapp.ing/app](https://zapp.ing/app/).

Notes live only on the device. Deleting the app or clearing the browser's data deletes them.

## Architecture

```mermaid
flowchart TB
  subgraph Device["Phone or computer"]
    W["Wallet · site/js/purse.js<br/>notes in local storage"]
    Z["Prover (WebAssembly)<br/>hash-only STARK"]
  end
  subgraph CF["Cloudflare"]
    WK["Worker · worker/index.js<br/>static site + /api<br/>STARK verifier (WebAssembly)"]
    DO[("Durable Object 'Mint'<br/>SQLite: trees, nullifiers, log, proofs,<br/>payment codes, tip jars, Lightning quotes")]
  end
  subgraph Srv["Our server"]
    LN["Lightning node (LDK)<br/>Bitcoin test network"]
  end
  W -->|"stamped requests"| WK --> DO
  Z -. "spend proofs" .-> WK
  DO -. "invoices and payments<br/>via Cloudflare Tunnel" .-> LN
```

```
site/                  the website and app, served as static files
  js/core.js           the rules: SHA-256, commitments, nullifiers, the tree, conditions, stamps
  js/purse.js          the wallet: notes, proofs, Lightning in and out, payment codes, tip jars, gifts
  js/audit.js          the auditor: replays the whole log and verifies every proof in the browser
  js/embed-tip.js      the tip widget shown in other sites' pages (loader: embed.js)
  js/guilloche.js      engravings drawn from hashes
  zk/                  the prover and verifier, compiled to WebAssembly
  llms.txt             a summary for language models (llms-full.txt: everything in one file)
  sw.js                offline support; never caches the mint
worker/index.js        the mint: one Cloudflare Worker and one SQLite Durable Object
worker/zk/             the verifier the mint runs on every spend
prover/                the hash-only STARK in Rust (Plonky3), its tests and its soundness case
lightning/zapln/       a small HTTP service around LDK Node, the mint's Lightning node
lightning/             server setup: install script and systemd unit
www/                   a tiny Worker that redirects www.zapp.ing to zapp.ing
tests/                 unit tests for the rules, end-to-end tests of a running mint
tools/                 builds the document pages, the PDF, the icons, llms-full.txt and screenshots
```

`site/js/core.js` is one file shared by the wallet, the auditor and the mint, so all three agree byte for byte.

## The mint's interface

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

## Run it yourself

You need Node 20 or newer. Python 3 and a Chromium-based browser are needed only to rebuild the document pages, the PDF and the images.

```bash
npm install
```

```bash
npm test
```

```bash
npm run dev
```

With the local mint running, check everything end to end:

```bash
npm run e2e
```

Deploy to your own Cloudflare account, after changing the routes in `wrangler.jsonc`:

```bash
npm run deploy
```

The compiled prover and verifier are checked in (`site/zk`, `worker/zk`). To rebuild them you need Rust with the `wasm32-unknown-unknown` target and `wasm-bindgen-cli` 0.2.130:

```bash
WORKER_PROFILE=release ./prover/build-wasm.sh
```

```bash
cd prover && cargo test --release
```

Lightning needs a node of your own: `lightning/zapln` is a small HTTP service around [LDK Node](https://github.com/lightningdevkit/ldk-node), and `lightning/setup-server.sh` installs it on a Linux server. The mint reaches it through a private Cloudflare Tunnel (the `LN` binding in `wrangler.jsonc`). Without it, everything except Lightning pay-in, pay-out and free test sats still runs; for local tests, `--var TEST_RESERVE:1000000` stands in for the node's balance, as in CI (see `.github/workflows/ci.yml`).

## Roadmap

- [x] Whitepaper: design, break analysis, migration path, federation guardrails
- [x] Live mint and wallet on test notes, with a public audit
- [x] Spending conditions, payment codes, tip jars, refundable deposits
- [x] Installable app
- [x] Zero-knowledge spend proofs, hash-only, proved in the browser
- [x] Lightning on Bitcoin's test network: pay in, pay out
- [x] Embeddable Lightning tip widgets for any website
- [ ] Federation of guardians with hash-based signatures
- [ ] Independent review and audit
- [ ] Real bitcoin, with small limits

## FAQ

**Is this a new cryptocurrency?** No. There is no new coin. A mint like this holds bitcoin and issues private tokens that stand for it, like a cash voucher.

**Can I use it with real money?** No. Today the notes are test sats on Mutinynet, a Bitcoin test network, and have no value. Real bitcoin comes only after independent review.

**Is there a Cashu or Fedimint alternative without blind signatures?** Zapping is one: a mint with no blind signature and no signing key at all. Tokens are hash commitments on a public list, and a spend is a zero-knowledge proof of membership plus a one-time nullifier.

**Is it quantum-proof?** The tokens are designed so that breaking elliptic curves does not let anyone forge them. The bitcoin a mint holds is still protected by Bitcoin's own keys until Bitcoin upgrades; no mint design can change that.

**How is this different from Cashu or Fedimint?** They sign tokens with a key (shared among guardians in Fedimint's case). Zapping has no issuing key at all, and anyone can count its supply. The price is larger payments and computational rather than unconditional privacy. See [Why keyless](#why-keyless).

**Is it private today?** Yes, for spending: every spend is a zero-knowledge proof, so the mint and the public log never show which note was spent. Paying in over Lightning is linked to the notes it creates, as in any ecash mint.

**Who runs the mint?** Today, one operator on Cloudflare. The design is a federation of independent guardians, specified in section 6 of the whitepaper.

**How big and how fast is a spend?** A proof is about 145 KB. A browser makes one in about a second and the mint verifies it in about 2 ms. A transaction carries up to four proofs.

**Can I add a Lightning tip button to my website?** Yes: one line of code from [zapp.ing/widgets](https://zapp.ing/widgets/), in three styles. Visitors pay from any Lightning wallet (test sats on Mutinynet today).

## Related projects and prior art

- **[Cashu](https://cashu.space)** and **[Fedimint](https://fedimint.org)**: Chaumian ecash for Bitcoin with blind signatures. Zapping's break analysis reads their code; the whitepaper gives them a migration path.
- **Sander and Ta-Shma, [Auditable, Anonymous Electronic Cash](https://www.cs.tau.ac.il/%7Eamnon/Papers/ST.crypto99.pdf)** (CRYPTO 1999): the first ecash where the bank holds no secret. Zapping is that idea with practical proofs, Lightning and a federation design.
- **Zerocash and Zcash**: commitments, nullifiers and membership proofs on a blockchain. Zapping uses the same shape inside a mint, with a hash-only proof instead of elliptic-curve SNARKs.
- **[Plonky3](https://github.com/Plonky3/Plonky3)**: the STARK toolkit the prover is built on, using SHA-256 only. See [prover/SOUNDNESS.md](prover/SOUNDNESS.md) and [PROVER_SURVEY.md](PROVER_SURVEY.md).
- **[LDK Node](https://github.com/lightningdevkit/ldk-node)**: the Lightning implementation behind the mint's node, on [Mutinynet](https://mutinynet.com), a Bitcoin signet with 30-second blocks.

## Contributing, security and citing

- **Contributing:** issues and pull requests are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md). Criticism of the cryptography is especially welcome.
- **Security:** please report vulnerabilities privately; see [SECURITY.md](SECURITY.md).
- **Conduct:** see [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).
- **Citing the whitepaper:** see [CITATION.cff](CITATION.cff).
- **For AI assistants:** a summary for language models is at [zapp.ing/llms.txt](https://zapp.ing/llms.txt), and the full text (site, FAQ, API, whitepaper) at [zapp.ing/llms-full.txt](https://zapp.ing/llms-full.txt). Rebuild it with `python3 tools/build_llms.py`.


## Disclaimer

Zapping is open-source software, offered as is, with no warranty of any kind. Nobody behind the project holds anyone's money: notes are secrets kept on the user's own device. The notes on zapp.ing are test notes with no value, and the Lightning node runs on Bitcoin's test network. Zapping is not a bank, exchange, custodian or payment service, and nothing here is financial advice. Whoever runs a mint with real money is responsible for it. The design and code have not been independently reviewed. See [zapp.ing/legal](https://zapp.ing/legal/).

## Licence

[MIT](LICENSE). The typefaces in `site/fonts` are under the SIL Open Font License; see the note in that folder. The QR code library in `site/vendor` is MIT-licensed, by Kazuhiko Arase.
