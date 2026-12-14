import type { IScheduledPlan, IWriteScheduledPlan, Looker40SDK } from '@looker/sdk'
import { CONFIG } from './config'
import { buildFiltersString, escapeFilterValue, ok } from './looker'

export type ScheduleFormat = 'PDF' | 'XLSX' | 'CSV'

export interface ScheduleDeliveryInput {
  emails: string[]
  subject: string
  message: string
  format: ScheduleFormat
}

interface SchedulePlanInput extends ScheduleDeliveryInput {
  userId: string
  dashboardId: string
  lookId: string
  parentValue: string
  childValue: string
  crossFilters?: Record<string, string>
}

const FORMAT_MAP: Record<ScheduleFormat, string> = {
  PDF: 'wysiwyg_pdf',
  XLSX: 'xlsx',
  CSV: 'csv',
}

function buildPlanPayload(params: SchedulePlanInput): Partial<IWriteScheduledPlan> {
  if (params.dashboardId.includes('::') || params.dashboardId === CONFIG.lookmlDashboardId) {
    throw new Error('Schedules must target a personal UDD/Look, never the LookML dashboard.')
  }
  const isPdf = params.format === 'PDF'
  const filtersMap: Record<string, string> = isPdf
    ? {
        ...(params.crossFilters ?? {}),
        [CONFIG.parentFilter.dashboardFilterName]: escapeFilterValue(params.parentValue),
        [CONFIG.childFilter.dashboardFilterName]: escapeFilterValue(params.childValue),
      }
    : {
        [CONFIG.parentFilter.exploreField]: escapeFilterValue(params.parentValue),
        [CONFIG.childFilter.exploreField]: escapeFilterValue(params.childValue),
      }
  const filtersString = buildFiltersString(filtersMap)

  return {
    name: params.subject,
    user_id: params.userId,
    ...(isPdf
      ? { dashboard_id: params.dashboardId, long_tables: true }
      : {
          look_id: params.lookId,
          send_all_results: true,
          // Looker API 4.0 requires explicit condition booleans on Look-backed scheduled plans.
          require_results: false,
          require_no_results: false,
          require_change: false,
        }),
    ...(filtersString ? { filters_string: filtersString } : {}),
    scheduled_plan_destination: params.emails.map((address) => ({
      type: 'email',
      format: FORMAT_MAP[params.format],
      address,
      message: params.message || undefined,
      ...(isPdf ? {} : { apply_formatting: true, apply_vis: true }),
    })),
  }
}

export function parseFiltersString(raw?: string | null): Array<{ label: string; value: string }> {
  if (!raw?.trim()) return []
  const params = new URLSearchParams(raw.startsWith('?') ? raw.slice(1) : raw)
  const out: Array<{ label: string; value: string }> = []
  params.forEach((value, key) => {
    if (!value.trim()) return
    const label =
      key === CONFIG.parentFilter.exploreField
        ? CONFIG.parentFilter.label
        : key === CONFIG.childFilter.exploreField
          ? CONFIG.childFilter.label
          : key
    out.push({ label, value: value.replace(/\^,/g, ',') })
  })
  return out
}

export async function listSchedules(
  sdk: Looker40SDK,
  userId: string,
  dashboardId: string,
  lookId: string | null
): Promise<IScheduledPlan[]> {
  const results = await Promise.all([
    ok(sdk.scheduled_plans_for_dashboard({ dashboard_id: dashboardId, user_id: userId })),
    ...(lookId ? [ok(sdk.scheduled_plans_for_look({ look_id: lookId, user_id: userId }))] : []),
  ])
  return Array.from(
    new Map(
      results
        .flat()
        .filter((p) => p.id)
        .map((p) => [String(p.id), p] as const)
    ).values()
  )
}

export const createSchedule = (
  sdk: Looker40SDK,
  params: SchedulePlanInput & { crontab: string }
): Promise<IScheduledPlan> =>
  ok(sdk.create_scheduled_plan({ ...buildPlanPayload(params), crontab: params.crontab, enabled: true }))

export const sendTestSchedule = (
  sdk: Looker40SDK,
  params: SchedulePlanInput
): Promise<IScheduledPlan> => ok(sdk.scheduled_plan_run_once(buildPlanPayload(params)))
