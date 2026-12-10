import {
  connectExtensionHost,
  ExtensionHostApi,
  LookerExtensionSDK,
} from "@looker/extension-sdk";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import useSWR from "swr";
import { renderLookmlLinksHtml } from "./pyodide";

const PROJECT_STORAGE_KEY = "lookml_concept_links_project";

interface ProjectItem {
  id?: string;
  name?: string;
}

interface NavExplore {
  name?: string;
  label?: string;
  description?: string;
  hidden?: boolean;
  group_label?: string;
}

interface ModelItem {
  name?: string;
  label?: string;
  project_name?: string;
  explores?: NavExplore[];
}

interface LinksFetchResult {
  html: string;
  exploreCount: number;
  failedExplores: string[];
  updatedAt: string;
}

interface PendingExplore {
  key: string;
  modelLabel: string;
  groupLabel: string;
  exploreLabel: string;
}

function readStoredProject(): string {
  try {
    return window.localStorage.getItem(PROJECT_STORAGE_KEY) || "";
  } catch {
    return "";
  }
}

function modelNameFromPath(filePath: string): string | null {
  const base = filePath.split("/").pop() || "";
  const match = base.match(/^(.+)\.model(?:\.lkml)?$/i);
  return match ? match[1] : null;
}

function projectFromRoute(route?: string | null): string {
  if (!route) return "";
  const [pathPart, queryPart = ""] = route.split("?", 2);
  const fromQuery = new URLSearchParams(queryPart).get("project");
  if (fromQuery) return fromQuery;
  const seg = pathPart.replace(/^\/+|\/+$/g, "");
  return seg ? decodeURIComponent(seg.split("/")[0]) : "";
}

const App: React.FC = () => {
  const [hostApi, setHostApi] = useState<ExtensionHostApi | undefined>();
  const [hostError, setHostError] = useState<string>("");
  const [selectedProject, setSelectedProject] = useState<string>(readStoredProject);
  const [loadingStage, setLoadingStage] = useState<string>("");
  const [pendingExplores, setPendingExplores] = useState<PendingExplore[]>([]);
  const [zoom, setZoom] = useState<number>(1);
  const lastHtmlRef = useRef<string>("");
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const routeHadProjectRef = useRef<boolean>(false);

  const applyRoute = (route?: string | null) => {
    const fromRoute = projectFromRoute(route);
    if (fromRoute) {
      routeHadProjectRef.current = true;
      setSelectedProject(fromRoute);
      try {
        window.localStorage.setItem(PROJECT_STORAGE_KEY, fromRoute);
      } catch {
        // Ignore storage errors inside restricted iframes.
      }
    }
  };

  useEffect(() => {
    let cancelled = false;
    connectExtensionHost({
      chattyTimeout: -1,
      setInitialRoute: (route) => {
        if (!cancelled) applyRoute(route);
      },
      hostChangedRoute: (route) => {
        if (!cancelled) applyRoute(route);
      },
    })
      .then((api) => {
        if (cancelled) return;
        setHostApi(api);
        if (api.lookerHostData?.route) applyRoute(api.lookerHostData.route);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setHostError(err instanceof Error ? err.message : String(err));
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const core40SDK = useMemo(
    () => (hostApi ? LookerExtensionSDK.createClient(hostApi) : undefined),
    [hostApi],
  );

  const hostOrigin = String(hostApi?.lookerHostData?.hostUrl || "");

  const { data: projects, error: projectsError } = useSWR<ProjectItem[]>(
    core40SDK ? ["all_projects"] : null,
    async () => {
      const list = await core40SDK!.ok(core40SDK!.all_projects("id,name"));
      return (list || [])
        .filter((p) => Boolean(p.id))
        .map((p) => ({ id: p.id ?? undefined, name: p.name ?? undefined }))
        .sort((a, b) =>
          (a.name || a.id || "").localeCompare(b.name || b.id || "", undefined, {
            sensitivity: "base",
          }),
        );
    },
    { revalidateOnFocus: false, keepPreviousData: true },
  );

  useEffect(() => {
    if (!projects?.length) return;
    if (!selectedProject || !projects.some((p) => p.id === selectedProject)) {
      const firstId = projects[0].id || "";
      setSelectedProject(firstId);
      if (hostApi && !routeHadProjectRef.current && firstId) {
        hostApi.clientRouteChanged(`/${encodeURIComponent(firstId)}`);
      }
      try {
        window.localStorage.setItem(PROJECT_STORAGE_KEY, firstId);
      } catch {
        // Ignore storage errors inside restricted iframes.
      }
    }
  }, [projects, selectedProject, hostApi]);

  const {
    data,
    error,
    isValidating,
    mutate,
  } = useSWR<LinksFetchResult>(
    core40SDK && selectedProject ? ["lookml-links", selectedProject] : null,
    async ([, projectId]: [string, string]) => {
      let step = "all_project_files";
      setLoadingStage(`Loading models and explores for ${projectId}…`);
      setPendingExplores([]);
      try {
        const files = await core40SDK!.ok(
          core40SDK!.all_project_files(projectId, "path,type"),
        );
        const modelFileNames = new Set<string>();
        for (const f of files || []) {
          const name = f?.path ? modelNameFromPath(f.path) : null;
          if (name) modelFileNames.add(name);
        }

        step = "all_lookml_models";
        setLoadingStage(`Loading models and explores for ${projectId}…`);
        const rawModels = await core40SDK!.ok(
          core40SDK!.all_lookml_models({
            fields: "name,label,project_name,explores",
          }),
        );
        const models: ModelItem[] = (rawModels || []).map((m) => ({
          name: m.name ?? undefined,
          label: m.label ?? undefined,
          project_name: m.project_name ?? undefined,
          explores: (m.explores || []).map((e) => ({
            name: e.name ?? undefined,
            label: e.label ?? undefined,
            description: e.description ?? undefined,
            hidden: e.hidden ?? undefined,
            group_label: e.group_label ?? undefined,
          })),
        }));
        const activeModels = models.filter(
          (m) =>
            m.name &&
            modelFileNames.has(m.name) &&
            (m.explores || []).some((e) => e.name && !e.hidden),
        );

        const targets = activeModels
          .flatMap((m) =>
            (m.explores || [])
              .filter((e) => e.name && !e.hidden)
              .map((e) => ({
                key: `${m.name!}::${e.name!}`,
                model: m.name!,
                explore: e.name!,
                modelLabel: m.label || m.name!,
                groupLabel: e.group_label || "",
                exploreLabel: e.label || e.name!,
              })),
          )
          .sort(
            (a, b) =>
              a.modelLabel.localeCompare(b.modelLabel, undefined, { sensitivity: "base" }) ||
              a.groupLabel.localeCompare(b.groupLabel, undefined, { sensitivity: "base" }) ||
              a.exploreLabel.localeCompare(b.exploreLabel, undefined, { sensitivity: "base" }),
          );

        step = "lookml_model_explore";
        setPendingExplores(
          targets.map(({ key, modelLabel, groupLabel, exploreLabel }) => ({
            key,
            modelLabel,
            groupLabel,
            exploreLabel,
          })),
        );
        setLoadingStage(
          targets.length
            ? `Waiting on ${targets.length} explore${targets.length === 1 ? "" : "s"} in ${projectId}…`
            : `No non-hidden explores found in ${projectId}.`,
        );
        const settled = await Promise.allSettled(
          targets.map(async ({ key, model, explore }) => {
            try {
              const expData = await core40SDK!.ok(
                core40SDK!.lookml_model_explore({
                  lookml_model_name: model,
                  explore_name: explore,
                }),
              );
              return { id: key, data: expData };
            } finally {
              setPendingExplores((prev) => prev.filter((p) => p.key !== key));
            }
          }),
        );

        const lookmlModelExplores: Record<string, unknown> = {};
        const failedExplores: string[] = [];
        settled.forEach((res, idx) => {
          const key = targets[idx].key;
          if (res.status === "fulfilled") {
            if (res.value.data && !res.value.data.hidden) {
              lookmlModelExplores[res.value.id] = res.value.data;
            }
          } else {
            failedExplores.push(key);
          }
        });

        const payload = {
          all_lookml_models: activeModels.map((m) => ({
            name: m.name,
            label: m.label,
            project_name: m.project_name || projectId,
            explores: (m.explores || []).filter((e) => e.name && !e.hidden),
          })),
          lookml_model_explores: lookmlModelExplores,
        };

        step = "renderLookmlLinksHtml";
        setLoadingStage("Preparing concept map…");
        const html = await renderLookmlLinksHtml(
          JSON.stringify(payload),
          projectId,
          hostOrigin,
          (stage) => setLoadingStage(stage),
        );
        return {
          html,
          exploreCount: Object.keys(lookmlModelExplores).length,
          failedExplores,
          updatedAt: new Date().toLocaleTimeString(),
        };
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new Error(`[${step}] ${msg}`);
      } finally {
        setPendingExplores([]);
        setLoadingStage("");
      }
    },
    {
      revalidateOnFocus: true,
      keepPreviousData: true,
      focusThrottleInterval: 1000,
    },
  );

  useEffect(() => {
    if (error) console.error("[lookml-concept-links]", error);
    if (projectsError) {
      console.error("[lookml-concept-links] Projects load error:", projectsError);
    }
  }, [error, projectsError]);

  // Only swap srcDoc when the rendered HTML actually changes so focus refreshes never flicker.
  const activeHtml = useMemo(() => {
    if (!data?.html) return lastHtmlRef.current;
    if (data.html !== lastHtmlRef.current) lastHtmlRef.current = data.html;
    return lastHtmlRef.current;
  }, [data?.html]);

  useEffect(() => {
    const hostBase = hostOrigin.replace(/\/+$/, "");
    const onMessage = (e: MessageEvent) => {
      if (e.source !== iframeRef.current?.contentWindow || !e.data) return;
      if (e.data.type === "lkr-zoom-state" && typeof e.data.zoom === "number") {
        setZoom(e.data.zoom);
      } else if (e.data.type === "lkr-open-url" && typeof e.data.url === "string") {
        try {
          const parsed = new URL(
            e.data.url,
            hostBase ? `${hostBase}/` : undefined,
          );
          if (parsed.protocol === "http:" || parsed.protocol === "https:") {
            const target =
              hostBase && parsed.origin === new URL(hostBase).origin
                ? `${parsed.pathname}${parsed.search}${parsed.hash}`
                : parsed.href;
            hostApi?.openBrowserWindow(target, "_blank");
          }
        } catch {
          // Ignore invalid or unsafe URLs.
        }
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [hostApi, hostOrigin]);

  const postZoom = (action: "set" | "delta" | "fit", value?: number) => {
    iframeRef.current?.contentWindow?.postMessage(
      { type: "lkr-zoom", action, value },
      "*",
    );
  };

  const handleProjectChange = (nextProject: string) => {
    routeHadProjectRef.current = true;
    setSelectedProject(nextProject);
    hostApi?.clientRouteChanged(`/${encodeURIComponent(nextProject)}`);
    try {
      window.localStorage.setItem(PROJECT_STORAGE_KEY, nextProject);
    } catch {
      // Ignore storage errors inside restricted iframes.
    }
  };

  return (
    <div style={styles.shell}>
      <style>{`
        @keyframes lkr-progress {
          0% { transform: translateX(-100%); }
          100% { transform: translateX(350%); }
        }
        .lkr-bar-track {
          height: 3px;
          width: 100%;
          overflow: hidden;
          background: transparent;
          flex: none;
        }
        .lkr-bar-track.active {
          background: #e0e7ff;
        }
        .lkr-bar-fill {
          height: 100%;
          width: 30%;
          background: linear-gradient(90deg, #7c3aed, #2563eb);
          animation: lkr-progress 1.1s ease-in-out infinite;
        }
      `}</style>

      <header style={styles.header}>
        <div style={styles.left}>
          <span style={styles.title}>LookML Concept Links</span>
          <label style={styles.label}>
            Project
            <select
              value={selectedProject}
              onChange={(e) => handleProjectChange(e.target.value)}
              disabled={!projects?.length}
              style={styles.select}
            >
              {(projects || []).map((p) => (
                <option key={p.id!} value={p.id!}>
                  {p.name || p.id}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            onClick={() => mutate()}
            disabled={!selectedProject || isValidating}
            style={styles.button}
          >
            {isValidating ? "Refreshing…" : "Refresh"}
          </button>
        </div>

        <div style={styles.right}>
          {isValidating && (pendingExplores.length > 0 || loadingStage) && (
            <span style={styles.pendingPill}>
              {pendingExplores.length > 0
                ? `${pendingExplores[0].modelLabel} · ${pendingExplores[0].exploreLabel}${pendingExplores.length > 1 ? ` +${pendingExplores.length - 1}` : ""}`
                : loadingStage}
            </span>
          )}
          {data && (
            <span style={styles.meta}>
              {data.exploreCount} explore{data.exploreCount === 1 ? "" : "s"} ·{" "}
              {data.updatedAt}
            </span>
          )}
          {data?.failedExplores.length ? (
            <span
              style={styles.warn}
              title={data.failedExplores.join("\n")}
            >
              {data.failedExplores.length} failed
            </span>
          ) : null}
        </div>
      </header>

      <div className={`lkr-bar-track${isValidating ? " active" : ""}`}>
        {isValidating && <div className="lkr-bar-fill" />}
      </div>

      {hostError && (
        <div style={styles.error}>Looker host error: {hostError}</div>
      )}
      {projectsError && (
        <div style={styles.error}>
          Failed to load projects:{" "}
          {projectsError instanceof Error
            ? projectsError.message
            : String(projectsError)}
        </div>
      )}
      {error && (
        <div style={styles.error}>
          Refresh failed (showing previous map if available):{" "}
          {error instanceof Error ? error.message : String(error)}
        </div>
      )}

      {activeHtml ? (
        <div style={styles.canvasWrap}>
          <iframe
            ref={iframeRef}
            title="LookML Concept Map"
            srcDoc={activeHtml}
            sandbox="allow-scripts"
            style={styles.iframe}
          />
          {/* ponytail: remove once zoom/pinch/fit-to-bounds controls move upstream into lkr/parse/links_html.py (--format html). */}
          <div style={styles.zoomDock} role="group" aria-label="Canvas zoom controls">
            <button
              type="button"
              onClick={() => postZoom("delta", -0.15)}
              title="Zoom out"
              style={styles.zoomBtn}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                <line x1="5" y1="12" x2="19" y2="12" />
              </svg>
            </button>
            <button
              type="button"
              onClick={() => postZoom("set", 1)}
              title="Reset to 100%"
              style={styles.zoomPct}
            >
              {Math.round(zoom * 100)}%
            </button>
            <button
              type="button"
              onClick={() => postZoom("delta", 0.15)}
              title="Zoom in"
              style={styles.zoomBtn}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                <line x1="12" y1="5" x2="12" y2="19" />
                <line x1="5" y1="12" x2="19" y2="12" />
              </svg>
            </button>
            <span style={styles.zoomSep} />
            <button
              type="button"
              onClick={() => postZoom("fit")}
              title="Fit to bounds"
              style={styles.zoomBtn}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M4 9V5a1 1 0 0 1 1-1h4" />
                <path d="M15 4h4a1 1 0 0 1 1 1v4" />
                <path d="M20 15v4a1 1 0 0 1-1 1h-4" />
                <path d="M9 20H5a1 1 0 0 1-1-1v-4" />
                <rect x="8.5" y="8.5" width="7" height="7" rx="1" />
              </svg>
            </button>
          </div>
        </div>
      ) : (
        <div style={styles.empty}>
          {hostError ? (
            "Open this extension inside Looker."
          ) : (
            <div style={styles.loadingCard}>
              <div style={styles.loadingTitle}>
                {loadingStage || "Loading LookML explores…"}
              </div>
              {pendingExplores.length > 0 && (
                <div style={styles.pendingList}>
                  {pendingExplores.map((p) => (
                    <div key={p.key} style={styles.pendingRow}>
                      <strong style={styles.chipModel}>{p.modelLabel}</strong>
                      {p.groupLabel && (
                        <>
                          <span style={styles.chipSep}>/</span>
                          <span style={styles.chipGroup}>{p.groupLabel}</span>
                        </>
                      )}
                      <span style={styles.chipSep}>/</span>
                      <span>{p.exploreLabel}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

const styles: Record<string, React.CSSProperties> = {
  shell: {
    display: "flex",
    flexDirection: "column",
    height: "100vh",
    width: "100vw",
    fontFamily:
      'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
    backgroundColor: "#f6f8fc",
    color: "#0f172a",
  },
  header: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    padding: "6px 12px",
    backgroundColor: "#ffffff",
    borderBottom: "1px solid #e2e8f0",
    fontSize: 12,
    flex: "none",
  },
  left: { display: "flex", alignItems: "center", gap: 8 },
  right: { display: "flex", alignItems: "center", gap: 8 },
  title: { fontWeight: 700, color: "#1e1b4b" },
  label: {
    display: "inline-flex",
    alignItems: "center",
    gap: 6,
    color: "#475569",
    fontWeight: 500,
  },
  select: {
    padding: "3px 8px",
    borderRadius: 5,
    border: "1px solid #cbd5e1",
    fontSize: 12,
    backgroundColor: "#fff",
    color: "#0f172a",
  },
  button: {
    padding: "3px 10px",
    borderRadius: 5,
    border: "1px solid #cbd5e1",
    backgroundColor: "#fff",
    color: "#0f172a",
    fontSize: 12,
    fontWeight: 500,
    cursor: "pointer",
  },
  meta: { color: "#64748b", fontSize: 11 },
  pendingPill: {
    color: "#4338ca",
    backgroundColor: "#eef2ff",
    border: "1px solid #c7d2fe",
    borderRadius: 999,
    padding: "1px 8px",
    fontSize: 11,
    fontWeight: 600,
    maxWidth: 320,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  loadingCard: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: 10,
    maxWidth: 680,
    padding: "0 20px",
    textAlign: "center",
  },
  loadingTitle: { fontSize: 13, fontWeight: 600, color: "#334155" },
  pendingList: {
    display: "flex",
    flexDirection: "column",
    width: "100%",
    maxWidth: 420,
    maxHeight: 280,
    overflowY: "auto",
    backgroundColor: "#ffffff",
    border: "1px solid #e2e8f0",
    borderRadius: 8,
    textAlign: "left",
  },
  pendingRow: {
    display: "flex",
    alignItems: "center",
    gap: 5,
    padding: "6px 12px",
    borderBottom: "1px solid #f1f5f9",
    color: "#334155",
    fontSize: 12,
  },
  chipModel: { color: "#4f46e5", fontWeight: 600 },
  chipGroup: { color: "#64748b", fontWeight: 500 },
  chipSep: { color: "#94a3b8" },
  warn: {
    color: "#9a3412",
    backgroundColor: "#fff7ed",
    border: "1px solid #fdba74",
    borderRadius: 999,
    padding: "1px 7px",
    fontSize: 11,
    fontWeight: 600,
  },
  error: {
    padding: "6px 12px",
    backgroundColor: "#fef2f2",
    color: "#991b1b",
    borderBottom: "1px solid #fecaca",
    fontSize: 12,
    flex: "none",
  },
  canvasWrap: {
    position: "relative",
    flex: 1,
    display: "flex",
    minHeight: 0,
  },
  iframe: {
    flex: 1,
    width: "100%",
    height: "100%",
    border: "none",
    minHeight: 0,
  },
  zoomDock: {
    position: "absolute",
    right: 16,
    bottom: 16,
    zIndex: 10,
    display: "inline-flex",
    alignItems: "center",
    gap: 2,
    padding: 4,
    borderRadius: 999,
    backgroundColor: "rgba(255, 255, 255, 0.96)",
    border: "1px solid #cbd5e1",
    boxShadow: "0 4px 14px rgba(15, 23, 42, 0.12)",
    backdropFilter: "blur(6px)",
  },
  zoomBtn: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: 28,
    height: 28,
    padding: 0,
    border: "none",
    borderRadius: 999,
    backgroundColor: "transparent",
    color: "#334155",
    cursor: "pointer",
  },
  zoomPct: {
    minWidth: 42,
    padding: "4px 4px",
    border: "none",
    borderRadius: 6,
    backgroundColor: "transparent",
    color: "#334155",
    fontSize: 11.5,
    fontWeight: 600,
    fontVariantNumeric: "tabular-nums",
    cursor: "pointer",
  },
  zoomSep: {
    width: 1,
    height: 16,
    backgroundColor: "#e2e8f0",
    margin: "0 2px",
  },
  empty: {
    flex: 1,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    color: "#64748b",
    fontSize: 13,
  },
};

const mount = () => {
  const root = document.body.appendChild(document.createElement("div"));
  document.body.style.margin = "0";
  document.body.style.height = root.style.height = "100%";
  createRoot(root).render(<App />);
};

if (typeof window !== "undefined") {
  if (document.readyState === "loading") {
    window.addEventListener("DOMContentLoaded", mount);
  } else {
    mount();
  }
}
