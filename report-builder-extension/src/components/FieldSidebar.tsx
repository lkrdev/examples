import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ExploreField } from '../looker'
import { toggleGroupedField } from '../columns'
import { FieldPopover, type PopoverState } from './FieldPopover'
import {
  IconCheck,
  IconChevron,
  IconClose,
  IconCollapseRight,
  IconInfo,
  IconSearch,
  IconWarning,
} from './Icons'
import { SelectedColumns } from './SelectedColumns'

interface Props {
  open: boolean
  fields: ExploreField[]
  fieldByName: ReadonlyMap<string, ExploreField>
  selectedFields: string[]
  savedFields: string[]
  hasSchedules: boolean
  busy: boolean
  onChange: React.Dispatch<React.SetStateAction<string[]>>
  onApply: () => void
  onCollapse: () => void
}

function groupByView(fields: ExploreField[]) {
  const views = new Map<string, { ungrouped: ExploreField[]; groups: Map<string, ExploreField[]> }>()
  for (const f of fields) {
    let v = views.get(f.viewLabel)
    if (!v) views.set(f.viewLabel, (v = { ungrouped: [], groups: new Map() }))
    if (f.groupLabel) {
      const list = v.groups.get(f.groupLabel) ?? []
      list.push(f)
      v.groups.set(f.groupLabel, list)
    } else {
      v.ungrouped.push(f)
    }
  }
  return Array.from(views.entries()).sort(([a], [b]) => a.localeCompare(b))
}

export function FieldSidebar({
  open,
  fields,
  fieldByName,
  selectedFields,
  savedFields,
  hasSchedules,
  busy,
  onChange,
  onApply,
  onCollapse,
}: Props) {
  const [query, setQuery] = useState('')
  const [popover, setPopover] = useState<PopoverState | null>(null)
  const scrollRef = useRef<HTMLDivElement | null>(null)

  const selectedSet = useMemo(() => new Set(selectedFields), [selectedFields])
  const normalizedQuery = query.trim().toLowerCase()
  const filteredFields = useMemo(() => {
    if (!normalizedQuery) return fields
    return fields.filter((f) =>
      [f.displayName, f.label, f.viewLabel, f.groupLabel ?? '', f.name, f.description ?? ''].some(
        (part) => part.toLowerCase().includes(normalizedQuery)
      )
    )
  }, [fields, normalizedQuery])

  const views = useMemo(() => groupByView(filteredFields), [filteredFields])
  const unchanged =
    selectedFields.length === savedFields.length &&
    selectedFields.every((f, i) => f === savedFields[i])

  const closePopover = useCallback(() => setPopover(null), [])
  useEffect(() => {
    if (!open) setPopover(null)
  }, [open])

  const toggle = (name: string) =>
    onChange((prev) => toggleGroupedField(prev, name, fieldByName))

  const renderInfoButton = (field: ExploreField) => {
    if (!field.description) return null
    const isActive = popover?.field.name === field.name
    const isPinned = Boolean(isActive && popover?.pinned)
    const showTip = (e: React.SyntheticEvent<HTMLButtonElement>) => {
      if (!popover?.pinned) setPopover({ field, anchor: e.currentTarget, pinned: false })
    }
    const hideTip = () =>
      setPopover((prev) => (prev && !prev.pinned && prev.field.name === field.name ? null : prev))

    return (
      <button
        type="button"
        className="rb-icon-btn rb-info-btn"
        data-active={isActive ? 'true' : undefined}
        data-pinned={isPinned ? 'true' : undefined}
        aria-label={`Description for ${field.label}`}
        aria-expanded={isPinned}
        onMouseEnter={showTip}
        onMouseLeave={hideTip}
        onFocus={showTip}
        onBlur={hideTip}
        onClick={(e) => {
          e.preventDefault()
          e.stopPropagation()
          const anchor = e.currentTarget
          setPopover((prev) =>
            prev?.pinned && prev.field.name === field.name
              ? null
              : { field, anchor, pinned: true }
          )
        }}
      >
        <IconInfo />
      </button>
    )
  }

  const renderFieldRow = (f: ExploreField) => (
    <div key={f.name} className={`rb-field-row ${f.kind === 'measure' ? 'is-meas' : 'is-dim'}`}>
      <label className="rb-field-label" title={f.label}>
        <input
          type="checkbox"
          className="rb-checkbox"
          checked={selectedSet.has(f.name)}
          onChange={() => toggle(f.name)}
          disabled={busy}
        />
        <span className="rb-field-text">{f.displayName}</span>
      </label>
      {renderInfoButton(f)}
    </div>
  )

  return (
    <>
      <aside className={`rb-sidebar${open ? '' : ' is-collapsed'}`} aria-hidden={!open}>
        <div className="rb-sidebar-inner">
          <div className="rb-sidebar-header">
            <div className="rb-sidebar-title">
              <span>Columns</span>
              <span className="rb-badge">{selectedFields.length}</span>
            </div>
            <div className="rb-sidebar-header-actions">
              {hasSchedules && (
                <span
                  className="rb-warn-tip"
                  tabIndex={0}
                  aria-label="Applying these field changes will affect your schedules."
                >
                  <IconWarning />
                  <span role="tooltip" className="rb-warn-tip-bubble">
                    Applying these field changes will affect your schedules.
                  </span>
                </span>
              )}
              <button
                type="button"
                className="rb-btn rb-btn-primary"
                onClick={onApply}
                disabled={busy || selectedFields.length === 0 || unchanged}
                style={{ height: 28, padding: '0 10px', fontSize: 12.5 }}
              >
                <IconCheck />
                Apply
              </button>
              <button
                type="button"
                className="rb-icon-btn"
                onClick={onCollapse}
                aria-label="Collapse columns sidebar"
                title="Collapse sidebar"
              >
                <IconCollapseRight />
              </button>
            </div>
          </div>

          <div ref={scrollRef} className="rb-sidebar-scroll">
            <div className="rb-section-label">
              <span>Selected Columns</span>
              <span style={{ fontWeight: 500, textTransform: 'none', letterSpacing: 0 }}>
                Drag within group
              </span>
            </div>

            <SelectedColumns
              selectedFields={selectedFields}
              fieldByName={fieldByName}
              busy={busy}
              onChange={onChange}
              onRemove={toggle}
              renderInfoButton={renderInfoButton}
            />

            <hr className="rb-divider" />
            <div className="rb-section-label">
              <span>All Fields</span>
            </div>

            <div className="rb-search-wrap">
              <div className="rb-search-box">
                <span className="rb-search-icon">
                  <IconSearch />
                </span>
                <input
                  type="text"
                  className="rb-search-input"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search fields or descriptions…"
                  aria-label="Search fields"
                />
                {query && (
                  <button
                    type="button"
                    className="rb-icon-btn"
                    style={{ width: 20, height: 20 }}
                    onClick={() => setQuery('')}
                    aria-label="Clear search"
                  >
                    <IconClose size={12} />
                  </button>
                )}
              </div>
              <div className="rb-legend">
                <span className="rb-legend-item" style={{ color: 'var(--rb-dim)' }}>
                  <span className="rb-dot rb-dot-dim" />
                  Dimensions
                </span>
                <span className="rb-legend-item" style={{ color: 'var(--rb-meas)' }}>
                  <span className="rb-dot rb-dot-meas" />
                  Measures
                </span>
                {normalizedQuery && (
                  <span style={{ marginLeft: 'auto', color: 'var(--rb-text-muted)' }}>
                    {filteredFields.length} match{filteredFields.length === 1 ? '' : 'es'}
                  </span>
                )}
              </div>
            </div>

            {views.length === 0 ? (
              <div className="rb-empty">
                {normalizedQuery ? `No fields matching "${query.trim()}".` : 'Loading fields…'}
              </div>
            ) : (
              views.map(([viewLabel, { ungrouped, groups }]) => (
                <details
                  key={`${viewLabel}-${normalizedQuery ? 'q' : 'a'}`}
                  className="rb-details"
                  open
                >
                  <summary className="rb-summary">
                    <span className="rb-chevron">
                      <IconChevron />
                    </span>
                    <span>{viewLabel}</span>
                  </summary>
                  <div className="rb-tree-body">
                    {ungrouped.map(renderFieldRow)}
                    {Array.from(groups.entries()).map(([groupLabel, items]) => (
                      <details
                        key={`${groupLabel}-${normalizedQuery ? 'q' : 'a'}`}
                        className="rb-details"
                        open={Boolean(normalizedQuery) || items.some((i) => selectedSet.has(i.name))}
                      >
                        <summary className="rb-summary rb-summary-sub">
                          <span className="rb-chevron">
                            <IconChevron />
                          </span>
                          <span>{groupLabel}</span>
                        </summary>
                        <div className="rb-tree-body">{items.map(renderFieldRow)}</div>
                      </details>
                    ))}
                  </div>
                </details>
              ))
            )}
          </div>
        </div>
      </aside>

      <FieldPopover
        popover={popover}
        scrollContainer={scrollRef.current}
        onClose={closePopover}
      />
    </>
  )
}
