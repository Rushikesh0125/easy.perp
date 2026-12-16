/* easy.perp docs: theme, mobile menu, on-this-page highlight and search. */
(function () {
  var root = document.documentElement;

  // Light / dark, remembered on this device.
  document.getElementById("mode").addEventListener("click", function () {
    var m = root.dataset.mode === "light" ? "dark" : "light";
    root.dataset.mode = m;
    try { localStorage.setItem("ep.docs.mode", m); } catch (e) {}
  });

  // Mobile menu.
  var menu = document.querySelector(".menu");
  function setNav(open) {
    document.body.classList.toggle("nav-open", open);
    menu.setAttribute("aria-expanded", String(open));
    menu.setAttribute("aria-label", open ? "Close the docs menu" : "Open the docs menu");
  }
  menu.addEventListener("click", function () { setNav(!document.body.classList.contains("nav-open")); });
  document.addEventListener("click", function (e) {
    if (document.body.classList.contains("nav-open") && !e.target.closest(".side, .menu")) setNav(false);
  });
  document.addEventListener("keydown", function (e) { if (e.key === "Escape") setNav(false); });
  var cur = document.querySelector('.side [aria-current="page"]');
  if (cur) cur.scrollIntoView({ block: "center" });

  // All pages are in this one document: switch between them in place, no reload.
  var pages = {}, cur = null, io = null;
  [].forEach.call(document.querySelectorAll(".pg"), function (p) { pages[p.dataset.slug] = p; });
  var toc = document.querySelector(".toc");
  function slugOf(url) {
    if (url.origin !== location.origin) return null;
    var dir = location.pathname.replace(/[^/]*$/, "");
    if (url.pathname.indexOf(dir) !== 0) return null;
    var last = url.pathname.slice(dir.length).replace(/\.html$/, "");
    if (last === "" || last === "index") last = "index";
    return pages[last] ? last : null;
  }
  function buildToc(p) {
    if (io) io.disconnect();
    var hs = [].slice.call(p.querySelectorAll("h2[id]"));
    if (hs.length < 2) { toc.innerHTML = ""; return; }
    toc.innerHTML = "<p>On this page</p><ul>" + hs.map(function (h) {
      return '<li><a href="#' + h.id + '">' + h.textContent.replace(/^#/, "") + "</a></li>";
    }).join("") + "</ul>";
    if (!("IntersectionObserver" in window)) return;
    var links = [].slice.call(toc.querySelectorAll("a"));
    io = new IntersectionObserver(function (es) {
      es.forEach(function (e) {
        if (!e.isIntersecting) return;
        links.forEach(function (a) { a.classList.toggle("on", a.getAttribute("href") === "#" + e.target.id); });
      });
    }, { rootMargin: "-80px 0px -70% 0px" });
    hs.forEach(function (h) { io.observe(h); });
  }
  function show(slug, hash) {
    var p = pages[slug];
    if (!p) return;
    if (slug !== cur) {
      for (var k in pages) pages[k].hidden = k !== slug;
      [].forEach.call(document.querySelectorAll(".side a[data-slug]"), function (a) {
        if (a.dataset.slug === slug) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
      });
      document.title = p.dataset.title;
      buildToc(p);
      cur = slug;
    }
    var target = hash && document.getElementById(hash.slice(1));
    if (target) target.scrollIntoView(); else window.scrollTo(0, 0);
  }
  document.addEventListener("click", function (e) {
    var a = e.target.closest("a[href]");
    if (!a || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || a.target) return;
    var url = new URL(a.getAttribute("href"), location.href), slug = slugOf(url);
    if (!slug) return;
    e.preventDefault();
    setNav(false);
    document.getElementById("results").hidden = true;
    var same = slug === cur && url.hash;
    if (url.href !== location.href) history.pushState({ slug: slug }, "", url.href);
    show(slug, url.hash);
    if (!same) { var h1 = pages[slug].querySelector("h1"); if (h1) { h1.tabIndex = -1; h1.focus({ preventScroll: true }); } }
  });
  window.addEventListener("popstate", function () {
    var slug = slugOf(new URL(location.href));
    if (slug) show(slug, location.hash);
  });
  var start = document.querySelector(".pg:not([hidden])");
  show(start ? start.dataset.slug : "index", location.hash);

  // Search: titles, summaries and page text, loaded on first use.
  var q = document.getElementById("q"), box = document.getElementById("results"), idx = null, sel = -1;
  function load() {
    if (idx) return Promise.resolve(idx);
    return fetch("search.json").then(function (r) { return r.json(); }).then(function (d) { return (idx = d); });
  }
  function esc(s) { return s.replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }
  function snippet(text, w) {
    var i = text.toLowerCase().indexOf(w);
    if (i < 0) return "";
    var s = Math.max(0, i - 50);
    return (s ? "…" : "") + text.slice(s, i + 90).trim() + "…";
  }
  function render() {
    var v = q.value.trim().toLowerCase();
    if (!v) { box.hidden = true; return; }
    load().then(function (d) {
      var words = v.split(/\s+/);
      var hits = d.map(function (p) {
        var hay = (p.t + " " + p.s + " " + p.x).toLowerCase(), score = 0;
        for (var i = 0; i < words.length; i++) {
          if (hay.indexOf(words[i]) < 0) return null;
          score += p.t.toLowerCase().indexOf(words[i]) >= 0 ? 10 : p.s.toLowerCase().indexOf(words[i]) >= 0 ? 4 : 1;
        }
        return { p: p, score: score };
      }).filter(Boolean).sort(function (a, b) { return b.score - a.score; }).slice(0, 8);
      sel = -1;
      box.innerHTML = hits.length
        ? hits.map(function (h, i) {
            var p = h.p, snip = p.soon ? "Coming soon" : snippet(p.x, words[0]) || p.s;
            return '<a role="option" id="r' + i + '" href="' + p.u + '"><small>' + esc(p.g) + "</small>" + esc(p.t) + "<span>" + esc(snip) + "</span></a>";
          }).join("")
        : "<p>No results for “" + esc(q.value.trim()) + "”.</p>";
      box.hidden = false;
    });
  }
  q.addEventListener("input", render);
  q.addEventListener("focus", function () { load(); if (q.value.trim()) render(); });
  q.addEventListener("keydown", function (e) {
    var items = box.querySelectorAll("a");
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (!items.length) return;
      e.preventDefault();
      sel = (sel + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
      items.forEach(function (a, i) { a.setAttribute("aria-selected", String(i === sel)); });
      items[sel].scrollIntoView({ block: "nearest" });
    } else if (e.key === "Enter") {
      var a = items[sel < 0 ? 0 : sel];
      if (a) a.click();
    } else if (e.key === "Escape") {
      box.hidden = true; q.blur();
    }
  });
  document.addEventListener("click", function (e) { if (!e.target.closest(".search")) box.hidden = true; });
  document.addEventListener("keydown", function (e) {
    if (e.key === "/" && document.activeElement !== q && !/input|textarea/i.test(document.activeElement.tagName)) {
      e.preventDefault(); q.focus();
    }
  });
})();
