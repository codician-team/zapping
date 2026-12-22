// The room page: join, choose, vote, and count. One page for everyone; what
// it offers depends on where this person stands (Room.stage).
import { $, initChrome, qr, short } from "../ui.js";
import * as B from "./ballot.js";
import { Room, pretendServer, known } from "./room.js";
import { Ring, INKS } from "./ring.js";
import { askForm } from "./ask.js";
import { picture } from "./picture.js";

const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
const sleep = (ms) => new Promise((r) => setTimeout(r, still ? Math.min(ms, 80) : ms));
const show = (id, on) => { const el = $("#" + id); if (el.hidden === on) el.hidden = !on; };
const people = (n) => n + (n === 1 ? " person" : " people");
const text = (id, words) => { const el = $("#" + id); if (el.textContent !== words) el.textContent = words; };

export async function start() {
  initChrome({ mint: false });
  addEventListener("hashchange", () => location.reload());
  const hash = location.hash.slice(1);
  if (hash === "practice") return practice();
  if (!hash) return blank();
  let link;
  try { link = B.readLink(hash); } catch (err) { return gone(err instanceof TypeError ? "The site was being updated just now. Load this page again; your link is fine." : "This link is cut short. Ask for it again."); }
  open(new Room(link.secret, { invitation: link.invitation }), { name: link.name });
}

function gone(words) { document.body.dataset.stage = "gone"; text("question", "There is no poll here."); text("lead", ""); text("say", words); show("fresh", true); askNew(); }
function blank() {
  document.body.dataset.stage = "blank"; text("kicker", "A new poll"); text("question", "Ask your group."); text("say", "Everyone gets one vote. Nobody can see who said what.");
  show("fresh", true); askNew();
  const mine = known().filter((r) => Date.now() - r.at < 14 * 86400000);
  if (!mine.length) return;
  show("earlier", true);
  mine.slice(0, 8).forEach((r) => { const a = document.createElement("a"); a.href = "#" + B.secretToText(r.secret); a.textContent = (r.host ? "Asked" : "Joined") + " on " + new Date(r.at).toLocaleDateString("en-GB", { day: "numeric", month: "long" }); $("#earlierlist").append(a); });
}
const askNew = () => askForm($("#freshform"), { onAsk: async (...poll) => { location.href = "/poll/#" + (await makePoll(...poll)); } });
export async function makePoll(...poll) {
  const room = new Room(B.newSecret());
  await room.create(...poll);
  return B.secretToText(room.secret);
}

// What went wrong, for someone who does not know what a fetch is.
const plainly = (err) => (navigator.onLine === false ? "You are offline. Try again when you are back." : err instanceof TypeError ? "The server cannot be reached. Try again in a moment." : err.message);

// ---------------------------------------------------------------- a room
function open(room, { pretend = false, name = "" } = {}) {
  if (name) { $("#name").value = name; $("#name").readOnly = true; } // a personal link says who it is for
  const ring = new Ring($("#ring")), counted = new Map();
  let slotShown = -1, trouble = "", counting = false;

  room.on(render);
  // after a step that removes what was in focus, go on from the status line
  const onward = () => $("#status").focus({ preventScroll: true });
  $("#joinform").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = $("#joinform button"); btn.disabled = true; btn.textContent = "Joining"; trouble = "";
    try { await room.join($("#name").value); onward(); } catch (err) { trouble = plainly(err); }
    btn.disabled = false; btn.textContent = "Join the poll"; render();
  });
  $("#send").addEventListener("click", send);
  $("#startvote").addEventListener("click", (e) => act(e.currentTarget, () => room.start()));
  $("#endvote").addEventListener("click", (e) => act(e.currentTarget, () => room.end()));
  $("#cancel").addEventListener("click", (e) => {
    if (confirm("Cancel this question? There will be no result, and the votes so far are deleted.")) act(e.currentTarget, () => room.end());
  });
  const copies = (id, words) => $("#" + id).addEventListener("click", async () => {
    const label = $("#" + id).textContent;
    try { await navigator.clipboard.writeText(words()); text(id, "Copied"); setTimeout(() => text(id, label), 1600); } catch { prompt("Copy this:", words()); }
  });
  copies("copy", () => room.link());
  copies("remind", () => "Voting is open. Open the link again, in the same browser as before, and send your answer: " + room.link());
  $("#sendlink").hidden = !navigator.share;
  $("#sendlink").addEventListener("click", () => navigator.share({ title: "An anonymous poll", text: "Join this poll. The group sees your name, never your answer.", url: room.link() }).catch(() => {}));
  $("#link").value = room.link(); $("#link").addEventListener("focus", (e) => e.target.select());
  $("#qr").addEventListener("toggle", async (e) => { if (e.target.open && !$("#qrbox").firstChild) $("#qrbox").innerHTML = await qr(room.link(), 5); });
  askForm($("#nextform"), { size: false, label: "Ask the group", onAsk: async (q, o) => { await room.ask(q, o); scrollTo({ top: 0, behavior: still ? "auto" : "smooth" }); onward(); } });

  async function act(btn, fn) { btn.disabled = true; trouble = ""; try { await fn(); } catch (err) { trouble = plainly(err); } btn.disabled = false; render(); }
  async function send() {
    if (room.sending || room.stage !== "voting" || room.pick === null) return;
    trouble = ""; const going = room.vote(); onward(); render();
    try { await going; await room.refresh(); } catch (err) { trouble = room.unsure ? "" : plainly(err); }
    render();
  }

  // The answers: rows to choose from, and in the end the bars.
  function answers(result) {
    const box = $("#answers"), poll = room.poll, locked = !["joining", "waiting", "voting"].includes(room.stage) || !!room.sending || !!room.unsure;
    if (!poll) { box.textContent = ""; return; }
    if (box.dataset.slot !== String(room.slot) || box.children.length !== poll.options.length) {
      box.textContent = ""; box.dataset.slot = room.slot;
      poll.options.forEach((o, i) => {
        const row = document.createElement("label"); row.className = "answer"; row.style.setProperty("--ink-of", INKS[i % INKS.length]);
        row.innerHTML = '<i class="bar"></i><input type="radio" name="answer"><span class="what" dir="auto"></span><span class="many"></span>'; $(".what", row).textContent = o;
        $("input", row).addEventListener("change", () => room.choose(i));
        box.append(row);
      });
    }
    const top = result ? Math.max(...result.tally) : 0;
    [...box.children].forEach((row, i) => {
      const input = $("input", row), on = room.pick === i;
      input.disabled = locked; input.checked = on && !result; row.classList.toggle("on", on && !result); row.classList.toggle("locked", locked);
      row.classList.toggle("counted", !!result); row.classList.toggle("top", !!result && top > 0 && result.tally[i] === top);
      $(".many", row).textContent = result ? result.tally[i] : ""; $(".bar", row).style.transform = "scaleX(" + (result && result.votes ? result.tally[i] / result.votes : 0) + ")";
    });
  }

  function render() {
    const stage = room.stage, n = room.people.length, s = room.state;
    if (stage === "loading") return;
    if (slotShown !== room.slot) { slotShown = room.slot; counted.delete(room.slot); for (const id of ["proofs", "next", "after", "markbox"]) show(id, false); }
    document.body.dataset.stage = stage;
    document.body.dataset.few = String(!s.started && n < B.MIN_PEOPLE); // first send the links, then close the list
    const p = s.polls[room.slot], result = counted.get(room.slot), open = s.started && !p.ended, host = room.isHost && !pretend, enough = p.votes >= room.quorum;
    const question = room.poll ? room.poll.question : "This question cannot be read.";
    text("kicker", pretend ? "Practice with seven pretend friends" : "Anonymous poll" + (room.slot ? " · question " + (room.slot + 1) : ""));
    text("question", question); $("#question").dataset.size = question.length > 100 ? "small" : question.length > 55 ? "medium" : "";
    const byName = !!s.invited, invites = room.me.invites;
    show("joinform", stage === "joining" && !room.uninvited); show("sharebox", !pretend && !s.started && !byName && (room.joined || room.isHost));
    show("invitebox", host && !!invites && !s.started); if (invites) inviteList(invites);
    show("alone", host && n < 2);

    // whoever asked: what to do next, and only what can be done now
    show("hostbar", host && (stage === "waiting" || (!s.started && n >= B.MIN_PEOPLE) || open));
    show("startvote", !s.started); $("#startvote").disabled = n < B.MIN_PEOPLE;
    show("remind", open); show("endvote", open && enough); show("cancel", open && !enough);
    text("hostnote", !s.started
      ? (s.size ? n + " of " + s.size + " are here. Voting starts when all " + s.size + " have joined, or when you close the list." : people(n) + (n === 1 ? " is" : " are") + " here. When everyone has joined, close the list, and voting starts.") + (n < B.MIN_PEOPLE ? " A poll needs at least " + B.MIN_PEOPLE + "." : "")
      : "Tell your group that voting is open: they have to come back to send their answers. " + (enough ? "" : "You can end early once " + room.quorum + " people have voted."));

    show("send", stage === "voting" || (stage === "waiting" && room.pick !== null)); $("#send").disabled = stage !== "voting" || room.pick === null || !!room.sending || room.faults.length > 0;
    text("send", stage === "waiting" ? "Send it when the list closes" : room.sending ? "Making the proof" : room.unsure ? "Send it again" : "Send my answer");
    answers(result);

    // the ring, and what stands in the middle of it
    const names = room.people.map((x) => x.name || "?"), me = room.me.ballots ? room.people.findIndex((x) => x.cms[0] === room.me.ballots[0].commitment) : -1;
    ring.set({ names, me, seal: room.seal, phase: p.ended && !p.withheld ? (result ? "result" : "vote") : s.started ? "vote" : "gather", voted: p.votes, tally: result ? result.tally : null });
    text("corenum", open ? p.votes + "/" + n : String(s.started ? p.votes : n));
    text("corewords", !s.started ? (s.size ? "of " + s.size + " here" : n === 1 ? "person here" : "people here") : p.ended ? (p.votes === 1 ? "vote" : "votes") : "have voted");
    list();
    const [lead, more] = trouble ? ["That did not work.", trouble] : words(stage, n, s, p, result);
    text("lead", lead); text("say", more); $("#status").classList.toggle("bad", !!trouble || !!room.unsure && !room.sending);
    if (result && result.tally) text("aloud", "The result: " + room.poll.options.map((o, i) => o + " " + result.tally[i]).join(", ") + ".");
    // not the question: titles end up in browser histories and on shared screens
    document.title = (stage === "voting" ? "Vote now" : stage === "result" ? "The result is in" : stage === "sent" ? "Your answer is in" : "A poll for you") + " · Zapping";

    if (p.withheld) { show("after", true); show("cardside", false); show("next", host && room.slot + 1 < B.SLOTS); show("own", !host); }
    else if (p.ended && !result && !counting) count();
  }

  // Where this person stands: a few words, then what to do about it.
  function words(stage, n, s, p, result) {
    if (room.faults.length && s.started && !p.ended) return ["Do not vote on this list.", room.faults.join(" ") + (room.isHost ? " Take that entry off, or start a new poll." : " Tell whoever made the poll.")];
    if (stage === "joining") {
      if (room.removed) return ["You were taken off the list.", "If that was a mistake, talk to whoever made the poll, or add yourself again."];
      if (room.uninvited) return ["This poll is by invitation.", "Open the link that was sent to you, in the browser you want to vote with. Each one works once."];
      if (room.isHost && room.me.invites) return ["Your poll is ready.", "Join it yourself first, then send everyone their own link."];
      if (room.isHost) return ["Your poll is ready.", "Join it yourself first, then send the link to your group. Everyone sees the names, never the answers."];
      return ["Someone in your group is asking.", "Add your name and choose. Once everyone has joined, come back to send your answer. The group sees your name, never your answer."];
    }
    if (stage === "waiting") {
      if (room.pick === null) return ["You are on the list.", "Choose now if you like. You send your answer when the list closes."];
      return ["Not sent yet.", pretend ? "You can send it when everyone is here." : "Come back when the list closes, and send it. Use this same browser: your ballot is kept in it."];
    }
    if (stage === "outside") return ["The list is closed.", "If you joined earlier, open the link in the browser you used then: your ballot is kept there. Otherwise you can watch the result here."];
    if (stage === "voting") {
      if (room.sending) return ["Making your proof.", "Your device shows that you are one of these " + n + ", without saying which. It takes a few seconds."];
      if (room.unsure) return [navigator.onLine === false ? "You are offline." : "Not confirmed.", "Your answer went out, but no reply came back. Send it again: it is the same sealed answer, so it cannot count twice."];
      const pairs = B.twins(room.people);
      if (pairs.length) return ["Voting is open.", "Look at the names first. " + pairs[0].join(" and ") + " look alike, and could be one person."];
      if (room.me.again) return ["The list changed.", "Someone was taken off, so all votes so far were deleted. Look at the names, and send your answer again."];
      return room.pick === null ? ["Voting is open.", "You are one of these " + n + ". Choose, then send."] : ["Not sent yet.", "Voting is open, and you are one of these " + n + ". If the names are right, send your answer."];
    }
    if (stage === "sent") return ["Your answer is in.", "The result appears here when everyone has voted. You can close this page and open the link again later."];
    if (p.withheld && p.votes >= room.quorum) return ["Something is wrong.", "The server says there were too few votes, but reports " + p.votes + ". That is enough for a result."];
    if (p.withheld) return ["This question has no result.", "It ended after " + (p.votes === 1 ? "one vote" : p.votes + " votes") + ". That is too few to count without giving people away, so the server deleted them."];
    if (!result) return ["Counting.", ""];
    if (!result.ok) return ["This poll does not add up.", result.problems.join(" ")];
    return [result.votes === n ? "All " + n + " voted." : result.votes + " of " + n + " voted.", B.hidesWords(result.tally, result.votes)];
  }

  // One link for each person, with a tick once that name is on the list.
  function inviteList(invites) {
    const here = new Set(room.people.map((x) => x.name && B.looks(x.name))), box = $("#invites"), key = JSON.stringify([...here]);
    if (box.dataset.key === key) return;
    box.dataset.key = key; box.textContent = "";
    invites.slice(1).forEach((i) => {
      const li = document.createElement("li"), who = document.createElement("span"), done = here.has(B.looks(i.name));
      who.textContent = i.name; who.dir = "auto"; li.append(who);
      if (done) { li.className = "here"; const t = document.createElement("span"); t.textContent = "has joined"; li.append(t); }
      else {
        const b = document.createElement("button"); b.type = "button"; b.className = "btn ghost small"; b.textContent = navigator.share ? "Send the link" : "Copy the link"; b.setAttribute("aria-label", b.textContent + " for " + i.name);
        b.addEventListener("click", async () => {
          const url = room.linkFor(i), words = i.name + ", this link is only for you. The group sees your name, never your answer.";
          try { if (navigator.share) await navigator.share({ title: "An anonymous poll", text: words, url }); else { await navigator.clipboard.writeText(words + " " + url); b.textContent = "Copied"; setTimeout(() => { b.textContent = "Copy the link"; }, 1600); } }
          catch (err) { if (err.name !== "AbortError") prompt("Copy this:", url); }
        });
        li.append(b);
      }
      box.append(li);
    });
  }

  function list() {
    const ul = $("#people"), can = room.isHost && !pretend && (!room.state.started || (room.slot === 0 && !room.state.polls[0].ended));
    const key = JSON.stringify([room.people.map((x) => [x.name, x.cms[0]]), can]);
    if (ul.dataset.key === key) return;
    ul.dataset.key = key; ul.textContent = "";
    room.people.forEach((x) => {
      const li = document.createElement("li"); li.dir = "auto"; li.textContent = x.name || "Not from someone with the link"; if (!x.name) li.className = "bad";
      if (can) { const b = document.createElement("button"); b.type = "button"; b.textContent = "×"; b.setAttribute("aria-label", "Take " + (x.name || "this entry") + " off the list"); b.addEventListener("click", () => {
          const n = room.state.polls[0].votes;
          if (!confirm("Take " + (x.name || "this entry") + " off the list?" + (room.state.started ? " That opens the list again" + (n ? " and deletes the " + n + (n === 1 ? " vote" : " votes") + " so far, so everyone votes again" : "") + "." : ""))) return;
          act(b, () => room.remove(x.cms[0]));
        }); li.append(b); }
      ul.append(li);
    });
  }

  // ---------------------------------------------------------------- the count
  async function count() {
    counting = true; const slot = room.slot;
    show("proofs", true); show("cardside", true); $("#prooflist").textContent = ""; show("raw", false); show("after", false);
    const line = (words) => { const li = document.createElement("li"); li.className = "run"; li.innerHTML = "<i></i><span></span>"; li.lastChild.textContent = words; $("#prooflist").append(li); return { done: (w, ok = true) => { li.className = ok ? "pass" : "fail"; li.lastChild.textContent = w; } }; };
    const a = line("Reading the list"), b = line("Checking the proofs");
    try {
      const r = await room.recount(slot, (step, d) => {
        if (step === "list") a.done(people(d.people.length) + " on the list, each added by someone with the link", !B.listFaults(d.people).length);
        if (step === "vote") b.done("Checked " + d.done + " of " + d.of + " proofs: each comes from someone on the list, and no ballot was used twice", d.ok);
      });
      if (!r.votes) b.done("Nobody voted");
      if (r.counted !== null) line("").done(r.counted ? "Your own answer is in the count" : "Your own answer is missing from the count", r.counted);
      if (r.spoiled) line("").done(r.spoiled + " unreadable " + (r.spoiled === 1 ? "answer was" : "answers were") + " left out", false);
      await sleep(500);
      line("").done(r.ok ? "Everything adds up" : r.problems.join(" "), r.ok);
      if (r.mark) { show("markbox", true); text("mark", r.mark); }
      counted.set(slot, r); raw(r, slot); show("after", r.ok); show("next", room.isHost && !pretend && slot + 1 < B.SLOTS); show("own", !room.isHost || pretend);
      if (r.ok) picture($("#card"), { question: r.poll.question, options: r.poll.options, tally: r.tally, votes: r.votes, people: r.people.length, seal: r.root, mark: r.mark });
      if (r.ok && !pretend) room.settle(slot, r.mark);
    } catch (err) { b.done("The count could not finish: " + err.message, false); }
    counting = false; render();
  }

  // What the server holds, exactly as it holds it.
  function raw(r, slot) {
    show("raw", r.sealed.length > 0);
    const body = $("#rawrows"); body.textContent = "";
    const mine = room.me.cast[slot], at = mine ? r.sealed.findIndex((v) => v.code === mine.code) : -1;
    text("rawwords", pretend && at >= 0 ? "These are the votes, as a server would hold them. One of these lines is yours. Tap the one you think it is." : "These are the votes, as the server holds them: one-time codes and sealed answers, sorted so that the order says nothing. The names and the question are sealed too.");
    r.sealed.forEach((v, i) => {
      const tr = document.createElement("tr"); [i + 1, short(v.code, 14, 6), v.box.slice(0, 22) + "…"].forEach((x) => { const td = document.createElement("td"); td.textContent = x; tr.append(td); });
      if (pretend && at >= 0) {
        tr.tabIndex = 0; tr.className = "pickable";
        const guess = () => {
          if (body.dataset.done) return;
          body.dataset.done = "1"; body.children[at].classList.add("mine");
          text("rawwords", (i === at ? "Right, by luck: you had a 1 in " + r.sealed.length + " chance. " : "No, yours is line " + (at + 1) + ". ") + "Only this device could tell, because only it holds the ballot's secret. The server and your friends see what you see here.");
        };
        tr.addEventListener("click", guess); tr.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); guess(); } });
      }
      body.append(tr);
    });
  }
  $("#savecard").addEventListener("click", () => $("#card").toBlob((blob) => { const x = document.createElement("a"); x.href = URL.createObjectURL(blob); x.download = "poll-result.png"; x.click(); setTimeout(() => URL.revokeObjectURL(x.href), 5000); }));

  // ---------------------------------------------------------------- keeping up
  // The server says when something changes. If that line is down, or for
  // practice, the page asks from time to time instead.
  let first = true, line = null, wait = 1000, again = null, order = Promise.resolve();
  const look = async () => {
    clearTimeout(again);
    try { await room.refresh(); if (first) { first = false; render(); if (room.stage === "joining") $("#name").focus({ preventScroll: true }); if (!pretend) listen(); } }
    catch (err) {
      if (err.status === 404) { if (line) line.close(); return gone("Either the link is cut short, or the poll has been deleted. That happens two weeks after it was last used."); }
      if (first) { text("question", "The poll did not open."); text("say", plainly(err) + " This page keeps trying."); }
    }
    again = setTimeout(look, pretend ? 400 : line && line.readyState === 1 ? 90000 : document.hidden ? 30000 : first ? 3000 : 8000);
  };
  function listen() {
    let ping = null;
    try { line = room.server.live(); } catch { return; }
    line.onopen = () => { wait = 1000; ping = setInterval(() => line.readyState === 1 && line.send("ping"), 45000); look(); };
    line.onmessage = (e) => { let m; try { m = JSON.parse(e.data); } catch { return; } order = order.then(() => room.hear(m)).catch(() => {}); };
    line.onclose = () => { clearInterval(ping); setTimeout(listen, wait + Math.random() * 1000); wait = Math.min(wait * 2, 60000); };
  }
  document.addEventListener("visibilitychange", () => { if (!document.hidden && !pretend) look(); });
  addEventListener("storage", () => { room.reload(); render(); }); // another tab of the same person
  look();
  return room;
}

// ---------------------------------------------------------------- practice
// A whole poll in this tab: eight real ballots, eight real proofs, a stand-in
// for the server that applies the same rules, and nothing sent anywhere.
async function practice() {
  const secret = B.newSecret(), server = pretendServer(B.roomId(secret)), names = ["Ayşe", "Ben", "Chloé", "Deniz", "Emeka", "Freya", "Goran"];
  const host = new Room(secret, { server, keep: false }), me = new Room(secret, { server, keep: false });
  await host.create("Where shall we eat on Friday?", ["Pizza", "Noodles", "Falafel"], names.length + 1);
  const friends = names.map(() => new Room(secret, { server, keep: false }));
  open(me, { pretend: true });
  await sleep(700);
  for (const [i, f] of friends.slice(0, 3).entries()) { await f.join(names[i]); await sleep(350); }
  while (!me.joined) await sleep(150);
  for (const [i, f] of friends.slice(3).entries()) { await sleep(380); await f.join(names[i + 3]); }
  await sleep(1500);
  for (const f of friends) { await f.refresh(); f.choose([0, 1, 1, 2, 0, 1, 0][friends.indexOf(f)]); await f.vote(); await sleep(250); }
}
