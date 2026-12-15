'use server'

import { createClient } from '@/lib/supabase/server'
import { requireUserId } from '@/lib/supabase/auth'
import type { Cue, Cell, CellAttachment } from '@/lib/supabase/types'

// Speed notes (see the action-feedback PR):
//  * No page revalidation here. The editor keeps its own state, and any
//    revalidation inside a server action makes Next re-render the whole
//    rundown page (auth + 6 queries) into the action's response.
//  * The user check uses getClaims() (local JWT verification) instead of a
//    getUser() round trip to the Auth server.
//  * The Next client runs server actions one at a time, so bulk work goes into
//    ONE action that runs its queries in parallel, never N actions.
//  * New rows take client-generated ids and are inserted with ON CONFLICT DO
//    NOTHING, so a retried or repeated request can never create two rows.

async function getRundownAccess(rundownId: string) {
  const supabase = await createClient()
  const userId = await requireUserId(supabase)
  return { supabase, userId, rundownId }
}

export async function addCue(
  rundownId: string,
  afterPosition: number,
  groupId?: string,
  opts: { id?: string; append?: boolean } = {}
) {
  const { supabase } = await getRundownAccess(rundownId)

  // Shift positions of cues after insert point (nothing to shift when appending)
  if (!opts.append) {
    await supabase.rpc('shift_cue_positions' as never, {
      p_rundown_id: rundownId,
      p_after_position: afterPosition,
    } as never)
  }

  const { data, error } = await supabase
    .from('cues')
    .upsert({
      ...(opts.id ? { id: opts.id } : {}),
      rundown_id: rundownId,
      position: afterPosition + 1,
      cue_number: '',
      title: '',
      duration_ms: 0,
      ...(groupId ? { group_id: groupId } : {}),
    } as never, { onConflict: 'id', ignoreDuplicates: true })
    .select('*')
    .maybeSingle()

  if (error) return { error: error.message }
  // Repeated request: the row already exists (ON CONFLICT DO NOTHING).
  if (!data && opts.id) return refetchCue(supabase, opts.id)
  return { cue: data as unknown as Cue }
}

export async function addHeading(
  rundownId: string,
  afterPosition: number,
  opts: { id?: string; append?: boolean } = {}
) {
  const { supabase } = await getRundownAccess(rundownId)

  if (!opts.append) {
    await supabase.rpc('shift_cue_positions' as never, {
      p_rundown_id: rundownId,
      p_after_position: afterPosition,
    } as never)
  }

  const { data, error } = await supabase
    .from('cues')
    .upsert({
      ...(opts.id ? { id: opts.id } : {}),
      rundown_id: rundownId,
      position: afterPosition + 1,
      cue_number: '',
      cue_type: 'heading',
      title: '',
      duration_ms: 0,
    } as never, { onConflict: 'id', ignoreDuplicates: true })
    .select('*')
    .maybeSingle()

  if (error) return { error: error.message }
  // Repeated request: the row already exists (ON CONFLICT DO NOTHING).
  if (!data && opts.id) return refetchCue(supabase, opts.id)
  return { cue: data as unknown as Cue }
}

export async function convertHeadingToCue(id: string, rundownId: string) {
  const { supabase } = await getRundownAccess(rundownId)
  const { error } = await supabase
    .from('cues')
    .update({ cue_type: 'cue' } as never)
    .eq('id', id)
  if (error) return { error: error.message }
  return { success: true }
}

export async function convertCueToHeading(id: string, rundownId: string) {
  const { supabase } = await getRundownAccess(rundownId)

  const { error } = await supabase
    .from('cues')
    .update({
      cue_type: 'heading',
      start_type: 'soft',
      start_time_override: null,
      duration_ms: 0,
      group_id: null,
    } as never)
    .eq('id', id)

  if (error) return { error: error.message }
  return { success: true }
}

export async function updateCue(
  id: string,
  rundownId: string,
  updates: Partial<Pick<Cue, 'title' | 'subtitle' | 'cue_number' | 'cue_type' | 'duration_ms' | 'duration_mode' | 'scripts' | 'not_final' | 'start_type' | 'start_time_override' | 'auto_start' | 'background_color' | 'locked' | 'group_id' | 'hidden'>>
) {
  const { supabase } = await getRundownAccess(rundownId)

  const { error } = await supabase
    .from('cues')
    .update(updates as never)
    .eq('id', id)

  if (error) return { error: error.message }
  return { success: true }
}

export async function deleteCue(id: string, rundownId: string) {
  const { supabase } = await getRundownAccess(rundownId)

  const { error } = await supabase
    .from('cues')
    .update({ deleted_at: new Date().toISOString() } as never)
    .eq('id', id)

  if (error) return { error: error.message }
  return { success: true }
}

export async function restoreCue(id: string, rundownId: string) {
  const { supabase } = await getRundownAccess(rundownId)

  const { error } = await supabase
    .from('cues')
    .update({ deleted_at: null } as never)
    .eq('id', id)

  if (error) return { error: error.message }
  return { success: true }
}

export async function reorderCues(rundownId: string, orderedIds: string[]) {
  const { supabase } = await getRundownAccess(rundownId)

  const updates = orderedIds.map((id, index) => ({
    id,
    position: index,
    rundown_id: rundownId,
  }))

  const { error } = await supabase
    .from('cues')
    .upsert(updates as never, { onConflict: 'id' })

  if (error) return { error: error.message }
  return { success: true }
}

/** Refetch all cues + cells for a rundown (used to resync the client after
 *  structural batch operations that create/reposition rows). */
export async function getRundownCues(rundownId: string) {
  const { supabase } = await getRundownAccess(rundownId)
  const { data: cuesData } = await supabase
    .from('cues')
    .select('*')
    .eq('rundown_id', rundownId)
    .is('deleted_at', null)
    .order('position', { ascending: true })
  const cues = (cuesData ?? []) as Cue[]
  let cells: Cell[] = []
  if (cues.length > 0) {
    const { data: cellData } = await supabase
      .from('cells')
      .select('*')
      .in(
        'cue_id',
        cues.map((c) => c.id)
      )
    cells = (cellData ?? []) as Cell[]
  }
  return { cues, cells }
}

// ---------------------------------------------------------------------------
// Batch operations
// ---------------------------------------------------------------------------

export async function deleteCues(rundownId: string, ids: string[]) {
  const { supabase } = await getRundownAccess(rundownId)
  const { error } = await supabase
    .from('cues')
    .update({ deleted_at: new Date().toISOString() } as never)
    .in('id', ids)
  if (error) return { error: error.message }
  return { success: true }
}

export async function getTrashedCues(rundownId: string): Promise<Cue[]> {
  const { supabase } = await getRundownAccess(rundownId)

  const cutoff = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString()
  // Hard-purge anything older than 30 days
  await supabase.from('cues').delete().eq('rundown_id', rundownId).lt('deleted_at', cutoff)

  const { data } = await supabase
    .from('cues')
    .select('*')
    .eq('rundown_id', rundownId)
    .not('deleted_at', 'is', null)
    .order('deleted_at', { ascending: false })

  return (data ?? []) as Cue[]
}

export async function setCuesBackground(
  rundownId: string,
  ids: string[],
  color: string | null
) {
  const { supabase } = await getRundownAccess(rundownId)
  const { error } = await supabase
    .from('cues')
    .update({ background_color: color } as never)
    .in('id', ids)
  if (error) return { error: error.message }
  return { success: true }
}

/** Hide or unhide several cues at once (hidden cues keep their number but are
 *  skipped by timing and the live show). */
export async function setCuesHidden(rundownId: string, ids: string[], hidden: boolean) {
  const { supabase } = await getRundownAccess(rundownId)
  const { error } = await supabase
    .from('cues')
    .update({ hidden } as never)
    .eq('rundown_id', rundownId)
    .in('id', ids)
  if (error) return { error: error.message }
  return { success: true }
}

/** Duplicate cues (and their cells); copies appear right after each source. */
export async function duplicateCues(rundownId: string, ids: string[]) {
  const { supabase } = await getRundownAccess(rundownId)

  const { data: srcData } = await supabase
    .from('cues')
    .select('*')
    .in('id', ids)
    .order('position', { ascending: true })
  const srcCues = (srcData ?? []) as Cue[]
  if (srcCues.length === 0) return { error: 'Nothing to duplicate' }

  // Insert duplicates one at a time so source→copy id mapping is reliable
  const idMap = new Map<string, string>()
  for (const c of srcCues) {
    const { data: dup, error } = await supabase
      .from('cues')
      .insert({
        rundown_id: rundownId,
        position: 1_000_000,
        cue_number: '',
        cue_type: c.cue_type,
        group_id: c.group_id,
        title: c.title,
        subtitle: c.subtitle,
        start_type: c.start_type,
        start_time_override: c.start_time_override,
        duration_ms: c.duration_ms,
        duration_mode: c.duration_mode,
        scripts: c.scripts,
        not_final: c.not_final,
        background_color: c.background_color,
        locked: c.locked,
      } as never)
      .select('id')
      .single()
    if (error) return { error: error.message }
    idMap.set(c.id, (dup as { id: string }).id)
  }

  // Copy cells
  const { data: cellData } = await supabase
    .from('cells')
    .select('cue_id, column_id, content, attachments')
    .in('cue_id', ids)
  const cells = (cellData ?? []) as Pick<Cell, 'cue_id' | 'column_id' | 'content' | 'attachments'>[]
  if (cells.length > 0) {
    const cellInserts = cells.map((cell) => ({
      cue_id: idMap.get(cell.cue_id)!,
      column_id: cell.column_id,
      content: cell.content,
      attachments: cell.attachments,
    }))
    await supabase.from('cells').insert(cellInserts as never)
  }

  // Re-thread positions: each copy follows its source
  const { data: allData } = await supabase
    .from('cues')
    .select('id, position')
    .eq('rundown_id', rundownId)
    .order('position', { ascending: true })
  // build order from originals; each copy follows its source (skip temp-positioned copies)
  const copyIds = new Set(idMap.values())
  const order: string[] = []
  for (const c of (allData ?? []) as { id: string }[]) {
    if (copyIds.has(c.id)) continue
    order.push(c.id)
    if (idMap.has(c.id)) order.push(idMap.get(c.id)!)
  }
  await supabase
    .from('cues')
    .upsert(
      order.map((id, i) => ({ id, position: i, rundown_id: rundownId })) as never,
      { onConflict: 'id' }
    )
  return { success: true, newIds: Object.fromEntries(idMap) as Record<string, string> }
}

/** Wrap the selected cues in a new "New group" heading. */
export async function groupCues(rundownId: string, ids: string[]) {
  const { supabase } = await getRundownAccess(rundownId)

  const { data: allData } = await supabase
    .from('cues')
    .select('id, position')
    .eq('rundown_id', rundownId)
    .order('position', { ascending: true })
  const all = (allData ?? []) as { id: string }[]
  const selected = new Set(ids)
  const selectedInOrder = all.filter((c) => selected.has(c.id)).map((c) => c.id)
  if (selectedInOrder.length === 0) return { error: 'Nothing to group' }

  const { data: heading, error: hErr } = await supabase
    .from('cues')
    .insert({
      rundown_id: rundownId,
      position: 1_000_000,
      cue_type: 'heading',
      title: 'New group',
      cue_number: '',
      duration_ms: 0,
    } as never)
    .select('id')
    .single()
  if (hErr) return { error: hErr.message }
  const headingId = (heading as { id: string }).id

  await supabase
    .from('cues')
    .update({ group_id: headingId } as never)
    .in('id', ids)

  const firstSelIdx = all.findIndex((c) => selected.has(c.id))
  const order: string[] = []
  all.forEach((c, i) => {
    if (i === firstSelIdx) {
      order.push(headingId, ...selectedInOrder)
    }
    if (!selected.has(c.id)) order.push(c.id)
  })
  await supabase
    .from('cues')
    .upsert(
      order.map((id, i) => ({ id, position: i, rundown_id: rundownId })) as never,
      { onConflict: 'id' }
    )
  return { groupId: headingId }
}

/** Ungroup selected members; deleting a selected heading ungroups its children. */
export async function ungroupCues(rundownId: string, ids: string[]) {
  const { supabase } = await getRundownAccess(rundownId)

  const { data: selData } = await supabase
    .from('cues')
    .select('id, cue_type')
    .in('id', ids)
  const sel = (selData ?? []) as { id: string; cue_type: string }[]
  const headingIds = sel.filter((c) => c.cue_type === 'heading').map((c) => c.id)
  const memberIds = sel.filter((c) => c.cue_type !== 'heading').map((c) => c.id)

  // Independent writes: run them together. (FK on_delete set null ungroups
  // the children of a deleted heading automatically.)
  const [m, h] = await Promise.all([
    memberIds.length > 0
      ? supabase.from('cues').update({ group_id: null } as never).in('id', memberIds)
      : Promise.resolve({ error: null }),
    headingIds.length > 0
      ? supabase.from('cues').delete().in('id', headingIds)
      : Promise.resolve({ error: null }),
  ])
  const error = m.error ?? h.error
  if (error) return { error: error.message }
  return { success: true }
}

/** Remove a single cue from its group (set group_id = null) and apply the new order. */
export async function removeFromGroup(cueId: string, rundownId: string, newOrderIds: string[]) {
  const { supabase } = await getRundownAccess(rundownId)

  await supabase.from('cues').update({ group_id: null } as never).eq('id', cueId)

  const { error } = await supabase
    .from('cues')
    .upsert(
      newOrderIds.map((id, i) => ({ id, position: i, rundown_id: rundownId })) as never,
      { onConflict: 'id' }
    )

  if (error) return { error: error.message }
  return { success: true }
}

export async function upsertCell(
  cueId: string,
  columnId: string,
  content: string,
  rundownId: string,
  attachments?: CellAttachment[]
) {
  const { supabase } = await getRundownAccess(rundownId)

  const { error } = await supabase
    .from('cells')
    .upsert(
      {
        cue_id: cueId,
        column_id: columnId,
        content,
        ...(attachments !== undefined ? { attachments } : {}),
      } as never,
      { onConflict: 'cue_id,column_id' }
    )

  if (error) return { error: error.message }
  return { success: true }
}

// ---------------------------------------------------------------------------
// Fast paths (one action, parallel queries, client-generated ids)
// ---------------------------------------------------------------------------

type Db = Awaited<ReturnType<typeof createClient>>

async function refetchCue(supabase: Db, id: string) {
  const { data, error } = await supabase.from('cues').select('*').eq('id', id).single()
  if (error) return { error: error.message }
  return { cue: data as Cue }
}

/** Write positions 0..n-1 for `orderedIds`, skipping ids in `skip` (rows that
 *  are being inserted in parallel with their final position). */
async function writePositions(supabase: Db, rundownId: string, orderedIds: string[], skip: Set<string> = new Set()): Promise<{ error: { message: string } | null }> {
  const rows = orderedIds.flatMap((id, i) => (skip.has(id) ? [] : [{ id, position: i, rundown_id: rundownId }]))
  if (rows.length === 0) return { error: null }
  const { error } = await supabase.from('cues').upsert(rows as never, { onConflict: 'id' })
  return { error }
}

/** New cue rows as the client built them (copies, new cues, group headings). */
export type NewCueRow = Pick<Cue, 'id'> &
  Partial<Pick<Cue, 'cue_type' | 'group_id' | 'title' | 'subtitle' | 'start_type' | 'start_time_override' | 'auto_start' | 'duration_ms' | 'duration_mode' | 'scripts' | 'not_final' | 'background_color' | 'locked' | 'hidden'>>

function insertRows(supabase: Db, rundownId: string, rows: NewCueRow[], orderedIds: string[]) {
  const pos = new Map(orderedIds.map((id, i) => [id, i]))
  return supabase.from('cues').upsert(
    rows.map((r) => ({ cue_number: '', title: '', duration_ms: 0, ...r, rundown_id: rundownId, position: pos.get(r.id) ?? 1_000_000 })) as never,
    { onConflict: 'id', ignoreDuplicates: true }
  )
}

/** Insert one cue at its place in `orderedIds` (add above/below): the insert
 *  and the repositioning of the other rows run in parallel. Idempotent. */
/** Server-side stage timings (milliseconds only — no ids, no data). Returned
 *  to the client, which logs them when localStorage['debug:timing']==='1'. */
export type ServerTiming = Record<string, number>
function stopwatch() {
  const t0 = performance.now()
  const out: ServerTiming = {}
  return {
    out,
    /** Time a promise under `name` (measured from the action's start). */
    time<T>(name: string, p: PromiseLike<T>): Promise<T> {
      return Promise.resolve(p).then((v) => { out[name] = Math.round(performance.now() - t0); return v })
    },
    done() { out.total = Math.round(performance.now() - t0); return out },
  }
}

export async function insertCueAt(rundownId: string, row: NewCueRow, orderedIds: string[]) {
  const sw = stopwatch()
  const { supabase } = await sw.time('auth', getRundownAccess(rundownId))
  const [ins, pos] = await Promise.all([
    sw.time('insert', insertRows(supabase, rundownId, [row], orderedIds)),
    sw.time('positions', writePositions(supabase, rundownId, orderedIds, new Set([row.id]))),
  ])
  const error = ins.error ?? pos.error
  if (error) return { error: error.message }
  // The client already has the row (it chose the id): nothing to return.
  return { success: true as const, serverTiming: sw.done() }
}

/** Duplicate with client-built copies. Two parallel chains:
 *    insert copies → copy their cells   (cells only need the cue rows to exist)
 *    reposition the other rows
 *  so the cells write no longer waits for the positions write. Idempotent. */
export async function duplicateCuesWithIds(
  rundownId: string,
  rows: NewCueRow[],
  cells: { cue_id: string; column_id: string; content: string; attachments?: CellAttachment[] | null }[],
  orderedIds: string[]
) {
  const sw = stopwatch()
  const { supabase } = await sw.time('auth', getRundownAccess(rundownId))
  if (rows.length === 0) return { error: 'Nothing to duplicate' }
  const newIds = new Set(rows.map((r) => r.id))
  const insertThenCells = async () => {
    const ins = await sw.time('insert', insertRows(supabase, rundownId, rows, orderedIds))
    if (ins.error || cells.length === 0) return ins
    return sw.time('cells', supabase
      .from('cells')
      .upsert(cells.map((c) => ({ ...c, attachments: c.attachments ?? [] })) as never, { onConflict: 'cue_id,column_id', ignoreDuplicates: true }))
  }
  const [ins, pos] = await Promise.all([
    insertThenCells(),
    sw.time('positions', writePositions(supabase, rundownId, orderedIds, newIds)),
  ])
  const error = ins.error ?? pos.error
  if (error) return { error: error.message }
  return { success: true, serverTiming: sw.done() }
}

/** Group with a client-built heading id: heading + repositioning in parallel,
 *  then the members join it. Idempotent. */
export async function groupCuesWithId(rundownId: string, headingId: string, memberIds: string[], orderedIds: string[]) {
  const { supabase } = await getRundownAccess(rundownId)
  const [ins, pos] = await Promise.all([
    insertRows(supabase, rundownId, [{ id: headingId, cue_type: 'heading', title: 'New group' }], orderedIds),
    writePositions(supabase, rundownId, orderedIds, new Set([headingId])),
  ])
  const error = ins.error ?? pos.error
  if (error) return { error: error.message }
  const { error: gErr } = await supabase.from('cues').update({ group_id: headingId } as never).in('id', memberIds)
  if (gErr) return { error: gErr.message }
  return { groupId: headingId }
}

/** Reorder and (optionally) change one cue's group in one action. */
export async function moveCues(rundownId: string, orderedIds: string[], groupChange?: { id: string; group_id: string | null }) {
  const { supabase } = await getRundownAccess(rundownId)
  const [pos, grp] = await Promise.all([
    writePositions(supabase, rundownId, orderedIds),
    groupChange
      ? supabase.from('cues').update({ group_id: groupChange.group_id } as never).eq('id', groupChange.id)
      : Promise.resolve({ error: null }),
  ])
  const error = pos.error ?? grp.error
  if (error) return { error: error.message }
  return { success: true }
}

type CueUpdate = Partial<Pick<Cue, 'title' | 'subtitle' | 'cue_number' | 'cue_type' | 'duration_ms' | 'duration_mode' | 'scripts' | 'not_final' | 'start_type' | 'start_time_override' | 'auto_start' | 'background_color' | 'locked' | 'group_id' | 'hidden'>>

/** Many per-cue updates in one action (bulk edit, undo of bulk edit, find &
 *  replace, scripts collapse): parallel queries instead of N queued actions. */
export async function updateCues(rundownId: string, items: { id: string; updates: CueUpdate }[]) {
  const { supabase } = await getRundownAccess(rundownId)
  const results = await Promise.all(
    items.map((it) => supabase.from('cues').update(it.updates as never).eq('id', it.id).eq('rundown_id', rundownId))
  )
  const failed = results.find((r) => r.error)
  if (failed?.error) return { error: failed.error.message }
  return { success: true }
}

/** Many cell writes (paste, bulk set, find & replace) in one upsert. */
export async function upsertCells(rundownId: string, items: { cue_id: string; column_id: string; content: string }[]) {
  const { supabase } = await getRundownAccess(rundownId)
  if (items.length === 0) return { success: true }
  const { error } = await supabase.from('cells').upsert(items as never, { onConflict: 'cue_id,column_id' })
  if (error) return { error: error.message }
  return { success: true }
}

export async function restoreCues(rundownId: string, ids: string[]) {
  const { supabase } = await getRundownAccess(rundownId)
  const { error } = await supabase.from('cues').update({ deleted_at: null } as never).eq('rundown_id', rundownId).in('id', ids)
  if (error) return { error: error.message }
  return { success: true }
}
