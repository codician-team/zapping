// The tip page: /tip/#<jar>. Tip from this browser's wallet. If the jar
// belongs to this browser, the page is the streamer's screen instead.
import { $, fmt, qr, initChrome, progressText } from "./ui.js";
import { purse, onChange, balance, faucet, tipJar, getJar, watch, setProgress, say } from "./purse.js";

let busy = false;

export function start() {
  initChrome();
  const id = location.hash.slice(1).replace(/[^0-9a-f]/g, "").slice(0, 20);
  $("#jarid").textContent = id || "none";
  const mine = purse.jars.some((j) => j.id === id);
  const bal = () => { $("#bal").textContent = fmt(balance()); };
  onChange(bal); bal();
  setProgress((p) => { $("#status").textContent = progressText(p); });
  qr(location.href).then((svg) => { $("#qr").innerHTML = svg; });
  $("#faucet").addEventListener("click", async () => {
    if (busy) return; busy = true;
    try { await faucet(21); } catch (err) { $("#status").textContent = err.message; }
    busy = false; $("#status").textContent = "";
  });

  let last = null;
  async function refresh() {
    if (!id) { $("#title").textContent = "No tip jar in this link."; return; }
    let j;
    try { j = await getJar(id); } catch (err) { $("#title").textContent = "This tip jar does not exist."; return; }
    $("#title").innerHTML = mine ? "Your jar: <em></em>" : "Tip <em></em>";
    $("em", $("#title")).textContent = j.title;
    $("#received").textContent = fmt(j.received.amount);
    if (mine && last !== null && j.received.amount > last) {
      const v = $("#verdict"); v.textContent = "+" + fmt(j.received.amount - last) + " just arrived."; v.className = "verdict pass"; void v.offsetWidth; v.classList.add("show");
      if (mine) watch();
    }
    last = j.received.amount;
    $("#explain").textContent = mine
      ? "Share this page or its QR code. Tips fill envelopes your browser sealed, so they are yours the moment the mint records them. Keep this page or the wallet open to refill the jar."
      : "Your tip fills envelopes the jar's owner sealed. Only they can open them, and nobody can see that the tip came from you.";
  }
  if (!mine) {
    for (const a of [1, 2, 5, 10, 21]) {
      const b = document.createElement("button");
      b.className = a === 2 ? "btn" : "btn ghost"; b.textContent = "Tip " + a;
      b.addEventListener("click", async () => {
        if (busy) return; busy = true;
        try { await tipJar(id, a); const v = $("#verdict"); v.textContent = "Thank you. Tipped " + a + "."; v.className = "verdict pass"; void v.offsetWidth; v.classList.add("show"); }
        catch (err) { $("#status").textContent = err.message; say("Refused", err.message, true); }
        busy = false; refresh();
      });
      $("#amounts").append(b);
    }
  }
  refresh();
  setInterval(() => { if (!document.hidden && !busy) refresh(); }, 2500);
}
