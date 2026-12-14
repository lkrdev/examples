// ponytail: single inline stylesheet string avoids adding css-loader/style-loader dev deps; split into CSS modules only if styling grows large.
export const STYLES = `
:root {
  --rb-bg: #f8fafc;
  --rb-surface: #ffffff;
  --rb-surface-subtle: #f1f5f9;
  --rb-border: #e2e8f0;
  --rb-border-strong: #cbd5e1;
  --rb-text: #0f172a;
  --rb-text-muted: #64748b;
  --rb-primary: #1a73e8;
  --rb-primary-hover: #1557b0;
  --rb-dim: #1e3a8a;
  --rb-dim-bg: #eff6ff;
  --rb-dim-border: #bfdbfe;
  --rb-meas: #c2410c;
  --rb-meas-bg: #fff7ed;
  --rb-meas-border: #fed7aa;
  --rb-danger: #b91c1c;
  --rb-danger-bg: #fef2f2;
  --rb-danger-border: #fecaca;
  --rb-radius: 8px;
  --rb-shadow-sm: 0 1px 2px rgba(15, 23, 42, 0.05);
  --rb-shadow-lg: 0 12px 32px rgba(15, 23, 42, 0.14), 0 2px 6px rgba(15, 23, 42, 0.06);
}
*, *::before, *::after { box-sizing: border-box; }
html, body { margin: 0; padding: 0; height: 100%; background: var(--rb-bg); color: var(--rb-text); font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; -webkit-font-smoothing: antialiased; }
.rb-shell { display: flex; flex-direction: column; height: 100vh; overflow: hidden; }

.rb-header { display: flex; align-items: center; gap: 12px; min-height: 54px; padding: 8px 16px; background: var(--rb-surface); border-bottom: 1px solid var(--rb-border); box-shadow: var(--rb-shadow-sm); flex-shrink: 0; z-index: 10; }
.rb-filters { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; min-width: 0; }
.rb-filter-icon { color: var(--rb-text-muted); display: inline-flex; align-items: center; }
.rb-filter-group { display: inline-flex; align-items: center; background: var(--rb-surface); border: 1px solid var(--rb-border-strong); border-radius: var(--rb-radius); overflow: hidden; transition: border-color 140ms ease, box-shadow 140ms ease; }
.rb-filter-group:hover { border-color: #94a3b8; }
.rb-filter-group:focus-within { border-color: var(--rb-primary); box-shadow: 0 0 0 3px rgba(26, 115, 232, 0.14); }
.rb-filter-label { font-size: 12px; font-weight: 600; color: var(--rb-text-muted); padding: 0 10px; height: 32px; display: inline-flex; align-items: center; background: var(--rb-surface-subtle); border-right: 1px solid var(--rb-border); user-select: none; }
.rb-select { appearance: none; -webkit-appearance: none; border: none; outline: none; background-color: transparent; color: var(--rb-text); font-size: 13px; font-weight: 500; height: 32px; padding: 0 30px 0 10px; min-width: 124px; max-width: 240px; cursor: pointer; text-overflow: ellipsis; background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='14' height='14' viewBox='0 0 24 24' fill='none' stroke='%2364748b' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E"); background-repeat: no-repeat; background-position: right 9px center; }
.rb-select:disabled { opacity: 0.55; cursor: not-allowed; }
.rb-select-full { width: 100%; min-width: 0; max-width: none; border: 1px solid var(--rb-border-strong); border-radius: 6px; background-color: var(--rb-surface); height: 36px; padding: 0 30px 0 10px; }
.rb-select-full:focus { border-color: var(--rb-primary); box-shadow: 0 0 0 3px rgba(26, 115, 232, 0.14); }
.rb-xfilter-pill { display: inline-flex; align-items: center; gap: 6px; height: 30px; padding: 0 6px 0 10px; border-radius: 999px; font-size: 12px; background: var(--rb-dim-bg); color: var(--rb-dim); border: 1px solid var(--rb-dim-border); }
.rb-view-bar { position: relative; display: inline-flex; align-items: center; gap: 4px; flex-shrink: 0; }
.rb-view-control { display: inline-flex; align-items: center; height: 32px; border: 1px solid var(--rb-border-strong); border-radius: var(--rb-radius); background: var(--rb-surface); overflow: hidden; }
.rb-view-control:focus-within { border-color: var(--rb-primary); box-shadow: 0 0 0 3px rgba(26, 115, 232, 0.14); }
.rb-title-btn { display: inline-flex; align-items: center; height: 100%; max-width: 190px; padding: 0 8px 0 10px; border: none; background: transparent; color: var(--rb-text); font-size: 13px; font-weight: 600; font-family: inherit; cursor: text; }
.rb-title-btn:hover:not(:disabled) { background: var(--rb-surface-subtle); }
.rb-title-text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rb-title-input { height: 100%; width: 170px; padding: 0 8px 0 10px; border: none; outline: none; font-size: 13px; font-weight: 600; font-family: inherit; color: var(--rb-text); background: var(--rb-surface); }
.rb-view-caret { display: inline-flex; align-items: center; justify-content: center; width: 28px; height: 100%; border: none; border-left: 1px solid var(--rb-border); background: var(--rb-surface-subtle); color: var(--rb-text-muted); cursor: pointer; }
.rb-view-caret:hover:not(:disabled) { background: #e2e8f0; color: var(--rb-text); }
.rb-copy-btn { width: 32px; height: 32px; border: 1px solid var(--rb-border-strong); border-radius: var(--rb-radius); }
.rb-header-sep { width: 1px; height: 22px; background: var(--rb-border); margin: 0 4px 0 6px; }
.rb-view-menu { position: absolute; top: calc(100% + 6px); left: 0; width: 280px; padding: 6px; border-radius: 10px; background: var(--rb-surface); border: 1px solid var(--rb-border-strong); box-shadow: var(--rb-shadow-lg); z-index: 30; }
.rb-view-menu-head { font-size: 10.5px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.04em; color: var(--rb-text-muted); padding: 4px 8px 6px; }
.rb-view-item { display: flex; align-items: center; gap: 2px; padding: 2px 4px; border-radius: 6px; }
.rb-view-item:hover { background: var(--rb-surface-subtle); }
.rb-view-item.is-active { background: var(--rb-dim-bg); }
.rb-view-select { flex: 1; min-width: 0; display: flex; align-items: center; gap: 6px; height: 28px; padding: 0 4px; border: none; background: transparent; color: var(--rb-text); font-size: 12.5px; font-weight: 500; font-family: inherit; cursor: pointer; text-align: left; }
.rb-view-item.is-active .rb-view-select { color: var(--rb-dim); font-weight: 600; }
.rb-view-check { width: 14px; display: inline-flex; flex-shrink: 0; color: var(--rb-primary); }
.rb-view-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rb-view-edit { display: flex; align-items: center; gap: 4px; width: 100%; padding: 2px; }
.rb-actions { margin-left: auto; display: flex; align-items: center; gap: 8px; flex-shrink: 0; }

.rb-btn { display: inline-flex; align-items: center; justify-content: center; gap: 6px; height: 32px; padding: 0 12px; font-size: 13px; font-weight: 500; font-family: inherit; border-radius: var(--rb-radius); border: 1px solid var(--rb-border-strong); background: var(--rb-surface); color: var(--rb-text); cursor: pointer; white-space: nowrap; transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease; }
.rb-btn:hover:not(:disabled) { background: var(--rb-surface-subtle); border-color: #94a3b8; }
.rb-btn:focus-visible { outline: none; box-shadow: 0 0 0 3px rgba(26, 115, 232, 0.22); }
.rb-btn:disabled { opacity: 0.45; cursor: not-allowed; }
.rb-btn-primary { background: var(--rb-primary); border-color: var(--rb-primary); color: #ffffff; }
.rb-btn-primary:hover:not(:disabled) { background: var(--rb-primary-hover); border-color: var(--rb-primary-hover); }
.rb-btn-danger { color: var(--rb-danger); border-color: var(--rb-danger-border); }
.rb-btn-danger:hover:not(:disabled) { background: var(--rb-danger-bg); border-color: #fca5a5; }
.rb-btn-danger-solid { background: var(--rb-danger); border-color: var(--rb-danger); color: #ffffff; }
.rb-btn-danger-solid:hover:not(:disabled) { background: #991b1b; border-color: #991b1b; }
.rb-btn-active { background: #eff6ff; border-color: #93c5fd; color: var(--rb-primary-hover); }
.rb-link-btn { display: inline-flex; align-items: center; gap: 5px; height: 32px; padding: 0 8px; border: none; border-radius: var(--rb-radius); background: transparent; color: var(--rb-primary); font-size: 13px; font-weight: 600; font-family: inherit; cursor: pointer; white-space: nowrap; transition: background-color 120ms ease, color 120ms ease; }
.rb-link-btn:hover:not(:disabled) { background: var(--rb-dim-bg); color: var(--rb-primary-hover); }
.rb-link-btn:disabled { opacity: 0.45; cursor: not-allowed; }

.rb-icon-btn { display: inline-flex; align-items: center; justify-content: center; width: 26px; height: 26px; padding: 0; border: none; border-radius: 6px; background: transparent; color: var(--rb-text-muted); cursor: pointer; flex-shrink: 0; transition: background-color 120ms ease, color 120ms ease, opacity 120ms ease; }
.rb-icon-btn:hover:not(:disabled) { background: var(--rb-surface-subtle); color: var(--rb-text); }
.rb-icon-btn:disabled { opacity: 0.4; cursor: not-allowed; }
.rb-badge { display: inline-flex; align-items: center; justify-content: center; min-width: 20px; height: 18px; padding: 0 6px; border-radius: 999px; font-size: 11px; font-weight: 600; background: var(--rb-surface-subtle); color: var(--rb-text-muted); }
.rb-btn-active .rb-badge { background: #dbeafe; color: var(--rb-primary-hover); }

.rb-alert { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 8px 16px; background: var(--rb-danger-bg); color: var(--rb-danger); border-bottom: 1px solid var(--rb-danger-border); font-size: 13px; flex-shrink: 0; }
.rb-alert-text { display: flex; align-items: center; gap: 8px; }
.rb-inline-alert { display: flex; align-items: flex-start; gap: 8px; padding: 9px 11px; margin-bottom: 12px; border-radius: 8px; background: var(--rb-danger-bg); color: var(--rb-danger); border: 1px solid var(--rb-danger-border); font-size: 12.5px; line-height: 1.4; }
.rb-inline-notice { display: flex; align-items: center; gap: 8px; padding: 8px 11px; margin-bottom: 12px; border-radius: 8px; background: #ecfdf5; color: #065f46; border: 1px solid #a7f3d0; font-size: 12.5px; font-weight: 500; }
.rb-filter-toggle { display: inline-flex; align-items: center; gap: 4px; height: 24px; padding: 0 8px; border-radius: 999px; border: 1px solid var(--rb-border-strong); background: var(--rb-surface-subtle); color: var(--rb-text-muted); font-size: 11px; font-weight: 600; cursor: pointer; }
.rb-filter-toggle.has-filters { background: var(--rb-dim-bg); border-color: var(--rb-dim-border); color: var(--rb-dim); }
.rb-modal-filters { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; padding: 8px 18px; background: var(--rb-bg); border-bottom: 1px solid var(--rb-border); font-size: 12px; }
.rb-modal-filters-label { color: var(--rb-text-muted); font-weight: 600; font-size: 11.5px; }
.rb-modal-filters-none { color: #94a3b8; font-size: 11.5px; }
.rb-filter-chip { display: inline-flex; align-items: center; gap: 4px; padding: 1px 7px; border-radius: 999px; font-size: 11px; background: var(--rb-dim-bg); color: var(--rb-dim); border: 1px solid var(--rb-dim-border); }
.rb-form-actions { display: flex; gap: 8px; align-items: center; margin-top: 2px; }
.rb-sched-cadence { font-size: 11.5px; color: var(--rb-text-muted); margin-left: 6px; }
.rb-sched-filters { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 4px; }

.rb-main { display: flex; flex: 1; min-height: 0; overflow: hidden; }
.rb-embed-host { flex: 1; min-width: 0; height: 100%; display: flex; background: var(--rb-surface); }
.rb-embed-host iframe { width: 100%; height: 100%; border: 0; display: block; }

.rb-sidebar { width: 320px; flex-shrink: 0; height: 100%; display: flex; flex-direction: column; background: var(--rb-surface); border-left: 1px solid var(--rb-border); overflow: hidden; transition: width 180ms ease, border-left-color 180ms ease; }
.rb-sidebar.is-collapsed { width: 0; border-left-color: transparent; }
.rb-sidebar-inner { width: 320px; height: 100%; display: flex; flex-direction: column; }
.rb-sidebar-header { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 10px 12px; border-bottom: 1px solid var(--rb-border); flex-shrink: 0; }
.rb-sidebar-title { display: flex; align-items: center; gap: 6px; font-size: 13px; font-weight: 600; }
.rb-sidebar-header-actions { display: flex; align-items: center; gap: 6px; }
.rb-warn-tip { position: relative; display: inline-flex; align-items: center; justify-content: center; width: 24px; height: 24px; border-radius: 6px; color: #b45309; background: #fef3c7; cursor: help; flex-shrink: 0; }
.rb-warn-tip-bubble { position: absolute; top: calc(100% + 6px); right: -64px; width: 215px; padding: 7px 9px; border-radius: 8px; background: #0f172a; color: #f8fafc; font-size: 11.5px; font-weight: 500; line-height: 1.35; box-shadow: var(--rb-shadow-lg); opacity: 0; pointer-events: none; transition: opacity 120ms ease; z-index: 20; }
.rb-warn-tip:hover .rb-warn-tip-bubble, .rb-warn-tip:focus-visible .rb-warn-tip-bubble { opacity: 1; }

.rb-search-wrap { position: sticky; top: 0; z-index: 2; padding: 4px 0 8px; margin-bottom: 4px; background: var(--rb-surface); border-bottom: 1px solid var(--rb-border); }
.rb-search-box { display: flex; align-items: center; gap: 6px; height: 34px; padding: 0 8px 0 10px; border: 1px solid var(--rb-border-strong); border-radius: var(--rb-radius); background: var(--rb-bg); transition: border-color 140ms ease, box-shadow 140ms ease, background-color 140ms ease; }
.rb-search-box:focus-within { background: var(--rb-surface); border-color: var(--rb-primary); box-shadow: 0 0 0 3px rgba(26, 115, 232, 0.14); }
.rb-search-icon { color: var(--rb-text-muted); flex-shrink: 0; display: inline-flex; }
.rb-search-input { flex: 1; min-width: 0; border: none; outline: none; background: transparent; font-size: 13px; font-family: inherit; color: var(--rb-text); }
.rb-search-input::placeholder { color: #94a3b8; }
.rb-legend { display: flex; align-items: center; gap: 12px; margin-top: 7px; font-size: 11px; font-weight: 500; }
.rb-legend-item { display: inline-flex; align-items: center; gap: 5px; }
.rb-dot { width: 7px; height: 7px; border-radius: 50%; flex-shrink: 0; }
.rb-dot-dim { background: var(--rb-dim); }
.rb-dot-meas { background: var(--rb-meas); }

.rb-sidebar-scroll { flex: 1; overflow-y: auto; overflow-x: hidden; padding: 10px 12px 18px; }
.rb-sidebar-scroll::-webkit-scrollbar { width: 6px; }
.rb-sidebar-scroll::-webkit-scrollbar-thumb { background: #cbd5e1; border-radius: 999px; }
.rb-section-label { display: flex; align-items: center; justify-content: space-between; font-size: 11px; font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase; color: var(--rb-text-muted); margin-bottom: 6px; }

.rb-selected-list { display: flex; flex-direction: column; gap: 10px; margin-bottom: 12px; }
.rb-selected-group { display: flex; flex-direction: column; gap: 4px; }
.rb-selected-subhead { display: flex; align-items: center; gap: 5px; font-size: 10.5px; font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase; padding-left: 2px; }
.rb-selected-subhead.is-dim { color: var(--rb-dim); }
.rb-selected-subhead.is-meas { color: var(--rb-meas); }
.rb-chip { display: flex; align-items: center; gap: 6px; padding: 5px 6px; border-radius: 6px; border: 1px solid var(--rb-border); border-left-width: 3px; font-size: 12.5px; font-weight: 500; cursor: grab; user-select: none; transition: box-shadow 120ms ease, opacity 120ms ease; }
.rb-chip:hover { box-shadow: var(--rb-shadow-sm); }
.rb-chip:active { cursor: grabbing; }
.rb-chip.is-dim { border-left-color: var(--rb-dim); color: var(--rb-dim); background: #f8fbff; }
.rb-chip.is-meas { border-left-color: var(--rb-meas); color: var(--rb-meas); background: #fffbf7; }
.rb-chip.is-dragging { opacity: 0.45; border-style: dashed; box-shadow: none; }
.rb-chip.is-drag-over { box-shadow: 0 0 0 2px var(--rb-primary); }
.rb-grip { color: #94a3b8; display: inline-flex; flex-shrink: 0; }
.rb-chip-label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rb-divider { border: none; border-top: 1px solid var(--rb-border); margin: 12px 0; }

.rb-details { margin-bottom: 4px; }
.rb-summary { list-style: none; display: flex; align-items: center; gap: 6px; padding: 5px 6px; border-radius: 6px; cursor: pointer; user-select: none; font-size: 12.5px; font-weight: 600; color: var(--rb-text); }
.rb-summary::-webkit-details-marker { display: none; }
.rb-summary:hover { background: var(--rb-surface-subtle); }
.rb-summary-sub { font-size: 12px; color: #475569; padding: 3px 6px; }
.rb-chevron { display: inline-flex; color: var(--rb-text-muted); flex-shrink: 0; transition: transform 140ms ease; }
.rb-details[open] > .rb-summary > .rb-chevron { transform: rotate(90deg); }
.rb-tree-body { padding-left: 12px; margin-top: 2px; display: flex; flex-direction: column; gap: 1px; }

.rb-field-row { display: flex; align-items: center; gap: 4px; border-radius: 6px; padding: 2px 4px 2px 6px; transition: background-color 100ms ease; }
.rb-field-row.is-dim { color: var(--rb-dim); }
.rb-field-row.is-meas { color: var(--rb-meas); }
.rb-field-row.is-dim:hover { background: var(--rb-dim-bg); }
.rb-field-row.is-meas:hover { background: var(--rb-meas-bg); }
.rb-field-label { flex: 1; min-width: 0; display: flex; align-items: center; gap: 7px; font-size: 12.5px; font-weight: 500; line-height: 1.35; padding: 2px 0; cursor: pointer; }
.rb-field-text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rb-checkbox { width: 14px; height: 14px; margin: 0; cursor: pointer; flex-shrink: 0; }
.rb-field-row.is-dim .rb-checkbox { accent-color: var(--rb-dim); }
.rb-field-row.is-meas .rb-checkbox { accent-color: var(--rb-meas); }

.rb-info-btn { width: 22px; height: 22px; border-radius: 50%; opacity: 0; pointer-events: none; color: var(--rb-text-muted); }
.rb-field-row:hover .rb-info-btn, .rb-field-row:focus-within .rb-info-btn, .rb-chip:hover .rb-info-btn, .rb-chip:focus-within .rb-info-btn, .rb-info-btn[data-active="true"] { opacity: 1; pointer-events: auto; }
.rb-info-btn[data-pinned="true"] { background: #dbeafe; color: var(--rb-primary-hover); }

.rb-popover { position: fixed; z-index: 9999; width: 280px; padding: 10px 12px; background: var(--rb-surface); color: var(--rb-text); border: 1px solid var(--rb-border-strong); border-radius: 10px; box-shadow: var(--rb-shadow-lg); font-size: 12.5px; line-height: 1.45; }
.rb-popover.is-tooltip { pointer-events: none; }
.rb-popover-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; margin-bottom: 6px; }
.rb-popover-title { font-weight: 600; font-size: 12.5px; line-height: 1.3; }
.rb-popover-kind { display: inline-block; font-size: 10px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.04em; padding: 1px 6px; border-radius: 999px; margin-bottom: 4px; }
.rb-popover-kind.is-dim { background: var(--rb-dim-bg); color: var(--rb-dim); border: 1px solid var(--rb-dim-border); }
.rb-popover-kind.is-meas { background: var(--rb-meas-bg); color: var(--rb-meas); border: 1px solid var(--rb-meas-border); }
.rb-popover-desc { color: #334155; white-space: pre-wrap; word-break: break-word; }
.rb-popover-hint { margin-top: 6px; font-size: 10.5px; color: #94a3b8; }
.rb-empty { font-size: 12px; color: var(--rb-text-muted); padding: 12px 6px; text-align: center; }

.rb-dialog { width: 520px; max-width: 92vw; border: 1px solid var(--rb-border); border-radius: 12px; padding: 0; outline: none; box-shadow: var(--rb-shadow-lg); color: var(--rb-text); background: var(--rb-surface); }
.rb-dialog::backdrop { background: rgba(15, 23, 42, 0.42); backdrop-filter: blur(2px); }
.rb-dialog-head { display: flex; align-items: center; justify-content: space-between; padding: 14px 18px; border-bottom: 1px solid var(--rb-border); }
.rb-dialog-title { margin: 0; font-size: 15px; font-weight: 600; display: flex; align-items: center; gap: 8px; }
.rb-dialog-body { padding: 16px 18px 18px; }
.rb-dialog-copy { margin: 0 0 18px; font-size: 13.5px; line-height: 1.5; color: #334155; }
.rb-dialog-footer { display: flex; justify-content: flex-end; gap: 8px; flex-wrap: wrap; }
.rb-form { display: flex; flex-direction: column; gap: 11px; }
.rb-form-field { display: flex; flex-direction: column; gap: 4px; font-size: 12.5px; font-weight: 600; color: #334155; }
.rb-input, .rb-textarea { width: 100%; border: 1px solid var(--rb-border-strong); border-radius: 6px; padding: 8px 10px; font-size: 13px; font-family: inherit; color: var(--rb-text); background: var(--rb-surface); outline: none; transition: border-color 140ms ease, box-shadow 140ms ease; }
.rb-input:focus, .rb-textarea:focus { border-color: var(--rb-primary); box-shadow: 0 0 0 3px rgba(26, 115, 232, 0.14); }
.rb-cron-row { display: flex; gap: 8px; align-items: flex-end; flex-wrap: wrap; }
.rb-sched-list { list-style: none; padding: 0; margin: 10px 0 0; display: flex; flex-direction: column; gap: 8px; }
.rb-sched-item { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 9px 11px; border: 1px solid var(--rb-border); border-radius: 8px; background: var(--rb-bg); font-size: 12.5px; }
.rb-sched-emails { color: var(--rb-text-muted); font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rb-fmt { display: inline-block; font-size: 10px; font-weight: 700; padding: 1px 6px; border-radius: 4px; margin-left: 6px; vertical-align: middle; }
.rb-fmt-pdf { background: #fee2e2; color: #991b1b; }
.rb-fmt-xlsx { background: #dcfce7; color: #166534; }
.rb-fmt-csv { background: #dbeafe; color: #1e40af; }
`
