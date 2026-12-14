import { useEffect, useRef, useState } from 'react'
import type { SavedView } from '../looker'
import { IconCheck, IconChevronDown, IconClose, IconCopy, IconPencil, IconTrash } from './Icons'

interface Props {
  views: SavedView[]
  activeId: string
  activeTitle: string
  busy: boolean
  onSelect: (id: string) => void
  onCopy: () => void
  onRename: (id: string, title: string) => Promise<void>
  onRequestDelete: (view: SavedView) => void
}

interface EditTarget {
  id: string
  mode: 'header' | 'row'
  orig: string
}

export function ViewSwitcher({
  views,
  activeId,
  activeTitle,
  busy,
  onSelect,
  onCopy,
  onRename,
  onRequestDelete,
}: Props) {
  const [menuOpen, setMenuOpen] = useState(false)
  const [edit, setEdit] = useState<EditTarget | null>(null)
  const [draft, setDraft] = useState('')
  const editRef = useRef<EditTarget | null>(null)
  const wrapRef = useRef<HTMLDivElement | null>(null)

  const setEditTarget = (next: EditTarget | null) => {
    editRef.current = next
    setEdit(next)
  }

  const startEdit = (id: string, mode: 'header' | 'row', orig: string) => {
    setDraft(orig)
    setEditTarget({ id, mode, orig })
    if (mode === 'header') setMenuOpen(false)
  }

  const commitEdit = async () => {
    const cur = editRef.current
    if (!cur) return
    setEditTarget(null)
    const trimmed = draft.trim()
    if (trimmed && trimmed !== cur.orig) await onRename(cur.id, trimmed)
  }

  useEffect(() => {
    if (!menuOpen) return
    const closeMenu = () => {
      setMenuOpen(false)
      setEditTarget(null)
    }
    const onDown = (e: MouseEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) closeMenu()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeMenu()
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [menuOpen])

  if (views.length === 0) return null

  return (
    <div ref={wrapRef} className="rb-view-bar">
      <div className="rb-view-control">
        {edit?.mode === 'header' ? (
          <input
            type="text"
            className="rb-title-input"
            value={draft}
            autoFocus
            disabled={busy}
            aria-label="Rename dashboard"
            onChange={(e) => setDraft(e.target.value)}
            onBlur={() => void commitEdit()}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void commitEdit()
              if (e.key === 'Escape') setEditTarget(null)
            }}
          />
        ) : (
          <button
            type="button"
            className="rb-title-btn"
            disabled={busy}
            title="Click to rename dashboard"
            onClick={() => startEdit(activeId, 'header', activeTitle)}
          >
            <span className="rb-title-text">{activeTitle}</span>
          </button>
        )}

        <button
          type="button"
          className="rb-view-caret"
          disabled={busy}
          aria-label="Switch saved dashboard view"
          aria-expanded={menuOpen}
          title="Switch, rename, or delete saved views"
          onClick={() => {
            setEditTarget(null)
            setMenuOpen((o) => !o)
          }}
        >
          <IconChevronDown />
        </button>
      </div>

      <button
        type="button"
        className="rb-icon-btn rb-copy-btn"
        disabled={busy}
        aria-label="Copy current dashboard"
        title="Copy current dashboard"
        onClick={onCopy}
      >
        <IconCopy />
      </button>

      {menuOpen && (
        <div role="menu" className="rb-view-menu">
          <div className="rb-view-menu-head">Saved Views ({views.length})</div>
          {views.map((view) => {
            const isActive = view.id === activeId
            const isEditing = edit?.mode === 'row' && edit.id === view.id
            return (
              <div key={view.id} className={`rb-view-item${isActive ? ' is-active' : ''}`}>
                {isEditing ? (
                  <div className="rb-view-edit">
                    <input
                      type="text"
                      className="rb-input"
                      style={{ height: 28, padding: '0 8px', fontSize: 12.5 }}
                      value={draft}
                      autoFocus
                      disabled={busy}
                      onChange={(e) => setDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') void commitEdit()
                        if (e.key === 'Escape') setEditTarget(null)
                      }}
                    />
                    <button
                      type="button"
                      className="rb-icon-btn"
                      style={{ color: 'var(--rb-primary)' }}
                      disabled={busy}
                      aria-label="Save name"
                      onClick={() => void commitEdit()}
                    >
                      <IconCheck />
                    </button>
                    <button
                      type="button"
                      className="rb-icon-btn"
                      disabled={busy}
                      aria-label="Cancel rename"
                      onClick={() => setEditTarget(null)}
                    >
                      <IconClose size={13} />
                    </button>
                  </div>
                ) : (
                  <>
                    <button
                      type="button"
                      role="menuitem"
                      className="rb-view-select"
                      disabled={busy}
                      onClick={() => {
                        setMenuOpen(false)
                        if (!isActive) onSelect(view.id)
                      }}
                    >
                      <span className="rb-view-check">{isActive && <IconCheck />}</span>
                      <span className="rb-view-name">{view.title}</span>
                    </button>
                    <button
                      type="button"
                      className="rb-icon-btn"
                      style={{ width: 24, height: 24 }}
                      disabled={busy}
                      aria-label={`Rename ${view.title}`}
                      title="Rename"
                      onClick={() => startEdit(view.id, 'row', view.title)}
                    >
                      <IconPencil />
                    </button>
                    <button
                      type="button"
                      className="rb-icon-btn"
                      style={{ width: 24, height: 24, color: 'var(--rb-danger)' }}
                      disabled={busy}
                      aria-label={`Delete ${view.title}`}
                      title="Delete"
                      onClick={() => {
                        setMenuOpen(false)
                        onRequestDelete(view)
                      }}
                    >
                      <IconTrash />
                    </button>
                  </>
                )}
              </div>
            )
          })}
        </div>
      )}

      <span className="rb-header-sep" aria-hidden="true" />
    </div>
  )
}
