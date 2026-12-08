// The payment page: /pay/#<code>. Anyone can pay the code from this
// browser's wallet. If the code belongs to this browser, the page is the
// shop's screen instead: it shows the QR code and waits for the payment.
import { $, fmt, qr, initChrome, onState, progressText } from "./ui.js";
import { purse, onChange, balance, faucet, payCode, getCode, isMine, watch, setProgress, say } from "./purse.js";

let busy = false;

export function start() {
  initChrome();
  const id = location.hash.slice(1).replace(/[^0-9a-f]/g, "").slice(0, 20);
  $("#codeid").textContent = id || "none";
  const bal = () => { $("#bal").textContent = fmt(balance()); };
  onChange(bal); bal();
  setProgress((p) => { $("#status").textContent = progressText(p); });
  $("#faucet").addEventListener("click", async () => {
    if (busy) return; busy = true;
    try { await faucet(21); } catch (err) { say("Refused", err.message, true); $("#status").textContent = err.message; }
    busy = false; $("#status").textContent = ""; render();
  });

  let code = null, done = false;
  async function render() {
    if (!id) { $("#title").textContent = "No payment code in this link."; return; }
    try { code = await getCode(id); }
    catch (err) { $("#title").textContent = "This payment code does not exist."; $("#explain").textContent = err.message; return; }
    const mine = isMine(code.outs);
    $("#amount").textContent = fmt(code.amount);
    $("#memo").textContent = code.memo ? "For: " + code.memo : "";
    const act = $("#actions");
    act.innerHTML = "";
    if (code.complete) {
      $("#title").innerHTML = mine ? "You have been <em>paid.</em>" : "This code is <em>paid.</em>";
      if (!done) {
        done = true;
        const v = $("#verdict"); v.textContent = "Paid in full."; v.className = "verdict pass show";
        $("#explain").textContent = mine
          ? "The payer filled your envelopes. Only this browser can open them, so the payment is final: nobody can take it back."
          : "Every envelope in this code has been filled.";
        if (mine) watch();
      }
      $("#qr").hidden = true;
      return;
    }
    if (mine) {
      $("#title").innerHTML = "Show this code to <em>the payer.</em>";
      $("#qr").innerHTML = await qr(location.href); $("#qr").hidden = false;
      $("#status").textContent = "Waiting for payment · " + code.paid + " of " + code.outs.length + " envelopes filled";
      $("#explain").textContent = "This browser made the code, so it is the receiver. Scan the QR code with a phone, or open this link in another browser, to pay it.";
      return;
    }
    $("#title").innerHTML = "Pay this <em>code.</em>";
    $("#qr").hidden = true;
    const btn = document.createElement("button");
    btn.className = "btn"; btn.textContent = "Pay " + fmt(code.amount);
    btn.disabled = balance() < code.amount;
    btn.addEventListener("click", async () => {
      if (busy) return; busy = true; btn.disabled = true;
      try { await payCode(id); } catch (err) { $("#status").textContent = err.message; }
      busy = false; $("#status").textContent = ""; render();
    });
    act.append(btn);
    $("#explain").textContent = balance() < code.amount
      ? "This browser's wallet has " + fmt(balance()) + ". Pay in or get free test sats first, then pay."
      : "Paying fills the receiver's sealed envelopes. You never see their secrets, so once paid it cannot be taken back.";
  }
  onState(() => {});
  render();
  setInterval(() => { if (!document.hidden && !busy && !done) render(); }, 2000);
  window.addEventListener("hashchange", () => location.reload());
}
