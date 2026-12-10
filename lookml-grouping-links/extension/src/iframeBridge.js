// Runs inside about:srcdoc because Looker's outer data: frame is sandbox="allow-scripts" (opaque origin),
// which makes nested iframe.contentDocument null. Communicates zoom state and link clicks via postMessage.
// ponytail: remove once zoom/pinch/fit-to-bounds controls move upstream into lkr/parse/links_html.py (--format html).
(() => {
  const viewport = document.getElementById("viewport");
  const svg = document.getElementById("canvas");
  if (!viewport || !svg) return;
  let zoom = 1;
  const post = () => {
    try {
      window.parent.postMessage({ type: "lkr-zoom-state", zoom }, "*");
    } catch {}
  };
  const baseSize = () => {
    const vb = svg.viewBox && svg.viewBox.baseVal;
    return [
      (vb && vb.width) || Number(svg.getAttribute("width")) || 0,
      (vb && vb.height) || Number(svg.getAttribute("height")) || 0,
    ];
  };
  const apply = (z) => {
    const [bw, bh] = baseSize();
    if (!bw || !bh) return;
    svg.style.width = `${bw * z}px`;
    svg.style.height = `${bh * z}px`;
  };
  const update = (next, cx, cy) => {
    const clamped = Math.max(0.25, Math.min(3, Math.round(next * 100) / 100));
    if (clamped !== zoom) {
      const rect = viewport.getBoundingClientRect();
      const ox = (cx == null ? rect.left + rect.width / 2 : cx) - rect.left;
      const oy = (cy == null ? rect.top + rect.height / 2 : cy) - rect.top;
      const px = (viewport.scrollLeft + ox) / zoom;
      const py = (viewport.scrollTop + oy) / zoom;
      zoom = clamped;
      apply(zoom);
      viewport.scrollLeft = Math.max(0, px * zoom - ox);
      viewport.scrollTop = Math.max(0, py * zoom - oy);
    } else {
      apply(zoom);
    }
    post();
  };
  const fitBounds = () => {
    const [bw, bh] = baseSize();
    if (!bw || !bh) return update(1);
    const fit = Math.min(viewport.clientWidth / bw, viewport.clientHeight / bh, 1);
    zoom = Math.max(0.25, Math.round(fit * 100) / 100);
    apply(zoom);
    viewport.scrollTo({ left: 0, top: 0 });
    post();
  };
  window.addEventListener("message", (e) => {
    if (e.source !== window.parent || !e.data || e.data.type !== "lkr-zoom") return;
    if (e.data.action === "set") update(e.data.value);
    else if (e.data.action === "delta") update(zoom + e.data.value);
    else if (e.data.action === "fit") fitBounds();
  });
  viewport.addEventListener(
    "wheel",
    (e) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      update(zoom * (e.deltaY < 0 ? 1.1 : 0.9), e.clientX, e.clientY);
    },
    { passive: false },
  );
  let pinchDist = null;
  let pinchZoom = 1;
  viewport.addEventListener(
    "touchstart",
    (e) => {
      if (e.touches.length === 2) {
        pinchDist = Math.hypot(
          e.touches[0].clientX - e.touches[1].clientX,
          e.touches[0].clientY - e.touches[1].clientY,
        );
        pinchZoom = zoom;
      }
    },
    { passive: true },
  );
  viewport.addEventListener(
    "touchmove",
    (e) => {
      if (e.touches.length === 2 && pinchDist) {
        e.preventDefault();
        const d = Math.hypot(
          e.touches[0].clientX - e.touches[1].clientX,
          e.touches[0].clientY - e.touches[1].clientY,
        );
        const cx = (e.touches[0].clientX + e.touches[1].clientX) / 2;
        const cy = (e.touches[0].clientY + e.touches[1].clientY) / 2;
        update(pinchZoom * (d / pinchDist), cx, cy);
      }
    },
    { passive: false },
  );
  viewport.addEventListener(
    "touchend",
    () => {
      pinchDist = null;
    },
    { passive: true },
  );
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
  new MutationObserver(() => apply(zoom)).observe(svg, {
    attributes: true,
    attributeFilter: ["viewBox"],
  });
  requestAnimationFrame(fitBounds);
})();
