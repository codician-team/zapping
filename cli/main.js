// Reads the command line and runs one command.
import { parseArgs } from "node:util";
import { MINT, Mint } from "./mint.js";
import { out, err, self, pad, fmt, plain, plural } from "./term.js";

export class Usage extends Error {}

// name: [how many arguments at least, at most, what they are]
const COMMANDS = {
  help: [0, 1, ""], recount: [1, 2, "\"<poll link>\" [question]"], audit: [0, 0, ""], seal: [0, 0, ""],
  gift: [0, 1, "[sats]"], balance: [0, 0, ""], notes: [0, 0, ""],
  send: [1, 1, "<sats>"], claim: [0, 1, "[link]"], deposit: [1, 1, "<sats>"], withdraw: [1, 1, "<invoice>"],
};
const whole = (text, what) => {
  const n = /^[0-9]{1,9}$/.test(text) ? Number(text) : 0;
  if (n < 1) throw new Usage(what + " must be a whole number, at least 1.");
  return n;
};

export function mintOrigin(text) {
  let url;
  try { url = new URL(/^https?:\/\//.test(text) ? text : "https://" + text); } catch { throw new Usage("--mint takes a web address."); }
  return url.origin;
}

// Turn the arguments into { command, origin, json, back, amount, link, question, invoice }.
// Links hold secrets, so what was typed is never repeated in a complaint.
export function parse(argv) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv, allowPositionals: true, strict: true,
      options: {
        mint: { type: "string" }, json: { type: "boolean" }, back: { type: "boolean" },
        help: { type: "boolean", short: "h" }, version: { type: "boolean", short: "v" },
      },
    });
  } catch (e) { throw new Usage(e.message.split(". ")[0].replace(/\.?$/, ".")); }
  const { values, positionals } = parsed;
  if (values.version) return { command: "version" };
  const [name = "help", ...args] = positionals;
  if (!Object.hasOwn(COMMANDS, name)) throw new Usage(/^[a-z-]{1,20}$/i.test(name) ? "There is no command \"" + name + "\"." : "Put a command first, such as recount for a poll link.");
  const spec = { command: values.help ? "help" : name, origin: mintOrigin(values.mint || MINT), json: !!values.json, back: !!values.back };
  if (spec.command === "help") return spec;
  if (spec.json && name !== "audit" && name !== "recount") throw new Usage("--json works with recount and audit only.");
  if (spec.back && name !== "send") throw new Usage("--back works with send only.");
  const [least, most, what] = COMMANDS[name];
  if (args.length < (spec.back ? 0 : least) || args.length > (spec.back ? 0 : most)) throw new Usage("Use it like this: " + (self + " " + name + " " + (spec.back ? "--back" : what)).trim());
  if (name === "gift") spec.amount = args[0] === undefined ? 21 : whole(args[0], "The gift");
  if ((name === "send" && !spec.back) || name === "deposit") spec.amount = whole(args[0], "The amount");
  if (name === "claim" || name === "recount") spec.link = args[0];
  if (name === "recount" && args[1] !== undefined) spec.question = whole(args[1], "The question's number");
  if (name === "withdraw") spec.invoice = args[0];
  return spec;
}

async function help({ origin }) {
  const { sealLines, beside } = await import("./seal.js");
  const s = out, row = (name, what) => pad(s.bold(name), 16) + what;
  let state = null;
  try { state = await new Mint(origin).json("/api/state", { tries: 1, timeout: 4000 }); } catch { /* said below */ }
  const text = [
    s.foil("Z A P P I N G"),
    "Anonymous polls anyone can recount,",
    "and Bitcoin cash with no key.",
    "",
    row("recount <link>", "count a poll again, yourself"),
    "",
    row("audit", "replay the mint, every proof"),
    row("seal", "the mint's live seal, large"),
    row("gift [n]", "get free test sats"),
    row("balance", "what you hold"),
    row("notes", "note by note"),
    row("send <n>", "a link that is the money"),
    row("claim [link]", "take a link, or read stdin"),
    row("deposit <n>", "pay in over Lightning"),
    row("withdraw <inv>", "pay a Lightning invoice"),
    "",
    s.dim("The cash is test sats, with no value."),
    s.dim("--json · send --back · --mint URL"),
  ];
  s.line();
  if (state && s.width >= 80) for (const l of beside(sealLines(s, state, 32), 32, text)) s.line(" " + l);
  else for (const l of text) s.line("  " + l);
  s.line();
  if (!state) s.para("The mint at " + origin + " did not answer, so its seal is not drawn.", { ink: (t) => s.dim(t) });
  else if (s.width >= 80) s.para("The seal is drawn from the mint's live hash, so every payment changes it.", { ink: (t) => s.dim(t) });
  s.line("  Ask your group:   " + s.bold(origin + "/poll/"));
  s.line("  Check the cash:   " + s.bold(self + " audit"));
  s.line();
  return 0;
}

async function seal({ origin }) {
  const { printSeal } = await import("./seal.js");
  const s = out, state = await new Mint(origin).json("/api/state");
  // as large as the window allows, in width and in height
  const tall = s.tty && s.stream.rows ? (s.stream.rows - 7) * 2 : 76;
  const cols = Math.max(26, Math.min(s.width - 2, 76, tall) & ~1);
  s.line();
  await printSeal(s, state, cols, { indent: Math.max(0, Math.floor((Math.min(s.width, 80) - cols) / 2)) });
  s.line();
  s.line("  " + s.dim("seal") + " " + state.seal.slice(0, 32) + (s.width < 74 ? "\n       " : "") + state.seal.slice(32));
  s.para("Drawn from that hash, which covers every tree: " + plural(state.leaves, "note") + " sealed, " + fmt(state.spent) + " spent. " + (cols >= 56 ? "Each reed on the rim is a note. " : "") + "One changed bit gives another engraving.", { ink: (t) => s.dim(t) });
  s.line();
  return 0;
}

export async function main(argv) {
  // `zapping audit | head` closes the pipe early; that is not an error here.
  process.stdout.on("error", (e) => { if (e.code !== "EPIPE") throw e; process.exitCode ??= 0; });
  process.on("exit", () => { if (out.tty) process.stdout.write("\x1b[?25h"); });
  process.on("SIGINT", () => { out.settle(); err.settle(); process.exit(130); });
  let code;
  try {
    const spec = parse(argv);
    if (spec.command === "version") {
      const { readFileSync } = await import("node:fs");
      out.line(JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version);
      code = 0;
    } else if (spec.command === "help") code = await help(spec);
    else if (spec.command === "seal") code = await seal(spec);
    else if (spec.command === "recount") code = await (await import("./recount.js")).recount(spec);
    else if (spec.command === "audit") code = await (await import("./audit.js")).audit(spec);
    else code = await (await import("./wallet.js")).wallet(spec);
  } catch (e) {
    err.settle();
    err.line();
    err.line("  " + err.rose(e instanceof Usage ? "That command is not right." : "That did not work."));
    err.para(plain(e.message));
    if (e instanceof Usage) err.para("See all of them with: " + self + " help");
    err.line();
    if (process.env.ZAPPING_DEBUG) console.error(e);
    code = e instanceof Usage ? 2 : 1;
  }
  // Let what was printed reach a pipe before leaving.
  await new Promise((r) => process.stdout.write("", r));
  process.exit(code);
}
