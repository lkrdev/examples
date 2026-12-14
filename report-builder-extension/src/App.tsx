import { useEffect, useRef, useState } from 'react'
import { connectExtensionHost, LookerExtensionSDK } from '@looker/extension-sdk'
import {
  getEmbedSDK,
  type DashboardEvent,
  type ILookerConnection,
  type PageChangedEvent,
} from '@looker/embed-sdk'
import type { IScheduledPlan, Looker40SDK } from '@looker/sdk'
import { CONFIG } from './config'
import { STYLES } from './styles'
import {
  bootSession,
  deleteViewAndLook,
  ensurePersonalizedUddAndLook,
  escapeFilterValue,
  fetchFilterValues,
  getViewLookIds,
  listSavedViews,
  ok,
  renameViewAndLook,
  resetColumnsKeepingSchedules,
  updateLookColumns,
  type ExploreField,
  type MaterializedView,
  type SavedView,
  type SessionState,
} from './looker'
import {
  createSchedule,
  listSchedules,
  sendTestSchedule,
  type ScheduleDeliveryInput,
} from './schedules'
import { normalizeColumnOrder } from './columns'
import { ConfirmDialog } from './components/ConfirmDialog'
import { FieldSidebar } from './components/FieldSidebar'
import {
  IconAlert,
  IconArrowLeft,
  IconCalendar,
  IconClose,
  IconColumns,
  IconFilter,
  IconReset,
  IconTrash,
} from './components/Icons'
import { SchedulerModal, type ModalStatus } from './components/SchedulerModal'
import { ViewSwitcher } from './components/ViewSwitcher'

const EMBED_THEME_PARAMS = {
  theme: CONFIG.embedThemeName,
  _theme: JSON.stringify(CONFIG.embedTheme),
}
const EMPTY_FIELDS: ReadonlyMap<string, ExploreField> = new Map()
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e))

export function App() {
  const sdkRef = useRef<Looker40SDK | null>(null)
  const connRef = useRef<ILookerConnection | null>(null)
  const embedContainerRef = useRef<HTMLDivElement | null>(null)
  const parentReqRef = useRef(0)

  const [session, setSession] = useState<SessionState | null>(null)
  const [selectedFields, setSelectedFields] = useState<string[]>([])
  const [parentOptions, setParentOptions] = useState<string[]>([])
  const [childOptions, setChildOptions] = useState<string[]>([])
  const [parentValue, setParentValue] = useState('')
  const [childValue, setChildValue] = useState('')
  const [crossFilters, setCrossFilters] = useState<Record<string, string>>({})
  const [schedules, setSchedules] = useState<IScheduledPlan[]>([])
  const [awayFromDashboard, setAwayFromDashboard] = useState(false)
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const [modalOpen, setModalOpen] = useState(false)
  const [modalStatus, setModalStatus] = useState<ModalStatus | null>(null)
  const [resetOpen, setResetOpen] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<{ view: SavedView; scheduleCount: number } | null>(null)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const activeFilters = [
    ...(parentValue ? [{ label: CONFIG.parentFilter.label, value: parentValue }] : []),
    ...(childValue ? [{ label: CONFIG.childFilter.label, value: childValue }] : []),
    ...Object.entries(crossFilters)
      .filter(([, value]) => Boolean(value))
      .map(([label, value]) => ({ label, value })),
  ]

  const applyEmbedFilters = (parent: string, child: string, extra?: Record<string, string>) => {
    const dash = connRef.current?.asDashboardConnection()
    if (!dash) return
    dash.updateFilters({
      ...(extra ?? {}),
      [CONFIG.parentFilter.dashboardFilterName]: parent,
      [CONFIG.childFilter.dashboardFilterName]: child,
    })
    dash.run()
  }

  const buildLoadParams = (parent: string, child: string, extra?: Record<string, string>) => ({
    ...EMBED_THEME_PARAMS,
    ...(extra ?? {}),
    ...(parent ? { [CONFIG.parentFilter.dashboardFilterName]: escapeFilterValue(parent) } : {}),
    ...(child ? { [CONFIG.childFilter.dashboardFilterName]: escapeFilterValue(child) } : {}),
  })

  const bounceLoadDashboard = async (dashboardId: string, parent: string, child: string) => {
    const conn = connRef.current
    if (!conn) return
    // ponytail: bounce through a zero-tile LookML dashboard because /embed/preload does not flush Dashboards Next metadata cache; swap to dashboard:reload once supported.
    await conn.loadDashboard({
      id: CONFIG.blankDashboardId,
      pushHistory: false,
      options: { waitUntilLoaded: true },
      params: EMBED_THEME_PARAMS,
    })
    await conn.loadDashboard({
      id: dashboardId,
      pushHistory: false,
      options: { waitUntilLoaded: true },
      params: buildLoadParams(parent, child, crossFilters),
    })
    setAwayFromDashboard(false)
  }

  const withBusy = async <T,>(
    fn: () => Promise<T>,
    onError: (msg: string) => void = setError
  ): Promise<T | undefined> => {
    setBusy(true)
    if (onError === setError) setError(null)
    else setModalStatus(null)
    try {
      return await fn()
    } catch (e) {
      onError(errMsg(e))
      return undefined
    } finally {
      setBusy(false)
    }
  }

  const setModalErr = (text: string) => setModalStatus({ kind: 'error', text })

  const syncChildOptions = async (sdk: Looker40SDK, s: SessionState, nextParent: string) => {
    const reqId = ++parentReqRef.current
    setChildOptions([])
    if (!nextParent) return
    try {
      const opts = await fetchFilterValues(
        sdk,
        s.model,
        s.view,
        CONFIG.childFilter.exploreField,
        { [CONFIG.parentFilter.exploreField]: nextParent }
      )
      if (parentReqRef.current === reqId) setChildOptions(opts)
    } catch (e) {
      if (parentReqRef.current === reqId) setError(errMsg(e))
    }
  }

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const host = await connectExtensionHost({ chattyTimeout: -1 })
        const sdk = LookerExtensionSDK.createClient(host)
        sdkRef.current = sdk
        getEmbedSDK().init(host.lookerHostData?.hostUrl ?? window.location.origin)

        const initial = await bootSession(sdk)
        const container = embedContainerRef.current
        if (cancelled || !container) return
        setSession(initial)
        setSelectedFields(initial.savedFields)

        const onPageChanged = (event: PageChangedEvent) => {
          const path = (event.page?.url ?? '').split('?')[0]
          setAwayFromDashboard(path === '/embed/explore' || path.startsWith('/embed/explore/'))
        }

        const onFiltersChanged = (event: DashboardEvent) => {
          const all = event.dashboard?.dashboard_filters ?? {}
          const pName = CONFIG.parentFilter.dashboardFilterName
          const cName = CONFIG.childFilter.dashboardFilterName
          if (typeof all[pName] === 'string') setParentValue(all[pName])
          if (typeof all[cName] === 'string') setChildValue(all[cName])
          const extras: Record<string, string> = {}
          for (const [k, v] of Object.entries(all)) {
            if (k !== pName && k !== cName && typeof v === 'string' && v.trim()) extras[k] = v
          }
          setCrossFilters(extras)
        }

        const [conn, parents, existingSchedules] = await Promise.all([
          getEmbedSDK()
            .createDashboardWithId(initial.activeDashboardId)
            .withTheme(CONFIG.embedThemeName)
            .withParams({ _theme: EMBED_THEME_PARAMS._theme })
            .on('page:changed', onPageChanged)
            .on('dashboard:filters:changed', onFiltersChanged)
            .appendTo(container)
            .build()
            .connect({ waitUntilLoaded: true }),
          fetchFilterValues(sdk, initial.model, initial.view, CONFIG.parentFilter.exploreField),
          initial.isPersonalized
            ? listSchedules(sdk, initial.userId, initial.activeDashboardId, initial.lookId)
            : Promise.resolve([]),
        ])
        if (cancelled) return
        connRef.current = conn
        setParentOptions(parents)
        setSchedules(existingSchedules)
      } catch (e) {
        if (!cancelled) setError(errMsg(e))
      } finally {
        if (!cancelled) setBusy(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  const loadUserSchedules = async (sdk: Looker40SDK, s: SessionState) => {
    const list = s.isPersonalized
      ? await listSchedules(sdk, s.userId, s.activeDashboardId, s.lookId)
      : []
    setSchedules(list)
    return list
  }

  const commitView = async (
    s: SessionState,
    res: MaterializedView,
    cols: string[],
    savedViews: SavedView[]
  ): Promise<SessionState> => {
    const next: SessionState = {
      ...s,
      activeDashboardId: res.uddId,
      activeTitle: res.title,
      savedViews,
      isPersonalized: true,
      elementId: res.elementId,
      lookId: res.lookId,
      baseQuery: res.query,
      savedFields: cols,
    }
    setSession(next)
    setSelectedFields(cols)
    await bounceLoadDashboard(res.uddId, parentValue, childValue)
    return next
  }

  const ensurePersonalTarget = async (sdk: Looker40SDK, s: SessionState): Promise<SessionState> => {
    if (s.isPersonalized && s.lookId && !s.activeDashboardId.includes('::')) return s
    const cols = normalizeColumnOrder(
      selectedFields.length > 0 ? selectedFields : s.savedFields,
      s.fieldByName
    )
    const res = await ensurePersonalizedUddAndLook(sdk, s.folderId, s.baseQuery, cols)
    return commitView(s, res, cols, await listSavedViews(sdk))
  }

  const planTarget = (s: SessionState) => ({
    userId: s.userId,
    dashboardId: s.activeDashboardId,
    lookId: s.lookId!,
    parentValue,
    childValue,
    crossFilters,
  })

  const handleParentChange = (nextParent: string) => {
    setParentValue(nextParent)
    setChildValue('')
    applyEmbedFilters(nextParent, '')
    if (sdkRef.current && session) void syncChildOptions(sdkRef.current, session, nextParent)
  }

  const handleChildChange = (nextChild: string) => {
    setChildValue(nextChild)
    applyEmbedFilters(parentValue, nextChild)
  }

  const handleClearCrossFilter = (key: string) => {
    const next = { ...crossFilters }
    delete next[key]
    setCrossFilters(next)
    applyEmbedFilters(parentValue, childValue, { [key]: '' })
  }

  const handleApplyColumns = () => {
    const sdk = sdkRef.current
    if (!sdk || !session || busy) return
    void withBusy(async () => {
      const ordered = normalizeColumnOrder(selectedFields, session.fieldByName)
      const res = await updateLookColumns(sdk, session, ordered)
      const savedViews = session.isPersonalized ? session.savedViews : await listSavedViews(sdk)
      await commitView(session, res, ordered, savedViews)
    })
  }

  const handleSwitchView = (dashboardId: string) => {
    const sdk = sdkRef.current
    if (!sdk || busy) return
    void withBusy(async () => {
      const next = await bootSession(sdk, dashboardId)
      setSession(next)
      setSelectedFields(next.savedFields)
      await Promise.all([
        loadUserSchedules(sdk, next),
        bounceLoadDashboard(next.activeDashboardId, parentValue, childValue),
      ])
    })
  }

  const handleCopyView = () => {
    const sdk = sdkRef.current
    if (!sdk || !session || busy) return
    void withBusy(async () => {
      const cols = normalizeColumnOrder(
        selectedFields.length > 0 ? selectedFields : session.savedFields,
        session.fieldByName
      )
      const res = await ensurePersonalizedUddAndLook(
        sdk,
        session.folderId,
        session.baseQuery,
        cols,
        `${session.activeTitle} (Copy)`
      )
      setSchedules([])
      await commitView(session, res, cols, await listSavedViews(sdk))
    })
  }

  const handleRenameView = async (dashboardId: string, title: string) => {
    const sdk = sdkRef.current
    if (!sdk || !session || busy) return
    await withBusy(async () => {
      const saved = await renameViewAndLook(sdk, dashboardId, title)
      setSession({
        ...session,
        activeTitle: session.activeDashboardId === dashboardId ? saved : session.activeTitle,
        savedViews: session.savedViews.map((v) =>
          v.id === dashboardId ? { ...v, title: saved } : v
        ),
      })
    })
  }

  const handleRequestDeleteView = (view: SavedView) => {
    const sdk = sdkRef.current
    if (!sdk || !session || busy) return
    void withBusy(async () => {
      const lookIds = await getViewLookIds(sdk, view.id)
      const plans = await listSchedules(sdk, session.userId, view.id, lookIds[0] ?? null)
      setDeleteTarget({ view, scheduleCount: plans.length })
    })
  }

  const handleConfirmDeleteView = () => {
    const sdk = sdkRef.current
    if (!sdk || !session || !deleteTarget || busy) return
    const targetId = deleteTarget.view.id
    void withBusy(async () => {
      await deleteViewAndLook(sdk, session.userId, targetId)
      const remaining = session.savedViews.filter((v) => v.id !== targetId)
      const nextPreferred =
        session.activeDashboardId === targetId ? remaining[0]?.id : session.activeDashboardId
      const next = await bootSession(sdk, nextPreferred)
      setDeleteTarget(null)
      setSession(next)
      setSelectedFields(next.savedFields)
      await loadUserSchedules(sdk, next)
      if (session.activeDashboardId === targetId) {
        await bounceLoadDashboard(next.activeDashboardId, parentValue, childValue)
      }
    })
  }

  const handleOpenSchedules = () => {
    const sdk = sdkRef.current
    if (!sdk || !session) return
    setModalStatus(null)
    setModalOpen(true)
    if (!session.isPersonalized) {
      setSchedules([])
      return
    }
    void withBusy(() => loadUserSchedules(sdk, session), setModalErr)
  }

  const handleCreateSchedule = async (input: ScheduleDeliveryInput & { crontab: string }) => {
    const sdk = sdkRef.current
    if (!sdk || !session) return false
    const created = await withBusy(async () => {
      const cur = await ensurePersonalTarget(sdk, session)
      await createSchedule(sdk, { ...planTarget(cur), ...input })
      await loadUserSchedules(sdk, cur)
      return true
    }, setModalErr)
    return created === true
  }

  const handleSendTest = async (input: ScheduleDeliveryInput) => {
    const sdk = sdkRef.current
    if (!sdk || !session) return
    await withBusy(async () => {
      const cur = await ensurePersonalTarget(sdk, session)
      await sendTestSchedule(sdk, { ...planTarget(cur), ...input })
      setModalStatus({ kind: 'notice', text: `Test ${input.format} sent to ${input.emails.join(', ')}.` })
    }, setModalErr)
  }

  const handleDeleteSchedule = async (planId: string) => {
    const sdk = sdkRef.current
    if (!sdk || !session) return
    await withBusy(async () => {
      await ok(sdk.delete_scheduled_plan(planId))
      await loadUserSchedules(sdk, session)
    }, setModalErr)
  }

  const handleOpenReset = () => {
    const sdk = sdkRef.current
    if (!sdk || !session?.isPersonalized || busy) return
    void withBusy(async () => {
      await loadUserSchedules(sdk, session)
      setResetOpen(true)
    })
  }

  const handleResetConfirm = () => {
    const sdk = sdkRef.current
    if (!sdk || !session?.lookId || busy) return
    void withBusy(async () => {
      const nextQuery = await resetColumnsKeepingSchedules(sdk, session.lookId!)
      const defaults = normalizeColumnOrder([...(nextQuery.fields ?? [])], session.fieldByName)
      setSession({ ...session, baseQuery: nextQuery, savedFields: defaults })
      setSelectedFields(defaults)
      setResetOpen(false)
      await bounceLoadDashboard(session.activeDashboardId, parentValue, childValue)
    })
  }

  const handleBackToDashboard = () => {
    const conn = connRef.current
    if (!conn || !session || busy) return
    void withBusy(async () => {
      await conn.loadDashboard({
        id: session.activeDashboardId,
        pushHistory: false,
        options: { waitUntilLoaded: true },
        params: buildLoadParams(parentValue, childValue, crossFilters),
      })
      setAwayFromDashboard(false)
    })
  }

  const renderFilterSelect = (
    label: string,
    value: string,
    options: string[],
    onChange: (val: string) => void,
    disabled: boolean
  ) => (
    <label className="rb-filter-group">
      <span className="rb-filter-label">{label}</span>
      <select
        className="rb-select"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        disabled={disabled}
      >
        <option value="">All</option>
        {options.map((v) => (
          <option key={v} value={v}>
            {v}
          </option>
        ))}
      </select>
    </label>
  )

  return (
    <div className="rb-shell">
      <style>{STYLES}</style>

      <header className="rb-header">
        {session && (
          <ViewSwitcher
            views={session.savedViews}
            activeId={session.activeDashboardId}
            activeTitle={session.activeTitle}
            busy={busy}
            onSelect={handleSwitchView}
            onCopy={handleCopyView}
            onRename={handleRenameView}
            onRequestDelete={handleRequestDeleteView}
          />
        )}

        <div className="rb-filters">
          <span className="rb-filter-icon" aria-hidden="true">
            <IconFilter />
          </span>
          {renderFilterSelect(
            CONFIG.parentFilter.label,
            parentValue,
            parentOptions,
            handleParentChange,
            busy || !session
          )}
          {parentValue !== '' &&
            renderFilterSelect(
              CONFIG.childFilter.label,
              childValue,
              childOptions,
              handleChildChange,
              busy
            )}
          {Object.entries(crossFilters).map(([k, v]) => (
            <span key={k} className="rb-xfilter-pill">
              <span>
                <strong>{k}:</strong> {v}
              </span>
              <button
                type="button"
                className="rb-icon-btn"
                style={{ width: 18, height: 18, color: 'inherit' }}
                onClick={() => handleClearCrossFilter(k)}
                aria-label={`Clear filter ${k}`}
              >
                <IconClose size={11} />
              </button>
            </span>
          ))}
        </div>

        <div className="rb-actions">
          {awayFromDashboard && (
            <button
              type="button"
              className="rb-link-btn"
              onClick={handleBackToDashboard}
              disabled={busy}
            >
              <IconArrowLeft />
              Go back to dashboard
            </button>
          )}
          <button
            type="button"
            className="rb-btn"
            onClick={handleOpenSchedules}
            disabled={busy || !session}
          >
            <IconCalendar />
            Schedule
          </button>
          {session?.isPersonalized && (
            <button
              type="button"
              className="rb-btn rb-btn-danger"
              onClick={handleOpenReset}
              disabled={busy}
            >
              <IconReset />
              Reset
            </button>
          )}
          <button
            type="button"
            className={`rb-btn${sidebarOpen ? ' rb-btn-active' : ''}`}
            onClick={() => setSidebarOpen((o) => !o)}
            aria-expanded={sidebarOpen}
          >
            <IconColumns />
            Columns
            <span className="rb-badge">{selectedFields.length}</span>
          </button>
        </div>
      </header>

      {error && (
        <div role="alert" className="rb-alert">
          <span className="rb-alert-text">
            <IconAlert />
            <span>{error}</span>
          </span>
          <button
            type="button"
            className="rb-icon-btn"
            style={{ color: 'var(--rb-danger)' }}
            onClick={() => setError(null)}
            aria-label="Dismiss error"
          >
            <IconClose size={14} />
          </button>
        </div>
      )}

      <main className="rb-main">
        <div ref={embedContainerRef} className="rb-embed-host" />
        <FieldSidebar
          open={sidebarOpen}
          fields={session?.fields ?? []}
          fieldByName={session?.fieldByName ?? EMPTY_FIELDS}
          selectedFields={selectedFields}
          savedFields={session?.savedFields ?? []}
          hasSchedules={schedules.length > 0}
          busy={busy}
          onChange={setSelectedFields}
          onApply={handleApplyColumns}
          onCollapse={() => setSidebarOpen(false)}
        />
      </main>

      <SchedulerModal
        open={modalOpen}
        busy={busy}
        status={modalStatus}
        activeFilters={activeFilters}
        schedules={schedules}
        onClose={() => setModalOpen(false)}
        onCreate={handleCreateSchedule}
        onSendTest={handleSendTest}
        onDelete={handleDeleteSchedule}
      />

      <ConfirmDialog
        open={resetOpen}
        busy={busy}
        title="Reset Report"
        icon={<IconReset />}
        confirmLabel="Reset Report"
        busyLabel="Resetting…"
        body={
          <>
            Restore this report to its default columns?
            {schedules.length > 0 && (
              <>
                {' '}
                Your <strong>{schedules.length}</strong> active schedule
                {schedules.length === 1 ? '' : 's'} will remain active using the default columns.
              </>
            )}
          </>
        }
        onClose={() => setResetOpen(false)}
        onConfirm={handleResetConfirm}
      />

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        busy={busy}
        danger
        title="Delete Saved View"
        icon={<IconTrash />}
        confirmLabel="Delete"
        busyLabel="Deleting…"
        body={
          deleteTarget && (
            <>
              Delete <strong>{deleteTarget.view.title}</strong> and its associated Look?
              {deleteTarget.scheduleCount > 0 && (
                <>
                  {' '}
                  This will also delete <strong>{deleteTarget.scheduleCount}</strong> active
                  schedule{deleteTarget.scheduleCount === 1 ? '' : 's'}.
                </>
              )}
            </>
          )
        }
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleConfirmDeleteView}
      />
    </div>
  )
}
