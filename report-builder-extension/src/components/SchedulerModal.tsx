import { useEffect, useRef, useState } from 'react'
import type { IScheduledPlan } from '@looker/sdk'
import { buildCron, DAYS_OF_WEEK, describeCron, type Cadence } from '../cron'
import {
  parseFiltersString,
  type ScheduleDeliveryInput,
  type ScheduleFormat,
} from '../schedules'
import { IconAlert, IconCalendar, IconClose, IconFilter, IconSend, IconTrash } from './Icons'

export interface ModalStatus {
  kind: 'error' | 'notice'
  text: string
}

interface Props {
  open: boolean
  busy: boolean
  status: ModalStatus | null
  activeFilters: Array<{ label: string; value: string }>
  schedules: IScheduledPlan[]
  onClose: () => void
  onCreate: (input: ScheduleDeliveryInput & { crontab: string }) => Promise<boolean>
  onSendTest: (input: ScheduleDeliveryInput) => Promise<void>
  onDelete: (planId: string) => Promise<void>
}

const DAYS_OF_MONTH = Array.from({ length: 31 }, (_, i) => i + 1)

function formatBadge(plan: IScheduledPlan): { label: string; cls: string } {
  const fmt = plan.scheduled_plan_destination?.[0]?.format ?? ''
  if (fmt.includes('pdf')) return { label: 'PDF', cls: 'rb-fmt rb-fmt-pdf' }
  if (fmt === 'xlsx') return { label: 'XLSX', cls: 'rb-fmt rb-fmt-xlsx' }
  return { label: fmt.toUpperCase() || 'FILE', cls: 'rb-fmt rb-fmt-csv' }
}

export function SchedulerModal({
  open,
  busy,
  status,
  activeFilters,
  schedules,
  onClose,
  onCreate,
  onSendTest,
  onDelete,
}: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const [emailsText, setEmailsText] = useState('')
  const [subject, setSubject] = useState('')
  const [message, setMessage] = useState('')
  const [format, setFormat] = useState<ScheduleFormat>('PDF')
  const [cadence, setCadence] = useState<Cadence>('weekly')
  const [dayOfWeek, setDayOfWeek] = useState(1)
  const [dayOfMonth, setDayOfMonth] = useState(1)
  const [time, setTime] = useState('08:00')
  const [showFilters, setShowFilters] = useState(true)

  useEffect(() => {
    const el = dialogRef.current
    if (!el) return
    if (open && !el.open) el.showModal()
    else if (!open && el.open) el.close()
  }, [open])

  const emails = emailsText
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)

  const canSubmit = !busy && emails.length > 0 && subject.trim().length > 0
  const delivery = (): ScheduleDeliveryInput => ({
    emails,
    subject: subject.trim(),
    message: message.trim(),
    format,
  })

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!canSubmit) return
    const crontab = buildCron({ cadence, time, dayOfWeek, dayOfMonth })
    if (await onCreate({ ...delivery(), crontab })) {
      setEmailsText('')
      setSubject('')
      setMessage('')
    }
  }

  return (
    <dialog ref={dialogRef} onClose={onClose} className="rb-dialog">
      <div className="rb-dialog-head">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <h3 className="rb-dialog-title">
            <IconCalendar size={16} />
            Scheduled Deliveries
          </h3>
          <button
            type="button"
            className={`rb-filter-toggle${activeFilters.length > 0 ? ' has-filters' : ''}`}
            onClick={() => setShowFilters((s) => !s)}
            aria-expanded={showFilters}
            title="Show/hide applied filters"
          >
            <IconFilter />
            <span>{activeFilters.length}</span>
          </button>
        </div>
        <button
          type="button"
          className="rb-icon-btn"
          onClick={onClose}
          disabled={busy}
          aria-label="Close modal"
        >
          <IconClose size={16} />
        </button>
      </div>

      {showFilters && (
        <div className="rb-modal-filters">
          <span className="rb-modal-filters-label">Applied filters:</span>
          {activeFilters.length === 0 ? (
            <span className="rb-modal-filters-none">None (all data)</span>
          ) : (
            activeFilters.map((f) => (
              <span key={f.label} className="rb-filter-chip">
                <strong>{f.label}:</strong> {f.value}
              </span>
            ))
          )}
        </div>
      )}

      <div className="rb-dialog-body">
        {status?.kind === 'error' && (
          <div role="alert" className="rb-inline-alert">
            <IconAlert />
            <span>{status.text}</span>
          </div>
        )}
        {status?.kind === 'notice' && (
          <div role="status" className="rb-inline-notice">
            <span>{status.text}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="rb-form">
          <label className="rb-form-field">
            Emails (comma-separated)
            <input
              type="text"
              className="rb-input"
              value={emailsText}
              onChange={(e) => setEmailsText(e.target.value)}
              placeholder="alice@example.com, bob@example.com"
              disabled={busy}
            />
          </label>

          <label className="rb-form-field">
            Subject
            <input
              type="text"
              className="rb-input"
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              placeholder="Weekly Report"
              disabled={busy}
            />
          </label>

          <label className="rb-form-field">
            Message (optional)
            <textarea
              rows={2}
              className="rb-textarea"
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              disabled={busy}
            />
          </label>

          <div className="rb-cron-row">
            <label className="rb-form-field" style={{ flex: 1 }}>
              Frequency
              <select
                className="rb-select rb-select-full"
                value={cadence}
                onChange={(e) => setCadence(e.target.value as Cadence)}
                disabled={busy}
              >
                <option value="daily">Daily</option>
                <option value="weekly">Weekly</option>
                <option value="monthly">Monthly</option>
              </select>
            </label>

            {cadence === 'weekly' && (
              <label className="rb-form-field" style={{ flex: 1 }}>
                Day of week
                <select
                  className="rb-select rb-select-full"
                  value={dayOfWeek}
                  onChange={(e) => setDayOfWeek(Number(e.target.value))}
                  disabled={busy}
                >
                  {DAYS_OF_WEEK.map((label, value) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
            )}

            {cadence === 'monthly' && (
              <label className="rb-form-field" style={{ flex: 1 }}>
                Day of month
                <select
                  className="rb-select rb-select-full"
                  value={dayOfMonth}
                  onChange={(e) => setDayOfMonth(Number(e.target.value))}
                  disabled={busy}
                >
                  {DAYS_OF_MONTH.map((day) => (
                    <option key={day} value={day}>
                      Day {day}
                    </option>
                  ))}
                </select>
              </label>
            )}

            <label className="rb-form-field" style={{ width: 112 }}>
              Time
              <input
                type="time"
                className="rb-input"
                style={{ height: 36, padding: '0 8px' }}
                value={time}
                onChange={(e) => setTime(e.target.value)}
                disabled={busy}
              />
            </label>
          </div>

          <label className="rb-form-field">
            Format
            <select
              className="rb-select rb-select-full"
              value={format}
              onChange={(e) => setFormat(e.target.value as ScheduleFormat)}
              disabled={busy}
            >
              <option value="PDF">PDF (Dashboard — full tables)</option>
              <option value="XLSX">XLSX (All rows, single file)</option>
              <option value="CSV">CSV (All rows, single file)</option>
            </select>
          </label>

          <div className="rb-form-actions">
            <button
              type="button"
              className="rb-btn"
              disabled={!canSubmit}
              onClick={() => void onSendTest(delivery())}
            >
              <IconSend />
              Send Test
            </button>
            <button
              type="submit"
              className="rb-btn rb-btn-primary"
              style={{ flex: 1 }}
              disabled={!canSubmit}
            >
              {busy ? 'Saving…' : 'Create Schedule'}
            </button>
          </div>
        </form>

        <hr className="rb-divider" style={{ margin: '16px 0' }} />

        <div className="rb-section-label">
          <span>Existing Schedules</span>
          <span className="rb-badge">{schedules.length}</span>
        </div>
        {schedules.length === 0 ? (
          <div className="rb-empty">No active schedules yet.</div>
        ) : (
          <ul className="rb-sched-list">
            {schedules.map((plan) => {
              const badge = formatBadge(plan)
              const cadenceLabel = describeCron(plan.crontab)
              const planFilters = parseFiltersString(plan.filters_string)
              return (
                <li key={plan.id} className="rb-sched-item">
                  <div style={{ minWidth: 0 }}>
                    <div>
                      <strong>{plan.name || 'Untitled'}</strong>
                      <span className={badge.cls}>{badge.label}</span>
                      {cadenceLabel && <span className="rb-sched-cadence">{cadenceLabel}</span>}
                    </div>
                    <div className="rb-sched-emails">
                      {(plan.scheduled_plan_destination ?? [])
                        .map((d) => d.address)
                        .filter(Boolean)
                        .join(', ')}
                    </div>
                    {planFilters.length > 0 && (
                      <div className="rb-sched-filters">
                        {planFilters.map((f) => (
                          <span key={f.label} className="rb-filter-chip">
                            <strong>{f.label}:</strong> {f.value}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    className="rb-icon-btn"
                    style={{ color: 'var(--rb-danger)' }}
                    disabled={busy}
                    aria-label={`Delete schedule ${plan.name || plan.id}`}
                    title="Delete schedule"
                    onClick={() => plan.id && onDelete(String(plan.id))}
                  >
                    <IconTrash />
                  </button>
                </li>
              )
            })}
          </ul>
        )}
      </div>
    </dialog>
  )
}
