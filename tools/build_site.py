#!/usr/bin/env python3
"""Generate the document pages of the site from the Markdown sources.

Writes site/paper/, site/use-cases/ and site/survey/, and copies the PDF.
The hand-written pages (home, wallet, auditor, use cases, pay, tip) are not touched.

Usage:
    python3 tools/build_site.py
"""
import html
import json
import os
import re
import shutil
import sys
from datetime import datetime

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from build_pdf import convert  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
REPO = "https://github.com/codician-team/zapping"

# (source, folder, label in the contents, page title, description). "{version}"
# in a description is filled in from the document's own version line.
PAGES = [
    ("WHITEPAPER_IDEA.md", "paper", "Whitepaper",
     "Zapping whitepaper · keyless, hash-only federated ecash for Bitcoin",
     "Version {version} of the Zapping design: why signed ecash fails if elliptic curves break, the hash-only "
     "construction, a federation with guardrails, the costs and the plan."),
    ("PROVER_SURVEY.md", "survey", "Prover survey",
     "Spend-proof survey · hash-only zero-knowledge provers for Zapping",
     "Which zero-knowledge proof systems use SHA-256 only and give real zero knowledge, and what published "
     "benchmarks say about proof size and proving time."),
]
SITE = "https://zapp.ing"
# The ?v= makes link previews fetch the image again; raise it whenever the
# banner changes (and in the hand-written pages' og:image and twitter:image).
BANNER = SITE + "/press/banner.png?v=2"
BANNER_ALT = ("Zapping: cash with no key to steal. Private Bitcoin cash that nobody can counterfeit, "
              "even if today's cryptography breaks. An iridescent engraved seal on dark violet.")
ORG = {"@type": "Organization", "@id": SITE + "/#org", "name": "The Zapping project", "url": SITE + "/"}
WEBSITE = {"@type": "WebSite", "@id": SITE + "/#site", "name": "Zapping", "url": SITE + "/"}
ABOUT = ["Bitcoin", "Ecash", "Post-quantum cryptography", "Zero-knowledge proof", "Lightning Network"]
LINKS = {
    "WHITEPAPER_IDEA.md": "/paper/",
    "USE_CASE_IDEAS.md": "/use-cases/",
    "PROVER_SURVEY.md": "/survey/",
    "Zapping-Whitepaper.pdf": "/Zapping-Whitepaper.pdf",
    "LICENSE": REPO + "/blob/main/LICENSE",
}

TEMPLATE = """<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
{head}
<link rel="icon" href="/favicon.ico" sizes="48x48">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="icon" href="/icons/favicon-96.png" type="image/png" sizes="96x96">
<link rel="icon" href="/icons/favicon-192.png" type="image/png" sizes="192x192">
<link rel="manifest" href="/manifest.webmanifest">
<link rel="apple-touch-icon" href="/icons/apple-touch-icon.png">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="Zapping">
<meta name="apple-mobile-web-app-status-bar-style" content="default">
<link rel="preload" href="/fonts/martian-normal-latin.woff2" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="/fonts/newsreader-normal-latin.woff2" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="/fonts/bodoni-normal-latin.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/css/zap.css">
</head>
<body>
<div class="thread" aria-hidden="true"></div>

<header class="top">
  <a class="mark" href="/" aria-label="Zapping, home">Zapping<i></i></a>
  <nav aria-label="Main">
    <a href="/play/">Wallet</a>
    <a href="/use-cases/">Use cases</a>
    <a href="/widgets/">Widgets</a>
    <a href="/audit/">Audit</a>
    <a href="/app/">App</a>
    <a href="/paper/"{cur_paper}>Whitepaper</a>
    <a class="gh" href="https://github.com/codician-team/zapping" target="_blank" rel="noopener" title="Source code on GitHub"><svg viewBox="0 0 16 16" width="17" height="17" aria-hidden="true"><path fill="currentColor" d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z"/></svg><span>GitHub</span></a>
    <a class="live off" href="/audit/" title="The mint, live"><span>Mint · … notes</span></a>
  </nav>
</header>

<div class="micro" aria-hidden="true"><span>zapping · keyless · hash-only · </span></div>

<main class="doc">
  <nav class="toc" aria-label="Contents">
    <span class="serial">{label}</span>
{toc}
{extras}
  </nav>
  <article>
{body}
  </article>
</main>

<div class="micro" aria-hidden="true"><span>zapping · keyless · hash-only · </span></div>
<footer class="foot">
  <div class="row">
    <p class="serial">Open-source software · MIT · offered as is · <a href="/legal/">no custody, no warranty</a> · test sats only</p>
    <p class="serial"><a href="/">Home</a> · <a href="/play/">Wallet</a> · <a href="/use-cases/">Use cases</a> · <a href="/audit/">Audit</a> · <a href="/app/">App</a> · <a href="/paper/">Whitepaper</a> · <a href="/survey/">Survey</a> · <a href="https://github.com/codician-team/zapping" target="_blank" rel="noopener">GitHub</a></p>
  </div>
</footer>

<script type="module">
import {{ initChrome }} from "/js/ui.js";
initChrome();
</script>
</body>
</html>
"""


def slug(text):
    text = re.sub(r"<[^>]+>", "", html.unescape(text)).lower()
    return re.sub(r"[^a-z0-9]+", "-", text).strip("-")


def attr(text):
    return html.escape(text, quote=False).replace('"', "&quot;")


def plain(md):
    """Markdown paragraph to plain text: links to their words, emphasis dropped."""
    md = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", md)
    md = re.sub(r"^\s*[-*]\s+", "", md, flags=re.M)  # list items run on as sentences
    return " ".join(md.replace("**", "").replace("`", "").split())


def section(md, name):
    m = re.search(r"^## %s\s*\n+(.+?)(?:\n\n|\n## )" % re.escape(name), md, re.M | re.S)
    return plain(m.group(1)) if m else ""


def doc_date(md):
    """The document's own date line, '8 December 2026', as 2026-12-08."""
    m = re.search(r"\b(\d{1,2} (?:January|February|March|April|May|June|July|August|September|October|November|December) \d{4})\b", md)
    return datetime.strptime(m.group(1), "%d %B %Y").date().isoformat() if m else None


def seo_head(folder, md, headline, title, description):
    """Title, description, canonical, Open Graph, Twitter card and JSON-LD for one page."""
    url = "%s/%s/" % (SITE, folder)
    date = doc_date(md)
    version = (re.search(r"\bVersion ([\d.]+)\b", md) or [None, None])[1]
    lines = [
        "<title>%s</title>" % attr(title),
        '<meta name="description" content="%s">' % attr(description),
        '<meta name="robots" content="index, follow, max-snippet:-1, max-image-preview:large">',
        '<meta name="theme-color" content="#e9e7f2">',
        '<link rel="canonical" href="%s">' % url,
        '<link rel="alternate" type="text/plain" href="/llms.txt" title="Zapping, summarised for language models">',
    ]
    if folder == "paper":
        lines.append('<link rel="alternate" type="application/pdf" href="/Zapping-Whitepaper.pdf" title="%s (PDF)">' % attr(headline))
    lines += [
        '<meta property="og:site_name" content="Zapping">',
        '<meta property="og:type" content="article">',
        '<meta property="og:locale" content="en_GB">',
        '<meta property="og:url" content="%s">' % url,
        '<meta property="og:title" content="%s">' % attr(title),
        '<meta property="og:description" content="%s">' % attr(description),
        '<meta property="og:image" content="%s">' % BANNER,
        '<meta property="og:image:type" content="image/png">',
        '<meta property="og:image:width" content="1280">',
        '<meta property="og:image:height" content="640">',
        '<meta property="og:image:alt" content="%s">' % attr(BANNER_ALT),
    ]
    if date:
        lines.append('<meta property="article:published_time" content="%s">' % date)
    lines += [
        '<meta name="twitter:card" content="summary_large_image">',
        '<meta name="twitter:title" content="%s">' % attr(title),
        '<meta name="twitter:description" content="%s">' % attr(description),
        '<meta name="twitter:image" content="%s">' % BANNER,
        '<meta name="twitter:image:alt" content="%s">' % attr(BANNER_ALT),
    ]
    article = {
        "@type": "TechArticle", "@id": url + "#article", "headline": headline, "name": headline,
        "description": description, "url": url, "mainEntityOfPage": url, "inLanguage": "en-GB",
        "image": BANNER, "author": ORG, "publisher": ORG, "isPartOf": WEBSITE, "isAccessibleForFree": True,
        "about": [{"@type": "Thing", "name": a} for a in ABOUT],
    }
    if date:
        article["datePublished"] = article["dateModified"] = date
    crumbs = [("Zapping", SITE + "/")]
    if folder == "paper":
        article["@type"] = ["ScholarlyArticle", "TechArticle"]
        article["abstract"] = section(md, "Abstract")
        if version:
            article["version"] = version
        article["encoding"] = {"@type": "MediaObject", "contentUrl": SITE + "/Zapping-Whitepaper.pdf", "encodingFormat": "application/pdf"}
        article["keywords"] = ["keyless ecash", "hash-based ecash", "Merkle tree", "nullifier", "STARK", "SHA-256",
                               "federation", "Cashu", "Fedimint", "proof of liabilities"]
        crumbs.append(("Whitepaper", url))
        # Google Scholar reads these.
        lines += ['<meta name="citation_title" content="%s">' % attr(headline),
                  '<meta name="citation_author" content="The Zapping project">',
                  '<meta name="citation_pdf_url" content="%s/Zapping-Whitepaper.pdf">' % SITE]
        if date:
            lines.append('<meta name="citation_publication_date" content="%s">' % date.replace("-", "/"))
    else:
        article["abstract"] = section(md, "Bottom line")
        crumbs.append(("Prover survey", url))
    graph = [article, {"@type": "BreadcrumbList", "itemListElement": [
        {"@type": "ListItem", "position": i + 1, "name": n, "item": u} for i, (n, u) in enumerate(crumbs)]}]
    data = json.dumps({"@context": "https://schema.org", "@graph": graph}, ensure_ascii=False).replace("</", "<\\/")
    lines.append('<script type="application/ld+json">%s</script>' % data)
    return "\n".join(lines)


def page(src, folder, label, title, description):
    with open(os.path.join(ROOT, src), encoding="utf-8") as f:
        md = f.read()
    headline, body = convert(md)
    version = (re.search(r"\bVersion ([\d.]+)\b", md) or [None, ""])[1]
    description = description.replace("{version}", version or "1")
    toc = []

    def heading(m):
        ident = slug(m.group(1))
        toc.append('    <a href="#%s">%s</a>' % (ident, re.sub(r"<[^>]+>", "", m.group(1))))
        return '<h2 id="%s">%s</h2>' % (ident, m.group(1))

    body = re.sub(r"<h2>(.*?)</h2>", heading, body)
    body = body.replace('<h1 class="title">', "<h1>")
    body = re.sub(r"(<table>.*?</table>)", r'<div class="tablewrap">\1</div>', body, flags=re.S)
    for name, target in LINKS.items():
        body = body.replace('href="%s"' % name, 'href="%s"' % target)
    body = re.sub(r"<code>(WHITEPAPER_IDEA|USE_CASE_IDEAS|PROVER_SURVEY)\.md</code>",
                  lambda m: '<a href="%s">%s</a>' % (LINKS[m.group(1) + ".md"], m.group(1).replace("_", " ").title()), body)
    extras = ""
    if folder == "paper":
        extras = '    <a class="btn small pdf" href="/Zapping-Whitepaper.pdf" target="_blank" rel="noopener">Open the PDF</a>'
    out = TEMPLATE.format(
        head=seo_head(folder, md, html.unescape(re.sub(r"<[^>]+>", "", headline or label)), title, description),
        label=html.escape(label), folder=folder,
        toc="\n".join(toc), extras=extras, body=body, repo=REPO,
        cur_paper=' aria-current="page"' if folder == "paper" else "",
    )
    dest = os.path.join(ROOT, "site", folder)
    os.makedirs(dest, exist_ok=True)
    with open(os.path.join(dest, "index.html"), "w", encoding="utf-8") as f:
        f.write(out)
    print("wrote site/%s/index.html (%d sections)" % (folder, len(toc)))


def main():
    for args in PAGES:
        page(*args)
    pdf = os.path.join(ROOT, "Zapping-Whitepaper.pdf")
    if os.path.exists(pdf):
        shutil.copyfile(pdf, os.path.join(ROOT, "site", "Zapping-Whitepaper.pdf"))
        print("copied Zapping-Whitepaper.pdf")


if __name__ == "__main__":
    main()
