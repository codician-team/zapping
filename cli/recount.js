// The recount: check an anonymous poll from its link, without its server's
// word for anything. docs/POLLS.md describes the protocol; the checking is
// recount() in site/js/poll/ballot.js, the same code the poll page runs,
// except that every proof is checked by two programs (audit.js says which).
//
// The link holds the room's secret. It is used on this machine only: requests
// carry the room's id, which is a hash of it, and nothing here prints it.
//
// Exit codes: 0 every poll adds up, 1 one does not, 2 not finished.
import * as B from "../site/js/poll/ballot.js";
import { is32 } from "../site/js/core.js";
import { Mint, ahead } from "./mint.js";
import { bothVerifiers, disagreement, TWICE } from "./audit.js";
import { out, err, fmt, plural, pad, padLeft, plain, wrap, widthOf } from "./term.js";
import { listSealLines, beside } from "./seal.js";

const persons = (n) => fmt(n) + (n === 1 ? " person" : " people");
const local = (host) => host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host.endsWith(".localhost");

// { origin, secret } of a poll link. Any host will do, since people run their
// own copies: https everywhere, except on this machine.
export function parsePollLink(text) {
  let url = null, secret;
  const link = String(text).trim();
  try { url = new URL(/^https?:\/\//i.test(link) ? link : "https://" + link); secret = B.secretFromLink(url.hash); }
  catch { throw new Error("That is not a whole poll link. One looks like https://zapp.ing/poll/# and 22 characters. Put it in quotes."); }
  return { origin: (local(url.hostname) && url.protocol === "http:" ? "http://" : "https://") + url.host, secret };
}

// Recount one finished poll and sort what recount() finds into a line per
// check. `claimed` is how many votes the server says there are. `onPoll`
// hears the question (null if it cannot be read) and the people, `onCheck`
// each check when it is done, `onProof` how far the proofs are.
export async function recountPoll({ secret, slot, members, sealed, votes, claimed, proofOf, both = bothVerifiers(), onPoll = () => {}, onCheck = () => {}, onProof = () => {} }) {
  const checks = [], check = (id, label, ok, note) => { const c = { id, label, ok, note }; checks.push(c); onCheck(c); };
  const n = votes.length, seen = new Set(), said = [];
  let people = [], unproved = 0, twice = 0, at = 0, shown = false;
  const show = (poll) => {
    const faults = B.listFaults(people);
    shown = true; said.push(...faults);
    onPoll(poll, people);
    if (!poll) check("question", "The question", false, "it was not written by someone with the link, or was changed");
    check("list", "The list", !faults.length, faults.join(" ") || persons(people.length) + ", each added by someone with the link");
  };
  const r = await B.recount({ verify: both.verify }, secret, {
    members, slot, pollSealed: sealed, votes, proofOf,
    onStep: (step, d) => {
      if (step === "list") people = d.people;
      if (step === "question") show(d);
      if (step !== "vote") return;
      const v = votes[at++], code = v && is32(v.code) ? v.code : "";
      // a vote on which the two verifiers differ is not counted, and has a check of its own
      if (seen.has(code)) twice++; else if (!d.ok && !both.split.some((x) => x.code === code)) unproved++;
      seen.add(code);
      onProof(at, n);
    },
  });
  if (!shown) show(r.poll);
  if (r.root) {
    const split = both.split.length;
    check("proofs", "The proofs", !unproved, unproved ? unproved + " of " + n + " do not hold: no one on the list cast " + (unproved === 1 ? "that vote" : "those votes") : n - split + " of " + n + " hold: each vote is from someone on the list");
    check("verifiers", "Each proof", !split, split ? disagreement(both.split, "the vote with the code") : n ? "checked " + TWICE : "there was none to check");
    check("ballots", "The ballots", !twice, twice ? plural(twice, "vote") + " with a ballot already used" : plural(n, "one-time code") + ", none used twice");
    const few = !r.tally, many = r.votes > people.length;
    check("count", "The count", n === claimed && !few && !many, n !== claimed ? "the server says " + plural(claimed, "vote") + " and shows " + fmt(n) :
      (r.votes < n ? r.votes + " of " + plural(n, "vote") + " can be counted" : plural(n, "vote")) + " from " + persons(people.length) + (many ? ", which is too many" : few ? ", too few to show without giving people away" : ""));
  }
  // whatever else recount() found, in its own words
  const rest = r.problems.filter((x) => !said.includes(x) && !/cannot be read|no valid proof|used twice|more votes than people|too few votes/.test(x));
  if (rest.length) check("rest", "The rest", false, rest.join(" "));
  return { ...r, ok: r.ok && checks.every((c) => c.ok), checks, disagreements: both.split };
}

// ---------------------------------------------------------------- printing
// One bar per answer, in the inks of the poll page, as long as its share.
export function bars(s, { options, tally, votes }, width) {
  const top = Math.max(...tally), digits = String(Math.max(...tally)).length, longest = Math.max(...options.map(widthOf));
  const inline = longest <= Math.min(24, width - digits - 14), room = Math.min(40, width - digits - 2 - (inline ? longest + 2 : 0));
  const lines = [];
  options.forEach((o, i) => {
    const eighths = votes ? Math.round((tally[i] / votes) * room * 8) : 0;
    const bar = "█".repeat(eighths >> 3) + ["", "▏", "▎", "▍", "▌", "▋", "▊", "▉"][eighths & 7];
    const best = tally[i] === top && top > 0, count = padLeft(fmt(tally[i]), digits), rule = pad(s.answer(i, bar), room) + "  " + (best ? s.bold(count) : count);
    if (inline) lines.push(pad(best ? s.bold(o) : o, longest) + "  " + rule);
    else { for (const l of wrap(o, width)) lines.push(best ? s.bold(l) : l); lines.push(rule); }
  });
  return lines;
}

// The verdict in words, with what a recount cannot know.
function verdict(r) {
  const n = r.people.length, away = n - r.votes;
  if (!r.ok) return [r.checks.filter((c) => !c.ok).map((c) => c.label + ": " + c.note.replace(/\.$/, "") + ".").join(" ")];
  return [
    (away ? r.votes + " of " + n + " voted" : "All " + n + " voted") + ", nobody twice. " +
      (r.spoiled ? "Nobody can tell who said what, this computer included." : { all: "They all gave the same answer, so you do know what each of them said.", one: "Only one answer differs, so whoever gave it knows what the others said.", well: "Nobody can tell who said what, this computer included." }[B.hides(r.tally, r.votes)]),
    away ? "If " + (away === 1 ? "the other person" : "one of the other " + away) + " did vote, the server left it out, and only their own browser can say so." : "",
  ].filter(Boolean);
}

function printPoll(s, r) {
  const cols = 34, side = s.tty && s.width >= 78, room = side ? s.width - cols - 5 : Math.min(s.width - 4, 60);
  const [first, ...rest] = verdict(r), text = [];
  if (r.tally) {
    text.push(...bars(s, { options: r.poll.options, tally: r.tally, votes: r.votes }, room));
    if (r.spoiled) text.push(s.rose(plural(r.spoiled, "answer") + " could not be read"));
    text.push("");
  }
  text.push(r.ok ? s.bold(s.teal("It adds up.")) : s.bold(s.rose("This poll does not add up.")), ...wrap(first, room));
  // Two people could be shown different results, each correct in itself.
  // Then their marks differ.
  if (r.ok) text.push("", "Result  " + s.foil(r.mark), ...wrap("Everyone in the poll should see the same.", room));
  text.push(...rest.flatMap((x) => ["", ...wrap(x, room).map((l) => s.dim(l))]));
  s.line();
  if (side && r.root) for (const l of beside(listSealLines(s, r.root, cols, { ink: r.ok ? null : "rose", centre: [fmt(r.people.length), r.people.length === 1 ? "person" : "people"] }), cols, text)) s.line(" " + l);
  else for (const l of text) s.line(l ? "  " + l : "");
  s.line();
}

// ---------------------------------------------------------------- the command
export async function recount({ link, question = null, json = false }) {
  const s = out, results = [], open = [], withheld = [];
  let origin = null, wrong = false, room = null, id = null, people = [];
  const report = (finished, error) => process.stdout.write(JSON.stringify({
    finished, ok: finished && !wrong, server: origin, room: id, at: new Date().toISOString(), ...(error ? { error } : {}),
    people: people.map((p) => p.name), lookAlikes: B.twins(people), polls: results, withheld, open,
  }, null, 2) + "\n");
  try {
    const where = parsePollLink(link), secret = where.secret, server = new Mint(where.origin, "server");
    origin = where.origin; id = B.roomId(secret);
    const at = (path, more = "") => path + "?id=" + id + more;
    try { room = await server.json(at("/api/room")); }
    catch (e) { throw e.status === 404 ? new Error("There is no poll at that link. Either the link is cut short, or the poll was deleted, which happens two weeks after it was last used.") : e; }
    if (!Array.isArray(room.members) || !Array.isArray(room.polls) || !room.polls.length) throw new Error("The server at " + origin + " did not answer like a poll server.");
    const total = room.polls.length;
    if (question > total) throw new Error("This group has been asked " + plural(total, "question") + ", so there is no question " + question + ".");
    const title = (k) => (total > 1 ? "Question " + k + " of " + total : "The question");

    if (!json) { s.line(); s.line("  " + s.foil("ZAPPING RECOUNT") + "  " + s.dim(origin)); s.line("  Nobody can see who said what. Anyone can check the count."); s.line(); }
    people = await B.readMembers(secret, room.members);
    const heading = (k, words) => { s.line("  " + s.dim(title(k))); for (const l of wrap(words, Math.min(s.width - 4, 72))) s.line("  " + s.bold(l)); };
    let named = false;
    const names = () => {
      if (named) return;
      named = true;
      s.para(persons(people.length) + " on the list: " + people.map((x) => x.name || "an entry nobody can read").join(", ") + ".");
      for (const alike of B.twins(people)) s.para("Look twice: " + alike.join(" and ") + " look alike, and could be one person with " + (alike.length === 2 ? "two" : "several") + " ballots.", { ink: (t) => s.caution(t) });
      s.line();
    };
    for (const [slot, p] of room.polls.entries()) {
      const k = slot + 1;
      if (question && k !== question) continue;
      if (!p || !p.ended) {
        open.push({ question: k, votes: Number(p && p.votes) || 0, people: room.members.length, started: !!room.started });
        if (json) continue;
        s.line("  " + s.dim(title(k)));
        s.line("  " + s.bold("Still open.") + (room.started ? " " + fmt(p.votes) + " of " + persons(room.members.length) + " have voted." : " The list is not closed yet; " + persons(room.members.length) + (room.members.length === 1 ? " is" : " are") + " on it."));
        s.para("The votes are published when the poll ends, so that nobody can watch them arrive. Run this again then.", { ink: (t) => s.dim(t) });
        s.line();
        continue;
      }
      if (p.withheld) {
        // The rule is there to protect people. A server that uses it on a
        // poll with enough votes is hiding a result.
        const cast = Number(p.votes) || 0, enough = cast >= B.quorum(people.length);
        withheld.push({ question: k, votes: cast, people: people.length, ok: !enough });
        if (enough) wrong = true;
        if (json) continue;
        const poll = await B.readPoll(secret, slot, p.sealed).catch(() => null);
        heading(k, poll ? poll.question : "This question cannot be read.");
        s.line(); names();
        if (enough) { s.line("  " + s.bold(s.rose("This poll does not add up."))); s.para("The server says it held the votes back because there were too few, and also that " + cast + " of " + people.length + " people voted. That is enough."); }
        else { s.line("  " + s.bold("No result.")); s.para("The server says it ended after " + plural(cast, "vote") + " from " + persons(people.length) + ". That is too few to count without giving people away, so it deleted them. That is the rule, not a fault."); }
        s.line();
        continue;
      }
      const { votes } = await server.json(at("/api/room/votes", "&slot=" + slot));
      if (!Array.isArray(votes)) throw new Error("The server at " + origin + " did not give the votes of question " + k + ".");
      const fetchProof = (code) => server.bytes(at("/api/room/proof", "&slot=" + slot + "&code=" + code));
      const r = await recountPoll({
        secret, slot, members: room.members, sealed: p.sealed, votes, claimed: Number(p.votes),
        proofOf: ahead(votes.flatMap((v) => (v && is32(v.code) ? [v.code] : [])), fetchProof),
        onPoll: json ? undefined : (poll) => { heading(k, poll ? poll.question : "This question cannot be read."); s.line(); names(); },
        onProof: json ? undefined : (n, of) => err.progress("  Checking proof " + n + " of " + of + "…"),
        onCheck: json ? undefined : (c) => {
          err.settle();
          const [first, ...rest] = wrap(c.note, Math.max(16, s.width - 28));
          s.line("  " + pad(c.ok ? s.teal("checked") : s.rose("FAILED"), 9) + pad(s.bold(c.label), 14) + first);
          for (const l of rest) s.line(" ".repeat(25) + l);
        },
      });
      results.push({ question: k, slot, ok: r.ok, asked: r.poll && r.poll.question, answers: r.poll && r.tally ? r.poll.options.map((answer, i) => ({ answer, votes: r.tally[i] })) : null,
        votes: r.votes, unreadable: r.spoiled, mark: r.mark, seal: r.root, checks: r.checks, disagreements: r.disagreements, problems: r.problems });
      if (!r.ok) wrong = true;
      if (!json) printPoll(s, r);
    }
    const finished = results.length + withheld.length > 0;
    if (json) report(finished, finished ? null : "The poll is still open.");
    else if (total > 1 && !question && results.length > 1) { s.line("  " + (wrong ? s.bold(s.rose("Not everything here adds up.")) : s.bold(s.teal("All " + results.length + " finished questions add up.")))); s.line(); }
    return wrong ? 1 : finished ? 0 : 2;
  } catch (e) {
    err.settle();
    const words = plain(e.message);
    if (json) report(false, words);
    else {
      err.line(); err.line("  " + err.rose("The recount could not finish.")); err.para(words);
      if (results.length) err.para(wrong ? "What was counted before that does not add up." : "What was counted before that does add up.");
      err.line();
    }
    return wrong ? 1 : 2;
  }
}
