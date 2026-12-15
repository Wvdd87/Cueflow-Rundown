'use client'

import * as adminCues from '@/app/actions/cues'
import * as adminColumns from '@/app/actions/columns'
import { upsertPrivateNote } from '@/app/actions/privateNotes'
import * as collab from '@/app/actions/collab'
import type { Cue, Cell, Column, CellAttachment } from '@/lib/supabase/types'
import type { NewCueRow } from '@/app/actions/cues'

export type { NewCueRow }
export type CellWrite = { cue_id: string; column_id: string; content: string }
export type CellCopy = CellWrite & { attachments?: CellAttachment[] | null }

type CueUpdates = Partial<Pick<Cue, 'title' | 'subtitle' | 'cue_number' | 'cue_type' | 'duration_ms' | 'duration_mode' | 'scripts' | 'not_final' | 'start_type' | 'start_time_override' | 'auto_start' | 'background_color' | 'locked' | 'group_id' | 'hidden'>>

/** Every mutation the rundown editor performs, with rundownId/token already
 *  bound — so CueRow, ColumnHeaders, RundownEditor etc. can call the same
 *  methods regardless of whether the viewer is the authenticated owner or a
 *  collaboration link. The one behavioral difference lives entirely in which
 *  factory built the object: collabRundownActions checks editable_columns
 *  server-side and can't do project-management ops (those aren't exposed
 *  here at all — see RundownEditor's `collab` prop). */
export interface RundownActions {
  /** `opts.id`: client-generated id (owner only; makes a retry idempotent).
   *  `opts.append`: inserting after the last row, nothing to shift. */
  addCue: (afterPosition: number, groupId?: string, opts?: { id?: string; append?: boolean }) => Promise<{ cue?: Cue; error?: string }>
  addHeading: (afterPosition: number, opts?: { id?: string; append?: boolean }) => Promise<{ cue?: Cue; error?: string }>
  /** Add a cue at its place in `orderedIds` (where `row.id` stands) in one action. */
  insertCueAt: (row: NewCueRow, orderedIds: string[]) => Promise<{ cue?: Cue; error?: string }>
  /** Duplicate with client-built copies. `refetch`: the server chose its own
   *  ids (collaboration links), so the caller must reload the cues. */
  duplicateWithIds: (srcIds: string[], rows: NewCueRow[], cells: CellCopy[], orderedIds: string[]) => Promise<{ error?: string; refetch?: boolean }>
  /** Group with a client-built heading id; `refetch` as above. */
  groupWithId: (headingId: string, memberIds: string[], orderedIds: string[]) => Promise<{ error?: string; refetch?: boolean }>
  /** Reorder + optional group change of one cue, in one action. */
  moveCues: (orderedIds: string[], groupChange?: { id: string; group_id: string | null }) => Promise<{ error?: string }>
  /** Many cue updates in one action. */
  updateCues: (items: { id: string; updates: CueUpdates }[]) => Promise<{ error?: string }>
  /** Many cell writes in one action. */
  upsertCells: (items: CellWrite[]) => Promise<{ error?: string }>
  restoreCues: (ids: string[]) => Promise<{ error?: string }>
  updateCue: (id: string, updates: CueUpdates) => Promise<{ error?: string }>
  deleteCue: (id: string) => Promise<{ error?: string }>
  restoreCue: (id: string) => Promise<{ error?: string }>
  deleteCues: (ids: string[]) => Promise<{ error?: string }>
  reorderCues: (orderedIds: string[]) => Promise<{ error?: string }>
  setCuesBackground: (ids: string[], color: string | null) => Promise<{ error?: string }>
  setCuesHidden: (ids: string[], hidden: boolean) => Promise<{ error?: string }>
  duplicateCues: (ids: string[]) => Promise<{ error?: string; newIds?: Record<string, string> }>
  getRundownCues: () => Promise<{ cues: Cue[]; cells: Cell[] }>
  upsertCell: (
    cueId: string,
    columnId: string,
    content: string,
    attachments?: CellAttachment[]
  ) => Promise<{ error?: string }>
  addColumn: (
    name: string,
    afterPosition: number,
    colType: 'richtext' | 'dropdown',
    options: string[] | null,
    optionColors: Record<string, string> | null
  ) => Promise<{ column?: Column; error?: string }>
  renameColumn: (id: string, name: string) => Promise<{ error?: string }>
  deleteColumn: (id: string) => Promise<{ error?: string }>
  updateColumnOptions: (
    id: string,
    options: string[],
    optionColors: Record<string, string> | null
  ) => Promise<{ error?: string }>
  updateColumnWidth: (id: string, width: number) => Promise<{ error?: string }>
  reorderColumns: (orderedIds: string[]) => Promise<{ error?: string }>
  groupCues: (ids: string[]) => Promise<{ groupId?: string; error?: string }>
  ungroupCues: (ids: string[]) => Promise<{ error?: string }>
  /** Private notes are per-viewer: the admin's own (auth-scoped) or a single
   *  collaboration link's own (token-scoped) — never shared between the two. */
  upsertPrivateNote: (cueId: string, content: string) => Promise<{ error?: string }>
}

export function createAdminActions(rundownId: string): RundownActions {
  return {
    addCue: (afterPosition, groupId, opts) => adminCues.addCue(rundownId, afterPosition, groupId, opts),
    addHeading: (afterPosition, opts) => adminCues.addHeading(rundownId, afterPosition, opts),
    insertCueAt: (row, orderedIds) => adminCues.insertCueAt(rundownId, row, orderedIds),
    duplicateWithIds: (_srcIds, rows, cells, orderedIds) => adminCues.duplicateCuesWithIds(rundownId, rows, cells, orderedIds),
    groupWithId: (headingId, memberIds, orderedIds) => adminCues.groupCuesWithId(rundownId, headingId, memberIds, orderedIds),
    moveCues: (orderedIds, groupChange) => adminCues.moveCues(rundownId, orderedIds, groupChange),
    updateCues: (items) => adminCues.updateCues(rundownId, items),
    upsertCells: (items) => adminCues.upsertCells(rundownId, items),
    restoreCues: (ids) => adminCues.restoreCues(rundownId, ids),
    updateCue: (id, updates) => adminCues.updateCue(id, rundownId, updates),
    deleteCue: (id) => adminCues.deleteCue(id, rundownId),
    restoreCue: (id) => adminCues.restoreCue(id, rundownId),
    deleteCues: (ids) => adminCues.deleteCues(rundownId, ids),
    reorderCues: (orderedIds) => adminCues.reorderCues(rundownId, orderedIds),
    setCuesBackground: (ids, color) => adminCues.setCuesBackground(rundownId, ids, color),
    setCuesHidden: (ids, hidden) => adminCues.setCuesHidden(rundownId, ids, hidden),
    duplicateCues: (ids) => adminCues.duplicateCues(rundownId, ids),
    getRundownCues: () => adminCues.getRundownCues(rundownId),
    upsertCell: (cueId, columnId, content, attachments) =>
      adminCues.upsertCell(cueId, columnId, content, rundownId, attachments),
    addColumn: (name, afterPosition, colType, options, optionColors) =>
      adminColumns.addColumn(rundownId, name, afterPosition, colType, options, optionColors),
    renameColumn: (id, name) => adminColumns.renameColumn(id, name, rundownId),
    deleteColumn: (id) => adminColumns.deleteColumn(id, rundownId),
    updateColumnOptions: (id, options, optionColors) =>
      adminColumns.updateColumnOptions(id, options, rundownId, optionColors),
    updateColumnWidth: (id, width) => adminColumns.updateColumnWidth(id, width, rundownId),
    reorderColumns: (orderedIds) => adminColumns.reorderColumns(rundownId, orderedIds),
    groupCues: (ids) => adminCues.groupCues(rundownId, ids),
    ungroupCues: (ids) => adminCues.ungroupCues(rundownId, ids),
    upsertPrivateNote: (cueId, content) => upsertPrivateNote(cueId, rundownId, content),
  }
}

export function createCollabActions(token: string): RundownActions {
  return {
    // Collaboration RPCs choose the ids themselves; opts are ignored.
    addCue: (afterPosition, groupId) => collab.collabAddCue(token, afterPosition, groupId),
    addHeading: (afterPosition) => collab.collabAddHeading(token, afterPosition),
    insertCueAt: (row, orderedIds) => collab.collabInsertCueAt(token, row.id, orderedIds, row.group_id ?? null),
    duplicateWithIds: async (srcIds) => ({ ...(await collab.collabDuplicateCues(token, srcIds)), refetch: true }),
    groupWithId: async (_headingId, memberIds) => {
      const r = await collab.collabGroupCues(token, memberIds)
      return { error: r.error, refetch: true }
    },
    moveCues: (orderedIds, groupChange) => collab.collabMoveCues(token, orderedIds, groupChange),
    updateCues: (items) => collab.collabUpdateCues(token, items),
    upsertCells: (items) => collab.collabUpsertCells(token, items),
    restoreCues: (ids) => collab.collabRestoreCues(token, ids),
    updateCue: (id, updates) => collab.collabUpdateCue(token, id, updates),
    deleteCue: (id) => collab.collabDeleteCue(token, id),
    restoreCue: (id) => collab.collabRestoreCue(token, id),
    deleteCues: (ids) => collab.collabDeleteCues(token, ids),
    reorderCues: (orderedIds) => collab.collabReorderCues(token, orderedIds),
    setCuesBackground: (ids, color) => collab.collabSetCuesBackground(token, ids, color),
    // No bulk RPC: one allow-listed collab_update_cue per cue (schema_phase28),
    // sent as one action so they run in parallel server-side.
    setCuesHidden: (ids, hidden) => collab.collabUpdateCues(token, ids.map((id) => ({ id, updates: { hidden } }))),
    duplicateCues: (ids) => collab.collabDuplicateCues(token, ids),
    getRundownCues: () => collab.collabGetRundownCues(token),
    upsertCell: (cueId, columnId, content, attachments) =>
      collab.collabUpsertCell(token, cueId, columnId, content, attachments),
    // afterPosition is ignored — collab_add_column always appends at the end,
    // matching the only way the admin UI actually calls addColumn today.
    addColumn: (name, _afterPosition, colType, options, optionColors) =>
      collab.collabAddColumn(token, name, colType, options, optionColors),
    renameColumn: (id, name) => collab.collabRenameColumn(token, id, name),
    deleteColumn: (id) => collab.collabDeleteColumn(token, id),
    updateColumnOptions: (id, options, optionColors) =>
      collab.collabUpdateColumnOptions(token, id, options, optionColors),
    updateColumnWidth: (id, width) => collab.collabUpdateColumnWidth(token, id, width),
    reorderColumns: (orderedIds) => collab.collabReorderColumns(token, orderedIds),
    groupCues: (ids) => collab.collabGroupCues(token, ids),
    ungroupCues: (ids) => collab.collabUngroupCues(token, ids),
    upsertPrivateNote: (cueId, content) => collab.collabUpsertPrivateNote(token, cueId, content),
  }
}

/** Methods that only read (not tracked as writes). */
export const READ_ONLY_ACTIONS: (keyof RundownActions)[] = ['getRundownCues']
/** Writes that must not be re-sent automatically after a network failure:
 *  the server picks the new ids for these, so a re-send could create a
 *  second row. Owner cue inserts carry client ids instead. */
export function nonIdempotentActions(isCollab: boolean): (keyof RundownActions)[] {
  const always: (keyof RundownActions)[] = ['addColumn', 'duplicateCues', 'groupCues']
  return isCollab ? [...always, 'addCue', 'addHeading', 'insertCueAt', 'duplicateWithIds', 'groupWithId'] : always
}
