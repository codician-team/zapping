# Anonymous polls

A group votes on something. Everyone can check that every published vote comes from a different ballot on the list and was added up, and each person's own browser checks that their vote is among them. Nobody can see who gave which answer: not the others, not the person who asked, and not the server, as long as the server does not work together with someone in the group.

This page describes how that works, the server's interface, and what it does not protect against. The rules are in [`site/js/poll/ballot.js`](../site/js/poll/ballot.js), used unchanged by the browser and the terminal recount, and rest on [`site/js/member.js`](../site/js/member.js). The proof is the one that spends Zapping's notes, unchanged ([`prover/SOUNDNESS.md`](../prover/SOUNDNESS.md); section 7.1 describes its bytes). Nobody outside the project has reviewed any of it. Use it for team decisions and dinner, not for elections.

## How it works

**The link.** Whoever asks makes a random 16-byte secret. The link is `https://zapp.ing/poll/#<secret>`. Browsers never send the part after `#`. The server knows the room only by `id`, a hash of the secret. A key made from the same secret encrypts every name, question and answer.

**1. Join.** Each person's browser makes secrets for 12 ballots, one for each poll the room can hold, and publishes only their commitments (SHA-256 hashes) next to an encrypted name. The name is locked to those exact ballots, so nobody without the link, the server included, can add a person or swap ballots between people. Everyone sees who is on the list, and names that look alike are pointed out.

**Personal invitations.** Whoever asks can give each person their own link instead of one for all. It works once, so nobody can join twice. The link carries a second secret, whose hash the server keeps; using it adds a name to the list and nothing more. Votes are sent with a token that everyone shares, never with the personal one, so an invitation cannot lead to a vote.

**2. Close the list.** Whoever asked closes it, or it closes by itself at an agreed number of people. From then on the server refuses new people, and everyone's proof is made against the same list. An answer can be chosen before that, but nothing is sent until its owner has seen the final names and presses send. Until the first poll ends, whoever asked can still take someone off. That opens the list again and deletes the votes so far, so everyone looks at the new names and votes again. This is why joining and voting are separate steps: someone who voted the moment they joined would be easy to spot.

**3. Vote.** The browser proves in zero knowledge that one of the ballots on the list is its own, without saying which, and signs its sealed answer with that proof. The proof reveals a one-time code. The same ballot always gives the same code, so a second vote is refused.

**4. Recount.** When everyone has voted, or whoever asked ends the poll, the server publishes the votes sorted by code, without times. A result needs votes from at least half the list, and never fewer than three: otherwise someone could end a poll right after one person voted and read that answer. A poll ended sooner is dropped and its votes are deleted. Every browser then checks each proof and opens and adds up the answers itself. So can anyone with the link: `npx github:codician-team/zapping recount "<link>"`, which checks each proof with two programs that share no code. Every result has a **code**, twenty-four letters and digits made from the names and their ballots, the question and all the votes. If two people see different codes, they were shown different results.

**Next question.** The other ballots are already on the list, so the same group can answer up to 11 more questions with no joining step. Each poll uses its own fresh ballots, and nothing in the votes connects a person's codes from one poll to the next.

## Exactly

`H` is SHA-256. Commitments, one-time codes and trees are those of [`site/js/core.js`](../site/js/core.js).

| Value | Made from |
|---|---|
| `id` | first 16 bytes of `H("zap/room" ‖ secret)` |
| encryption key (AES-256-GCM) | `H("zap/rkey" ‖ secret)` |
| what a person shows to join | `token = H("zap/tokn" ‖ secret)`; the server stores `H("zap/pass" ‖ token)` |
| what a person with an invitation shows | `token = H("zap/invt" ‖ secret ‖ invitation)`, the invitation being 16 random bytes in that person's link; the server stores `H("zap/pass" ‖ token)` and uses it up |
| host's proof of being the host | a random 32-byte `key`; the server stores `H("zap/host" ‖ key)` |
| scope of slot `i` | the text `zapping-poll:<id>:<i>`; `c = H("zap/scop" ‖ length ‖ scope)` |
| ballot for slot `i` | a random `seed`; `s, ρ = H("zap/seed" ‖ 0 or 1 ‖ c ‖ seed)`; `cm = H("zap/note" ‖ 1 ‖ s ‖ ρ ‖ c)`; code `nf = H("zap/null" ‖ s)` |
| list for slot `i` | the slot's commitments, sorted, in one tree: the order of the names changes nothing |
| name | encrypted, bound to `id` and to the hash of all 12 commitments |
| question | encrypted, bound to `id` and `i` |
| nonce for a name or a question | first 12 bytes of `H("zap/once" ‖ secret ‖ place ‖ text)`, so each has exactly one sealed form. A reader seals what it read again and refuses anything that comes out different |
| answer (`box`) | one encrypted byte, bound to `id`, `i` and `nf` |
| what a vote signs | `"zap/poll" ‖ id ‖ i ‖ H(question's ciphertext) ‖ H(box)` |

A vote is `(nf, box, proof)`. It counts if the proof verifies for the root of slot `i`'s list, that scope, that message and that code, and the code is new. A result is refused if its votes are not in strictly ascending order of code.

## The server

One Durable Object per room, in [`worker/room.js`](../worker/room.js). Every address takes `?id=<32 hex>`. Answers are JSON with `ok`; refusals carry `error`.

| Request | What it does |
|---|---|
| `GET /api/room?id=…[&v=n]` | The room: `{ v, size, started, members: [{ name, cms }], polls: [{ sealed, votes, ended, withheld }], invited, expires, stampBits }`; `invited` is null or `{ total, used }`. With `v` equal to the current version, only `{ ok, v, same: true }`. |
| `GET /api/room/votes?id=…&slot=i` | A finished poll's votes, `[{ code, box }]`, sorted by code. Refused while the poll is open, so nobody can watch answers arrive, and for a poll that ended with too few votes. |
| `GET /api/room/proof?id=…&slot=i&code=…` | One proof, as bytes. Same condition. |
| `GET /api/room/proofs?id=…&slot=i&from=k` | Up to 16 proofs in the order of their codes, starting at the `k`-th: for each, its length as 4 bytes, big-endian, and its bytes. Same condition. |
| `GET /api/room/live?id=…` | A WebSocket that says when something changed: `{ v, started, member }` after somebody joined, `{ v, slot, votes, ended, withheld }` after a vote, `{ v }` after anything else. It carries nothing that `GET /api/room` does not. |
| `POST /api/room?id=…` | One of the actions below, as `{ body: "<JSON text>", nonce, proof? }` with a proof-of-work stamp over the body, as for the mint. The body names the `room`, so a stamp fits one room. |

| `kind` | Fields | Who, when |
|---|---|---|
| `create` | `host`, `pass`, `size` (3 to 100, or null), `sealed`, `invites` (null, or one hash per person) | anyone; the id must be new |
| `join` | `name`, `cms` (12), `token` | anyone with the link, or with an unused invitation, before the list closes |
| `remove` | `key`, `cm` (the first commitment of the person to take off) | the host, until the first poll ends; opens a closed list again and deletes its votes |
| `start` | `key`, `v` | the host, with 3 or more people |
| `vote` | `slot`, `code`, `box`, `token`, and `proof` beside the body | anyone with the link, while that poll is open; the token is the same for everyone and says nothing about who |
| `end` | `key`, `slot` | the host, while that poll is open |
| `ask` | `key`, `slot`, `sealed` | the host, once the last poll has ended |

The list closes by itself when `size` people have joined. A poll ends by itself when there are as many votes as people. A room is deleted 14 days after its last action, 7 days if its list was never closed, and one day if nobody ever joined. The time is rounded up to a whole day, so that it does not show when the last vote came. New rooms, requests and connections are limited per network address; the counters live in memory at Cloudflare for a minute and are not logged.

## What each party can and cannot do

**The others in the group, and whoever asked,** see the names on the list, how many have voted so far, and in the end the answers in an order that says nothing. They cannot tell who gave which answer. The live count shows when votes arrive, so someone who watches the count and the room at the same time can tell who has voted, though not what.

**The server** sees how many people there are, when they act and from which network address. It cannot read names, questions or answers, add a person the link did not make, change an answer, or count a vote twice without every recount showing it. It can refuse service, or leave a vote out. The person whose vote is missing is told so by their own browser, unless the server shows that person a different result, and then the codes differ.

**Someone who only knows a room's id** sees how many people joined and when, how many polls there were and how many voted in each, and the sealed votes. They cannot join, vote or read any of it. The id is not in the link; it appears only in requests to the server.

## What it does not protect against

- **Small groups and landslides.** When everyone gives the same answer, you know what everyone said. When only one answer differs, whoever gave it knows all the others; the page says so. No cryptography changes that. Whoever asked can also ask the same thing twice, end one poll a vote later than the other, and compare.
- **One person taking two ballots, with a shared link.** Anyone with it can join under any name. The list of names is there so the group can see it: eight friends and nine names means something is wrong. Personal invitations close this, with one exception: whoever asked made all the links, so they can invite people who do not exist, or use somebody's link themselves. That person then finds it already used, and should say so. Someone taken off the list can use their link again until the list is closed.
- **The server and a group member working together.** The server knows when and from which address each sealed answer came, and a member can open answers. Together they could match them. We keep no request logs, but you cannot check that. If you need protection from us, run your own copy.
- **A server that shows people different things.** It cannot invent people or votes, but it could show someone a list or a result with some left out. A shorter list makes a smaller crowd to hide in, and a vote cast on one shows up as missing in the result. Before you vote, look at the names you are voting among; afterwards, compare the result's code.
- **The page itself.** You run the code the server sends. The terminal recount, from a copy you have read, checks the result without it, though not what the page did with your secrets.
- **Proving how you voted.** You can show someone your ballot's secret. This does not stop vote buying or pressure.
- **Your device.** Ballots, and your answer until the poll is counted, are in the browser's storage. Anyone who can open that browser can read them. Clear the storage before voting and your ballot is gone. The page deletes what could show your answer once the poll is counted and adds up, is dropped, or the next question is asked. If you never open the link again after voting, it stays.
- **Your browser's history.** It keeps the link, secret included, and may copy it to your other devices. Anyone with the link can read the poll, though not who said what.
- **Absent people.** If whoever asked loses their device and someone never votes, nobody can end the poll, and it is deleted without a result.
- **Our host's backups.** The rooms run on Cloudflare, which can restore a database to an earlier moment for up to 30 days. Our tables keep no order or time of votes, but its recovery log may, and it may still hold votes that a dropped poll deleted.
- **The proof system.** A vote's proof has about 104 bits of soundness under the usual conjecture for this kind of proof. Proven are about 59 bits by the established analysis, 44 if the proof of work in it is not counted, and 61 by a preprint of 2026 ([the calculation](../prover/RESULTS.md)). The newer [library](../lib/README.md) reaches 100, with proofs twice as large. Anonymity rests on Plonky3's zero-knowledge mode, which is statistical and has no proof for the whole protocol. There has been no outside review.

## How it was checked

Before release, AI agents were set to break it, in several rounds. They found that whoever asked could end a poll early and read one answer, that the server could mark a voter with a list in another order, that an answer chosen early could go out to a crowd its owner had never seen, that a lost reply could make a browser vouch for the wrong answer, and some twenty smaller faults. Those we could close are closed, with tests in [`tests/poll.test.js`](../tests/poll.test.js) or [`tests/room.e2e.js`](../tests/room.e2e.js). The rest is listed above. That is not an independent review. If you find another, please [tell us](../SECURITY.md).

## Neighbours

The shape is old and not ours. Commitments, membership proofs and one-time codes come from Sander and Ta-Shma (1999) and Zerocash (2014), and [Semaphore](https://semaphore.pse.dev) made them a tool for anonymous signals in a group. [Helios](https://heliosvoting.org) and [Belenios](https://www.belenios.org) are mature systems for verifiable elections, and the right choice for one.

The nearest things we found on 22 December 2026, going by their own documents:

| | One link, no account | No wallet or blockchain | Server cannot read the poll | No elliptic curve in the votes | Recount without the site |
|---|---|---|---|---|---|
| Zapping | yes | yes | yes | yes | yes |
| [agora](https://github.com/maxgfr/agora) | yes | yes | yes, no server at all | no, ring signatures | no separate tool found |
| [CryptoPoll](https://cryptopoll.org/) | invitation by email | yes | answers, optionally | no, ring signatures | yes |
| [CryptPad Forms](https://cryptpad.org) | yes | yes | yes | no proof of one vote each | no |
| [Belenios](https://www.belenios.org) | credential by email | yes | answers only | no | yes |

As far as we could find, this is the only poll you start from one link, with no account, wallet or blockchain, where the server cannot read the question or the answers and the proof behind each vote rests on SHA-256 alone. That last part matters later as much as now: where votes rest on a curve, whoever breaks the curve one day may be able to say who cast them. Here there is no curve to break.

If you know of another one, tell us and we will add it.
