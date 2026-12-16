"""Builds the easy.perp user docs into apps/site/docs/.

Run:  python apps/site/docs-src/build.py
Every page shares one layout: sidebar, search, on-this-page list and previous / next links.
Pages live in pages.py as (group, slug, title, summary, html). A page with html=None is "Coming soon":
it shows its title only.
"""
import html as H
import json
import re
from pathlib import Path

from pages import APP, GROUPS, SITE

ROOT = Path(__file__).resolve().parent
OUT = ROOT.parent / "docs"

SUN = ('<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M1.675 11A7 7 0 1 1 14.325 11Z" fill="#E8452C"/>'
       '<path d="M2.44 12.253A7 7 0 0 0 13.56 12.253Z" fill="currentColor"/></svg>')


def slugify(t):
    return re.sub(r"[^a-z0-9]+", "-", t.lower()).strip("-")


def add_ids(body):
    """Give every h2 an id and return (body, [(id, text)])."""
    toc = []

    def rep(m):
        text = re.sub(r"<[^>]+>", "", m.group(1))
        i = slugify(text)
        toc.append((i, text))
        return f'<h2 id="{i}"><a class="anchor" href="#{i}" aria-label="Link to this section">#</a>{m.group(1)}</h2>'

    return re.sub(r"<h2>(.*?)</h2>", rep, body), toc


def plain(body):
    return re.sub(r"\s+", " ", H.unescape(re.sub(r"<[^>]+>", " ", body or ""))).strip()


def main():
    pages = [(g, *p) for g, items in GROUPS for p in items]
    OUT.mkdir(exist_ok=True)
    css = (ROOT / "docs.css").read_text(encoding="utf-8")
    js = (ROOT / "docs.js").read_text(encoding="utf-8")
    (OUT / "docs.css").write_text(css, encoding="utf-8")
    (OUT / "docs.js").write_text(js, encoding="utf-8")

    index = [{"u": f"{slug}.html" if slug != "index" else "./", "t": title, "g": g, "s": summary or "",
              "x": plain(body)[:1600], "soon": body is None} for g, slug, title, summary, body in pages]
    (OUT / "search.json").write_text(json.dumps(index, ensure_ascii=False), encoding="utf-8")

    href = lambda s: "./" if s == "index" else f"{s}.html"
    sizes_f = OUT / "img" / "sizes.json"
    sizes = json.loads(sizes_f.read_text()) if sizes_f.exists() else {}

    def fill_snaps(h):
        def rep(m):
            n = m.group(1)
            if n not in sizes:
                raise SystemExit(f"missing snippet image: {n}")
            w, hh = sizes[n]
            return f'<img src="img/{n}.webp" width="{w}" height="{hh}"'
        return re.sub(r'<img data-snap="([^"]+)"', rep, h)

    # Every page is rendered once, then every output file carries all of them: the browser loads the docs
    # once and docs.js switches pages in place. Each file just starts on its own page, so links still work.
    frags = []
    for n, (g, slug, title, summary, body) in enumerate(pages):
        if body is None:
            content = (f'<p class="crumb">{H.escape(g)}</p><h1>{H.escape(title)}</h1>'
                       f'<p class="soonpill"><i></i>Coming soon</p>')
        else:
            body2, _ = add_ids(fill_snaps(body))
            lead = f'<p class="lead">{summary}</p>' if summary else ""
            content = f'<p class="crumb">{H.escape(g)}</p><h1>{H.escape(title)}</h1>{lead}{body2}'
        prev_ = pages[n - 1] if n > 0 else None
        next_ = pages[n + 1] if n + 1 < len(pages) else None
        pn = '<nav class="pn" aria-label="Previous and next page">'
        pn += (f'<a class="prev" href="{href(prev_[1])}"><small>Previous</small>{H.escape(prev_[2])}</a>'
               if prev_ else "<span></span>")
        pn += (f'<a class="next" href="{href(next_[1])}"><small>Next</small>{H.escape(next_[2])}</a>'
               if next_ else "<span></span>")
        pn += "</nav>"
        ttl = "easy.perp docs" if slug == "index" else f"{title} · easy.perp docs"
        cls = "pg soon" if body is None else "pg"
        frags.append((slug, f'<div class="{cls}" data-slug="{slug}" data-title="{H.escape(ttl)}"%HIDDEN%><article>{content}</article>{pn}</div>'))

    for n, (g, slug, title, summary, body) in enumerate(pages):
        nav = []
        for gname, items in GROUPS:
            lis = []
            for s_, t, _, b in items:
                cur = ' aria-current="page"' if s_ == slug else ""
                soon = '<span class="tag">Soon</span>' if b is None else ""
                lis.append(f'<li><a href="{href(s_)}" data-slug="{s_}"{cur}>{H.escape(t)}{soon}</a></li>')
            nav.append(f'<div class="grp"><p>{H.escape(gname)}</p><ul>{"".join(lis)}</ul></div>')
        allpages = "".join(f.replace("%HIDDEN%", "" if s_ == slug else " hidden") for s_, f in frags)
        tochtml = '<aside class="toc" aria-label="On this page"></aside>'
        desc = H.escape(plain(summary or title)[:155])
        page_title = "easy.perp docs" if slug == "index" else f"{title} · easy.perp docs"
        doc = f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>{H.escape(page_title)}</title>
<meta name="description" content="{desc}" />
<meta property="og:title" content="{H.escape(page_title)}" />
<meta property="og:description" content="{desc}" />
<meta property="og:image" content="{SITE}/assets/og-image.png" />
<link rel="icon" href="../assets/favicon.svg" type="image/svg+xml" />
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
<link href="https://fonts.googleapis.com/css2?family=Archivo:wdth,wght@62..125,100..900&family=Figtree:wght@400;500;600;700&family=IBM+Plex+Mono:wght@400;500&display=swap" rel="stylesheet" />
<script>try{{var m=localStorage.getItem("ep.docs.mode");if(m)document.documentElement.dataset.mode=m;}}catch(e){{}}</script>
<link rel="stylesheet" href="docs.css" />
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<header class="top">
  <button class="ibtn menu" type="button" aria-label="Open the docs menu" aria-expanded="false" aria-controls="side">
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16"/></svg>
  </button>
  <a class="wm" href="{SITE}/" aria-label="easy.perp home">easy{SUN}perp</a>
  <a class="docsmark" href="./" data-slug="index">Docs</a>
  <div class="search">
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/></svg>
    <input id="q" type="search" placeholder="Search the docs" aria-label="Search the docs" autocomplete="off" />
    <kbd>/</kbd>
    <div class="results" id="results" role="listbox" hidden></div>
  </div>
  <button class="ibtn" id="mode" type="button" aria-label="Switch between light and dark">
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4.2"/><path d="M12 2.5v2.2M12 19.3v2.2M2.5 12h2.2M19.3 12h2.2M5.3 5.3l1.6 1.6M17.1 17.1l1.6 1.6M5.3 18.7l1.6-1.6M17.1 6.9l1.6-1.6"/></svg>
  </button>
  <a class="btn key" href="{APP}/">Open the app</a>
</header>
<div class="shell">
  <nav class="side" id="side" aria-label="Docs">{"".join(nav)}</nav>
  <main id="main">{allpages}
    <footer class="foot"><span>© 2026 easy.perp</span><span><a href="{SITE}/">Home</a> · <a href="{APP}/">App</a> · <a href="links.html">Links</a></span></footer>
  </main>
  {tochtml}
</div>
<script src="docs.js"></script>
</body>
</html>
"""
        (OUT / ("index.html" if slug == "index" else f"{slug}.html")).write_text(doc, encoding="utf-8")
    print(f"built {len(pages)} pages into {OUT}")


if __name__ == "__main__":
    main()
