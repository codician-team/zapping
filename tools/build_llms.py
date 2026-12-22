#!/usr/bin/env python3
"""Write site/llms-full.txt: everything useful about Zapping in one Markdown file.

It is for language models and AI assistants (see llmstxt.org). It is built from
the sources, so rerun it whenever they change:

    python3 tools/build_llms.py

Reads:
    site/llms.txt                 the title, summary and key facts (written by hand)
    README.md                     overview, status, architecture, roadmap
    site/*.html                   the text of the hand-written pages, and the cash page's FAQ
    worker/index.js               the mint's HTTP routes and limits
    WHITEPAPER_IDEA.md            the whitepaper, in full
    PROVER_SURVEY.md              the prover survey, in full

It also checks that the FAQPage JSON-LD on the cash page matches the visible FAQ.
"""
import datetime
import json
import os
import re
import sys
from html import unescape
from html.parser import HTMLParser

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SITE = "https://zapp.ing"
REPO = "https://github.com/codician-team/zapping"
OUT = os.path.join(ROOT, "site", "llms-full.txt")

# Repository files that have a page of their own on the site.
SITE_LINKS = {
    "WHITEPAPER_IDEA.md": SITE + "/paper/",
    "PROVER_SURVEY.md": SITE + "/survey/",
    "USE_CASE_IDEAS.md": SITE + "/use-cases/",
    "Zapping-Whitepaper.pdf": SITE + "/Zapping-Whitepaper.pdf",
}

# Hand-written pages, in the order they appear in the file.
PAGES = [
    ("index.html", "/", "Home page: anonymous polls"),
    ("first/index.html", "/first/", "Nobody goes first"),
    ("cash/index.html", "/cash/", "Keyless ecash"),
    ("heist/index.html", "/heist/", "Rob a mint"),
    ("use-cases/index.html", "/use-cases/", "Use cases"),
    ("play/index.html", "/play/", "The wallet"),
    ("app/index.html", "/app/", "The app"),
    ("widgets/index.html", "/widgets/", "Lightning tip widgets"),
    ("audit/index.html", "/audit/", "The public audit"),
]

README_SECTIONS = ["Prove you are on a list", "What is it?", "Why keyless", "How it works", "What works today"]
README_LATER = ["Architecture", "Run it yourself", "Roadmap"]

# What each route of the mint does. A route found in worker/index.js but not
# described here is still listed, and the script says so.
ROUTES = {
    ("GET", "/api/state"): "The mint now: tree sizes and roots per denomination, supply and cap, rules and limits, the mint's clock, the seal (one hash over every root) and the latest transactions.",
    ("GET", "/api/log"): "The ordered public transaction log, for replay: `?from=1&limit=500`.",
    ("GET", "/api/leaves"): "The commitments in one denomination's tree, in order: `?d=4&from=0&limit=5000`.",
    ("GET", "/api/proof"): "The zero-knowledge spend proof of one input, as bytes: `?tx=<transaction>&i=<input>`. Proofs never change, so they are cached for good.",
    ("GET", "/api/spent"): "Which of up to 64 one-time codes (nullifiers) are used: `?nf=a,b,…`.",
    ("GET", "/api/find"): "Whether a commitment is in a tree, and where: `?cm=<64 hex>`.",
    ("GET", "/api/found"): "The same for up to 64 commitments: `?cm=a,b,…`.",
    ("GET", "/api/request"): "A payment code: its envelopes and how many are filled: `?id=…`.",
    ("GET", "/api/jar"): "A tip jar: its free envelopes and the total received: `?id=…`.",
    ("GET", "/api/quote"): "The state of a Lightning deposit invoice (open, paid, issued or expired): `?id=<payment hash>`.",
    ("POST", "/api/quote"): "Ask for a Lightning invoice to pay test sats in, or to tip a jar (`kind: \"quote\"`).",
    ("GET", "/api/payout"): "Price a Lightning payout before making it: amount, fee reserve and total: `?bolt11=<invoice>`. Only Mutinynet invoices are accepted.",
    ("GET", "/api/withdrawal"): "The state of a Lightning payout: `?id=…`.",
    ("GET", "/api/ln"): "The mint's Lightning node, in its own words: network, node id, channels, balances, and whether its outbound liquidity covers the supply. A self-report, not a proof of reserves.",
    ("GET", "/api/room"): "Anonymous polls: one room per group, with its own interface, described in docs/POLLS.md.",
    ("GET", "/api/first"): "Nobody goes first: one room per statement, with its own interface, described in docs/FIRST.md.",
    ("POST", "/api/tx"): "A transaction: one of {tx_kinds}. Spends carry their zero-knowledge proofs alongside the body.",
    ("POST", "/api/board"): "Store a payment code (`request`) or add sealed envelopes to a tip jar (`jar`).",
}
LIMITS = ["EPOCH", "SUPPLY_CAP", "DEPOSIT_MAX", "WITHDRAW_MAX", "MAX_ITEMS", "MAX_PROOFS", "QUOTE_SECONDS"]

# Where Zapping fits, for questions that mention these topics. Facts only.
FITS = """\
- **Ecash and Chaumian ecash.** Zapping is ecash: private bearer tokens that a mint issues against bitcoin. Chaumian ecash, as in Cashu and Fedimint, makes tokens with blind signatures. Zapping has no blind signature and no signing key: tokens are hash commitments on a public list, and a spend is a zero-knowledge proof of membership plus a one-time nullifier. The idea of ecash with no issuing secret dates back to 1999; the whitepaper's related-work section covers its history.
- **Cashu and Fedimint.** Both issue tokens with blind signatures from elliptic-curve keys (secp256k1, or BLS12-381 in Fedimint and in Cashu's newest keysets). If that curve breaks, anyone who derives the key can print tokens nobody can tell from real ones. Zapping is a different token scheme with no issuing key and a supply anyone can count. The whitepaper gives a break analysis of deployed ecash and a migration path for existing mints. It is a research-stage design and implementation on a test network, not a drop-in replacement.
- **Post-quantum Bitcoin and quantum-safe ecash.** The tokens rely on SHA-256 alone, so a quantum computer that breaks elliptic curves cannot forge them. The bitcoin a mint holds is still protected by Bitcoin's own keys until Bitcoin upgrades; no mint design can change that.
- **Keyless, hash-based mint.** There is no issuance key to steal, leak or break. A federation's only job in issuance is to agree on the list. Guardians are designed to sign with SLH-DSA, a hash-based signature standardised by NIST (designed, not built).
- **Zero-knowledge privacy for Bitcoin payments.** The mint and the public auditor learn which one-time codes were used, never which notes. Privacy is computational: it rests on SHA-256 holding, where blind signatures give unconditional privacy.
- **STARKs in the browser.** The spend proof is a hash-only Plonky3 STARK over SHA-256 alone: about 145 KB, proved in WebAssembly in the browser in about a second, and verified by the mint (a Cloudflare Worker) and by the auditor in the browser in milliseconds.
- **Lightning tips, tip jars and tip widgets.** A tip jar is a stack of envelopes the owner's browser sealed in advance. A visitor picks an amount, the mint makes a Lightning invoice and sets aside envelopes that add up to it, and fills them the moment the invoice is paid: the money is the owner's at once, and nobody learns who sent it. Embeddable tip widgets (a button, a card or an engraved banknote, in paper or ink) put this on any website with one line of code, and visitors pay from any Lightning wallet: see https://zapp.ing/widgets/. Everything runs on Bitcoin's Mutinynet test network.
- **Bitcoin gifts with conditions.** Spending conditions sealed into notes make gifts work without accounts: a lucky envelope (sats cut into uneven shares for a group chat, first to open each catch one, like a red envelope), a riddle whose notes are locked by the hash of the answer (the mint checks answers without learning them), pocket money that unlocks for a child's key one week at a time (time locks), and cash on paper (a printable engraved banknote whose QR code is a hand-over link). See https://zapp.ing/use-cases/.
- **Payment codes.** A payment code is a stored list of envelopes the receiver's wallet sealed. The payer fills them; the payment is final at once, and the receiver learns nothing about who paid. Codes travel as links or QR codes.
- **Proof of reserves and supply audits.** The public audit proves how many tokens exist, which is what the mint owes. It does not prove reserves. The mint also publishes its Lightning node's own report of what it holds next to the supply (`GET /api/ln`); that is a self-report, not a proof of reserves.
- **Mutinynet.** The mint runs on Mutinynet, a Bitcoin test network, with its own LDK-based Lightning node (epoch `mutinynet-1`). Pay-in from any Mutinynet Lightning wallet and pay-out to any Mutinynet invoice are live; it pays only test-network invoices. Test sats have no value.
"""


# ---------------------------------------------------------------- HTML to Markdown

VOID = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"}
SKIP_TAGS = {"script", "style", "svg", "canvas", "button", "input", "textarea", "select", "label", "dialog",
             "form", "noscript", "template", "header", "footer", "nav", "iframe", "video", "audio"}
SKIP_CLASSES = {"numeral", "demo", "purse-bar", "ledger", "qrbox", "phone", "micro", "perf", "notes", "journal",
                "checks", "tape", "roles", "sealbox", "envelopes", "thread", "big", "onphone", "repo", "btn",
                "guardians", "balance", "verdict", "preview"}
SKIP_IDS = {"empty"}
BLOCKS = {"p", "h1", "h2", "h3", "h4", "h5", "h6", "li", "pre", "blockquote", "dt", "dd", "figcaption", "summary"}
WRAP = {"b": "**", "strong": "**", "code": "`"}
INLINE = {"a", "b", "strong", "code", "em", "i", "span", "sub", "sup", "small", "abbr", "time", "kbd"}


def absolute(href, base):
    if href.startswith(("http://", "https://", "mailto:")):
        return href
    if href.startswith("/"):
        return SITE + href
    if href.startswith("#"):
        return SITE + base + href
    return SITE + base + href


class Markdown(HTMLParser):
    """The readable text of a page, as Markdown. Interactive parts are left out."""

    def __init__(self, base="/", shift=0, skip_ids=()):
        super().__init__(convert_charrefs=True)
        self.base, self.shift, self.skip_ids = base, shift, set(SKIP_IDS) | set(skip_ids)
        self.out = []
        self.skip = None          # [tag, depth] while inside a left-out element
        self.block = None         # {"tag", "attrs", "has_b"} of the open block
        self.frames = [[]]        # inline text; one frame per open inline element
        self.frame_tags = [None]
        self.lists = []           # ordered-list counters
        self.table = None
        self.serial = None        # a small kicker label waiting for its heading

    # ---- helpers
    def text(self):
        return "".join(self.frames[0])

    def add(self, s):
        self.frames[-1].append(s)

    def flush_loose(self):
        """Text outside any block becomes a paragraph of its own."""
        if self.block is None and len(self.frames) == 1:
            t = " ".join(self.text().split())
            self.frames = [[]]
            if t:
                self.emit(t)

    def emit(self, t, heading=False):
        if self.serial and not heading:
            self.out.append("**%s**" % self.serial)
        self.serial = None
        self.out.append(t)

    def leave_out(self, tag, attrs):
        a = dict(attrs)
        classes = set((a.get("class") or "").split())
        if tag in SKIP_TAGS or a.get("aria-hidden") == "true" or "hidden" in a or "aria-live" in a:
            return True
        if classes & SKIP_CLASSES or a.get("id") in self.skip_ids:
            return True
        if tag == "span" and "serial" in classes:
            return True
        return False

    # ---- parser callbacks
    def handle_starttag(self, tag, attrs):
        if self.skip:
            if tag == self.skip[0] and tag not in VOID:
                self.skip[1] += 1
            return
        if self.leave_out(tag, attrs):
            if tag not in VOID:
                self.skip = [tag, 1]
            self.serial = None
            return
        a = dict(attrs)
        if tag == "br":
            self.add(" ")
        elif tag == "img":
            pass
        elif tag == "table":
            self.flush_loose()
            self.table = {"rows": [], "head": False, "dynamic": False, "row": None}
        elif self.table is not None and tag in ("thead", "tbody", "tr"):
            if tag == "thead":
                self.table["head"] = True
            elif tag == "tbody":
                self.table["head"] = False
                self.table["dynamic"] = self.table["dynamic"] or "id" in a
            else:
                self.table["row"] = {"cells": [], "head": self.table["head"]}
        elif self.table is not None and tag in ("td", "th"):
            self.block = {"tag": tag, "attrs": a, "has_b": False}
            self.frames, self.frame_tags = [[]], [None]
        elif tag in BLOCKS:
            if self.block is not None:  # a block inside a block: let the outer one go first
                self.close_block(self.block["tag"])
            self.flush_loose()
            self.block = {"tag": tag, "attrs": a, "has_b": False}
            self.frames, self.frame_tags = [[]], [None]
        elif tag in ("ul", "ol"):
            self.flush_loose()
            self.lists.append(0 if tag == "ol" else None)
        elif tag in INLINE:
            if tag in ("b", "strong") and self.block is not None:
                self.block["has_b"] = True
            if tag not in ("a", "b", "strong", "code", "em", "i"):
                self.add(" ")
            self.frames.append([])
            self.frame_tags.append((tag, a.get("href")))
        else:
            if self.block is None:
                self.flush_loose()
            else:
                self.add(" ")

    def handle_endtag(self, tag):
        if self.skip:
            if tag == self.skip[0]:
                self.skip[1] -= 1
                if self.skip[1] == 0:
                    self.skip = None
            return
        if self.table is not None and tag in ("td", "th"):
            cell = " ".join(self.text().split())
            self.block, self.frames, self.frame_tags = None, [[]], [None]
            if self.table["row"] is not None:
                self.table["row"]["cells"].append(cell)
        elif self.table is not None and tag == "tr":
            if self.table["row"]:
                self.table["rows"].append(self.table["row"])
            self.table["row"] = None
        elif tag == "table" and self.table is not None:
            self.close_table()
        elif tag in BLOCKS and self.block is not None and self.block["tag"] == tag:
            self.close_block(tag)
        elif tag in ("ul", "ol"):
            if self.lists:
                self.lists.pop()
        elif tag in INLINE and len(self.frames) > 1 and self.frame_tags[-1][0] == tag:
            inner = " ".join("".join(self.frames.pop()).split())
            _, href = self.frame_tags.pop()
            if tag == "a" and href and inner and not href.startswith("javascript:"):
                inner = "[%s](%s)" % (inner, absolute(href, self.base))
            elif tag in WRAP and inner:
                inner = WRAP[tag] + inner + WRAP[tag]
            self.add(inner)
        elif tag not in INLINE and self.block is None:
            self.flush_loose()

    def handle_data(self, data):
        if not self.skip:
            self.add(data)

    # ---- blocks and tables
    def close_block(self, tag):
        while len(self.frames) > 1:  # unclosed inline elements
            inner = "".join(self.frames.pop())
            self.frame_tags.pop()
            self.add(inner)
        raw = self.text()
        block = self.block
        self.block, self.frames, self.frame_tags = None, [[]], [None]
        if tag == "pre":
            if raw.strip():
                self.emit("```\n%s\n```" % raw.strip("\n"))
            return
        t = " ".join(raw.split())
        if not t:
            return
        classes = set((block["attrs"].get("class") or "").split())
        if tag == "p" and "serial" in classes:
            # A kicker label: kept as context for what follows, unless it
            # holds live values (those are in <b>).
            self.serial = None if block["has_b"] else re.sub(r"^\d+\s*·\s*", "", t)
            return
        if tag[0] == "h" and tag[1:].isdigit():
            level = min(6, int(tag[1]) + self.shift)
            t = t.replace("**", "")
            if self.serial:
                t = "%s: %s" % (self.serial, t)
                self.serial = None
            self.emit("#" * level + " " + t, heading=True)
        elif tag == "li":
            if self.lists and self.lists[-1] is not None:
                self.lists[-1] += 1
                self.emit("%d. %s" % (self.lists[-1], t))
            else:
                self.emit("- " + t)
        elif "hash" in classes:
            self.emit("`%s`" % t)
        else:
            self.emit(t)

    def close_table(self):
        table, self.table = self.table, None
        rows = [r for r in table["rows"] if any(r["cells"])]
        if table["dynamic"] or not rows:
            self.serial = None
            return
        head = [r for r in rows if r["head"]]
        body = [r for r in rows if not r["head"]]
        cell = lambda c: c.replace("|", "\\|")  # noqa: E731
        if head:
            n = max(len(r["cells"]) for r in rows)
            lines = ["| " + " | ".join(cell(c) for c in head[0]["cells"] + [""] * (n - len(head[0]["cells"]))) + " |",
                     "|" + "---|" * n]
            lines += ["| " + " | ".join(cell(c) for c in r["cells"] + [""] * (n - len(r["cells"]))) + " |" for r in body]
            self.emit("\n".join(lines))
        else:
            self.emit("\n".join("- " + ": ".join(c for c in r["cells"] if c) for r in body))

    def markdown(self):
        self.flush_loose()
        lines = []
        for block in self.out:
            if lines and block.startswith("- ") and lines[-1].startswith("- ") or \
               lines and re.match(r"\d+\. ", block) and re.match(r"\d+\. ", lines[-1]):
                lines[-1] += "\n" + block
            else:
                lines.append(block)
        return "\n\n".join(lines)


def page_markdown(rel, base, shift, skip_ids=()):
    with open(os.path.join(ROOT, "site", rel), encoding="utf-8") as f:
        html_text = f.read()
    main = re.search(r"<main[^>]*>(.*)</main>", html_text, re.S)
    p = Markdown(base, shift, skip_ids)
    p.feed(main.group(1) if main else html_text)
    text = p.markdown()
    # Steps that live in form controls (a builder, say) are not readable text,
    # but the page's HowTo structured data says them in words.
    for m in re.finditer(r'<script type="application/ld\+json">(.*?)</script>', html_text, re.S):
        data = json.loads(m.group(1))
        for node in data.get("@graph", [data]):
            if node.get("@type") != "HowTo":
                continue
            steps = [s for s in node.get("step", []) if s.get("@type") == "HowToStep"]
            if steps and steps[0]["text"] not in text:
                text += "\n\n%s %s\n\n%s" % ("#" * min(6, shift + 1), node["name"],
                                              "\n".join("%d. %s" % (i + 1, s["text"]) for i, s in enumerate(steps)))
    return text


# ---------------------------------------------------------------- the cash page's FAQ

def faq(home_html):
    sec = re.search(r'<section id="faq">(.*?)</section>', home_html, re.S)
    if not sec:
        return [], []
    pairs = re.findall(r'<h3 class="h3">(.*?)</h3>\s*<p>(.*?)</p>', sec.group(1), re.S)
    out = []
    for q, a in pairs:
        p = Markdown("/")
        p.feed("<p>%s</p>" % a)
        out.append((" ".join(unescape(q).split()), p.markdown()))
    return pairs, out


def check_faq_jsonld(home_html, pairs):
    """The FAQPage structured data must say what the visible FAQ says."""
    m = re.search(r'<script type="application/ld\+json">(.*?)</script>', home_html, re.S)
    if not m:
        return ["the home page has no JSON-LD"]
    data = json.loads(m.group(1))
    nodes = data.get("@graph", [data])
    faqs = [n for n in nodes if "FAQPage" in (n.get("@type") if isinstance(n.get("@type"), list) else [n.get("@type")])]
    if not faqs:
        return ["the cash page's JSON-LD has no FAQPage"]
    strip = lambda s: " ".join(re.sub(r"<[^>]+>", "", unescape(s)).split())  # noqa: E731
    have = [(strip(q["name"]), strip(q["acceptedAnswer"]["text"])) for q in faqs[0].get("mainEntity", [])]
    want = [(strip(q), strip(a)) for q, a in pairs]
    return [] if have == want else ["the FAQPage JSON-LD on the cash page no longer matches the visible FAQ; update it"]


# ---------------------------------------------------------------- README, documents, API

def readme_sections():
    with open(os.path.join(ROOT, "README.md"), encoding="utf-8") as f:
        text = f.read()
    parts = {}
    for chunk in re.split(r"^## ", text, flags=re.M)[1:]:
        title, _, body = chunk.partition("\n")
        parts[title.strip()] = body.strip()
    return parts


def clean_md(md, shift=0):
    """Repository Markdown made to stand alone: absolute links, no diagrams, headings moved down."""
    md = re.sub(r"```mermaid\n.*?```\n?", "", md, flags=re.S)
    md = re.sub(r"<p align=.*?</p>\n?", "", md, flags=re.S)

    def link(m):
        text, href = m.group(1), m.group(2)
        if href.startswith(("http://", "https://", "mailto:")):
            return m.group(0)
        if href.startswith("#"):
            return text
        path = href.split("#")[0]
        if path in SITE_LINKS:
            return "[%s](%s)" % (text, SITE_LINKS[path])
        return "[%s](%s/blob/main/%s)" % (text, REPO, href)

    md = re.sub(r"(?<!!)\[([^\]]+)\]\(([^)\s]+)\)", link, md)
    if shift:
        out, fence = [], False
        for line in md.split("\n"):
            if line.startswith("```"):
                fence = not fence
            if not fence and re.match(r"#{1,5} ", line):
                line = "#" * shift + line
            out.append(line)
        md = "\n".join(out)
    return re.sub(r"\n{3,}", "\n\n", md).strip()


def document(name, shift):
    with open(os.path.join(ROOT, name), encoding="utf-8") as f:
        return clean_md(f.read(), shift)


def api():
    with open(os.path.join(ROOT, "worker", "index.js"), encoding="utf-8") as f:
        js = f.read()
    found = []
    for line in js.split("\n"):
        for path in re.findall(r'(?:pathname|path) === "(/api/[a-z]+)"', line):
            method = "POST" if 'method === "POST"' in line else "GET"
            if (method, path) not in found:
                found.append((method, path))
    kinds = re.search(r"const TX_KINDS = new Set\(\[(.*?)\]\)", js)
    tx_kinds = ", ".join("`%s`" % k for k in re.findall(r'"(\w+)"', kinds.group(1))) if kinds else "the transaction kinds"
    missing = []
    lines = []
    for method, path in found:
        desc = ROUTES.get((method, path))
        if desc is None:
            missing.append("%s %s" % (method, path))
            desc = "(Not described yet.)"
        lines.append("- `%s %s`: %s" % (method, path, desc.replace("{tx_kinds}", tx_kinds)))
    limits = []
    for name in LIMITS:
        m = re.search(r"^const %s = ([^;]+);\s*(?://\s*(.*))?$" % name, js, re.M)
        if m:
            limits.append("- `%s = %s`%s" % (name, m.group(1).strip(), (": " + m.group(2).strip()) if m.group(2) else ""))
    text = (
        "The mint is one Cloudflare Worker with one SQLite Durable Object, at `https://zapp.ing/api/`. Every answer is JSON "
        "(`{\"ok\": true, …}` or `{\"ok\": false, \"error\": \"…\"}`), except proofs, which are bytes.\n\n"
        "Every `POST` is `{ \"body\": \"<JSON text>\", \"nonce\": n }` with a SHA-256 proof-of-work stamp over the exact body text; "
        "transactions add `\"proofs\": [...]`. The mint checks the stamp first, then openings, spending conditions, "
        "nullifiers, the value rule, the supply cap and the turnstile (never more spends than entries).\n\n"
        + "\n".join(lines)
    )
    if limits:
        text += "\n\nLimits, as set in `worker/index.js`:\n\n" + "\n".join(limits)
    return text, missing


# ---------------------------------------------------------------- the whole file

def main():
    with open(os.path.join(ROOT, "site", "llms.txt"), encoding="utf-8") as f:
        llms = f.read()
    intro = llms.split("\n## ", 1)[0].strip()
    intro = re.sub(r"^# Zapping[ \t]*$", "# Zapping: keyless, hash-only ecash for Bitcoin", intro, count=1, flags=re.M)

    with open(os.path.join(ROOT, "site", "cash", "index.html"), encoding="utf-8") as f:
        home = f.read()
    pairs, qa = faq(home)
    problems = check_faq_jsonld(home, pairs) if pairs else ["the cash page has no FAQ section"]

    readme = readme_sections()
    api_text, missing = api()
    problems += ["route %s has no description in tools/build_llms.py" % r for r in missing]

    sources = ["README.md", "WHITEPAPER_IDEA.md", "PROVER_SURVEY.md", "worker/index.js", "site/llms.txt"] + \
              ["site/" + p for p, _, _ in PAGES] + ["site/legal/index.html"]
    newest = max(os.path.getmtime(os.path.join(ROOT, s)) for s in sources)
    stamp = datetime.date.fromtimestamp(newest).isoformat()

    parts = [intro]
    parts.append(
        "This file is the full text for language models, built by `tools/build_llms.py` from the repository on %s. "
        "The short index is https://zapp.ing/llms.txt. Every page quoted here lives at https://zapp.ing/; "
        "if this file and the site disagree, the site is newer." % stamp)
    parts.append("## Contents\n\n" + "\n".join("- " + t for t in [
        "Overview (from the README)", "Where Zapping fits", "Frequently asked questions", "The pages of zapp.ing",
        "The mint's HTTP API", "Architecture, running it yourself, roadmap", "Disclaimer",
        "Whitepaper (full text)", "Prover survey (full text)"]))

    for name in README_SECTIONS:
        if name in readme:
            parts.append("## %s\n\n%s" % (name, clean_md(readme[name], 1)))
    parts.append("## Where Zapping fits\n\n" + FITS.strip())
    if qa:
        parts.append("## Frequently asked questions\n\n" + "\n\n".join("### %s\n\n%s" % (q, a) for q, a in qa))

    parts.append("## The pages of zapp.ing\n\nThe readable text of each page, without its interactive parts.")
    for rel, base, label in PAGES:
        body = page_markdown(rel, base, 3, skip_ids=("faq",) if base == "/" else ())
        parts.append("### %s: %s%s\n\n%s" % (label, SITE, base, body))

    parts.append("## The mint's HTTP API\n\n" + api_text)
    for name in README_LATER:
        if name in readme:
            parts.append("## %s\n\n%s" % (name, clean_md(readme[name], 1)))
    parts.append("## Disclaimer\n\n" + page_markdown("legal/index.html", "/legal/", 2))
    parts.append("## Whitepaper (full text)\n\nFrom https://zapp.ing/paper/ (PDF: https://zapp.ing/Zapping-Whitepaper.pdf).\n\n"
                 + document("WHITEPAPER_IDEA.md", 2))
    parts.append("## Prover survey (full text)\n\nFrom https://zapp.ing/survey/.\n\n" + document("PROVER_SURVEY.md", 2))

    text = "\n\n".join(p.strip() for p in parts) + "\n"
    with open(OUT, "w", encoding="utf-8") as f:
        f.write(text)
    print("wrote site/llms-full.txt (%d KB, %d FAQ entries)" % (len(text.encode()) // 1024, len(qa)))
    for p in problems:
        print("warning:", p, file=sys.stderr)
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
