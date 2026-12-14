import { useEffect, useRef } from 'react'

interface Props {
  open: boolean
  busy: boolean
  title: string
  icon: React.ReactNode
  body: React.ReactNode
  confirmLabel: string
  busyLabel?: string
  danger?: boolean
  onClose: () => void
  onConfirm: () => void
}

export function ConfirmDialog({
  open,
  busy,
  title,
  icon,
  body,
  confirmLabel,
  busyLabel = 'Working…',
  danger = false,
  onClose,
  onConfirm,
}: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    const el = dialogRef.current
    if (!el) return
    if (open && !el.open) el.showModal()
    else if (!open && el.open) el.close()
  }, [open])

  return (
    <dialog ref={dialogRef} onClose={onClose} className="rb-dialog" style={{ width: 420 }}>
      <div className="rb-dialog-head">
        <h3 className="rb-dialog-title">
          {icon}
          {title}
        </h3>
      </div>

      <div className="rb-dialog-body">
        <p className="rb-dialog-copy">{body}</p>
        <div className="rb-dialog-footer">
          <button type="button" className="rb-btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button
            type="button"
            className={`rb-btn ${danger ? 'rb-btn-danger-solid' : 'rb-btn-primary'}`}
            onClick={onConfirm}
            disabled={busy}
          >
            {busy ? busyLabel : confirmLabel}
          </button>
        </div>
      </div>
    </dialog>
  )
}
