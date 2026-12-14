import type {
  IDashboard,
  IDashboardElement,
  ILookmlModelExploreField,
  IQuery,
  IWriteQuery,
  Looker40SDK,
} from '@looker/sdk'
import { CONFIG } from './config'
import { normalizeColumnOrder } from './columns'

export type FieldKind = 'dimension' | 'measure'

export interface ExploreField {
  name: string
  kind: FieldKind
  label: string
  viewLabel: string
  groupLabel: string | null
  displayName: string
  description: string | null
}

export interface SavedView {
  id: string
  title: string
}

export interface MaterializedView {
  uddId: string
  title: string
  elementId: string
  lookId: string
  query: IQuery
}

export interface SessionState {
  userId: string
  folderId: string
  activeDashboardId: string
  activeTitle: string
  savedViews: SavedView[]
  isPersonalized: boolean
  elementId: string
  lookId: string | null
  model: string
  view: string
  baseQuery: IQuery
  savedFields: string[]
  fields: ExploreField[]
  fieldByName: ReadonlyMap<string, ExploreField>
}

interface LookerSdkError {
  message?: string | null
  errors?: Array<{ field?: string | null; message?: string | null }> | null
}

export async function ok<T>(
  promise: Promise<{ ok: true; value: T } | { ok: false; error: LookerSdkError }>
): Promise<T> {
  const res = await promise
  if (res.ok) return res.value
  const details = (res.error?.errors ?? [])
    .map((e) => (e.field ? `${e.field}: ${e.message ?? 'invalid'}` : e.message ?? ''))
    .filter(Boolean)
  const base = res.error?.message || 'Looker API request failed'
  throw new Error(details.length > 0 ? `${base} — ${details.join('; ')}` : base)
}

export const escapeFilterValue = (v: string): string =>
  v.trim() === '' ? '' : v.replace(/,/g, '^,')

export function buildFiltersString(map: Record<string, string>): string | undefined {
  const entries = Object.entries(map).filter(([, v]) => v.trim() !== '')
  return entries.length > 0 ? '?' + new URLSearchParams(entries).toString() : undefined
}

function sanitizeQuery(base: IQuery, fields: string[]): Partial<IWriteQuery> {
  const fieldSet = new Set(fields)
  const vis = base.vis_config
    ? Object.fromEntries(Object.entries(base.vis_config).filter(([k]) => k !== 'column_order'))
    : undefined
  return {
    model: base.model,
    view: base.view,
    fields,
    sorts: (base.sorts ?? []).filter((s) => fieldSet.has(s.split(' ')[0])),
    ...(base.limit != null && { limit: base.limit }),
    ...(base.column_limit != null && { column_limit: base.column_limit }),
    ...(base.total != null && { total: base.total }),
    ...(base.row_total != null && { row_total: base.row_total }),
    ...(vis && { vis_config: vis }),
    ...(base.filters != null && { filters: base.filters }),
    ...(base.filter_expression != null && { filter_expression: base.filter_expression }),
    ...(base.dynamic_fields != null && { dynamic_fields: base.dynamic_fields }),
  }
}

function findTableElement(dash: IDashboard): { element: IDashboardElement; query: IQuery } {
  for (const el of dash.dashboard_elements ?? []) {
    const query = el.look?.query ?? el.query ?? el.result_maker?.query
    if (query) return { element: el, query }
  }
  throw new Error(`No query element found on dashboard ${dash.id}`)
}

function mapFields(kind: FieldKind, raw?: ILookmlModelExploreField[] | null): ExploreField[] {
  return (raw ?? [])
    .filter((f) => f.hidden !== true && f.name)
    .map((f) => ({
      name: f.name!,
      kind,
      label: f.label || f.name!,
      viewLabel: f.view_label || 'Other',
      groupLabel: f.field_group_label || null,
      displayName: f.field_group_variant || f.label_short || f.label || f.name!,
      description: f.description?.trim() || null,
    }))
}

export async function listSavedViews(sdk: Looker40SDK): Promise<SavedView[]> {
  const personalDashboards = await ok(sdk.folder_dashboards('personal', 'id,title,lookml_link_id'))
  return personalDashboards
    .filter((d) => d.lookml_link_id === CONFIG.lookmlDashboardId && d.id)
    .map((d) => ({ id: String(d.id), title: d.title || 'Untitled Report' }))
}

export async function bootSession(
  sdk: Looker40SDK,
  preferredDashboardId?: string
): Promise<SessionState> {
  const [user, savedViews] = await Promise.all([
    ok(sdk.me('id,personal_folder_id,home_folder_id')),
    listSavedViews(sdk),
  ])
  const matched =
    (preferredDashboardId ? savedViews.find((v) => v.id === preferredDashboardId) : undefined) ??
    savedViews[0]
  const activeDashboardId = matched?.id ?? CONFIG.lookmlDashboardId

  const dash = await ok(sdk.dashboard(activeDashboardId))
  const { element, query } = findTableElement(dash)
  const explore = await ok(
    sdk.lookml_model_explore({
      lookml_model_name: query.model,
      explore_name: query.view,
      fields:
        'fields(dimensions(name,label,label_short,view_label,field_group_label,field_group_variant,description,hidden),measures(name,label,label_short,view_label,field_group_label,field_group_variant,description,hidden))',
    })
  )

  const fields = [
    ...mapFields('dimension', explore.fields?.dimensions),
    ...mapFields('measure', explore.fields?.measures),
  ]
  const fieldByName = new Map(fields.map((f) => [f.name, f] as const))

  return {
    userId: String(user.id ?? ''),
    folderId: String(user.personal_folder_id ?? user.home_folder_id ?? ''),
    activeDashboardId,
    activeTitle: dash.title || matched?.title || 'Report Builder',
    savedViews,
    isPersonalized: Boolean(matched),
    elementId: String(element.id ?? ''),
    lookId: element.look_id ? String(element.look_id) : null,
    model: query.model,
    view: query.view,
    baseQuery: query,
    savedFields: normalizeColumnOrder([...(query.fields ?? [])], fieldByName),
    fields,
    fieldByName,
  }
}

export async function fetchFilterValues(
  sdk: Looker40SDK,
  model: string,
  view: string,
  field: string,
  filters?: Record<string, string>
): Promise<string[]> {
  // ponytail: capped at 500 distinct values via inline query; switch to model_fieldname_suggestions if cardinality exceeds 500.
  const raw = await ok(
    sdk.run_inline_query({
      result_format: 'json',
      body: {
        model,
        view,
        fields: [field],
        sorts: [`${field} asc`],
        limit: '500',
        ...(filters && Object.keys(filters).length > 0 ? { filters } : {}),
      },
    })
  )
  const rows: Record<string, unknown>[] =
    typeof raw === 'string'
      ? (JSON.parse(raw) as Record<string, unknown>[])
      : (raw as unknown as Record<string, unknown>[])
  return rows
    .map((r) => r[field])
    .filter((v): v is string | number => v != null && String(v).trim() !== '')
    .map(String)
}

export async function ensurePersonalizedUddAndLook(
  sdk: Looker40SDK,
  folderId: string,
  baseQuery: IQuery,
  fields: string[],
  customTitle?: string
): Promise<MaterializedView> {
  const imported = await ok(sdk.import_lookml_dashboard(CONFIG.lookmlDashboardId, folderId))
  const uddId = String(imported.id)
  let title = imported.title || 'Report Builder'
  if (customTitle?.trim()) {
    title = customTitle.trim()
    await ok(sdk.update_dashboard(uddId, { title }))
  }
  const udd = await ok(sdk.dashboard(uddId))
  const elementId = String(findTableElement(udd).element.id)
  const query = await ok(sdk.create_query(sanitizeQuery(baseQuery, fields)))
  const look = await ok(
    sdk.create_look({ title: `${title} Table`, folder_id: folderId, query_id: query.id })
  )
  const lookId = String(look.id)
  await ok(sdk.update_dashboard_element(elementId, { look_id: lookId, query_id: null }))
  return { uddId, title, elementId, lookId, query }
}

export async function updateLookColumns(
  sdk: Looker40SDK,
  session: SessionState,
  fields: string[]
): Promise<MaterializedView> {
  if (!session.isPersonalized || !session.lookId) {
    return ensurePersonalizedUddAndLook(sdk, session.folderId, session.baseQuery, fields)
  }
  const query = await ok(sdk.create_query(sanitizeQuery(session.baseQuery, fields)))
  await ok(sdk.update_look(session.lookId, { query_id: query.id }))
  return {
    uddId: session.activeDashboardId,
    title: session.activeTitle,
    elementId: session.elementId,
    lookId: session.lookId,
    query,
  }
}

export async function getViewLookIds(sdk: Looker40SDK, dashboardId: string): Promise<string[]> {
  const dash = await ok(sdk.dashboard(dashboardId, 'id,dashboard_elements'))
  return Array.from(
    new Set(
      (dash.dashboard_elements ?? [])
        .map((el) => (el.look_id ? String(el.look_id) : null))
        .filter((id): id is string => Boolean(id))
    )
  )
}

export async function renameViewAndLook(
  sdk: Looker40SDK,
  dashboardId: string,
  nextTitle: string
): Promise<string> {
  const title = nextTitle.trim()
  if (!title) throw new Error('Dashboard name cannot be empty.')
  await ok(sdk.update_dashboard(dashboardId, { title }))
  const lookIds = await getViewLookIds(sdk, dashboardId)
  await Promise.all(lookIds.map((lid) => ok(sdk.update_look(lid, { title: `${title} Table` }))))
  return title
}

export async function deleteViewAndLook(
  sdk: Looker40SDK,
  userId: string,
  dashboardId: string
): Promise<void> {
  const lookIds = await getViewLookIds(sdk, dashboardId)
  const planLists = await Promise.all([
    ok(sdk.scheduled_plans_for_dashboard({ dashboard_id: dashboardId, user_id: userId })),
    ...lookIds.map((lid) => ok(sdk.scheduled_plans_for_look({ look_id: lid, user_id: userId }))),
  ])
  const planIds = new Set(planLists.flat().map((p) => p.id).filter(Boolean).map(String))
  await Promise.all(Array.from(planIds).map((pid) => ok(sdk.delete_scheduled_plan(pid))))
  await ok(sdk.delete_dashboard(dashboardId))
  await Promise.all(lookIds.map((lid) => ok(sdk.delete_look(lid))))
}

/** Resets columns on the existing Look back to LookML defaults without deleting UDD, Look, or schedules. */
export async function resetColumnsKeepingSchedules(
  sdk: Looker40SDK,
  lookId: string
): Promise<IQuery> {
  const { query: defaultQuery } = findTableElement(await ok(sdk.dashboard(CONFIG.lookmlDashboardId)))
  const nextQuery = await ok(
    sdk.create_query(sanitizeQuery(defaultQuery, [...(defaultQuery.fields ?? [])]))
  )
  await ok(sdk.update_look(lookId, { query_id: nextQuery.id }))
  return nextQuery
}
