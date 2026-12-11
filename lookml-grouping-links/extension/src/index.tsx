import {
  connectExtensionHost,
  ExtensionHostApi,
  LookerExtensionSDK,
} from "@looker/extension-sdk";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import useSWR from "swr";
import { renderLookmlLinksHtml } from "./pyodide";
import { PROGRESS_CSS, styles } from "./styles";

const PROJECT_STORAGE_KEY = "lookml_grouping_links_project";
const PREFIX_STORAGE_KEY = "lookml_grouping_links_prefix";
const PREFIX_OPTIONS = [
  { value: "", label: "All (grouping, concept, glossary)" },
  { value: "grouping:", label: "grouping:" },
  { value: "concept:", label: "concept:" },
  { value: "glossary:", label: "glossary:" },
];

interface ProjectItem {
  id?: string | null;
  name?: string | null;
}

interface LinksFetchResult {
  projectId: string;
  payloadJson: string;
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

type SdkClient = ReturnType<typeof LookerExtensionSDK.createClient>;

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

function readStored(key: string): string {
  try {
    return window.localStorage.getItem(key) || "";
  } catch {
    return "";
  }
}

function saveStored(key: string, value: string): void {
  try {
    if (value) window.localStorage.setItem(key, value);
    else window.localStorage.removeItem(key);
  } catch {
    // Ignore storage errors inside restricted iframes.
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

function prefixFromRoute(route?: string | null): string | null {
  if (!route) return null;
  const [, queryPart = ""] = route.split("?", 2);
  const params = new URLSearchParams(queryPart);
  if (!params.has("prefix")) return null;
  return (params.get("prefix") || "").trim();
}

function parseTagPrefixes(raw: string): string[] | undefined {
  const items = raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => (s.endsWith(":") ? s : `${s}:`));
  return items.length ? items : undefined;
}

function buildRoute(projectId: string, prefix: string): string {
  const base = `/${encodeURIComponent(projectId)}`;
  return prefix ? `${base}?prefix=${encodeURIComponent(prefix)}` : base;
}

async function fetchProjectLinks(
  sdk: SdkClient,
  projectId: string,
  setLoadingStage: (stage: string) => void,
  setPendingExplores: React.Dispatch<React.SetStateAction<PendingExplore[]>>,
): Promise<LinksFetchResult> {
  let step = "all_project_files";
  setLoadingStage(`Loading models and explores for ${projectId}…`);
  setPendingExplores([]);
  try {
    const files = await sdk.ok(sdk.all_project_files(projectId, "path,type"));
    const modelFileNames = new Set(
      (files || [])
        .map((f) => (f?.path ? modelNameFromPath(f.path) : null))
        .filter((n): n is string => Boolean(n)),
    );

    step = "all_lookml_models";
    const rawModels = await sdk.ok(
      sdk.all_lookml_models({ fields: "name,label,project_name,explores" }),
    );
    const activeModels = (rawModels || []).filter(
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
    setPendingExplores(targets);
    setLoadingStage(
      targets.length
        ? `Waiting on ${targets.length} explore${targets.length === 1 ? "" : "s"} in ${projectId}…`
        : `No non-hidden explores found in ${projectId}.`,
    );

    const settled = await Promise.allSettled(
      targets.map(async ({ key, model, explore }) => {
        try {
          const data = await sdk.ok(
            sdk.lookml_model_explore({
              lookml_model_name: model,
              explore_name: explore,
            }),
          );
          return { key, data };
        } finally {
          setPendingExplores((prev) => prev.filter((p) => p.key !== key));
        }
      }),
    );

    const lookmlModelExplores: Record<string, unknown> = {};
    const failedExplores: string[] = [];
    settled.forEach((res, idx) => {
      if (res.status === "fulfilled") {
        if (res.value.data && !res.value.data.hidden) {
          lookmlModelExplores[res.value.key] = res.value.data;
        }
      } else {
        failedExplores.push(targets[idx].key);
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

    return {
      projectId,
      payloadJson: JSON.stringify(payload),
      exploreCount: Object.keys(lookmlModelExplores).length,
      failedExplores,
      updatedAt: new Date().toLocaleTimeString(),
    };
  } catch (err: unknown) {
    throw new Error(`[${step}] ${errMsg(err)}`);
  } finally {
    setPendingExplores([]);
    setLoadingStage("");
  }
}

const App: React.FC = () => {
  const [hostApi, setHostApi] = useState<ExtensionHostApi | undefined>();
  const [hostError, setHostError] = useState("");
  const [selectedProject, setSelectedProject] = useState(() => readStored(PROJECT_STORAGE_KEY));
  const [tagPrefix, setTagPrefix] = useState(() => readStored(PREFIX_STORAGE_KEY));
  const [activeHtml, setActiveHtml] = useState("");
  const [renderError, setRenderError] = useState("");
  const [loadingStage, setLoadingStage] = useState("");
  const [pendingExplores, setPendingExplores] = useState<PendingExplore[]>([]);
  const lastHtmlRef = useRef("");
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const routeHadProjectRef = useRef(false);

  const applyRoute = (route?: string | null) => {
    const fromRoute = projectFromRoute(route);
    if (fromRoute) {
      routeHadProjectRef.current = true;
      setSelectedProject(fromRoute);
      saveStored(PROJECT_STORAGE_KEY, fromRoute);
    }
    const nextPrefix = prefixFromRoute(route);
    if (nextPrefix !== null) {
      setTagPrefix(nextPrefix);
      saveStored(PREFIX_STORAGE_KEY, nextPrefix);
    }
  };

  useEffect(() => {
    let cancelled = false;
    connectExtensionHost({
      chattyTimeout: -1,
      setInitialRoute: (route) => !cancelled && applyRoute(route),
      hostChangedRoute: (route) => !cancelled && applyRoute(route),
    })
      .then((api) => {
        if (cancelled) return;
        setHostApi(api);
        if (api.lookerHostData?.route) applyRoute(api.lookerHostData.route);
      })
      .catch((err: unknown) => {
        if (!cancelled) setHostError(errMsg(err));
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
        hostApi.clientRouteChanged(buildRoute(firstId, tagPrefix));
      }
      saveStored(PROJECT_STORAGE_KEY, firstId);
    }
  }, [projects, selectedProject, tagPrefix, hostApi]);

  const { data, error, isValidating, mutate } = useSWR<LinksFetchResult>(
    core40SDK && selectedProject ? ["lookml-links", selectedProject] : null,
    ([, projectId]: [string, string]) =>
      fetchProjectLinks(
        core40SDK!,
        projectId,
        setLoadingStage,
        setPendingExplores,
      ),
    {
      revalidateOnFocus: true,
      keepPreviousData: true,
      focusThrottleInterval: 1000,
    },
  );

  const activePrefixes = useMemo(() => parseTagPrefixes(tagPrefix), [tagPrefix]);

  // Re-render Pyodide when either API data or tag prefix changes (no extra Looker API fetch on prefix switch).
  useEffect(() => {
    if (!data?.payloadJson || !selectedProject || data.projectId !== selectedProject) {
      return;
    }
    let cancelled = false;
    setRenderError("");
    setLoadingStage("Preparing grouping map…");
    renderLookmlLinksHtml(
      data.payloadJson,
      selectedProject,
      hostOrigin,
      (stage) => !cancelled && setLoadingStage(stage),
      activePrefixes,
    )
      .then((html) => {
        if (cancelled) return;
        if (html !== lastHtmlRef.current) {
          lastHtmlRef.current = html;
          setActiveHtml(html);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          console.error("[lookml-grouping-links] Render error:", err);
          setRenderError(errMsg(err));
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingStage("");
      });
    return () => {
      cancelled = true;
    };
  }, [data?.payloadJson, data?.projectId, selectedProject, hostOrigin, activePrefixes]);

  useEffect(() => {
    if (error) console.error("[lookml-grouping-links]", error);
    if (projectsError) {
      console.error("[lookml-grouping-links] Projects load error:", projectsError);
    }
  }, [error, projectsError]);

  useEffect(() => {
    const hostBase = hostOrigin.replace(/\/+$/, "");
    const hostBaseOrigin = hostBase ? new URL(hostBase).origin : "";
    const onMessage = (e: MessageEvent) => {
      if (
        e.source !== iframeRef.current?.contentWindow ||
        e.data?.type !== "lkr-open-url" ||
        typeof e.data.url !== "string"
      ) {
        return;
      }
      try {
        const parsed = new URL(e.data.url, hostBase ? `${hostBase}/` : undefined);
        if (parsed.protocol === "http:" || parsed.protocol === "https:") {
          const target =
            hostBaseOrigin && parsed.origin === hostBaseOrigin
              ? `${parsed.pathname}${parsed.search}${parsed.hash}`
              : parsed.href;
          hostApi?.openBrowserWindow(target, "_blank");
        }
      } catch {
        // Ignore invalid or unsafe URLs.
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [hostApi, hostOrigin]);

  const handleProjectChange = (nextProject: string) => {
    routeHadProjectRef.current = true;
    setSelectedProject(nextProject);
    hostApi?.clientRouteChanged(buildRoute(nextProject, tagPrefix));
    saveStored(PROJECT_STORAGE_KEY, nextProject);
  };

  const handlePrefixChange = (nextPrefix: string) => {
    setTagPrefix(nextPrefix);
    if (selectedProject) {
      hostApi?.clientRouteChanged(buildRoute(selectedProject, nextPrefix));
    }
    saveStored(PREFIX_STORAGE_KEY, nextPrefix);
  };

  const prefixOptions = PREFIX_OPTIONS.some((o) => o.value === tagPrefix)
    ? PREFIX_OPTIONS
    : [...PREFIX_OPTIONS, { value: tagPrefix, label: tagPrefix }];

  return (
    <div style={styles.shell}>
      <style>{PROGRESS_CSS}</style>

      <header style={styles.header}>
        <div style={styles.row}>
          <span style={styles.title}>
            {activePrefixes?.length === 1 && activePrefixes[0] === "concept:"
              ? "LookML Concept Links"
              : "LookML Grouping Links"}
          </span>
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
          <label style={styles.label}>
            Tag prefix
            <select
              value={tagPrefix}
              onChange={(e) => handlePrefixChange(e.target.value)}
              style={styles.select}
            >
              {prefixOptions.map((o) => (
                <option key={o.value || "all"} value={o.value}>
                  {o.label}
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

        <div style={styles.row}>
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
            <span style={styles.warn} title={data.failedExplores.join("\n")}>
              {data.failedExplores.length} failed
            </span>
          ) : null}
        </div>
      </header>

      <div className={`lkr-bar-track${isValidating ? " active" : ""}`}>
        {isValidating && <div className="lkr-bar-fill" />}
      </div>

      {hostError && <div style={styles.error}>Looker host error: {hostError}</div>}
      {projectsError && (
        <div style={styles.error}>Failed to load projects: {errMsg(projectsError)}</div>
      )}
      {error && (
        <div style={styles.error}>
          Refresh failed (showing previous map if available): {errMsg(error)}
        </div>
      )}
      {renderError && (
        <div style={styles.error}>Render failed: {renderError}</div>
      )}

      {activeHtml ? (
        <iframe
          ref={iframeRef}
          title="LookML Grouping Map"
          srcDoc={activeHtml}
          sandbox="allow-scripts"
          style={styles.iframe}
        />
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
