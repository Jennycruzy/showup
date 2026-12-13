/* SHOWUP embed: <script src="https://SITE/embed.js" data-event="EVENT_ID" async></script>
   Adds a "Hold my spot with SHOWUP" button right after the script tag. It opens the event page on SHOWUP. */
(function () {
  var script = document.currentScript;
  if (!script) return;
  var event = script.getAttribute("data-event");
  if (!event) return;
  var origin = new URL(script.src).origin;
  var label = script.getAttribute("data-label") || "Hold my spot with SHOWUP";
  var a = document.createElement("a");
  a.href = origin + "/e/" + encodeURIComponent(event);
  a.target = "_blank";
  a.rel = "noopener";
  a.textContent = label;
  a.setAttribute("data-showup", "button");
  a.style.cssText = "display:inline-block;padding:12px 18px;border-radius:12px;background:#1f5eff;color:#fff;font:600 16px system-ui,sans-serif;text-decoration:none";
  script.parentNode.insertBefore(a, script.nextSibling);
})();
