<p align="center">
  <a href="https://zapp.ing"><img src="docs/images/polls.webp" alt="Four phones side by side. Ayşe asks whether to cancel the Monday meeting and sends a link. Ben, Chloé and Deniz each take a sealed ballot. The ballots leave the names, mix, and are counted on all four phones: 2 yes, 2 no." width="100%"></a>
</p>

<h1 align="center">Zapping</h1>

<p align="center">
  <b>Everyone answers. Nobody knows who.</b><br>
  Anonymous polls for your group. Anyone can recount them, and not even the server can see who said what.
</p>

<p align="center">
  <a href="https://zapp.ing"><b>Make a poll</b></a> ·
  <a href="https://zapp.ing/poll/#practice">Try it with seven pretend friends</a> ·
  <a href="https://zapp.ing/first/">Sign something together</a> ·
  <a href="docs/POLLS.md">How it works</a> ·
  <a href="#prove-you-are-on-a-list">Use the library</a>
</p>

<p align="center">
  <a href="https://github.com/codician-team/zapping/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/codician-team/zapping/actions/workflows/ci.yml/badge.svg"></a>
  <a href="https://github.com/codician-team/zapping/actions/workflows/audit.yml"><img alt="Daily public audit" src="https://github.com/codician-team/zapping/actions/workflows/audit.yml/badge.svg"></a>
  <a href="LICENSE"><img alt="MIT licence" src="https://img.shields.io/badge/licence-MIT-0b7566?style=flat-square"></a>
  <img alt="Not independently reviewed" src="https://img.shields.io/badge/outside%20review-not%20yet-d21d57?style=flat-square">
</p>

Most "anonymous" polls ask you to trust whoever runs them. This one asks for much less:

- **One ballot, one vote.** Your browser proves that one ballot on the list is yours without saying which. A second try is refused.
- **We can't read it.** The question, the names and the answers are encrypted with a key that stays in the link, after the `#`. Browsers never send that part.
- **Anyone can recount.** Every device checks every proof and adds up the answers itself. So can you, without our website:

```bash
npx github:codician-team/zapping recount "https://zapp.ing/poll/#..."
```

There is no account and nothing to install. Once a group has joined, it can answer up to 11 more questions without joining again, and nothing in the votes links one to the next.

**And later?** Where a vote rests on an elliptic curve, whoever breaks that curve one day may learn who cast it. These votes rest on SHA-256 alone. As far as we could find, this is the only poll you start from one link, with no account, wallet or blockchain, that the server cannot read and that has no curve in its votes. [The nearest neighbours](docs/POLLS.md#neighbours) are listed, with what they do better.

It is for teams, clubs and Friday nights, not for elections.

### Fair questions

**Why not Google Forms or StrawPoll?** They are fine when nobody minds. But they hold the answers, and their privacy policies ([Google](https://policies.google.com/privacy), [StrawPoll](https://strawpoll.com/privacy/)) say they record network addresses too, so you have to trust them not to connect the two. Our server only gets sealed answers, and the key stays in your link.

**Can people guess what I said?** In a small group, sometimes. If all three of you say no, everyone knows what you said. A result needs at least three votes, and half the group.

**Can someone join twice?** With a shared link, yes, under a second name that the whole group sees. Or give each person their own link, which works once. Then the only one who could cheat is whoever made the links.

**Could you log everything?** We could log when a sealed vote arrives and from which address, but not what it says. We keep no such log, and you cannot check that. Someone in your group who worked with us could match the two. If that worries you, [run your own copy](#run-it-yourself).

**The page comes from your server. Why trust it?** For the result, you don't have to: the recount in the terminal checks every vote without our website, from code you can read first, and with two programs that share no code. The second is [one file of plain JavaScript](verifier/verify.js). It cannot show what the page did on your device. That is true of every website.

**How strong is the proof?** A vote has about 104 bits of soundness under the usual conjecture for proofs of this kind, and about 59 bits proven, counting proof of work ([the calculation](prover/RESULTS.md)). The library below has 128 and about 100. Nobody outside the project has reviewed either.

Everything it does not protect against is in [the protocol](docs/POLLS.md#what-it-does-not-protect-against).

## Nobody goes first

Sometimes you want the names to count, but nobody wants to be the first to sign. [Write one sentence](https://zapp.ing/first/) and say how many must sign it. The names stay sealed until then, and open all at once. If too few sign in time, the signatures are deleted.

<p align="center"><a href="https://zapp.ing/first/"><img src="docs/images/first.webp" alt="Four phones side by side. Ayşe writes that the March deadline is not realistic and needs three signatures. Two people sign and nothing changes on any phone. When the third signs, three names open on all four phones at once." width="100%"></a></p>

- **Your group can't see who has signed,** or how many. That includes whoever wrote it.
- **Our server can't see who.** It counts one-time codes without names and sees when and from where each came, but cannot read the names or the statement.
- **The two together could.** If we worked with somebody in your group, we could match them. That is the limit of this design, and [stronger ones exist](docs/FIRST.md#prior-work) that need several servers.
- **Nobody can sign with nonsense** to expose the others: every device checks beforehand that a signature which counts will open to a name. Whoever wrote it can still put false people on the list, so ask each other.

The idea is not ours: [Spartacus](https://spartacus.app) and others came before. Here there is no account, and whoever runs the server cannot read the names alone. [The protocol](docs/FIRST.md) says what holds and what does not. It is for letters where going first would be awkward, not for those where it could cost somebody their job. [Try it with seven pretend friends](https://zapp.ing/first/#practice).

## Prove you are on a list

The same idea is also a small library. One identity works in any number of polls, apps or sign-ups: it proves "one of the people on this list is me, and I sign this message", without saying which one. In each scope it gives a one-time code, so you can refuse a second answer, and nothing connects its codes across scopes.

```js
import { identity, rootOf, prove, verify } from "zapping";

const me = identity();          // { secret, commitment }: keep the secret on the device
list.push(me.commitment);       // public: everybody's commitments
const root = rootOf(list);      // the verifier computes this from its own copy

const { code, proof } = prove({ list, identity: me, scope: "acme/lunch", message: "pizza" });

verify({ root, scope: "acme/lunch", message: "pizza", code, proof });  // true, and it does not say who
```

Install it with `npm install github:codician-team/zapping`. The [guide](lib/README.md) covers what a verifier must do and how to move from Semaphore, call by call. There is a [specification](docs/MEMBERSHIP.md) with [test vectors](lib/vectors.json), so that others can write their own, and an [argument for the proof](prover/SOUNDNESS.md) with its limits.

**Why another one?** [Semaphore](https://semaphore.pse.dev) is the established library for this, and its proofs use the curve BN254. On 6 December 2026 the Ethereum Foundation [warned](https://blog.ethereum.org/2026/12/06/bn254-security-warning) that BN254 "should now be treated as insecure", and [ethereum.org](https://ethereum.org/apps/semaphore/) now says so on Semaphore's page. This proof has no curve to break. That has a price, so here are both sides:

| | Zapping | Semaphore |
|---|---|---|
| Rests on | SHA-256 | the curve BN254 |
| Trusted setup | none | yes |
| One identity, many scopes | yes | yes |
| Size of a proof | about 295 KB | a few hundred bytes |
| Time to make one (same laptop) | about 1 s | about 0.1 s |
| Checked by a smart contract | not practical | yes, that is what it is made for |
| Track record | new, not reviewed | years of use, audited |

---

# Zapping cash

The same proof is also money. Zapping began as **keyless ecash for Bitcoin**, and that is still here: a [mint](https://zapp.ing/cash/), a [wallet](https://zapp.ing/play/), [tip widgets](https://zapp.ing/widgets/), [eight use cases](https://zapp.ing/use-cases/) and a [public audit](https://zapp.ing/audit/), on Bitcoin's Mutinynet test network, with test sats that have no value.

```bash
npx github:codician-team/zapping audit
```

That replays the live mint's whole history on your machine: every proof, every balance, every root. A note is only text, so money goes through a pipe:

```bash
npx github:codician-team/zapping send 21 | ssh friend npx github:codician-team/zapping claim
```

## What is it?

Bitcoin ecash mints such as [Cashu](https://cashu.space) and [Fedimint](https://fedimint.org) give people private, instant Bitcoin payments. Every one of them works by **signing tokens with a secret key**. If the elliptic curve behind that key is ever broken, by a quantum computer or by new mathematics, anyone can work out the key and print tokens the mint cannot tell from real ones. Sharing the key among several operators does not help: the public key alone gives the whole secret away.

**Zapping removes the key.** Every token is a sealed entry, a SHA-256 commitment, on a public append-only list. To spend one you prove that one entry is yours without saying which, and reveal a one-time code so it can never be spent twice. Nothing secret exists that could make new tokens, and anyone can count exactly how many tokens exist.

The idea of ecash with no issuing secret dates back to 1999. Zapping applies it to Bitcoin with Lightning, specifies a federation of operators with explicit rules for misbehaviour, and gives existing mints a migration path. It is open source and live at **[zapp.ing](https://zapp.ing)**.

> **Status:** the mint, the wallet, the app, a public audit, eight working use cases, embeddable Lightning tip widgets and **zero-knowledge spends** are live with **test sats on Bitcoin's Mutinynet test network**, in and out over Lightning. Zapping is open-source software offered as is, with no custody and no warranty. Do not use it with real money. See [What works today](#what-works-today).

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
    <td width="50%"><a href="https://zapp.ing"><img src="docs/images/home-desktop.png" alt="Home page: an engraved seal drawn from the mint's live hash"></a><br><sub><b>Home.</b> The engraving is drawn from the mint's live hash and changes whenever anyone pays.</sub></td>
    <td width="50%"><a href="https://zapp.ing/audit/"><img src="docs/images/audit-desktop.png" alt="Audit page: the traced plate in register with the mint's seal, verdict Everything adds up"></a><br><sub><b>Public audit.</b> Your browser replays the whole history and brings its seal into register with the mint's.</sub></td>
  </tr>
  <tr>
    <td><a href="https://zapp.ing/play/"><img src="docs/images/wallet-desktop.png" alt="Wallet page with engraved notes and a journal of what happened"></a><br><sub><b>Wallet.</b> Each note is engraved from its own commitment; the journal explains every step.</sub></td>
    <td><a href="https://zapp.ing/widgets/"><img src="docs/images/widgets-desktop.png" alt="Widgets page: a tip button, a card and an engraved banknote"></a><br><sub><b>Tip widgets.</b> One line of code puts a Lightning tip button, card or banknote on any site.</sub></td>
  </tr>
</table>

## What works today

| | Part | Status |
|---|---|---|
| ✅ | **A demonstration of the weakness** | Live. Your browser cracks a toy signed mint's key, forges notes it accepts, then tries the live Zapping mint. See [zapp.ing/heist](https://zapp.ing/heist/) and [heist/README.md](heist/README.md). |
| ✅ | **Terminal client** | Audit the mint, hold notes, send them through a pipe. The same wallet code as the browser, with no dependencies. |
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
  js/member.js         the library: prove you are on a list
  js/poll/             anonymous polls: the rules (ballot.js), the client and the pages
  js/heist/            the weakness, demonstrated: a toy signed mint, the key search and its drawing
  zk/                  the prover and verifier, compiled to WebAssembly
  llms.txt             a summary for language models (llms-full.txt: everything in one file)
  sw.js                offline support; never caches the mint
cli/                   the terminal client: recount a poll, audit the mint, wallet
heist/                 the key-search engine in Rust, for toy curves of 32 to 64 bits
worker/room.js         anonymous polls: one SQLite Durable Object per room
worker/index.js        the mint: one Cloudflare Worker and one SQLite Durable Object
worker/zk/             the verifier the mint runs on every spend
prover/                the hash-only STARK in Rust (Plonky3), its tests and its soundness case
lightning/zapln/       a small HTTP service around LDK Node, the mint's Lightning node
lightning/             server setup: install script and systemd unit
www/                   a tiny Worker that redirects www.zapp.ing to zapp.ing
tests/                 unit tests for the rules, end-to-end tests of a running mint and of whole polls
tools/                 the four-browser poll test and its film (record.mjs); builds the document pages, the PDF, the icons, llms-full.txt and screenshots
```

`site/js/core.js` is one file shared by the wallet, the auditor and the mint, so all three agree byte for byte. The mint's HTTP interface is in [docs/API.md](docs/API.md).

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

```bash
npm run e2e:poll
```

`node tools/record.mjs` runs a whole poll in four separate browsers.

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
- [x] A terminal client, and a public audit that runs every day on GitHub's machines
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
