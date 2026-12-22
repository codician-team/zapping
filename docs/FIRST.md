# Nobody goes first

The idea is not new: others have built it and studied it ([below](#prior-work)). And it has a limit you should know first: **the server together with one person from the group can read the names early.**

A group has something to say that nobody wants to say alone. Someone writes a statement, a number and a deadline. People on a closed list may sign. When that many have signed, the names of all of them open together, and from then on others on the list can add theirs, in the open. If the deadline comes first, the signatures are deleted.

The rules are in [`site/js/first/rules.js`](../site/js/first/rules.js), used unchanged by the page, the server and the tests. The proof is the one the [polls](POLLS.md) use, unchanged ([`prover/SOUNDNESS.md`](../prover/SOUNDNESS.md)). Nobody outside the project has reviewed any of it. Do not use it where being named too early could cost somebody their job or put them in danger.

## How it works

**1. Write.** The link is `https://zapp.ing/first/#<secret>`, and browsers never send the part after `#`. The secret is a hash of the statement, the number (3 to 100), the deadline (an hour to 14 days away) and some randomness. So the link belongs to these words: nobody can put others behind it, neither whoever wrote it nor the server, and not after it has been deleted either. A key made from the secret encrypts the statement and every name.

**2. Join.** Each person's browser makes a ballot with two entries, one to sign with and one for a blank, and publishes a commitment to each. Beside them goes a sealed card with the person's name and their **mark**: the hash of the one-time code that their signature would show. Whoever has the link can read names and marks. The server cannot. Joining signs nothing. There is one link for all, or a personal one for each, whoever wrote the statement included, which works only for the name it was made for.

**3. Leave, or be taken off.** People can take themselves off while the list is open. They show a random number that was made with their ballot and whose hash is locked to their card. Only they have it, and it is of no use for signing. No name stays behind, only the entry they used up: nobody can put it back, and whoever returns does so with a new ballot. Whoever wrote the statement can take anybody off, and that stays on record with the name, for all to see. A page remembers whom it has seen, and says so if somebody is missing who is not on that record and has not shown that they left.

**4. Lock, then close.** Whoever wrote the statement locks the list, and nobody can join or leave. They look at it, and close it for good or unlock it. On closing, their browser publishes all marks once more, unsealed and sorted.

**5. Look.** Before anybody can sign, their page checks that every card can be read, that no two names look the same, that personal links were used for the right names, that the published marks are exactly those on the cards, and that their own card is as they made it.

**6. Sign, or don't.** The browser proves in zero knowledge that one of the entries on the list is its own, and signs everything above with it. The proof shows the one-time code. The server takes it only if its mark was published, so a signature that counts opens to a name. Whoever does not sign sends a blank: the same proof over the second entries, of the same length. It is checked, stored and deleted like a signature, and its code has no mark. Either choice is final.

**7. Silence.** Until enough have signed, a signature or a blank changes nothing that anybody can read: not the version of the room, not the time it is kept, and open pages are told nothing. Both get the same answer, a second try gets the same answer as the first, and where one is refused, the other is refused in the same words.

**8. Open.** The signature that makes it enough opens all of them in the same step. Every page then checks each proof, matches codes to marks, and shows the names, or none if anything is wrong with them. If your name is among them and your device did not sign, your page says so, unless its storage was cleared. Whoever has not signed can add their name until the deadline, or for a day after the opening if that is later. It shows at once. What they sign is not what the first signed, so every page can tell the two apart.

**Or not.** At the deadline the server deletes signatures and blanks. It says that the time is up, and not how many there were.

## Exactly

`H` is SHA-256. Commitments, codes and trees are those of [`site/js/core.js`](../site/js/core.js); `id`, tokens and the host's key are those of the [polls](POLLS.md#exactly).

| Value | Made from |
|---|---|
| secret | first 16 bytes of `H("zap/link" ‖ words)`, `words` being `[text, number, deadline in ms, 32 random bytes]` as JSON. Preparing two statements for one link would take about 2^64 tries |
| encryption key (AES-256-GCM) | `H("zap/fkey" ‖ secret)` |
| nonce | first 12 bytes of `H("zap/fonc" ‖ secret ‖ length of place ‖ place ‖ text)`, so each text has one sealed form, and a reader refuses any other |
| sealed statement, sealed card | `words`, and `[name, mark]`, filled up to 2560 and 192 bytes; bound to `id`, a card also to both commitments and `exit` |
| scopes | `zapping-first:<id>`, and `zapping-first-blank:<id>` for blanks; both entries come from one random seed |
| mark | `H("zap/mark" ‖ code)` |
| personal link | `who = H("zap/who." ‖ secret ‖ name)`; the server keeps `H("zap/seat" ‖ token ‖ who)` |
| leaving | `key`, 32 random bytes that nothing else is made from; `exit = H("zap/exit" ‖ key)` |
| what a signature signs | `m = H("zap/frst" ‖ id ‖ H(sealed statement) ‖ number ‖ deadline ‖ H("zap/list" ‖ entries) ‖ H("zap/gone" ‖ entries of those who were taken off) ‖ H("zap/tags" ‖ marks))`, an entry being `H(H(sealed card) ‖ both commitments ‖ exit ‖ who, or zeros)`, all sorted |
| what a blank signs; what a name added later signs | `H("zap/skip" ‖ m)`; `H("zap/late" ‖ m)` |

A page shows names only if there are exactly as many valid first signatures as needed, in strictly ascending order of code, each with a published mark. Later ones are listed apart, and no code counts twice.

## The server

One Durable Object per statement, in [`worker/first.js`](../worker/first.js). Answers are JSON with `ok`; refusals carry `error`.

| Request | What it does |
|---|---|
| `GET /api/first/<id>[?v=n]` | `{ v, sealed, k, until, size, state, closed, members: [{ card, cm, blank, exit, who }], gone: [{ card, cm, blank, exit }], left: [{ cm, key }], tags, invited, addUntil, later, expires, stampBits }`, the lists sorted by commitment. `state` is `joining`, `locked`, `signing`, `open` or `expired`; `gone` were taken off by the host; `tags` are the published marks; `later` is how many names were added, until `addUntil`. With `v` equal to the current version, only `{ ok, v, same: true }`. |
| `GET …/signatures?from=n`, `GET …/later?from=n` | Once open: up to 16 signatures from the `n`-th on, those that opened it in order of code, or those added since in the order they came. For each, its code (32 bytes), the length of its proof (4 bytes, big-endian) and the proof. |
| `GET …/live` | A WebSocket: `{ v, member, invited }` after somebody joined, `{ v, later }` after a name was added, `{ v }` after any other change. |
| `POST /api/first/<id>` | One of the actions below, as `{ body: "<JSON text>", nonce, proof?, pad? }`, stamped as for the polls. |

| `kind` | Fields | Who, when |
|---|---|---|
| `create` | `host`, `pass`, `sealed`, `k`, `until`, `size` (or null), `invites` (null, or one hash per person) | anyone; the id must be new |
| `join` | `card`, `cm`, `blank`, `exit`, `token`, and `who` with a personal link | anyone with the link, while the list is open |
| `leave` | `cm`, `key` | that person, while the list is open |
| `remove` | `key`, `cms` | the host, until the list is closed |
| `lock`, `unlock` | `key` | the host, before closing |
| `close` | `key`, `v`, `tags` | the host, once the list is locked, with at least `k` people |
| `sign`, `skip` | `code`, `token`, and `proof` beside the body | anyone with the link, once the list is closed; `skip` is the blank |
| `add` | the same | anyone with the link, once it is open and until `addUntil` |

`sign` and `skip` are filled up to 205,000 characters with `pad`, and answered no sooner than half a second after they arrive. Reaching `size` does not close the list. No commitment is taken twice. With one link for all, a list takes at most three times as many entries as it has places, those of people who are gone included; a personal link works up to four times, if its owner leaves or is taken off. In a minute, one network address can join 60 times and read about 960 times. Leaving is never refused for too many requests, but counts as five joins.

An alarm acts at the deadline. If it fails, it is tried again, and the next request of any kind deletes the signatures before it is answered. If nobody ever asks again, they stay in the database, and the server shows them to nobody. A room is deleted 14 to 15 days after it opened, or a day after its deadline.

## Who can learn what

| Before enough have signed | Who has signed | How many | Statement and list |
|---|---|---|---|
| Somebody without the link | no | no | no; with the `id`, the number, the deadline and how many people joined |
| People on the list, whoever wrote it included | no | no | yes |
| Several of them together | no, until it opens | only that it is not enough yet | yes |
| The server alone | not by name; it sees the time and network address of each signature | yes | no |
| **The server and anybody who has the link** | **yes** | **yes** | **yes** |
| Whoever watches a person's network | not from what is sent, or what comes back | no | no |

A blank's code names nobody. But the server together with the link can find out who sent one, by the network address, or because everybody else has signed. After it has opened, everybody with the link sees who signed and who added their name later, and so also who did neither.

## What it does not protect against

- **The server and one person from the group.** The server holds the codes, a member can read the marks, and together they have the names, from the first signature on. A server that breaks the rules can also publish early. We keep no request logs, but you cannot check that. You can run your own copy, but whoever runs it must not have the link: with it, they can read the names alone.
- **False entries.** Whoever wrote this can put in an entry under a name you know, and so can anybody with a shared link. A page cannot tell. Ask people yourself whether they joined, before you sign.
- **People who sign together to expose one.** If the number is 5 and four of them agree to sign, the fifth is named. So are the four.
- **Two people who swap marks** sign under each other's names, if both want it.
- **Spoiling a list.** Somebody with a shared link can fill it with nonsense or false names, or come and go until it takes no more entries. If it goes on, start a new one with personal links: there, whoever does this uses up their own link and nobody else's. With either, a colleague can join under other people's names and be taken off, so that pages warn about names that are in order.
- **A host in a hurry.** They can lock the list and close it at once, so that somebody who wanted to leave cannot. Nobody has to sign.
- **What the server sees.** It can tell a blank from a signature, because it has to count. If you join and sign from one address, it may know which sealed card signed, though not the name on it.
- **Who comes when.** The list does not show it, or who wrote the statement. But whoever keeps the page open sees people arrive and leave, by name.
- **What a network still shows.** That you opened this site and sent something. Somebody who sends nothing has not signed. The server takes the same steps for a signature and a blank. Measured, their answers took alike when it was quiet; under heavy load we do not exclude a small difference. Once the names are open there are no blanks, so sending something then means adding a name.
- **A signature the server drops.** Its owner finds out only if the names open.
- **The server's word after the opening.** When each later name was added, and which signatures were the first: if yours crossed with the opening and was refused, a dishonest server could have kept it and show you among the first. If you then add your name, your own page tells you.
- **Waiting.** Adding a name later costs nothing, so people may wait for others, and then it may never open.
- **A promise to delete.** You have to take our word for it. Cloudflare can restore a database to an earlier moment for up to 30 days, so signatures may exist there for that long, readable by whoever also has the link.
- **Pressure.** Until it is over, your browser's storage shows what you chose. Once the names are open, people can ask why yours is not there, or press you to add it.
- **A browser that forgets.** Your ballot is only in the browser you joined with. Safari may clear a site's storage after 7 days without a visit, and then you can no longer sign.
- **The page itself, your browser's history, your device and the proof system,** as [for the polls](POLLS.md#what-it-does-not-protect-against). There is no separate program yet that checks the names without our page.

## Why not something stronger

People who work with the server can always add their own signatures in private, and each one brings the names closer. No design in which signers may close the page can prevent that. We tried two that share the names out among the group. In both, a single liar did more harm than the server can do here: in one, the last person to sign could be named alone; in the other, the liar could read the names while the group could not. So this is the simple version, with its limit written at the top.

## Prior work

- [Spartacus](https://spartacus.app) is a running service for this. By its own pages (22 December 2026), the organiser of an anonymous campaign sees user names and the number of pledges, and gets names and email addresses once the threshold is met. The service keeps those in an encrypted database.
- [SeCritMass](https://arxiv.org/abs/2408.01255) (Breuer, 2024) is the closest design on paper: a petition whose signatures can be decrypted only when enough have been gathered. The key is shared among separate key holders, which is stronger than one server. The number of signatures is visible.
- [WhoToo](https://petsymposium.org/popets/2019/popets-2019-0054.php) (Kuykendall, Krawczyk and Rabin, 2019) opens accusations against a person once enough people have made one. Several servers share the work, and some may be corrupt. It checks before the threshold that an accusation can be traced to its author, which is what the marks do here.
- [Callisto](https://par.nsf.gov/biblio/10061833) (2018) matches two reports about the same person and opens them to a counsellor.
- [STAR](https://arxiv.org/abs/2109.10074) (Davidson and others, 2022) lets a server read a value only when enough clients have sent the same one.

What we have not seen elsewhere is small: with one server and no account, everybody can check before signing that a signature which counts will open to a name.

## How it was checked

[`tests/first.parts.js`](../tests/first.parts.js) tries to cheat in every way we know, also against the server's own code, and shows for single rules that an attack works without them. [`tests/first.e2e.js`](../tests/first.e2e.js) checks a running server, the deadline included. Hostile reviews inside the project found several faults before release; each has a test. That is no independent review. If you find another, [tell us](../SECURITY.md).
