// The form that asks a question. Used on the home page, on /poll/ and for a
// group's next question. The home page carries the same markup itself, so
// that a slow connection shows the form before this file arrives.
import { LIMITS, MIN_PEOPLE, MAX_PEOPLE } from "./ballot.js";

const html = (size, label) => `
  <label class="field"><span class="serial">Your question</span>
    <input name="q" maxlength="${LIMITS.question}" autocomplete="off" dir="auto" placeholder="Where shall we eat on Friday?" required></label>
  <fieldset class="answers"><legend class="serial">Answers</legend><div class="answerlist"></div>
    <button type="button" class="plus">Add an answer</button></fieldset>
  <div class="last">${size ? `<label class="field sizefield"><span class="serial">How many of you? <i>optional</i></span>
    <input name="size" type="number" inputmode="numeric" min="${MIN_PEOPLE}" max="${MAX_PEOPLE}" placeholder="any"></label>` : ""}
  <button class="btn" type="submit" disabled>${label}</button></div>
  <p class="formnote" aria-live="polite"></p>`;

// `onAsk(question, options, size)` may throw; its message is shown.
export function askForm(form, { size = true, label = "Make the poll", start = ["Yes", "No"], onAsk }) {
  form.classList.add("askform"); form.noValidate = true;
  if (!form.elements.q) form.innerHTML = html(size, label);
  const list = form.querySelector(".answerlist"), plus = form.querySelector(".plus"), note = form.querySelector(".formnote"), go = form.querySelector("[type=submit]");
  go.disabled = false; list.textContent = "";
  const settle = () => {
    plus.hidden = list.children.length >= LIMITS.options;
    [...list.children].forEach((row, i) => { row.firstChild.setAttribute("aria-label", "Answer " + (i + 1)); row.lastChild.hidden = list.children.length <= 2; });
  };
  const add = (value = "", focus = false) => {
    const row = document.createElement("div"), input = document.createElement("input"), x = document.createElement("button");
    input.maxLength = LIMITS.option; input.value = value; input.placeholder = "Another answer"; input.autocomplete = "off"; input.dir = "auto";
    x.type = "button"; x.textContent = "×"; x.setAttribute("aria-label", "Remove this answer");
    x.addEventListener("click", () => { row.remove(); settle(); });
    row.append(input, x); list.append(row); settle();
    if (focus) input.focus();
  };
  start.forEach((v) => add(v));
  plus.addEventListener("click", () => add("", true));
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (go.disabled) return;
    note.textContent = ""; note.classList.remove("bad");
    const many = size && form.elements.size.value ? Number(form.elements.size.value) : null;
    go.disabled = true; go.textContent = "Sealing it";
    try {
      if (many !== null && !(Number.isInteger(many) && many >= MIN_PEOPLE && many <= MAX_PEOPLE)) throw new Error("A poll needs between " + MIN_PEOPLE + " and " + MAX_PEOPLE + " people. Leave the number empty if you don't know it.");
      await onAsk(form.elements.q.value, [...list.querySelectorAll("input")].map((i) => i.value), many);
    } catch (err) { note.textContent = err instanceof TypeError ? "The server cannot be reached. Check your connection and try again." : err.message; note.classList.add("bad"); }
    go.disabled = false; go.textContent = label;
  });
}
