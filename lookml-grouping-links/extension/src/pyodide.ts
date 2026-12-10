import bootstrapPy from "./bootstrap.py";
import iframeBridgeJs from "./iframeBridge.js";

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

const IFRAME_OVERRIDES_CSS = `<style>
  .brand { display: none !important; }
  .legend-bar:not(:has(.legend-pill)) { display: none !important; }
</style>`;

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
      onStage?.("Initializing grouping parser…");
      await pyodide.runPythonAsync(bootstrapPy);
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
    onStage?.("Linking groupings and fields…");
    await pyodide.runPythonAsync(
      "_links_result = _prepare_links(_api_payload_json, _project_name)",
    );
    onStage?.("Rendering grouping map…");
    let html = await pyodide.runPythonAsync(
      "render_links_html(_links_result)",
    );
    // Inject <base> so relative /explore, /projects, and /extensions links open on the Looker host,
    // plus tiny CSS hiding the duplicate brand label and empty LINKS row.
    const baseTag = /^https?:\/\//i.test(hostOrigin)
      ? `<base href="${escapeAttr(`${hostOrigin.replace(/\/+$/, "")}/`)}" target="_blank">`
      : "";
    html = html.replace("<head>", `<head>${baseTag}${IFRAME_OVERRIDES_CSS}`);
    // Stamp the outer Looker document's CSP nonce onto inline scripts (about:srcdoc inherits
    // Looker's strict-dynamic nonce CSP) and append the postMessage zoom/fit bridge.
    const nonce = getDocumentNonce();
    const nonceAttr = nonce ? ` nonce="${escapeAttr(nonce)}"` : "";
    html = html.replace(
      /<script([^>]*)>([\s\S]*?)<\/script>\s*(?=<\/body>)/i,
      (_m, attrs: string, body: string) =>
        `<script${nonceAttr}${attrs}>${body}</script>\n<script${nonceAttr}>${iframeBridgeJs}</script>\n`,
    );
    return html;
  } finally {
    pyodide.globals.delete("_api_payload_json");
    pyodide.globals.delete("_project_name");
    await pyodide.runPythonAsync("globals().pop('_links_result', None)");
  }
}
