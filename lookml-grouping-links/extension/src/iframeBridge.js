// Looker's sandboxed iframe blocks target="_blank" popups; route link clicks to hostApi.openBrowserWindow.
(() => {
  document.addEventListener("click", (e) => {
    const a = e.target && e.target.closest ? e.target.closest("a[href]") : null;
    if (!a) return;
    const href = a.getAttribute("href");
    if (!href || href.startsWith("#")) return;
    e.preventDefault();
    try {
      window.parent.postMessage({ type: "lkr-open-url", url: a.href || href }, "*");
    } catch {}
  });
})();
