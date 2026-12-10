import type React from "react";

export const PROGRESS_CSS = `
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
`;

export const styles: Record<string, React.CSSProperties> = {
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
  row: { display: "flex", alignItems: "center", gap: 8 },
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
