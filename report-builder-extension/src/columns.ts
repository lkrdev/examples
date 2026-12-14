import type { ExploreField, FieldKind } from './looker'

/** Splits selected column names into dimensions first, then measures, preserving relative order. */
export function partitionSelected(
  selected: string[],
  fieldByName: ReadonlyMap<string, ExploreField>
): { dimensions: string[]; measures: string[] } {
  const dimensions: string[] = []
  const measures: string[] = []
  for (const name of selected) {
    if (fieldByName.get(name)?.kind === 'measure') measures.push(name)
    else dimensions.push(name)
  }
  return { dimensions, measures }
}

/** Normalizes any column list so all dimensions precede all measures. */
export function normalizeColumnOrder(
  selected: string[],
  fieldByName: ReadonlyMap<string, ExploreField>
): string[] {
  const { dimensions, measures } = partitionSelected(selected, fieldByName)
  return [...dimensions, ...measures]
}

/** Toggles a field while keeping dimensions grouped before measures. */
export function toggleGroupedField(
  selected: string[],
  name: string,
  fieldByName: ReadonlyMap<string, ExploreField>
): string[] {
  const next = selected.includes(name) ? selected.filter((f) => f !== name) : [...selected, name]
  return normalizeColumnOrder(next, fieldByName)
}

/** Reorders an item strictly within its own group (dimension or measure) by field name. */
export function reorderWithinKindByName(
  selected: string[],
  kind: FieldKind,
  draggedName: string,
  targetName: string,
  fieldByName: ReadonlyMap<string, ExploreField>
): string[] {
  if (draggedName === targetName) return selected
  const { dimensions, measures } = partitionSelected(selected, fieldByName)
  const list = kind === 'measure' ? measures : dimensions
  const fromIdx = list.indexOf(draggedName)
  const toIdx = list.indexOf(targetName)
  if (fromIdx === -1 || toIdx === -1 || fromIdx === toIdx) return selected
  const [moved] = list.splice(fromIdx, 1)
  list.splice(toIdx, 0, moved)
  return kind === 'measure' ? [...dimensions, ...list] : [...list, ...measures]
}
