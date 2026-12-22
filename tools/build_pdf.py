#!/usr/bin/env python3
"""Build a print-quality PDF from one of the project's Markdown documents.

Uses only the Python standard library plus an installed Chromium-based browser
(Google Chrome, Chromium, Brave or Edge) for printing. The Markdown converter
below covers exactly the subset these documents use: headings, paragraphs,
bold, italic, inline code, links, fenced code, block quotes, ordered and
unordered lists, and pipe tables.

Usage:
    python3 tools/build_pdf.py WHITEPAPER_IDEA.md Zapping-Whitepaper.pdf
"""
import html
import os
import re
import subprocess
import sys
import base64
import tempfile

BROWSERS = [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
]

FONTS = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "site", "fonts")


def font_faces():
    """The site's own typefaces, put into the page itself."""
    faces = [("Figtree", "normal", "figtree-latin-ext"), ("Figtree", "normal", "figtree-latin"),
             ("Figtree", "italic", "figtree-italic-latin"), ("Geist Mono", "normal", "geist-mono-latin")]
    out = []
    for family, style, name in faces:
        with open(os.path.join(FONTS, name + ".woff2"), "rb") as f:
            data = base64.b64encode(f.read()).decode()
        only = " unicode-range: U+0100-02FF, U+1E00-1EFF;" if name.endswith("-ext") else ""
        out.append('@font-face { font-family: "%s"; font-style: %s; font-weight: 100 900; src: url(data:font/woff2;base64,%s) format("woff2");%s }' % (family, style, data, only))
    return "\n".join(out)


CSS = r"""
@page {
  size: A4;
  margin: 24mm 22mm 24mm 22mm;
  @bottom-left  { content: "__FOOTER__"; font: 8pt "Figtree", "Helvetica Neue", Helvetica, Arial, sans-serif; color: #666; }
  @bottom-right { content: counter(page) " / " counter(pages); font: 8pt "Figtree", "Helvetica Neue", Helvetica, Arial, sans-serif; color: #666; }
}
@page :first { @bottom-left { content: ""; } }
html { font-size: 10.4pt; }
body {
  font-family: "Figtree", "Helvetica Neue", Helvetica, Arial, sans-serif;
  line-height: 1.46; color: #111; margin: 0;
  hyphens: auto; -webkit-hyphens: auto;
}
h1.title {
  font-family: "Figtree", "Helvetica Neue", Helvetica, Arial, sans-serif;
  font-size: 22pt; line-height: 1.18; font-weight: 700; letter-spacing: -0.2pt;
  margin: 8mm 0 3mm 0; text-align: left; hyphens: none;
}
p.byline { font-family: "Figtree", "Helvetica Neue", Helvetica, Arial, sans-serif; font-size: 10.5pt; color: #333; margin: 0 0 4mm 0; }
p.status {
  font-family: "Figtree", "Helvetica Neue", Helvetica, Arial, sans-serif; font-size: 9pt; color: #333;
  border-top: 0.6pt solid #111; border-bottom: 0.6pt solid #111; padding: 2.2mm 0; margin: 0 0 7mm 0;
  hyphens: none;
}
p.status strong { font-weight: 500; }
h2 {
  font-family: "Figtree", "Helvetica Neue", Helvetica, Arial, sans-serif;
  font-size: 13pt; font-weight: 700; margin: 7.5mm 0 2.4mm 0; line-height: 1.25;
  break-after: avoid; hyphens: none;
}
h3 {
  font-family: "Figtree", "Helvetica Neue", Helvetica, Arial, sans-serif;
  font-size: 10.8pt; font-weight: 700; margin: 5.5mm 0 1.8mm 0;
  break-after: avoid; hyphens: none;
}
p { margin: 0 0 2.7mm 0; text-align: justify; orphans: 3; widows: 3; }
section.abstract p { font-size: 9.8pt; margin-left: 9mm; margin-right: 9mm; }
section.abstract h2 { margin-left: 9mm; font-size: 10.8pt; margin-top: 2mm; }
ul, ol { margin: 0 0 2.7mm 0; padding-left: 6mm; }
li { margin: 0 0 1.3mm 0; text-align: justify; }
li::marker { color: #444; }
a { color: #1a3f7a; text-decoration: none; }
code {
  font-family: "Geist Mono", Menlo, "SF Mono", Consolas, monospace; font-size: 0.86em;
  background: #f3f3f1; padding: 0 1.2pt; border-radius: 1.5pt; hyphens: none;
}
pre {
  font-family: "Geist Mono", Menlo, "SF Mono", Consolas, monospace; font-size: 8.8pt; line-height: 1.5;
  background: #f6f6f4; border-left: 2pt solid #bbb; padding: 2.4mm 3.5mm; margin: 1mm 0 3.2mm 0;
  white-space: pre-wrap; break-inside: avoid; hyphens: none;
}
pre code { background: none; padding: 0; font-size: inherit; }
blockquote {
  margin: 1mm 0 3.2mm 0; padding: 0.5mm 0 0.5mm 4.5mm; border-left: 2pt solid #1a3f7a; color: #222;
}
blockquote p { margin-bottom: 1mm; font-style: italic; }
table {
  border-collapse: collapse; width: 100%; margin: 1.5mm 0 4mm 0;
  font-family: "Figtree", "Helvetica Neue", Helvetica, Arial, sans-serif; font-size: 8.4pt; line-height: 1.36;
  hyphens: manual;
}
thead { display: table-header-group; }
th {
  text-align: left; font-weight: 700; vertical-align: bottom;
  border-top: 0.8pt solid #111; border-bottom: 0.6pt solid #111; padding: 1.5mm 2.2mm 1.3mm 0;
}
td { vertical-align: top; border-bottom: 0.3pt solid #c9c9c9; padding: 1.3mm 2.2mm 1.3mm 0; }
tr { break-inside: avoid; }
tbody tr:last-child td { border-bottom: 0.8pt solid #111; }
td:first-child, th:first-child { white-space: normal; }
section.references ol { font-size: 8.9pt; padding-left: 7mm; }
section.references li { text-align: left; margin-bottom: 1.1mm; hyphens: none; overflow-wrap: anywhere; }
"""


def inline(text):
    """Convert inline Markdown to HTML. Input is raw Markdown text."""
    codes = []

    def stash(m):
        codes.append("<code>" + html.escape(m.group(1), quote=False) + "</code>")
        return "\x00%d\x00" % (len(codes) - 1)

    text = re.sub(r"`([^`]+)`", stash, text)
    text = html.escape(text, quote=False)
    text = re.sub(
        r"\[([^\]]+)\]\(([^)\s]+)\)",
        lambda m: '<a href="%s">%s</a>' % (m.group(2).replace('"', "%22"), m.group(1)),
        text,
    )
    text = re.sub(r"\*\*(.+?)\*\*", r"<strong>\1</strong>", text)
    text = re.sub(r"(?<![\w*])\*(?!\s)(.+?)(?<!\s)\*(?![\w*])", r"<em>\1</em>", text)
    text = re.sub(r"\x00(\d+)\x00", lambda m: codes[int(m.group(1))], text)
    return text


def split_row(line):
    line = line.strip()
    if line.startswith("|"):
        line = line[1:]
    if line.endswith("|") and not line.endswith("\\|"):
        line = line[:-1]
    cells = re.split(r"(?<!\\)\|", line)
    return [c.strip().replace("\\|", "|") for c in cells]


def convert(md):
    lines = md.split("\n")
    out = []
    i = 0
    n = len(lines)
    title = None
    section_open = False
    seen_title_block = 0

    def close_section():
        nonlocal section_open
        if section_open:
            out.append("</section>")
            section_open = False

    while i < n:
        line = lines[i]
        stripped = line.strip()
        if not stripped:
            i += 1
            continue
        if stripped.startswith("```"):
            i += 1
            buf = []
            while i < n and not lines[i].strip().startswith("```"):
                buf.append(lines[i])
                i += 1
            i += 1
            out.append("<pre><code>" + html.escape("\n".join(buf), quote=False) + "</code></pre>")
            continue
        m = re.match(r"^(#{1,3})\s+(.*)$", stripped)
        if m:
            level = len(m.group(1))
            text = m.group(2).strip()
            if level == 1:
                title = text
                out.append('<h1 class="title">' + inline(text) + "</h1>")
                seen_title_block = 1
            elif level == 2:
                close_section()
                cls = ""
                if text.lower() == "abstract":
                    cls = ' class="abstract"'
                elif text.lower() in ("references", "sources"):
                    cls = ' class="references"'
                out.append("<section%s>" % cls)
                section_open = True
                out.append("<h2>" + inline(text) + "</h2>")
                seen_title_block = 0
            else:
                out.append("<h3>" + inline(text) + "</h3>")
            i += 1
            continue
        if stripped.startswith("|") and i + 1 < n and re.match(r"^\s*\|?\s*:?-{3,}", lines[i + 1]):
            head = split_row(stripped)
            i += 2
            rows = []
            while i < n and lines[i].strip().startswith("|"):
                rows.append(split_row(lines[i]))
                i += 1
            out.append("<table><thead><tr>" + "".join("<th>%s</th>" % inline(c) for c in head) + "</tr></thead><tbody>")
            for r in rows:
                out.append("<tr>" + "".join("<td>%s</td>" % inline(c) for c in r) + "</tr>")
            out.append("</tbody></table>")
            continue
        if stripped.startswith(">"):
            buf = []
            while i < n and lines[i].strip().startswith(">"):
                buf.append(re.sub(r"^\s*>\s?", "", lines[i]))
                i += 1
            out.append("<blockquote><p>" + inline(" ".join(buf)) + "</p></blockquote>")
            continue
        if re.match(r"^[-*]\s+", stripped):
            out.append("<ul>")
            while i < n and re.match(r"^\s*[-*]\s+", lines[i]):
                item = re.sub(r"^\s*[-*]\s+", "", lines[i])
                i += 1
                while i < n and lines[i].startswith("  ") and lines[i].strip() and not re.match(r"^\s*[-*]\s+", lines[i]):
                    item += " " + lines[i].strip()
                    i += 1
                out.append("<li>" + inline(item) + "</li>")
            out.append("</ul>")
            continue
        if re.match(r"^\d+\.\s+", stripped):
            start = int(re.match(r"^(\d+)\.", stripped).group(1))
            out.append('<ol start="%d">' % start)
            while i < n and re.match(r"^\s*\d+\.\s+", lines[i]):
                item = re.sub(r"^\s*\d+\.\s+", "", lines[i])
                i += 1
                out.append("<li>" + inline(item) + "</li>")
            out.append("</ol>")
            continue
        buf = [stripped]
        i += 1
        while i < n and lines[i].strip() and not re.match(r"^(#{1,3}\s|```|>|\||[-*]\s|\d+\.\s)", lines[i].strip()):
            buf.append(lines[i].strip())
            i += 1
        para = " ".join(buf)
        # Directly under the title, a short line is the byline and a bold
        # paragraph is the status note. Anything else is ordinary text.
        cls = ""
        if seen_title_block in (1, 2) and para.startswith("**"):
            cls = ' class="status"'
            seen_title_block = 0
        elif seen_title_block == 1 and len(para) <= 80 and not para.endswith("."):
            cls = ' class="byline"'
            seen_title_block = 2
        else:
            seen_title_block = 0
        out.append("<p%s>%s</p>" % (cls, inline(para)))
    close_section()
    return title or "Document", "\n".join(out)


def main():
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    src, dst = sys.argv[1], os.path.abspath(sys.argv[2])
    with open(src, encoding="utf-8") as f:
        title, body = convert(f.read())
    page = (
        '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">'
        "<title>%s</title>"
        '<meta name="author" content="The Zapping project">'
        "<style>%s</style></head><body>%s</body></html>"
    ) % (html.escape(title), font_faces() + CSS.replace("__FOOTER__", title.replace("\\", "").replace('"', "'")), body)
    browser = next((b for b in BROWSERS if os.path.exists(b)), None)
    if not browser:
        sys.exit("No Chromium-based browser found; edit BROWSERS in this script.")
    with tempfile.TemporaryDirectory() as tmp:
        html_path = os.path.join(tmp, "doc.html")
        with open(html_path, "w", encoding="utf-8") as f:
            f.write(page)
        cmd = [
            browser, "--headless=new", "--disable-gpu", "--no-first-run",
            "--user-data-dir=" + os.path.join(tmp, "profile"),
            "--no-pdf-header-footer", "--print-to-pdf=" + dst, "file://" + html_path,
        ]
        subprocess.run(cmd, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=120)
    print("wrote", dst)


if __name__ == "__main__":
    main()
