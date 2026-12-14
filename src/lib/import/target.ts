// Where an import lands: an existing event of the team, or a new event that the
// import_rundown RPC creates in the same transaction (schema_phase30.sql).
import type { ImportPayload } from './build'

export type ImportTarget =
  | { kind: 'existing'; eventId: string }
  | { kind: 'new'; name: string }

export const MAX_EVENT_NAME = 200
const LAST_EVENT_KEY = 'import:lastEvent'

/** "Gala 2027.xlsx" → "Gala 2027" (used to prefill the new-event name). */
export function eventNameFromFile(fileName: string): string {
  const base = fileName.replace(/\.[^.\\/]+$/, '').trim()
  return (base || fileName.trim()).slice(0, MAX_EVENT_NAME)
}

/** Confirm is allowed once an existing event is picked or a new name is filled in. */
export function targetReady(t: ImportTarget | null, eventIds: string[]): boolean {
  if (!t) return false
  if (t.kind === 'existing') return eventIds.includes(t.eventId)
  const n = t.name.trim()
  return n.length > 0 && n.length <= MAX_EVENT_NAME
}

/** Preselect the remembered event only if it is still one of the offered events. */
export function initialEventId(eventIds: string[], remembered: string | null): string {
  return remembered && eventIds.includes(remembered) ? remembered : ''
}

export function withTarget(
  rundown: { id: string; name: string },
  body: Omit<ImportPayload, 'rundown' | 'new_event'>,
  target: ImportTarget,
): ImportPayload {
  return target.kind === 'existing'
    ? { rundown: { ...rundown, event_id: target.eventId }, new_event: null, ...body }
    : { rundown: { ...rundown, event_id: null }, new_event: { name: target.name.trim() }, ...body }
}

export function loadLastEvent(): string | null {
  try { return localStorage.getItem(LAST_EVENT_KEY) } catch { return null }
}
export function saveLastEvent(id: string) {
  try { localStorage.setItem(LAST_EVENT_KEY, id) } catch {}
}
