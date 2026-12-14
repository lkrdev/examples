import { useEffect, useRef, useState } from 'react'
import type { ExploreField } from '../looker'
import { IconClose } from './Icons'

export interface PopoverState {
  field: ExploreField
  anchor: HTMLElement
  pinned: boolean
}

interface Props {
  popover: PopoverState | null
  scrollContainer: HTMLElement | null
  onClose: () => void
}

const POPOVER_WIDTH = 280
const POPOVER_GAP = 10

function computeStyle(anchor: HTMLElement): React.CSSProperties {
  const rect = anchor.getBoundingClientRect()
  const left =
    rect.left >= POPOVER_WIDTH + POPOVER_GAP + 8
      ? rect.left - POPOVER_WIDTH - POPOVER_GAP
      : Math.max(8, window.innerWidth - POPOVER_WIDTH - 12)
  const top = Math.min(Math.max(8, rect.top - 8), Math.max(8, window.innerHeight - 160))
  return { top, left }
}

export function FieldPopover({ popover, scrollContainer, onClose }: Props) {
  const popoverRef = useRef<HTMLDivElement | null>(null)
  const [, setTick] = useState(0)

  useEffect(() => {
    if (!popover?.pinned) return
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node
      if (popoverRef.current?.contains(target) || popover.anchor.contains(target)) return
      onClose()
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [popover, onClose])

  useEffect(() => {
    if (!scrollContainer || !popover) return
    const onScroll = () => {
      const r = popover.anchor.getBoundingClientRect()
      const sr = scrollContainer.getBoundingClientRect()
      if (r.bottom < sr.top || r.top > sr.bottom) onClose()
      else setTick((n) => n + 1)
    }
    scrollContainer.addEventListener('scroll', onScroll, { passive: true })
    return () => scrollContainer.removeEventListener('scroll', onScroll)
  }, [scrollContainer, popover, onClose])

  if (!popover) return null

  return (
    <div
      ref={popoverRef}
      role={popover.pinned ? 'dialog' : 'tooltip'}
      className={`rb-popover${popover.pinned ? '' : ' is-tooltip'}`}
      style={computeStyle(popover.anchor)}
    >
      <div className="rb-popover-head">
        <div>
          <span
            className={`rb-popover-kind ${popover.field.kind === 'measure' ? 'is-meas' : 'is-dim'}`}
          >
            {popover.field.kind}
          </span>
          <div className="rb-popover-title">{popover.field.label}</div>
        </div>
        {popover.pinned && (
          <button
            type="button"
            className="rb-icon-btn"
            style={{ width: 22, height: 22 }}
            onClick={onClose}
            aria-label="Close description"
          >
            <IconClose size={13} />
          </button>
        )}
      </div>
      <div className="rb-popover-desc">{popover.field.description}</div>
      {!popover.pinned && <div className="rb-popover-hint">Click icon to pin</div>}
    </div>
  )
}
