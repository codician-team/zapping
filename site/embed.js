/*! Zapping tip widget loader · MIT · https://zapp.ing/widgets/
 *
 * Paste where the widget should appear:
 *   <script src="https://zapp.ing/embed.js" data-jar="YOUR_JAR_ID" data-style="card" async></script>
 *
 * data-style   button | card | note        (default card)
 * data-theme   paper | ink                 (default paper)
 * data-amounts 21,100,500,1000             (up to five, in sats)
 * data-label   text on the button variant  (default "Tip in sats")
 *
 * It adds one iframe from zapp.ing in place of the script tag, and sizes it
 * to fit. Nothing else on your page is read or changed.
 */
(function () {
  var ORIGIN = "https://zapp.ing";
  var scripts = document.querySelectorAll('script[src$="/embed.js"][data-jar]:not([data-zapping-done])');
  Array.prototype.forEach.call(scripts, function (s, i) {
    s.setAttribute("data-zapping-done", "1");
    var base = new URL(s.src, location.href).origin || ORIGIN;
    var fid = "zap" + Date.now().toString(36) + i;
    var q = new URLSearchParams({ jar: s.dataset.jar || "", style: s.dataset.style || "card", theme: s.dataset.theme || "paper", fid: fid });
    if (s.dataset.amounts) q.set("amounts", s.dataset.amounts);
    if (s.dataset.label) q.set("label", s.dataset.label);
    var f = document.createElement("iframe");
    f.src = base + "/embed/tip/?" + q.toString();
    f.title = "Tip with Lightning";
    f.loading = "lazy";
    f.setAttribute("allow", "clipboard-write");
    f.style.cssText = "border:0;background:transparent;color-scheme:normal;max-width:100%;width:" + (s.dataset.style === "note" ? 480 : s.dataset.style === "button" ? 220 : 340) + "px;height:" + (s.dataset.style === "button" ? 70 : 300) + "px;transition:height .25s ease,width .25s ease";
    s.parentNode.insertBefore(f, s.nextSibling);
    window.addEventListener("message", function (e) {
      if (e.origin !== base || !e.data || e.data.zapping !== "size" || e.data.fid !== fid) return;
      f.style.width = Math.min(560, e.data.width) + "px";
      f.style.height = Math.min(900, e.data.height) + "px";
    });
  });
})();
