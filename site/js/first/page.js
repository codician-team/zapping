// "Nobody goes first": the page. Without a link it explains and offers the
// form; with one it is the room, where people join, decide and see it open.
// The rules are in rules.js, and what the server holds is in room.js.
import { $, initChrome, qr } from "../ui.js";
import * as B from "../poll/ballot.js";
import { Ring } from "../poll/ring.js";
import { sha256, hex, utf8 } from "../core.js";
import { Signing, pretendServer, known } from "./room.js";

const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
const sleep = (ms) => new Promise((r) => setTimeout(r, still ? Math.min(ms, 80) : ms));
const show = (id, on) => { const el = $("#" + id); if (el.hidden === on) el.hidden = !on; };
const text = (id, words) => { const el = $("#" + id); if (el.textContent !== words) el.textContent = words; };
const plainly = (err) => (navigator.onLine === false ? "You are offline. Try again when you are back." : err instanceof TypeError ? "The server cannot be reached. Try again in a moment." : err.message);
const when = (ms) => new Date(ms).toLocaleString("en-GB", { weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });
const DAY = 86400000, NAME = 24, TEXT = 600;
const listed = (names) => names.length < 2 ? names.join("") : names.slice(0, -1).join(", ") + " and " + names.at(-1);

export async function start() {
  initChrome({ mint: false });
  addEventListener("hashchange", () => location.reload());
  const hash = location.hash.slice(1);
  if (!hash || /^(how|questions)$/.test(hash)) { writeForm($("#write")); earlier(); return example(new Ring($("#demoring"))).catch(() => {}); }
  show("landing", false); show("room", true); document.title = "For you to read · Zapping";
  if (hash === "practice") return practice();
  let link;
  try { link = B.readLink(hash); } catch (err) { return gone(err instanceof TypeError ? "The site was being updated just now. Load this page again; your link is fine." : "This link is cut short. Ask for it again."); }
  open(new Signing(link.secret, { invitation: link.invitation }), { name: link.name });
}
function gone(words) { document.body.dataset.stage = "gone"; text("statement", "There is nothing here."); text("lead", ""); text("say", words); show("fresh", true); }

// ---------------------------------------------------------------- the form
function writeForm(form) {
  form.noValidate = true;
  form.innerHTML = `
  <label class="field"><span class="serial">What do you want to say together?</span>
    <textarea name="text" rows="4" dir="auto" placeholder="The March deadline is not realistic. We should move it." required></textarea><span class="formnote" id="left"></span></label>
  <div class="two">
    <label class="field"><span class="serial">How many must sign</span>
      <input name="k" type="number" inputmode="numeric" min="3" max="100" value="5" required></label>
    <label class="field"><span class="serial">Deadline</span>
      <select name="days"><option value="1">In one day</option><option value="3" selected>In three days</option><option value="7">In a week</option></select></label>
  </div>
  <details class="byname"><summary>Give each person their own link</summary>
    <label class="field"><span class="serial">Your own name</span>
      <input name="me" autocomplete="given-name" dir="auto"></label>
    <label class="field" style="margin-top: 14px;"><span class="serial">The others, one name per line</span>
      <textarea name="others" rows="4" dir="auto" placeholder="Ayşe&#10;Ben&#10;Chloé"></textarea></label>
    <p class="formnote">Each link is for that one name, and for one place on the list.</p></details>
  <button class="btn" type="submit" style="justify-self: start;">Get the link</button>
  <p class="formnote" id="writenote" aria-live="polite"></p>`;
  const note = $("#writenote"), go = $("[type=submit]", form), size = () => [...form.elements.text.value.normalize("NFC").trim()].length;
  // nothing is cut off in silence: say how much is too much
  form.elements.text.addEventListener("input", () => { const n = size(); text("left", n > TEXT ? (n - TEXT) + " characters too long" : n > TEXT - 120 ? (TEXT - n) + " characters left" : ""); $("#left").classList.toggle("bad", n > TEXT); });
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (go.disabled) return;
    note.textContent = ""; note.classList.remove("bad"); go.disabled = true; go.textContent = "Sealing it";
    try {
      const f = form.elements, k = Number(f.k.value), statement = f.text.value.normalize("NFC").trim();
      if (!statement) throw new Error("Write what you want to say first.");
      if (size() > TEXT) throw new Error("That is " + (size() - TEXT) + " characters too long. It can have " + TEXT + ".");
      if (!Number.isInteger(k) || k < 3 || k > 100) throw new Error("At least 3 people must sign, and at most 100.");
      let invites = null, mine = "";
      if ($(".byname", form).open && f.others.value.trim()) {
        invites = f.others.value.split("\n").map((x) => x.trim()).filter(Boolean);
        mine = f.me.value.trim();
        if (!mine) throw new Error("Write your own name too, so that your link looks like everybody's.");
        const long = [mine, ...invites].find((x) => [...x].length > NAME), seen = new Set([mine, ...invites].map(B.looks));
        if (long) throw new Error("“" + long + "” is too long. A name can have " + NAME + " characters.");
        if (seen.size !== invites.length + 1 || seen.has("")) throw new Error("Two of the names look the same. Add something to tell them apart.");
        if (invites.length + 1 < k) throw new Error("With you that makes " + (invites.length + 1) + " people, fewer than the " + k + " who must sign.");
        if (invites.length + 1 > 100) throw new Error("Write at most 99 names. You are added yourself.");
      }
      const room = new Signing(null); // its link is made from the words
      await room.create({ text: statement, k, until: Date.now() + Number(f.days.value) * DAY, invites, me: mine || undefined });
      location.href = room.link();
    } catch (err) { note.textContent = plainly(err); note.classList.add("bad"); }
    go.disabled = false; go.textContent = "Get the link";
  });
}

// What this device opened before. The date only: neither the words, nor who
// wrote them, are for whoever uses this browser next.
function earlier() {
  const mine = known().filter((r) => Date.now() - r.at < 29 * DAY);
  show("earlier", mine.length > 0);
  mine.slice(0, 8).forEach((r) => { const a = document.createElement("a"); a.href = "#" + B.secretToText(r.secret); a.textContent = "From " + new Date(r.at).toLocaleDateString("en-GB", { day: "numeric", month: "long" }); $("#earlierlist").append(a); });
}

// The example on the front: it only moves pictures. Signatures arrive and
// nothing shows, which is the point; then everything opens together.
async function example(ring) {
  const names = ["Ayşe", "Ben", "Chloé", "Deniz", "Emeka", "Freya", "Goran", "Hana"], n = names.length;
  const told = [["The March deadline is not realistic.", 5, [0, 1, 3, 4, 6]], ["We would rather have a raise than a party.", 6, [0, 2, 3, 5, 6, 7]], ["The new rota is not safe.", 4, [1, 2, 5, 7]]];
  const wait = async (ms) => { await new Promise((r) => setTimeout(r, ms)); while (document.hidden) await new Promise((r) => setTimeout(r, 400)); };
  const core = (a, b) => { text("demonum", String(a)); text("demowords", b); };
  for (let i = 0; ; i = (i + 1) % told.length) {
    const [words, k, who] = told[i], seal = hex(sha256(utf8("sign " + i))), signed = names.map((_, j) => who.includes(j));
    text("demoq", words);
    if (still) { ring.set({ names, phase: "open", signed, seal }); core(who.length, "signed"); return; }
    ring.set({ names, phase: "gather", seal }); core(k, "are needed");
    await wait(4200);
    ring.set({ names, phase: "open", signed, seal }); core(who.length, "signed");
    await wait(4600);
  }
}

// ---------------------------------------------------------------- a room
function open(room, { pretend = false, name = "" } = {}) {
  if (name) { // a personal link says who it is for
    $("#name").value = name; $("#name").readOnly = true;
    show("forwhom", true); text("forwhom", "This link is for " + name + ". If that is not you, close this page and ask for your own: you would sign as " + name + ".");
  }
  const ring = new Ring($("#ring"));
  let trouble = "", result = null, shownV = -1, opening = false, asking = null;
  const onward = () => $("#status").focus({ preventScroll: true });
  const act = async (btn, fn) => { btn.disabled = true; trouble = ""; try { await fn(); } catch (err) { trouble = room.unsure ? "" : plainly(err); } btn.disabled = false; render(); };

  room.on(render);
  $("#joinform").addEventListener("submit", (e) => { e.preventDefault(); act($("#joinform button"), async () => {
    const mine = $("#name").value.trim();
    if ([...mine].length > NAME) throw new Error("A name can have " + NAME + " characters. That one has " + [...mine].length + ".");
    await room.refresh();
    if (name && !room.joined && room.people.some((p) => p.name && B.looks(p.name) === B.looks(name))) throw new Error("Somebody has already joined as " + name + ". If that was not you, tell whoever wrote this before the list is closed.");
    await room.join(mine); onward();
  }); });
  // Every choice is final, so each is asked about once, in words that say
  // what happens. Both questions look alike.
  const ask = (what) => { asking = what; render(); $("#" + (what ? "yes" : room.canAdd ? "add" : "sign")).focus(); };
  $("#sign").addEventListener("click", () => ask("sign"));
  $("#resend").addEventListener("click", (e) => act(e.currentTarget, async () => { const going = room.resend(); onward(); render(); await going; }));
  $("#leave").addEventListener("click", (e) => { if (confirm("Take your name off the list?")) act(e.currentTarget, () => room.leave()); });
  $("#sweep").addEventListener("click", (e) => act(e.currentTarget, () => room.removeUnreadable()));
  $("#decline").addEventListener("click", () => ask("decline"));
  $("#add").addEventListener("click", () => ask("add"));
  $("#no").addEventListener("click", () => ask(null));
  $("#yes").addEventListener("click", () => send(asking));
  const send = (what) => act($("#yes"), async () => { asking = null; const going = what === "decline" ? room.decline() : room.sign(); onward(); render(); await going; });
  // Closing takes two steps: first nobody can come or go any more, then
  // whoever closes it looks at exactly the list that will count.
  $("#closelist").addEventListener("click", (e) => act(e.currentTarget, async () => { await room.lock(); onward(); }));
  $("#closefinal").addEventListener("click", (e) => act(e.currentTarget, async () => { await room.close(); onward(); }));
  $("#unlock").addEventListener("click", (e) => act(e.currentTarget, () => room.unlock()));
  const copies = (id, words) => $("#" + id).addEventListener("click", async () => {
    const label = $("#" + id).textContent;
    try { await navigator.clipboard.writeText(words()); text(id, "Copied"); setTimeout(() => text(id, label), 1600); } catch { prompt("Copy this:", words()); }
  });
  copies("copy", () => room.link());
  copies("remind", () => "The list is closed, and you can decide now. Open the link again, in the same browser as before: " + room.link());
  copies("letter", () => room.statement.text + "\n\nSigned by " + result.names.length + ":\n" + result.names.join("\n"));
  $("#sendlink").hidden = !navigator.share;
  $("#sendlink").addEventListener("click", () => navigator.share({ title: "Something to sign together", text: "Read this. Nobody sees who signs until enough of us have.", url: room.link() }).catch(() => {}));
  $("#link").value = room.link(); $("#link").addEventListener("focus", (e) => e.target.select());
  $("#qr").addEventListener("toggle", async (e) => { if (e.target.open && !$("#qrbox").firstChild) $("#qrbox").innerHTML = await qr(room.link(), 5); });
  for (const id of ["ownlink", "freshlink"]) $("#" + id).addEventListener("click", (e) => { e.preventDefault(); location.href = "/first/"; });

  // In alphabetical order: who came first is nobody's business here.
  const sorted = () => [...room.people].sort((a, b) => (a.name || "\uffff").localeCompare(b.name || "\uffff"));
  const myName = () => (room.people.find((x) => x.me) || {}).name || room.me.name;

  function render() {
    const stage = room.stage, n = room.people.length, st = room.statement;
    if (stage === "loading") return;
    document.body.dataset.stage = stage;
    const s = room.state, host = room.isHost && !pretend, decided = !!(room.me.cast || room.me.signed || room.me.declined), closed = ["signing", "signed", "outside", "open", "expired"].includes(stage) && !(stage === "expired" && !s.closed);
    // Signed or not, the page looks the same from here on, so that nobody can
    // ask to see it. The choice is final for the same reason, and because
    // somebody who signed must not believe that it can be undone.
    const choosing = stage === "signing" && !decided, adding = stage === "open" && !!room.canAdd;
    if (!choosing && !adding) asking = null;
    const words = st ? st.text : "This cannot be read.";
    text("kicker", pretend ? "Practice with seven pretend friends" : "Nobody goes first");
    text("statement", words); $("#statement").dataset.size = words.length > 220 ? "small" : words.length > 90 ? "medium" : "";
    const all = st && closed && st.k === n;
    text("terms", !st || stage === "open" || stage === "expired" ? "" : "If " + (all ? "all " + n : st.k + (closed ? " of these " + n : "")) + " sign" + (pretend ? "" : " by " + when(st.until)) + ", their names open together. If not, nobody is told who signed.");

    show("joinform", stage === "joining" && !room.uninvited && !room.locked);
    const seat = room.isHost && room.me.invites && room.me.invites[0].name; // the writer has a named seat too
    if (seat && !$("#name").readOnly) { $("#name").value = seat; $("#name").readOnly = true; }
    show("choice", choosing && !room.faults.length && !asking && !room.sending); text("sign", "Sign as " + myName());
    show("resendrow", !!room.unsure && !room.sending && (stage === "signing" || stage === "open"));
    show("sure", !!asking && !room.sending);
    if (asking) {
      text("surewords", asking === "sign" ? "Sign as " + myName() + "? This cannot be undone. If it opens, everyone with the link sees your name." : asking === "decline" ? "Leave it unsigned? This cannot be changed before it opens. If it opens, you can still add your name." : "Show " + myName() + " to everyone with the link, now? This cannot be undone.");
      text("yes", asking === "sign" ? "Yes, sign" : asking === "decline" ? "Yes, leave it" : "Yes, show my name");
    }
    const invites = room.me.invites, open = !closed && stage !== "expired";
    show("leaverow", stage === "waiting" && !pretend && !room.locked); show("sweeprow", host && open && room.people.some((x) => x.name === null));
    const off = room.changes.map((c) => c.name), back = room.changes.filter((c) => c.back).map((c) => c.name);
    show("changes", off.length > 0 && !["open", "expired"].includes(stage));
    text("changes", off.length ? "Whoever wrote this took " + listed(off) + " off the list." + (back.length ? " Somebody is on it again as " + listed(back) + "." : "") + " Ask " + (off.length === 1 ? off[0] : "them") + " yourself what happened before you trust this list." : "");
    show("onlist", choosing || (stage === "waiting" && !room.isHost)); show("more", choosing || stage === "joining" || stage === "waiting");
    text("onlisthead", "On the list, and will see it if it opens"); text("onlistnames", listed(sorted().map((x) => x.name || "?")) + ".");
    show("sharebox", !pretend && open && !invites && !s.invited && (room.joined || room.isHost));
    show("invitebox", host && !!invites && open); if (invites) inviteList(invites);
    show("hostbar", host && (open || stage === "signing" || stage === "signed")); show("closelist", open && !room.locked); show("closefinal", open && room.locked); show("unlock", open && room.locked); show("remind", !open);
    $("#closelist").disabled = $("#closefinal").disabled = !st || n < st.k;
    text("hostnote", open && room.locked ? "Nobody can join or leave now. These " + n + " are on the list, and will all see who signed if it opens: " + listed(sorted().map((x) => x.name || "?")) + ". Close it for good?" + (st && n === st.k ? " Every one of them has to sign." : "") : !open ? "Tell your group that they can decide now. You cannot see who has signed, or how many." : st && n < st.k ? "The list needs at least " + st.k + " people, because " + st.k + " must sign. " + n + (n === 1 ? " is" : " are") + " here." : n + " people are here. When everyone has joined, close the list. Then they can sign." + (n === st.k ? " With exactly " + n + ", every one of them has to." : ""));

    const order = sorted(), names = order.map((x) => x.name || "?"), me = order.findIndex((x) => x.me);
    ring.set({ names, me, seal: room.seal || null, phase: stage === "open" && result ? "open" : "gather", bare: !closed, signed: result ? order.map((x) => result.signers.some((y) => y.cm === x.cms[0])) : [] });
    text("corenum", stage === "open" && result ? String(result.names.length) : closed && st && stage !== "expired" ? String(st.k) : String(n));
    text("corewords", stage === "open" && result ? "signed" : closed && stage !== "expired" ? "are needed" : n === 1 ? "person here" : "people here");
    list(open && host);
    const [lead, more] = trouble ? ["That did not work.", trouble] : say(stage, n, st, decided);
    text("lead", lead); text("say", more); $("#status").classList.toggle("bad", !!trouble || (!!room.unsure && !room.sending));
    // not the statement: titles end up in browser histories and on shared screens
    document.title = (stage === "open" ? "It is open" : "For you to read") + " · Zapping";
    if (stage === "open" && shownV !== s.v && !opening) reveal(); // the first time, and when somebody adds a name
    show("signers", !!(result && result.names.length)); show("letterrow", !!(result && result.names.length) && !pretend); show("fresh", stage === "expired");
    show("addrow", adding && !asking && !room.sending && !room.unsure);
  }

  // Where this person stands: a few words, then what to do about it.
  function say(stage, n, st, decided) {
    if (room.locked && (stage === "joining" || stage === "waiting") && !room.isHost) return stage === "waiting" ? ["You are on the list as " + myName() + ".", "It is being closed. You can decide in a moment."] : ["The list is being closed.", "Nobody can join at the moment."];
    if (stage === "joining") {
      if (room.removed) return ["You were taken off the list.", "If your name is still on it, that is not you: tell the others. If it was a mistake, talk to whoever wrote this, or add yourself again."];
      if (room.uninvited) return ["This is by invitation.", "Open the link that was sent to you, in the browser you want to use."];
      if (room.isHost) return ["It is ready.", (room.me.invites ? "Send everyone their own link" : "Send the link to your group") + ", and add yourself when you like. The page shows the names in alphabetical order."];
      return ["Someone in your group wrote this.", "Add your name to the list. That does not sign anything: everyone decides alone once the list is closed. The others can see that you are on it."];
    }
    if (stage === "waiting") return ["You are on the list as " + myName() + ".", "You have not signed anything. " + (pretend ? "The others are still joining." : "When the list is closed, come back in this same browser and decide.")];
    if (stage === "outside" && room.removed) return ["You were taken off the list.", "It is closed now, so you cannot sign this. If your name is still on it, that is not you: tell the others."];
    if (stage === "outside") return ["The list is closed.", "Nobody can join any more, so you cannot sign this from here. If you joined earlier, open the link in the browser you used then."];
    if (stage === "expired") return room.state.closed ? ["It did not open.", "Too few people signed in time. We deleted the signatures, and we do not tell anybody who signed, or how many did."] : ["The time is up.", "The list was never closed, so nobody could sign."];
    if (stage === "open") {
      if (!result) return ["It is open.", "Checking every signature on this device."];
      if (!result.ok) return ["Something does not add up.", result.problems.join(" ")];
      const { first, later } = result, rest = n - result.names.length;
      return [first.length + " signed, and it opened.", "Their names opened at the same moment. Nobody went first." + (later.length ? " " + (later.length === 1 ? "One more has" : later.length + " more have") + " added " + (later.length === 1 ? "a name" : "their names") + " since." : "")
        + (room.canAdd ? " You can still add yours: it shows at once." : rest ? " The other" + (rest === 1 ? "" : "s") + " may just not have got to it yet." : "")];
    }
    if (room.faults.length) return ["Do not sign this.", room.faults.join(" ") + " Tell whoever wrote it."];
    if (room.sending) return ["Sending.", stage === "open" ? "Your name will show in a moment." : "This looks the same whichever you chose. It takes a few seconds."];
    if (room.unsure) return [navigator.onLine === false ? "You are offline." : "Not confirmed.", "No reply came back. Send your choice again: it stays the same, and cannot count twice."];
    if (decided) return ["Your choice is in.", "It cannot be changed now, and this page does not show which one it was. If enough people sign, the names open here."];
    const pairs = room.twins || [];
    return ["Do you sign, " + myName() + "?", (pairs.length ? pairs[0].join(" and ") + " look alike, and could be one person. " : "") + "Until enough have signed, nobody on the list sees who did. Before you sign, ask people yourself whether they are on this list: a name alone proves nothing."];
  }

  function inviteList(invites) {
    const here = new Set(room.people.map((x) => x.name && B.looks(x.name))), box = $("#invites"), key = JSON.stringify([...here]);
    if (box.dataset.key === key) return;
    box.dataset.key = key; box.textContent = "";
    invites.slice(1).forEach((i) => {
      const li = document.createElement("li"), who = document.createElement("span");
      who.textContent = i.name; who.dir = "auto"; li.append(who);
      if (here.has(B.looks(i.name))) { li.className = "here"; const t = document.createElement("span"); t.textContent = "has joined"; li.append(t); }
      else {
        const b = document.createElement("button"), label = navigator.share ? "Send the link" : "Copy the link"; b.type = "button"; b.className = "btn ghost small"; b.textContent = label; b.setAttribute("aria-label", label + " for " + i.name);
        b.addEventListener("click", async () => {
          const url = room.linkFor(i), words = i.name + ", this link is only for you. Nobody sees who signs until enough of us have.";
          try { if (navigator.share) await navigator.share({ title: "Something to sign together", text: words, url }); else { await navigator.clipboard.writeText(words + " " + url); b.textContent = "Copied"; setTimeout(() => { b.textContent = label; }, 1600); } }
          catch (err) { if (err.name !== "AbortError") prompt("Copy this:", url); }
        });
        li.append(b);
      }
      box.append(li);
    });
  }

  function list(can) {
    const ul = $("#people"), key = JSON.stringify([room.people.map((x) => [x.name, x.cms[0]]), can]);
    if (ul.dataset.key === key) return;
    ul.dataset.key = key; ul.textContent = "";
    sorted().forEach((x) => {
      const li = document.createElement("li"); li.dir = "auto"; li.textContent = x.name || "Not from someone with the link"; if (!x.name) li.className = "bad";
      if (can) {
        const b = document.createElement("button"); b.type = "button"; b.textContent = "×"; b.setAttribute("aria-label", "Take " + (x.name || "this entry") + " off the list");
        b.addEventListener("click", () => { if (confirm("Take " + (x.name || "this entry") + " off the list?")) act(b, () => room.remove(x.cms[0])); });
        li.append(b);
      }
      ul.append(li);
    });
  }

  // ---------------------------------------------------------------- it opens
  async function reveal() {
    const v = room.state.v; opening = true; show("proofs", true); $("#prooflist").textContent = "";
    const line = (words) => { const li = document.createElement("li"); li.className = "run"; li.innerHTML = "<i></i><span></span>"; li.lastChild.textContent = words; $("#prooflist").append(li); return (w, ok = true) => { li.className = ok ? "pass" : "fail"; li.lastChild.textContent = w; }; };
    const check = line("Checking the signatures");
    try {
      const r = await room.reveal((step, d) => { if (step === "signature") check("Checked " + d.done + " of " + d.of + " signatures: each comes from someone on the list, for exactly this text", d.ok); });
      if (r.names) check("Checked " + r.names.length + (r.names.length === 1 ? " signature" : " signatures") + ": each comes from someone on the list, for exactly this text", r.ok);
      if (r.mine !== null && r.mine !== undefined) line("")(r.mine ? "Your own signature is among them" : "Your own signature is missing", r.mine);
      line("")(r.ok ? "There are at least as many as were needed" : r.problems.join(" "), r.ok);
      result = r;
      const ul = $("#signers"); ul.textContent = "";
      result.signers.forEach((x) => { const li = document.createElement("li"); li.dir = "auto"; li.textContent = x.name; if (x.late) { const i = document.createElement("small"); i.textContent = "added afterwards"; li.append(i); } ul.append(li); });
    } catch (err) { check("The check could not finish: " + plainly(err), false); }
    opening = false; shownV = v; if (result) render();
  }

  // ---------------------------------------------------------------- keeping up
  let first = true, wire = null, wait = 1000, again = null, order = Promise.resolve();
  const look = async () => {
    clearTimeout(again);
    try { await room.refresh(); if (first) { first = false; render(); if (room.stage === "joining") $("#name").focus({ preventScroll: true }); if (!pretend) listen(); } }
    catch (err) {
      if (err.status === 404) { if (wire) wire.close(); return gone("Either the link is cut short, or this has been deleted. That happens two weeks after it opened, or a day after its deadline."); }
      if (first) { text("statement", "It did not open."); text("say", plainly(err) + " This page keeps trying."); }
    }
    again = setTimeout(look, pretend ? 400 : wire && wire.readyState === 1 ? 90000 : document.hidden ? 30000 : first ? 3000 : 8000);
  };
  function listen() {
    let ping = null;
    try { wire = room.server.live(); } catch { return; }
    wire.onopen = () => { wait = 1000; ping = setInterval(() => wire.readyState === 1 && wire.send("ping"), 45000); look(); };
    wire.onmessage = (e) => { let m; try { m = JSON.parse(e.data); } catch { return; } order = order.then(() => room.hear(m)).catch(() => {}); };
    wire.onclose = () => { clearInterval(ping); setTimeout(listen, wait + Math.random() * 1000); wait = Math.min(wait * 2, 60000); };
  }
  document.addEventListener("visibilitychange", () => { if (!document.hidden && !pretend) look(); });
  addEventListener("storage", () => { room.reload(); render(); }); // another tab of the same person
  look();
  return room;
}

// ---------------------------------------------------------------- practice
// Seven pretend friends with real signatures, a stand-in for the server that
// applies the same rules, and nothing sent anywhere. Three of them sign and
// nothing shows, then you decide, and the rest follow after a while, so that
// there is a wait in which nobody knows.
async function practice() {
  const server = pretendServer(), host = new Signing(null, { server, keep: false }), names = ["Ayşe", "Ben", "Chloé", "Deniz", "Emeka", "Freya", "Goran"];
  await host.create({ text: "The March deadline is not realistic. We should move it.", k: 5, until: Date.now() + DAY });
  const person = () => new Signing(host.secret, { server: host.server, keep: false }), me = person(), friends = names.map(person);
  open(me, { pretend: true });
  await sleep(700);
  for (const [i, f] of friends.slice(0, 3).entries()) { await f.join(names[i]); await sleep(350); }
  while (!me.joined) await sleep(150);
  for (const [i, f] of friends.slice(3).entries()) { await sleep(380); await f.join(names[i + 3]); }
  await sleep(1200); await host.refresh(); await host.lock(); await host.close();
  for (const i of [0, 1, 3]) { await friends[i].refresh(); await friends[i].sign(); await sleep(250); }
  while (!me.me.signed && !me.me.declined) await sleep(200);
  for (const i of me.me.signed ? [4] : [4, 6]) { await sleep(4500); await friends[i].refresh(); await friends[i].sign(); }
}
