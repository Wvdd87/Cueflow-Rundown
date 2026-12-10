import type { Cue } from './supabase/types'

/**
 * Ids of every cue that is effectively hidden: hidden itself, or a member of a
 * hidden group heading. A hidden group hides its children as one unit while
 * each child keeps its own `hidden` flag, so unhiding the group restores them
 * exactly as they were.
 */
export function effectiveHiddenIds(cues: Pick<Cue, 'id' | 'cue_type' | 'group_id' | 'hidden'>[]): Set<string> {
  const hiddenHeadings = new Set(
    cues.filter((c) => c.cue_type === 'heading' && c.hidden).map((c) => c.id)
  )
  const out = new Set<string>()
  for (const c of cues) {
    if (c.hidden || (c.group_id && hiddenHeadings.has(c.group_id))) out.add(c.id)
  }
  return out
}
