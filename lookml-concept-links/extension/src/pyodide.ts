declare const __PYODIDE_CDN_BASE__: string;
declare const __LKR_VERSION__: string;

interface PyodideInstance {
  loadPackage(names: string | string[]): Promise<void>;
  runPythonAsync(code: string): Promise<string>;
  globals: {
    set(name: string, value: unknown): void;
    delete(name: string): void;
  };
}

declare global {
  interface Window {
    loadPyodide?: (options: { indexURL: string }) => Promise<PyodideInstance>;
  }
}

const CDN_BASE = __PYODIDE_CDN_BASE__.replace(/\/+$/, "");

// Looker runs bundle.js under a nonce-based CSP, and Chrome clears the nonce content
// attribute after parsing, so capture the IDL `.nonce` property instead of getAttribute("nonce").
let cachedNonce =
  typeof document !== "undefined"
    ? (document.currentScript as HTMLScriptElement | null)?.nonce || ""
    : "";

function getDocumentNonce(): string {
  if (!cachedNonce && typeof document !== "undefined") {
    cachedNonce =
      Array.from(document.scripts)
        .map((s) => s.nonce)
        .find(Boolean) || "";
  }
  return cachedNonce;
}

let pyodidePromise: Promise<PyodideInstance> | null = null;
let fetchNormalized = false;

// Looker's sandboxed iframe fetchOverride reads `typeof resource === 'string' ? resource : resource.url`,
// which yields undefined for WHATWG URL objects passed by pyodide.js. Convert URL -> string while keeping
// Looker's entitlement check fully in the call path.
function normalizeUrlForLookerFetch(): void {
  if (fetchNormalized || typeof window === "undefined" || !window.fetch) return;
  const lookerFetch = window.fetch;
  window.fetch = function (input: RequestInfo | URL, init?: RequestInit) {
    return lookerFetch.call(this, input instanceof URL ? input.href : input, init);
  };
  fetchNormalized = true;
}

function loadScriptOnce(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      `script[src="${src}"]`,
    );
    if (existing) {
      if (window.loadPyodide) resolve();
      else existing.addEventListener("load", () => resolve(), { once: true });
      return;
    }
    const script = document.createElement("script");
    script.src = src;
    script.async = true;
    const nonce = getDocumentNonce();
    if (nonce) script.nonce = nonce;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error(`Failed to load ${src}`));
    document.head.appendChild(script);
  });
}

// ponytail: single-instance lazy Pyodide boot on main thread; move to Web Worker if large projects block input during Pydantic validation.
async function ensurePyodideReady(
  onStage?: (stage: string) => void,
): Promise<PyodideInstance> {
  if (pyodidePromise) return pyodidePromise;
  pyodidePromise = (async () => {
    normalizeUrlForLookerFetch();
    let subStep = "loadScriptOnce";
    try {
      onStage?.("Loading runtime…");
      await loadScriptOnce(`${CDN_BASE}/pyodide.js`);
      if (!window.loadPyodide) {
        throw new Error("window.loadPyodide missing after loading pyodide.js");
      }
      subStep = "loadPyodide";
      const pyodide = await window.loadPyodide({ indexURL: `${CDN_BASE}/` });
      subStep = "loadPackage(micropip)";
      onStage?.("Loading package installer…");
      await pyodide.loadPackage("micropip");

      subStep = `fetch(${CDN_BASE}/wheels/index.json)`;
      onStage?.("Downloading parser packages…");
      const wheelsResp = await fetch(`${CDN_BASE}/wheels/index.json`);
      if (!wheelsResp.ok) {
        throw new Error(
          `Failed to fetch wheel manifest ${CDN_BASE}/wheels/index.json (HTTP ${wheelsResp.status})`,
        );
      }
      const wheelFiles: string[] = await wheelsResp.json();
      const wheelUrls = wheelFiles
        .filter((f) => !f.startsWith("sqlglot-"))
        .map((f) => `${CDN_BASE}/wheels/${f}`);
      pyodide.globals.set("_wheel_urls", wheelUrls);
      pyodide.globals.set("_lkr_version", __LKR_VERSION__);

      subStep = "runPythonAsync(init)";
      onStage?.("Initializing concept parser…");
      await pyodide.runPythonAsync(`
import importlib.util, sys, types
import micropip

await micropip.install(list(_wheel_urls), deps=False)

# build_lookml_links() never runs parse_lookml() or sqlglot, so stub them along with package __init__
# files to skip unused runtime/CLI deps (typer, requests, structlog, questionary, looker_sdk, sqlglot).
sys.modules.setdefault("nodejs_wheel", types.ModuleType("nodejs_wheel"))

class _StubMod(types.ModuleType):
    def __getattr__(self, _name):
        return object

for _n in (
    "sqlglot", "sqlglot.exp", "sqlglot.dialects", "sqlglot.dialects.dialect",
    "sqlglot.errors", "sqlglot.optimizer", "sqlglot.optimizer.pushdown_projections",
    "sqlglot.optimizer.qualify", "sqlglot.tokens",
):
    sys.modules.setdefault(_n, _StubMod(_n))
sys.modules["sqlglot"].exp = sys.modules["sqlglot.exp"]
sys.modules["sqlglot.errors"].SqlglotError = Exception

def _stub_pkg(name):
    spec = importlib.util.find_spec(name)
    if not spec or not spec.submodule_search_locations:
        raise ImportError(f"Could not locate package {name} (expected lkr-dev-cli>={_lkr_version})")
    mod = types.ModuleType(name)
    mod.__path__ = list(spec.submodule_search_locations)
    mod.__package__ = name
    sys.modules[name] = mod

_stub_pkg("lkr")
_stub_pkg("lkr.parse")

from lkr.parse.links import build_lookml_links
from lkr.parse.links_html import render_links_html

def _strip_none(obj):
    if isinstance(obj, dict):
        return {k: _strip_none(v) for k, v in obj.items() if v is not None}
    if isinstance(obj, list):
        return [_strip_none(v) for v in obj]
    return obj

def _normalize_api_payload(raw):
    data = _strip_none(raw)
    for exp in (data.get("lookml_model_explores") or {}).values():
        if not exp:
            continue
        fields = exp.get("fields") or {}
        for sec in ("dimensions", "measures", "filters", "parameters"):
            for f in fields.get(sec) or []:
                view = f.get("view") or f.get("name", "").split(".", 1)[0]
                f.setdefault("view", view)
                f.setdefault("original_view", view)
                f.setdefault("view_label", view)
                f.setdefault("scope", view)
                f.setdefault("label", f.get("name", ""))
                f.setdefault("label_short", f.get("label", ""))
        for tl in exp.get("turtle_looks") or []:
            tl.setdefault("label", tl.get("name", ""))
            tl.setdefault("label_short", tl.get("label", ""))
    return data

def _prepare_links(raw_json, project_name):
    import json
    payload = _normalize_api_payload(json.loads(raw_json))
    return build_lookml_links(
        payload,
        include_data_dictionary=True,
        project_name=project_name or None,
    )
`);
      pyodide.globals.delete("_wheel_urls");
      pyodide.globals.delete("_lkr_version");
      return pyodide;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`${subStep}: ${msg}`);
    }
  })().catch((err) => {
    pyodidePromise = null;
    throw err;
  });
  return pyodidePromise;
}

function escapeAttr(value: string): string {
  return value.replace(/[&<>"']/g, (ch) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
      ch
    ]!,
  );
}

const IFRAME_OVERRIDES_CSS = `<style>
  .brand { display: none !important; }
  .legend-bar:not(:has(.legend-pill)) { display: none !important; }
</style>`;

// Runs inside about:srcdoc because Looker's outer data: frame is sandbox="allow-scripts" (opaque origin),
// which makes nested iframe.contentDocument null. Communicate zoom state with the host via postMessage.
// ponytail: remove once zoom/pinch/fit-to-bounds controls move upstream into lkr/parse/links_html.py (--format html).
const ZOOM_BRIDGE_SCRIPT = `(() => {
  const viewport = document.getElementById("viewport");
  const svg = document.getElementById("canvas");
  if (!viewport || !svg) return;
  let zoom = 1;
  const post = () => {
    try { window.parent.postMessage({ type: "lkr-zoom-state", zoom }, "*"); } catch {}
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
    svg.style.width = (bw * z) + "px";
    svg.style.height = (bh * z) + "px";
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
  viewport.addEventListener("wheel", (e) => {
    if (!(e.ctrlKey || e.metaKey)) return;
    e.preventDefault();
    update(zoom * (e.deltaY < 0 ? 1.1 : 0.9), e.clientX, e.clientY);
  }, { passive: false });
  let pinchDist = null;
  let pinchZoom = 1;
  viewport.addEventListener("touchstart", (e) => {
    if (e.touches.length === 2) {
      pinchDist = Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
      pinchZoom = zoom;
    }
  }, { passive: true });
  viewport.addEventListener("touchmove", (e) => {
    if (e.touches.length === 2 && pinchDist) {
      e.preventDefault();
      const d = Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
      const cx = (e.touches[0].clientX + e.touches[1].clientX) / 2;
      const cy = (e.touches[0].clientY + e.touches[1].clientY) / 2;
      update(pinchZoom * (d / pinchDist), cx, cy);
    }
  }, { passive: false });
  viewport.addEventListener("touchend", () => { pinchDist = null; }, { passive: true });
  document.addEventListener("click", (e) => {
    const a = e.target && e.target.closest ? e.target.closest("a[href]") : null;
    if (!a) return;
    const href = a.getAttribute("href");
    if (!href || href.startsWith("#")) return;
    e.preventDefault();
    try { window.parent.postMessage({ type: "lkr-open-url", url: a.href || href }, "*"); } catch {}
  });
  new MutationObserver(() => apply(zoom)).observe(svg, { attributes: true, attributeFilter: ["viewBox"] });
  requestAnimationFrame(fitBounds);
})();`;

export async function renderLookmlLinksHtml(
  apiPayloadJson: string,
  projectName: string,
  hostOrigin: string,
  onStage?: (stage: string) => void,
): Promise<string> {
  const pyodide = await ensurePyodideReady(onStage);
  pyodide.globals.set("_api_payload_json", apiPayloadJson);
  pyodide.globals.set("_project_name", projectName);
  try {
    onStage?.("Linking concepts and fields…");
    await pyodide.runPythonAsync(
      "_links_result = _prepare_links(_api_payload_json, _project_name)",
    );
    onStage?.("Rendering concept map…");
    let html = await pyodide.runPythonAsync(
      "render_links_html(_links_result)",
    );
    // Inject <base> so relative /explore, /projects, and /extensions links open on the Looker host,
    // plus tiny CSS hiding the duplicate brand label and empty LINKS row.
    const baseTag = /^https?:\/\//i.test(hostOrigin)
      ? `<base href="${escapeAttr(`${hostOrigin.replace(/\/+$/, "")}/`)}" target="_blank">`
      : "";
    html = html.replace("<head>", `<head>${baseTag}${IFRAME_OVERRIDES_CSS}`);
    // Stamp the outer Looker document's CSP nonce onto the inline script (about:srcdoc inherits
    // Looker's strict-dynamic nonce CSP) and append the postMessage zoom/fit bridge.
    const nonce = getDocumentNonce();
    const nonceAttr = nonce ? ` nonce="${escapeAttr(nonce)}"` : "";
    html = html.replace(
      /<script>([\s\S]*?)<\/script>\s*(?=<\/body>)/i,
      (_m, body: string) =>
        `<script${nonceAttr}>${body}</script>\n<script${nonceAttr}>${ZOOM_BRIDGE_SCRIPT}</script>\n`,
    );
    return html;
  } finally {
    pyodide.globals.delete("_api_payload_json");
    pyodide.globals.delete("_project_name");
    await pyodide.runPythonAsync("globals().pop('_links_result', None)");
  }
}
