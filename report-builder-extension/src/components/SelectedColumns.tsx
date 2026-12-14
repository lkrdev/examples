import { useRef, useState } from 'react'
import type { ExploreField, FieldKind } from '../looker'
import { partitionSelected, reorderWithinKindByName } from '../columns'
import { IconClose, IconGrip } from './Icons'

interface Props {
  selectedFields: string[]
  fieldByName: ReadonlyMap<string, ExploreField>
  busy: boolean
  onChange: React.Dispatch<React.SetStateAction<string[]>>
  onRemove: (name: string) => void
  renderInfoButton: (field: ExploreField) => React.ReactNode
}

export function SelectedColumns({
  selectedFields,
  fieldByName,
  busy,
  onChange,
  onRemove,
  renderInfoButton,
}: Props) {
  const dragRef = useRef<{ kind: FieldKind; name: string } | null>(null)
  const [draggingName, setDraggingName] = useState<string | null>(null)
  const [dragOverName, setDragOverName] = useState<string | null>(null)

  const { dimensions, measures } = partitionSelected(selectedFields, fieldByName)

  const handleDragStart = (e: React.DragEvent, name: string, kind: FieldKind) => {
    dragRef.current = { kind, name }
    setDraggingName(name)
    e.dataTransfer.effectAllowed = 'move'
    // Required for HTML5 DnD inside sandboxed Looker extension iframes.
    e.dataTransfer.setData('text/plain', name)
  }

  const handleDragOver = (e: React.DragEvent, targetName: string, targetKind: FieldKind) => {
    const active = dragRef.current
    if (!active || active.kind !== targetKind) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
    if (active.name === targetName) return
    const draggedName = active.name
    onChange((prev) =>
      reorderWithinKindByName(prev, targetKind, draggedName, targetName, fieldByName)
    )
    setDragOverName(targetName)
  }

  const handleDragEnd = () => {
    dragRef.current = null
    setDraggingName(null)
    setDragOverName(null)
  }

  const handleDrop = (e: React.DragEvent, targetKind: FieldKind) => {
    if (dragRef.current?.kind === targetKind) e.preventDefault()
    handleDragEnd()
  }

  const renderGroup = (kind: FieldKind, names: string[], heading: string) => {
    if (names.length === 0) return null
    const kindClass = kind === 'measure' ? 'is-meas' : 'is-dim'
    return (
      <div className="rb-selected-group">
        <div className={`rb-selected-subhead ${kindClass}`}>
          <span className={`rb-dot ${kind === 'measure' ? 'rb-dot-meas' : 'rb-dot-dim'}`} />
          <span>{heading}</span>
        </div>
        {names.map((name) => {
          const field = fieldByName.get(name)
          const isDragging = draggingName === name
          const isDragOver = dragOverName === name && draggingName !== name
          return (
            <div
              key={name}
              draggable={!busy}
              onDragStart={(e) => handleDragStart(e, name, kind)}
              onDragOver={(e) => handleDragOver(e, name, kind)}
              onDrop={(e) => handleDrop(e, kind)}
              onDragEnd={handleDragEnd}
              className={`rb-chip ${kindClass}${isDragging ? ' is-dragging' : ''}${isDragOver ? ' is-drag-over' : ''}`}
              title={field?.label ?? name}
            >
              <span className="rb-grip" aria-hidden="true">
                <IconGrip />
              </span>
              <span className="rb-chip-label">{field?.label ?? name}</span>
              {field && renderInfoButton(field)}
              <button
                type="button"
                className="rb-icon-btn"
                style={{ width: 20, height: 20 }}
                aria-label={`Remove ${field?.label ?? name}`}
                onClick={() => onRemove(name)}
                disabled={busy}
              >
                <IconClose size={12} />
              </button>
            </div>
          )
        })}
      </div>
    )
  }

  if (selectedFields.length === 0) {
    return <div className="rb-empty">Select at least one column below.</div>
  }

  return (
    <div className="rb-selected-list">
      {renderGroup('dimension', dimensions, 'Dimensions')}
      {renderGroup('measure', measures, 'Measures')}
    </div>
  )
}
