'use client'

import { useState, useMemo, useCallback, useEffect, useRef, Fragment } from 'react'
import { Plus, Heading as HeadingIcon, ArrowUpToLine } from 'lucide-react'
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragMoveEvent,
} from '@dnd-kit/core'
import {
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
  arrayMove,
} from '@dnd-kit/sortable'
import { restrictToVerticalAxis } from '@dnd-kit/modifiers'
import { updateRundownStatus, takeShowControl, updateRundownRules } from '@/app/actions/rundowns'
import { RulesPanel } from './RulesPanel'
import { evaluateRules } from '@/lib/rules'
import { useDebouncedValue } from './useDebouncedValue'
import { normalizeStatus, type RundownStatus } from '@/lib/rundownStatus'
import { createAdminActions, createCollabActions } from './rundownActions'
import { collabTakeControl } from '@/app/actions/collab'
import type { CollabContext } from './RundownDataContext'
import { useUndoHistory } from './useUndoHistory'
import { RundownHeader } from './RundownHeader'
import { ColumnHeaders } from './ColumnHeaders'
import { CueRow } from './CueRow'
import { GroupHeaderRow } from './GroupHeaderRow'
import { BatchToolbar } from './BatchToolbar'
import { TransportBar } from './TransportBar'
import { RundownSettingsDialog } from './RundownSettingsDialog'
import { MentionsVariablesDialog } from './MentionsVariablesDialog'
import { RundownTrashDialog } from './RundownTrashDialog'
import { RundownSearch } from './RundownSearch'
import type { SearchCue } from './RundownSearch'
import { FinalizeWarningDialog, type NotFinalCueRef } from './FinalizeWarningDialog'
import { TakeShowControlDialog } from './TakeShowControlDialog'
import { FindReplacePanel, type FindReplaceState } from './FindReplacePanel'
import { emptyFilters, hasActiveFilters, computeCueVisibility, type CueFilterState } from './cueFilters'
import { RundownDataProvider } from './RundownDataContext'
import type { RundownSettings } from './RundownDataContext'
import { useSaveStatus } from './useSaveStatus'
import { useGridNavigation } from './useGridNavigation'
import { useFieldSuggestions } from './useFieldSuggestions'
import { KeyboardShortcutsDialog } from './KeyboardShortcutsDialog'
import { CellClipboardOverlay } from './CellClipboardOverlay'
import { buildCueLayout, formatCueNumber } from './cueTree'
import { CF, totalRowWidth, PRIVATE_NOTES_ID } from './layout'
import { useFollowLiveCue } from './useFollowLiveCue'
import { HiddenCueRow } from './HiddenCueRow'
import type { HiddenCueEntry } from './HiddenCuesMenu'
import { effectiveHiddenIds } from '@/lib/hiddenCues'
import { parseDropdownCellValues } from '@/lib/dropdownValues'
import { DEFAULT_SCRIPT_TEXT_SIZE, SCRIPT_FONT_SIZE_VAR, isScriptTextSize, scriptTextSizePx, type ScriptTextSize } from '@/lib/scriptTextSize'
import { useLiveShow } from './useLiveShow'
import { useBroadcastLive, useLeaderState, useLiveSubscription, usePresence, colorForIdentity, useHiddenCueSync } from './liveSync'
import {
  calculateTimings,
  plannedEndMs as computePlannedEndMs,
  formatMsToTimeDisplay,
  formatDuration,
  type CueTimingOutput,
  type TimeDisplay,
} from '@/lib/timing'
import { newScriptBlock, scriptsWordCount, autoDurationMs } from '@/lib/scripts'
import { toast } from 'sonner'
import { cn, stripHtml } from '@/lib/utils'
import type {
  Rundown,
  Cue,
  Column,
  Cell,
  Mention,
  Variable,
  ScriptBlock,
  CellAttachment,
  RundownRule,
} from '@/lib/supabase/types'

interface RundownEditorProps {
  rundown: Rundown
  initialCues: Cue[]
  initialColumns: Column[]
  initialCells: Cell[]
  initialMentions: Mention[]
  initialVariables: Variable[]
  initialPrivateNotes: Record<string, string>
  /** Present when this editor is being rendered for a collaboration link
   *  instead of the authenticated owner — see RundownDataContext's
   *  CollabContext. Column edits are locked to `editableColumns`; group
   *  create/dissolve and project-management controls (Settings, Trash,
   *  Save as template, Share, rename rundown, Dashboard) are hidden.
   *  Everything else (reorder/resize/rename columns, reorder/recolor/
   *  duplicate/add/delete cues, scripts, durations, not-final, mentions
   *  & variables, export, and — if canRunShow — driving the live show) is
   *  fully available, matching the admin editor. */
  collab?: CollabContext | null
}

// Internal cell clipboard (Copy cells / Paste cells buttons). Raw stored values
// are kept so formatting survives a paste between compatible columns.
type ClipKind = 'title' | 'note' | 'richtext' | 'dropdown' | 'timing'
interface ClipEntry { kind: ClipKind; raw: string; plain: string }
interface CellClipboard { cells: { cueId: string; colId: string }[]; grid: (ClipEntry | null)[][] }

/** Give up on "Run show" if claiming show control takes longer than this. */
const SHOW_START_TIMEOUT_MS = 15000

// Per-user view state persisted in localStorage (not shared)
function lsKey(rundownId: string, what: string) {
  return `rundown:${rundownId}:${what}`
}
function loadSet(rundownId: string, what: string): Set<string> {
  if (typeof window === 'undefined') return new Set()
  try {
    const raw = window.localStorage.getItem(lsKey(rundownId, what))
    return new Set(raw ? (JSON.parse(raw) as string[]) : [])
  } catch {
    return new Set()
  }
}

function cellsToMap(cells: Cell[]): Record<string, string> {
  return Object.fromEntries(
    cells.map((c) => [`${c.cue_id}:${c.column_id}`, c.content ?? ''])
  )
}

function cellAttachmentsToMap(cells: Cell[]): Record<string, CellAttachment[]> {
  return Object.fromEntries(
    cells.map((c) => [`${c.cue_id}:${c.column_id}`, c.attachments ?? []])
  )
}

// Backfills scripts/duration_mode/not_final for cues read before the #54/#59
// migrations have been applied, so a stale DB can't crash the editor.
function normalizeCue(c: Cue): Cue {
  return {
    ...c,
    scripts: c.scripts ?? [],
    duration_mode: c.duration_mode ?? 'manual',
    not_final: c.not_final ?? false,
    // Absent until schema_phase28.sql is applied.
    hidden: c.hidden ?? false,
  }
}

export function RundownEditor({
  rundown,
  initialCues,
  initialColumns,
  initialCells,
  initialMentions,
  initialVariables,
  initialPrivateNotes,
  collab = null,
}: RundownEditorProps) {
  const actions = useMemo(
    () => (collab ? createCollabActions(collab.token) : createAdminActions(rundown.id)),
    [collab, rundown.id]
  )
  const [cues, setCues] = useState<Cue[]>(() => initialCues.map(normalizeCue))
  const [columns, setColumns] = useState<Column[]>(initialColumns)
  const [cells, setCells] = useState<Record<string, string>>(() =>
    cellsToMap(initialCells)
  )
  const [cellAttachments, setCellAttachments] = useState<Record<string, CellAttachment[]>>(() =>
    cellAttachmentsToMap(initialCells)
  )
  const [mentions, setMentions] = useState<Mention[]>(initialMentions)
  const [variables, setVariables] = useState<Variable[]>(initialVariables)
  const [privateNotes, setPrivateNotes] = useState<Record<string, string>>(
    initialPrivateNotes
  )
  const [rundownSettings, setRundownSettings] = useState<RundownSettings>({
    time_display: (rundown.time_display ?? 'auto') as TimeDisplay,
    cue_number_prefix: rundown.cue_number_prefix ?? '',
    cue_number_start: rundown.cue_number_start ?? 1,
    cue_number_digits: rundown.cue_number_digits ?? 1,
  })
  const handleSaveSettings = useCallback((s: Partial<RundownSettings>) => {
    setRundownSettings((prev) => ({ ...prev, ...s }))
  }, [])

  // Conditional rules (#65) — owner-edited only, but their visual results
  // (row color/badges) apply for everyone including collaborators.
  const [rules, setRules] = useState<RundownRule[]>(rundown.rules ?? [])
  const [rulesOpen, setRulesOpen] = useState(false)

  const [settingsOpen, setSettingsOpen] = useState(false)
  const [settingsTab, setSettingsTab] = useState<'display' | 'numbering'>('display')
  const [mentionsOpen, setMentionsOpen] = useState(false)
  const [mentionsTab, setMentionsTab] = useState<'mentions' | 'variables'>('mentions')
  const [trashOpen, setTrashOpen] = useState(false)
  const [rundownStatus, setRundownStatus] = useState<RundownStatus>(normalizeStatus(rundown.status))
  const [statusSaving, setStatusSaving] = useState(false)
  const [duplicatingIds, setDuplicatingIds] = useState<Set<string>>(new Set())
  const [batchDuplicating, setBatchDuplicating] = useState(false)
  const { saveStatus, trackSave } = useSaveStatus()
  const handleRulesChange = useCallback((next: RundownRule[]) => {
    setRules(next)
    trackSave(updateRundownRules(rundown.id, next)).then((r) => {
      if (r?.error) toast.error(r.error)
    })
  }, [rundown.id, trackSave])
  const [finalizeWarningOpen, setFinalizeWarningOpen] = useState(false)
  const [takeoverOpen, setTakeoverOpen] = useState(false)
  const [filters, setFilters] = useState<CueFilterState>(() => emptyFilters())
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  // Per-user view state below starts at deterministic defaults so the first
  // client render matches the server, then hydrates from localStorage after
  // mount (see the hydrate effect) — this avoids React hydration mismatches.
  const [hiddenCols, setHiddenCols] = useState<Set<string>>(() => new Set())
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => new Set())
  // "Show hidden cues" — per user. On: hidden cues render as slim dimmed rows;
  // off: they're collapsed out of the grid entirely. Live mode always hides them.
  const [showHidden, setShowHidden] = useState(true)
  // Hidden rows temporarily revealed (switch off) by clicking them in the
  // hidden-cues list; cleared whenever the switch changes.
  const [revealedIds, setRevealedIds] = useState<Set<string>>(() => new Set())
  const changeShowHidden = useCallback((v: boolean) => {
    setShowHidden(v)
    setRevealedIds(new Set())
  }, [])
  const [privateNotesIndex, setPrivateNotesIndex] = useState<number>(9999)
  const [titleIndex, setTitleIndex] = useState<number>(0)
  const [titleWidth, setTitleWidth] = useState<number>(240)
  const [privateNotesWidth, setPrivateNotesWidth] = useState<number>(210)
  const [focusCueId, setFocusCueId] = useState<string | null>(null)
  // When true, the focused cue's title enters edit mode with all text selected
  // (duplicate-with-edits, #71.2) rather than an empty cursor-at-end.
  const [focusSelectAll, setFocusSelectAll] = useState(false)
  const [focusScriptId, setFocusScriptId] = useState<string | null>(null)
  const [hydrated, setHydrated] = useState(false)
  const lastSelectedRef = useRef<string | null>(null)
  const cuesRef = useRef(cues)
  cuesRef.current = cues
  const cellsRef = useRef(cells)
  cellsRef.current = cells
  const privateNotesRef = useRef(privateNotes)
  privateNotesRef.current = privateNotes
  // Prevents double-submit when add buttons are clicked rapidly
  const addingRef = useRef(false)
  // A newly-added cue is first rendered with a temporary client-side id, then
  // swapped for the real DB id once the insert resolves. Without this map, that
  // swap changes the row's React key, which unmounts/remounts CueRow — dropping
  // whatever the user had already started typing into the still-open editor.
  // This keeps the row's render key stable across the swap.
  const cueRenderKeyRef = useRef<Map<string, string>>(new Map())
  const getRenderKey = useCallback(
    (id: string) => cueRenderKeyRef.current.get(id) ?? id,
    []
  )
  // Tracks which half (top/bottom) the dragged item is over during a drag
  const dragHalfRef = useRef<'top' | 'bottom'>('bottom')

  const history = useUndoHistory()

  // Stable ref so the keydown handler never needs to re-register
  const historyRef = useRef(history)
  historyRef.current = history
  const undoExecutingRef = useRef(false)

  // Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z keyboard shortcuts
  useEffect(() => {
    async function onKey(e: KeyboardEvent) {
      const tag = (e.target as HTMLElement)?.tagName
      // Don't intercept while typing in inputs, textareas, or contenteditable
      if (tag === 'INPUT' || tag === 'TEXTAREA' || (e.target as HTMLElement)?.isContentEditable) return
      if (!e.ctrlKey && !e.metaKey) return
      if (e.key !== 'z' && e.key !== 'y') return
      e.preventDefault()
      // Guard: ignore keydown repeats and concurrent async operations
      if (undoExecutingRef.current) return
      undoExecutingRef.current = true
      try {
        if (e.key === 'z' && !e.shiftKey) {
          const label = await historyRef.current.undo()
          if (label) toast.success(`Undo: ${label}`)
        } else {
          const label = await historyRef.current.redo()
          if (label) toast.success(`Redo: ${label}`)
        }
      } finally {
        undoExecutingRef.current = false
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])

  // Script text size — per-user display preference (localStorage, per rundown).
  const [scriptTextSize, setScriptTextSize] = useState<ScriptTextSize>(DEFAULT_SCRIPT_TEXT_SIZE)
  const handleSaveScriptTextSize = useCallback((size: ScriptTextSize) => {
    setScriptTextSize(size)
    try { window.localStorage.setItem(lsKey(rundown.id, 'scriptTextSize'), size) } catch {}
  }, [rundown.id])

  // Hydrate per-user view state from localStorage after mount.
  useEffect(() => {
    setHiddenCols(loadSet(rundown.id, 'hiddenCols'))
    setCollapsedGroups(loadSet(rundown.id, 'collapsedGroups'))
    if (window.localStorage.getItem(lsKey(rundown.id, 'showHidden')) === '0') setShowHidden(false)
    const tw = window.localStorage.getItem(lsKey(rundown.id, 'titleWidth'))
    const twN = tw ? parseInt(tw, 10) : NaN
    if (!isNaN(twN)) setTitleWidth(twN)
    const pnw = window.localStorage.getItem(lsKey(rundown.id, 'privateNotesWidth'))
    const pnwN = pnw ? parseInt(pnw, 10) : NaN
    if (!isNaN(pnwN)) setPrivateNotesWidth(pnwN)
    const pni = window.localStorage.getItem(lsKey(rundown.id, 'privateNotesIndex'))
    if (pni !== null) {
      const n = parseInt(pni, 10)
      if (!isNaN(n)) setPrivateNotesIndex(n)
    }
    const ti = window.localStorage.getItem(lsKey(rundown.id, 'titleIndex'))
    if (ti !== null) {
      const n = parseInt(ti, 10)
      if (!isNaN(n)) setTitleIndex(n)
    }
    const sts = window.localStorage.getItem(lsKey(rundown.id, 'scriptTextSize'))
    if (isScriptTextSize(sts)) setScriptTextSize(sts)
    setHydrated(true)
  }, [rundown.id])

  // Persist per-user view state — only after hydration, so the initial defaults
  // never clobber the stored values.
  useEffect(() => {
    if (!hydrated) return
    window.localStorage.setItem(lsKey(rundown.id, 'hiddenCols'), JSON.stringify([...hiddenCols]))
  }, [hiddenCols, rundown.id, hydrated])
  useEffect(() => {
    if (!hydrated) return
    window.localStorage.setItem(lsKey(rundown.id, 'collapsedGroups'), JSON.stringify([...collapsedGroups]))
  }, [collapsedGroups, rundown.id, hydrated])
  useEffect(() => {
    if (!hydrated) return
    window.localStorage.setItem(lsKey(rundown.id, 'showHidden'), showHidden ? '1' : '0')
  }, [showHidden, rundown.id, hydrated])
  useEffect(() => {
    if (!hydrated) return
    window.localStorage.setItem(lsKey(rundown.id, 'privateNotesIndex'), String(privateNotesIndex))
  }, [privateNotesIndex, rundown.id, hydrated])
  useEffect(() => {
    if (!hydrated) return
    window.localStorage.setItem(lsKey(rundown.id, 'titleIndex'), String(titleIndex))
  }, [titleIndex, rundown.id, hydrated])
  useEffect(() => {
    if (!hydrated) return
    window.localStorage.setItem(lsKey(rundown.id, 'titleWidth'), String(titleWidth))
  }, [titleWidth, rundown.id, hydrated])
  useEffect(() => {
    if (!hydrated) return
    window.localStorage.setItem(lsKey(rundown.id, 'privateNotesWidth'), String(privateNotesWidth))
  }, [privateNotesWidth, rundown.id, hydrated])

  const visibleColumns = useMemo(
    () => columns.filter((c) => !hiddenCols.has(c.id)),
    [columns, hiddenCols]
  )
  const toggleHideColumn = useCallback((id: string) => {
    setHiddenCols((prev) => {
      const next = new Set(prev)
      next.has(id) ? next.delete(id) : next.add(id)
      return next
    })
  }, [])
  const unhideAllColumns = useCallback(() => setHiddenCols(new Set()), [])

  const handleSearchSelect = useCallback((id: string) => {
    const el = document.querySelector(`[data-cue-id="${id}"]`)
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' })
      el.classList.add('ring-2', 'ring-white', 'ring-inset')
      setTimeout(() => el.classList.remove('ring-2', 'ring-white', 'ring-inset'), 1500)
    }
  }, [])

  // Deep link `?focus=<cueId>` (used by the import summary's warning links):
  // scroll to and flash the cue once after mount, then drop the param.
  useEffect(() => {
    const url = new URL(window.location.href)
    const focus = url.searchParams.get('focus')
    if (!focus || !/^[0-9a-f-]{36}$/i.test(focus)) return
    const t = setTimeout(() => {
      handleSearchSelect(focus)
      url.searchParams.delete('focus')
      window.history.replaceState(window.history.state, '', url)
    }, 300)
    return () => clearTimeout(t)
  }, [handleSearchSelect])

  const toggleCollapse = useCallback((id: string) => {
    setCollapsedGroups((prev) => {
      const next = new Set(prev)
      next.has(id) ? next.delete(id) : next.add(id)
      return next
    })
  }, [])

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  )

  // --- Layout + timing ---
  const layout = useMemo(() => buildCueLayout(cues), [cues])
  // Hidden itself or inside a hidden group. Numbers (layout.numberOf) still
  // count every cue, so hiding/unhiding never renumbers anything.
  const hiddenIds = useMemo(() => effectiveHiddenIds(cues), [cues])

  const searchCues = useMemo<SearchCue[]>(() =>
    layout.docOrder.filter((c) => showHidden || !hiddenIds.has(c.id)).map((c) => ({
      id: c.id,
      displayNumber: formatCueNumber(
        layout.numberOf[c.id] ?? '',
        rundownSettings.cue_number_prefix,
        rundownSettings.cue_number_start,
        rundownSettings.cue_number_digits
      ),
      title: stripHtml(c.title ?? ''),
      cue_type: c.cue_type as 'cue' | 'heading',
    }))
  , [layout, rundownSettings, showHidden, hiddenIds])

  const notFinalCues = useMemo<NotFinalCueRef[]>(() =>
    layout.docOrder
      .filter((c) => c.cue_type !== 'heading' && c.not_final)
      .map((c) => ({
        id: c.id,
        displayNumber: formatCueNumber(
          layout.numberOf[c.id] ?? '',
          rundownSettings.cue_number_prefix,
          rundownSettings.cue_number_start,
          rundownSettings.cue_number_digits
        ),
        title: stripHtml(c.title ?? ''),
      }))
  , [layout, rundownSettings])

  const commitStatusChange = useCallback(async (next: RundownStatus) => {
    setRundownStatus(next)
    setStatusSaving(true)
    try {
      const result = await updateRundownStatus(rundown.id, next)
      if (result?.error) toast.error(result.error)
    } finally {
      setStatusSaving(false)
    }
  }, [rundown.id])

  const handleChangeStatus = useCallback((next: RundownStatus) => {
    if (next === 'finalized' && notFinalCues.length > 0) {
      setFinalizeWarningOpen(true)
      return
    }
    commitStatusChange(next)
  }, [notFinalCues, commitStatusChange])

  // Scrolling to a not-final cue from the finalize-warning dialog must first
  // reveal it — expand its group and drop any active filter that would hide it.
  const handleScrollToNotFinalCue = useCallback((id: string) => {
    const cue = cuesRef.current.find((c) => c.id === id)
    if (cue?.group_id) {
      setCollapsedGroups((prev) => {
        if (!prev.has(cue.group_id!)) return prev
        const next = new Set(prev)
        next.delete(cue.group_id!)
        return next
      })
    }
    setFilters((prev) => (hasActiveFilters(prev) ? emptyFilters() : prev))
    setTimeout(() => handleSearchSelect(id), 50)
  }, [handleSearchSelect])

  const timedCues = useMemo(() => calculateTimings(layout.docOrder), [layout])
  const timedMap = useMemo(
    () => Object.fromEntries(timedCues.map((t) => [t.id, t])) as Record<string, CueTimingOutput>,
    [timedCues]
  )

  // Rule evaluation is debounced 300ms behind edits so typing in a text cell
  // doesn't re-run every active rule on every keystroke.
  const debouncedTimedCues = useDebouncedValue(timedCues, 300)
  const debouncedCells = useDebouncedValue(cells, 300)
  const debouncedPrivateNotes = useDebouncedValue(privateNotes, 300)
  const ruleResults = useMemo(
    () => evaluateRules(rules, debouncedTimedCues, columns, debouncedCells, debouncedPrivateNotes),
    [rules, debouncedTimedCues, columns, debouncedCells, debouncedPrivateNotes]
  )
  const groups = useMemo(
    () => cues.filter((c) => c.cue_type === 'heading').map((h) => ({ id: h.id, title: h.title })),
    [cues]
  )
  // Live navigation skips heading rows and hidden cues (next/prev, hard-start
  // auto-fire and auto-advance all walk this list).
  const liveCues = useMemo(
    () => timedCues.filter((c) => c.cue_type !== 'heading' && !c.is_hidden),
    [timedCues]
  )
  const live = useLiveShow(liveCues)

  // Show control: null leaderToken means the owner is driving (the default).
  // A collaboration link with canRunShow can take control instead — this
  // gate stops our own idle/stale state from clobbering their broadcast.
  const leader = useLeaderState(rundown.id)
  const myLeaderIdentity = collab ? collab.token : null
  const isShowLeader = leader.leaderToken === myLeaderIdentity
  const canRunShow = !collab || collab.canRunShow

  // Presence — who else currently has this rundown open.
  const ownerSessionIdRef = useRef<string>(crypto.randomUUID())
  const me = useMemo(
    () =>
      collab
        ? { id: collab.token, label: collab.label, color: colorForIdentity(collab.token) }
        : { id: ownerSessionIdRef.current, label: 'Owner', color: colorForIdentity('owner') },
    [collab]
  )
  const presentOthers = usePresence(rundown.id, me)

  // Broadcast the live show state (incl. timing) to read-only viewers
  useBroadcastLive(rundown.id, {
    activeCueId: live.activeCueId,
    nextCueId: live.nextCueId,
    status: live.status,
    elapsedMs: live.elapsedMs,
    durationMs: live.activeDurationMs,
    isLive: live.isLive,
  }, isShowLeader)

  // Demotion: notify if someone else takes over show control out from
  // under us — our Run Show UI silently goes read-only otherwise.
  const wasLeaderRef = useRef(isShowLeader)
  useEffect(() => {
    if (wasLeaderRef.current && !isShowLeader) {
      toast(`Show control has been taken by ${leader.leaderLabel}. You are now in view mode.`)
    }
    wasLeaderRef.current = isShowLeader
  }, [isShowLeader, leader.leaderLabel])

  // Owner/non-driving-collaborator follow mode: when someone else is
  // leading, mirror their broadcast state instead of our own (idle) local
  // state, so the current/next cue highlighting and countdown still track
  // the live show. When we ARE the leader, our own state is authoritative
  // and zero-latency, so we use that instead of round-tripping our own
  // broadcast back through the subscription.
  const remoteLive = useLiveSubscription(rundown.id)
  const effectiveLive = useMemo(() => {
    if (isShowLeader) {
      return {
        isLive: live.isLive,
        activeCueId: live.activeCueId,
        nextCueId: live.nextCueId,
        remainingMs: live.remainingMs,
        elapsedMs: live.elapsedMs,
        getElapsedMs: live.getElapsedMs,
      }
    }
    const remoteIsLive = remoteLive.status === 'running' || remoteLive.status === 'paused'
    const getElapsed = () =>
      remoteLive.status === 'running' ? remoteLive.elapsedMs + (Date.now() - remoteLive.sentAt) : remoteLive.elapsedMs
    return {
      isLive: remoteIsLive,
      activeCueId: remoteLive.activeCueId,
      nextCueId: remoteLive.nextCueId,
      remainingMs: remoteLive.durationMs - getElapsed(),
      elapsedMs: getElapsed(),
      getElapsedMs: getElapsed,
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isShowLeader, live.isLive, live.activeCueId, live.nextCueId, live.remainingMs, live.elapsedMs, remoteLive])

  // Take control of the show (reclaiming leadership from whoever held it) and
  // start the transport — optionally from a specific cue rather than the top.
  // "Run show" feedback: claiming show control is a server round trip, so the
  // button flips to a spinner + "Starting…" (and ignores repeat clicks) from the
  // click until live mode is on. Everything before the first await runs
  // synchronously in the click handler, so the loading state lands on the very
  // next paint. On failure/timeout the button is restored and the error shown.
  const [showStarting, setShowStarting] = useState(false)
  const showStartingRef = useRef(false)
  const startShow = useCallback(async (fromCueId?: string) => {
    if (showStartingRef.current) return
    showStartingRef.current = true
    setShowStarting(true)
    try {
      const claim = collab ? collabTakeControl(collab.token) : takeShowControl(rundown.id)
      let timer: ReturnType<typeof setTimeout> | undefined
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Timed out taking show control')), SHOW_START_TIMEOUT_MS)
      })
      const res = await Promise.race([claim, timeout]).finally(() => clearTimeout(timer))
      if (res && 'error' in res && res.error) throw new Error(res.error)
      leader.refresh()
      setSelectedIds(new Set())
      // Batched with the reset below, so the button goes straight from
      // "Starting…" to "End show" with no flash of "Run show" in between.
      live.start(fromCueId)
    } catch (err) {
      toast.error(`Couldn't start the show: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      showStartingRef.current = false
      setShowStarting(false)
    }
  }, [collab, rundown.id, leader, live])

  // When another operator is actively running the show, clicking "Run show"
  // asks whether to resume from their current cue or start over (#68). The cue
  // they're on comes from the leader's broadcast (effectiveLive.activeCueId).
  const remoteActiveCue = !isShowLeader && effectiveLive.activeCueId ? timedMap[effectiveLive.activeCueId] : undefined
  const remoteActiveCueNumber = remoteActiveCue
    ? formatCueNumber(
        layout.numberOf[remoteActiveCue.id] ?? '',
        rundownSettings.cue_number_prefix,
        rundownSettings.cue_number_start,
        rundownSettings.cue_number_digits
      )
    : null

  // Live transport keyboard shortcuts: Space / ArrowDown = next cue, ArrowUp = previous.
  // Stable ref so the keydown handler never needs to re-register.
  const liveRef = useRef(live)
  liveRef.current = live
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (!liveRef.current.isLive) return
      if (e.key !== ' ' && e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
      if (e.ctrlKey || e.metaKey || e.altKey) return
      const el = e.target as HTMLElement | null
      const tag = el?.tagName
      // Don't intercept while typing in inputs, textareas, or contenteditable
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el?.isContentEditable) return
      e.preventDefault()
      // Holding a key down shouldn't rapid-fire through the rundown
      if (e.repeat) return
      if (e.key === 'ArrowUp') liveRef.current.prev()
      else liveRef.current.next()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])

  // ── Follow the live cue ────────────────────────────────────────────────────
  // Driven by the synced current cue (effectiveLive), so it works the same for
  // the show runner, the owner watching a collaborator drive, and collaborators
  // watching (#69). The runner re-pins on every advance and keeps manual
  // scrolls in between; anyone just watching pauses following when they
  // scroll away and resumes from the "Jump to current cue" pill.
  const cueScrollRef = useRef<HTMLDivElement>(null)
  const gridContentRef = useRef<HTMLDivElement>(null)
  const follow = useFollowLiveCue({
    scrollRef: cueScrollRef,
    activeCueId: effectiveLive.activeCueId,
    isLive: effectiveLive.isLive,
    pauseOnManualScroll: !isShowLeader,
  })

  const firstCueId = liveCues[0]?.id ?? null
  // Auto-start toggle between cues: shown only when the next cue is soft-start.
  // Value = next cue's auto_start flag; null = no toggle (last cue / next is hard).
  const nextAutoStartOf = useMemo(() => {
    const map: Record<string, boolean | null> = {}
    liveCues.forEach((c, i) => {
      const next = liveCues[i + 1]
      map[c.id] = next && next.start_type === 'soft' ? next.auto_start : null
    })
    return map
  }, [liveCues])

  const toggleNextAutoStart = useCallback(
    (cueId: string) => {
      const idx = liveCues.findIndex((c) => c.id === cueId)
      const next = idx >= 0 ? liveCues[idx + 1] : null
      if (!next || next.start_type !== 'soft') return
      const value = !next.auto_start
      setCues((prev) =>
        prev.map((c) => (c.id === next.id ? { ...c, auto_start: value } : c))
      )
      actions.updateCue(next.id, { auto_start: value })
    },
    [liveCues, rundown.id]
  )

  const realCueCount = useMemo(
    () => cues.filter((c) => c.cue_type !== 'heading' && !hiddenIds.has(c.id)).length,
    [cues, hiddenIds]
  )
  const totalDurationMs = useMemo(
    () => cues.reduce((s, c) => s + (c.cue_type === 'heading' || hiddenIds.has(c.id) ? 0 : c.duration_ms), 0),
    [cues, hiddenIds]
  )
  // Hidden cues (a hidden group counts its cues; a hidden empty heading counts 1).
  const hiddenCount = useMemo(() => {
    const withChildren = new Set(cues.filter((c) => c.group_id).map((c) => c.group_id))
    return cues.filter((c) => hiddenIds.has(c.id) && (c.cue_type !== 'heading' || !withChildren.has(c.id))).length
  }, [cues, hiddenIds])
  // Rows for the hidden-cues popover, in document order. A hidden group lists
  // its cues beneath it; hidden cues of a visible group sit under a label row
  // with the group's number/name.
  const hiddenEntries = useMemo<HiddenCueEntry[]>(() => {
    const fmt = (raw: string) => formatCueNumber(raw, rundownSettings.cue_number_prefix, rundownSettings.cue_number_start, rundownSettings.cue_number_digits)
    const out: HiddenCueEntry[] = []
    const child = (ch: Cue, canUnhide: boolean): HiddenCueEntry => ({
      id: ch.id, number: fmt(layout.numberOf[ch.id] ?? ''), title: ch.title, durationMs: ch.duration_ms, depth: 1, kind: 'cue', canUnhide,
    })
    for (const item of layout.items) {
      if (item.type === 'group') {
        const h = item.heading
        if (h.hidden) {
          out.push({
            id: h.id, number: fmt(item.number), title: h.title,
            durationMs: item.children.length ? item.children.filter((c) => !c.hidden).reduce((t, c) => t + c.duration_ms, 0) : null,
            depth: 0, kind: item.children.length ? 'group' : 'heading', canUnhide: true,
          })
          for (const ch of item.children) out.push(child(ch, !!ch.hidden))
        } else {
          const hiddenKids = item.children.filter((c) => c.hidden)
          if (hiddenKids.length) {
            out.push({ id: h.id, number: fmt(item.number), title: h.title, durationMs: null, depth: 0, kind: 'label', canUnhide: false })
            for (const ch of hiddenKids) out.push(child(ch, true))
          }
        }
      } else if (item.cue.hidden) {
        out.push({ id: item.cue.id, number: fmt(item.number), title: item.cue.title, durationMs: item.cue.duration_ms, depth: 0, kind: 'cue', canUnhide: true })
      }
    }
    return out
  }, [layout, rundownSettings])
  const showHiddenRows = showHidden && !effectiveLive.isLive
  const isRevealed = (id: string) => !effectiveLive.isLive && revealedIds.has(id)

  // Filters only affect which rows render — the timing/live pipeline above
  // always sees every cue, so hiding a cue from view can never skip it live.
  const filtersActive = hasActiveFilters(filters)
  const visibility = useMemo(() => {
    const v = computeCueVisibility(layout, filters, cells)
    if (showHiddenRows) return v
    // Hidden cues drop out of the grid (and the live show) entirely — except
    // rows the user just jumped to from the hidden-cues list.
    const keep = (id: string) => !hiddenIds.has(id) || (!effectiveLive.isLive && revealedIds.has(id))
    return {
      ...v,
      cueIds: new Set([...v.cueIds].filter(keep)),
      headingIds: new Set([...v.headingIds].filter(keep)),
    }
  }, [layout, filters, cells, showHiddenRows, hiddenIds, revealedIds, effectiveLive.isLive])
  const visibleCueCount = useMemo(
    () => cues.filter((c) => c.cue_type !== 'heading' && !hiddenIds.has(c.id) && visibility.cueIds.has(c.id)).length,
    [cues, visibility, hiddenIds]
  )
  const visibleDurationMs = useMemo(
    () =>
      cues.reduce(
        (s, c) => s + (c.cue_type === 'heading' || hiddenIds.has(c.id) || !visibility.cueIds.has(c.id) ? 0 : c.duration_ms),
        0
      ),
    [cues, visibility, hiddenIds]
  )
  const plannedEndMs = computePlannedEndMs(timedCues)

  const selectableIds = useMemo(() => layout.docOrder.map((c) => c.id), [layout])
  const canUngroup = useMemo(
    () => cues.some((c) => selectedIds.has(c.id) && (c.cue_type === 'heading' || c.group_id)),
    [cues, selectedIds]
  )

  // --- Selection ---
  const handleSelect = useCallback(
    (id: string, mods: { shift: boolean; meta: boolean }) => {
      setSelectedIds((prev) => {
        if (mods.shift && lastSelectedRef.current) {
          const a = selectableIds.indexOf(lastSelectedRef.current)
          const b = selectableIds.indexOf(id)
          if (a >= 0 && b >= 0) {
            const [lo, hi] = a < b ? [a, b] : [b, a]
            const next = new Set(prev)
            for (let i = lo; i <= hi; i++) next.add(selectableIds[i])
            return next
          }
        }
        if (mods.meta) {
          const next = new Set(prev)
          next.has(id) ? next.delete(id) : next.add(id)
          lastSelectedRef.current = id
          return next
        }
        lastSelectedRef.current = id
        if (prev.has(id) && prev.size === 1) return new Set()
        return new Set([id])
      })
    },
    [selectableIds]
  )

  const refreshCues = useCallback(async () => {
    const r = await actions.getRundownCues()
    setCues(r.cues.map(normalizeCue))
    setCells(cellsToMap(r.cells))
    setCellAttachments(cellAttachmentsToMap(r.cells))
  }, [actions])

  // --- Add cue ---
  async function handleAddCue() {
    if (addingRef.current) return
    addingRef.current = true
    const maxPos = cues.reduce((m, c) => Math.max(m, c.position), -1)
    const optimisticCue: Cue = {
      id: `temp-${Date.now()}`,
      rundown_id: rundown.id,
      position: maxPos + 1,
      cue_number: '',
      cue_type: 'cue',
      group_id: null,
      title: '',
      subtitle: null,
      start_type: 'soft',
      start_time_override: null,
      auto_start: false,
      duration_ms: 0,
      duration_mode: 'manual',
      scripts: [],
      not_final: false,
      hidden: false,
      background_color: null,
      locked: false,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      deleted_at: null,
    }
    setCues((prev) => [...prev, optimisticCue])
    setFocusCueId(optimisticCue.id)
    cueRenderKeyRef.current.set(optimisticCue.id, optimisticCue.id)
    try {
      const result = await actions.addCue(maxPos)
      if (result.error) {
        toast.error(result.error)
        setCues((prev) => prev.filter((c) => c.id !== optimisticCue.id))
        setFocusCueId(null)
        cueRenderKeyRef.current.delete(optimisticCue.id)
      } else if (result.cue) {
        const realCue = normalizeCue(result.cue)
        const stableKey = cueRenderKeyRef.current.get(optimisticCue.id) ?? optimisticCue.id
        cueRenderKeyRef.current.delete(optimisticCue.id)
        cueRenderKeyRef.current.set(realCue.id, stableKey)
        // Merge onto whatever is currently in local state (not `realCue` wholesale) —
        // the user may have already typed into and confirmed the title while the
        // insert was in flight, and that edit must win over the DB's empty value.
        setCues((prev) => prev.map((c) => (c.id === optimisticCue.id
          ? { ...c, id: realCue.id, cue_number: realCue.cue_number, position: realCue.position, created_at: realCue.created_at, updated_at: realCue.updated_at }
          : c)))
        setFocusCueId(realCue.id)
        history.push({
          label: 'Add cue',
          undo: async () => {
            setCues((prev) => prev.filter((c) => c.id !== realCue.id))
            await actions.deleteCue(realCue.id)
          },
          redo: async () => {
            await actions.restoreCue(realCue.id)
            await refreshCues()
          },
        })
      }
    } finally {
      addingRef.current = false
    }
  }

  async function handleAddHeading() {
    if (addingRef.current) return
    addingRef.current = true
    const maxPos = cues.reduce((m, c) => Math.max(m, c.position), -1)
    const optimisticCue: Cue = {
      id: `temp-${Date.now()}`,
      rundown_id: rundown.id,
      position: maxPos + 1,
      cue_number: '',
      cue_type: 'heading',
      group_id: null,
      title: '',
      subtitle: null,
      start_type: 'soft',
      start_time_override: null,
      auto_start: false,
      duration_ms: 0,
      duration_mode: 'manual',
      scripts: [],
      not_final: false,
      hidden: false,
      background_color: null,
      locked: false,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      deleted_at: null,
    }
    setCues((prev) => [...prev, optimisticCue])
    setFocusCueId(optimisticCue.id)
    cueRenderKeyRef.current.set(optimisticCue.id, optimisticCue.id)
    try {
      const result = await actions.addHeading(maxPos)
      if (result.error) {
        toast.error(result.error)
        setCues((prev) => prev.filter((c) => c.id !== optimisticCue.id))
        setFocusCueId(null)
        cueRenderKeyRef.current.delete(optimisticCue.id)
      } else if (result.cue) {
        const realCue = normalizeCue(result.cue)
        const stableKey = cueRenderKeyRef.current.get(optimisticCue.id) ?? optimisticCue.id
        cueRenderKeyRef.current.delete(optimisticCue.id)
        cueRenderKeyRef.current.set(realCue.id, stableKey)
        setCues((prev) => prev.map((c) => (c.id === optimisticCue.id
          ? { ...c, id: realCue.id, cue_number: realCue.cue_number, position: realCue.position, created_at: realCue.created_at, updated_at: realCue.updated_at }
          : c)))
        setFocusCueId(realCue.id)
        history.push({
          label: 'Add heading',
          undo: async () => {
            setCues((prev) => prev.filter((c) => c.id !== realCue.id))
            await actions.deleteCue(realCue.id)
          },
          redo: async () => {
            await actions.restoreCue(realCue.id)
            await refreshCues()
          },
        })
      }
    } finally {
      addingRef.current = false
    }
  }

  const handleConvertToHeading = useCallback((id: string) => {
    setCues((prev) =>
      prev.map((c) =>
        c.id === id
          ? { ...c, cue_type: 'heading' as const, group_id: null, duration_ms: 0, start_type: 'soft' as const, start_time_override: null }
          : c
      )
    )
    actions.updateCue(id, { cue_type: 'heading', group_id: null, duration_ms: 0, start_type: 'soft', start_time_override: null }).then((r) => {
      if (r.error) { toast.error(r.error); refreshCues() }
    })
  }, [actions, refreshCues])

  const handleConvertToCue = useCallback((id: string) => {
    setCues((prev) =>
      prev.map((c) => c.id === id ? { ...c, cue_type: 'cue' as const } : c)
    )
    actions.updateCue(id, { cue_type: 'cue' }).then((r) => {
      if (r.error) { toast.error(r.error); refreshCues() }
    })
  }, [actions, refreshCues])

  const handleAddCueAt = useCallback(async (id: string, direction: 'above' | 'below') => {
    if (addingRef.current) return
    addingRef.current = true
    const sorted = [...cuesRef.current].sort((a, b) => a.position - b.position)
    const idx = sorted.findIndex((c) => c.id === id)
    if (idx < 0) { addingRef.current = false; return }
    const targetCue = sorted[idx]
    // Inherit the group_id so cues added inside a group stay inside it (#45)
    const groupId = targetCue.group_id ?? undefined
    try {
      const r = await actions.addCue(sorted.length, groupId)
      if (r.error || !r.cue) { toast.error(r.error ?? 'Failed to add cue'); return }
      const newCue = normalizeCue(r.cue)
      setFocusCueId(newCue.id)
      const orderIds = sorted.map((c) => c.id)
      orderIds.splice(direction === 'above' ? idx : idx + 1, 0, newCue.id)
      // Optimistic reorder: avoid a refreshCues() roundtrip that can race with Supabase replication
      setCues(() => orderIds.map((oid, i) => {
        if (oid === newCue.id) return { ...newCue, position: i }
        const c = cuesRef.current.find((x) => x.id === oid)
        return c ? { ...c, position: i } : null
      }).filter(Boolean) as typeof sorted)
      await actions.reorderCues(orderIds)
    } finally {
      addingRef.current = false
    }
  }, [rundown.id, setFocusCueId])

  const handleAddCueAtHeading = useCallback(async (id: string, direction: 'above' | 'below') => {
    if (direction === 'above') {
      await handleAddCueAt(id, 'above')
    } else {
      // For group headings: add after the last child; for standalone headings: after the heading
      const groupItem = layout.items.find((item) => item.type === 'group' && item.heading.id === id)
      if (groupItem && groupItem.type === 'group' && groupItem.children.length > 0) {
        const lastChild = groupItem.children[groupItem.children.length - 1]
        await handleAddCueAt(lastChild.id, 'below')
      } else {
        await handleAddCueAt(id, 'below')
      }
    }
  }, [handleAddCueAt, layout])

  const handleRemoveFromGroup = useCallback(async (cueId: string) => {
    const cue = cuesRef.current.find((c) => c.id === cueId)
    if (!cue?.group_id) return
    const groupItem = layout.items.find((item) => item.type === 'group' && item.heading.id === cue.group_id)
    const sorted = [...cuesRef.current].sort((a, b) => a.position - b.position)
    // Find the last member of the group to insert after it
    const lastMemberId = groupItem && groupItem.type === 'group' && groupItem.children.length > 0
      ? groupItem.children[groupItem.children.length - 1].id
      : cue.group_id
    const withoutCue = sorted.filter((c) => c.id !== cueId).map((c) => c.id)
    const insertAfterIdx = withoutCue.findIndex((id) => id === lastMemberId)
    withoutCue.splice(insertAfterIdx + 1, 0, cueId)
    // Optimistic update
    setCues((prev) => {
      const pm = new Map(withoutCue.map((id, i) => [id, i]))
      return prev.map((c) => c.id === cueId
        ? { ...c, group_id: null, position: pm.get(c.id) ?? c.position }
        : { ...c, position: pm.get(c.id) ?? c.position }
      )
    })
    const [r1, r2] = await Promise.all([
      actions.updateCue(cueId, { group_id: null }),
      actions.reorderCues(withoutCue),
    ])
    const r = r1.error ? r1 : r2
    if (r.error) { toast.error(r.error); refreshCues() }
  }, [layout, actions, refreshCues])

  const handleDuplicateSingle = useCallback(async (id: string) => {
    setDuplicatingIds((prev) => new Set(prev).add(id))
    try {
      const r = await actions.duplicateCues([id])
      if (r.error) { toast.error(r.error); return }
      await refreshCues()
      // Drop into the new row's title with the copied text selected, so the
      // user can immediately type over it or extend it (#71.2). The collab RPC
      // doesn't return the new id, so this is an owner-side nicety.
      const newId = r.newIds?.[id]
      if (newId) {
        setFocusSelectAll(true)
        setFocusCueId(newId)
      }
    } finally {
      setDuplicatingIds((prev) => { const n = new Set(prev); n.delete(id); return n })
    }
  }, [actions, refreshCues])

  // --- Single-cue handlers (passed to rows) ---
  const handleDeleteCue = useCallback((id: string) => {
    const snap = cuesRef.current.find((c) => c.id === id)
    setCues((prev) => prev.filter((c) => c.id !== id))
    setSelectedIds((prev) => { const n = new Set(prev); n.delete(id); return n })
    actions.deleteCue(id).then((r) => {
      if (r.error) { toast.error(r.error); refreshCues() }
    })
    if (snap) {
      history.push({
        label: `Delete "${stripHtml(snap.title) || 'Untitled cue'}"`,
        undo: async () => {
          await actions.restoreCue(id)
          await refreshCues()
        },
        redo: async () => {
          setCues((prev) => prev.filter((c) => c.id !== id))
          await actions.deleteCue(id)
        },
      })
    }
  }, [rundown.id, refreshCues, history.push])
  // --- Hide / unhide ---
  // The running cue (or a group containing it) can't be hidden.
  const activeCueIdRef = useRef<string | null>(null)
  activeCueIdRef.current = effectiveLive.isLive ? effectiveLive.activeCueId : null
  const hideBlockedReason = useCallback((ids: string[]): string | null => {
    const active = activeCueIdRef.current
    if (!active) return null
    const activeCue = cuesRef.current.find((c) => c.id === active)
    const blocked = ids.some((id) => id === active || (activeCue?.group_id && activeCue.group_id === id))
    return blocked ? "The cue that's running can't be hidden — move on to another cue first" : null
  }, [])

  // Hide state from other sessions (DB is the source of truth; this saves a reload).
  const notifyHidden = useHiddenCueSync(rundown.id, (ids, hidden) => {
    const set = new Set(ids)
    setCues((prev) => prev.map((c) => (set.has(c.id) ? { ...c, hidden } : c)))
  })

  const applyHidden = useCallback(async (ids: string[], hidden: boolean) => {
    if (hidden) {
      const reason = hideBlockedReason(ids)
      if (reason) { toast.error(reason); return }
    }
    const set = new Set(ids)
    setCues((prev) => prev.map((c) => (set.has(c.id) ? { ...c, hidden } : c)))
    const r = await trackSave(actions.setCuesHidden(ids, hidden))
    if (r?.error) { toast.error(r.error); await refreshCues(); return }
    notifyHidden(ids, hidden)
  }, [actions, trackSave, refreshCues, notifyHidden, hideBlockedReason])

  /** Hide or unhide cues/groups (undoable). Only cues whose own flag changes
   *  are touched, so undo restores exactly the previous state. */
  const handleSetHidden = useCallback((ids: string[], hidden: boolean) => {
    const targets = ids.filter((id) => {
      const c = cuesRef.current.find((x) => x.id === id)
      return c && !!c.hidden !== hidden
    })
    if (targets.length === 0) return
    if (hidden) {
      const reason = hideBlockedReason(targets)
      if (reason) { toast.error(reason); return }
    }
    void applyHidden(targets, hidden)
    const first = cuesRef.current.find((c) => c.id === targets[0])
    const noun = targets.length > 1
      ? `${targets.length} cues`
      : first?.cue_type === 'heading' ? 'group' : 'cue'
    history.push({
      label: `${hidden ? 'Hide' : 'Unhide'} ${noun}`,
      undo: () => applyHidden(targets, !hidden),
      redo: () => applyHidden(targets, hidden),
    })
  }, [applyHidden, hideBlockedReason, history.push])
  const handleHideOne = useCallback((id: string) => handleSetHidden([id], true), [handleSetHidden])
  const handleUnhideOne = useCallback((id: string) => handleSetHidden([id], false), [handleSetHidden])
  // One undo step for everything.
  const handleUnhideAll = useCallback(() => {
    handleSetHidden(cuesRef.current.filter((c) => c.hidden).map((c) => c.id), false)
  }, [handleSetHidden])

  // Jump to a hidden cue from the list: a cue inside a hidden group is folded
  // into the group's row, so go there; reveal it if hidden rows are off.
  const handleRevealHidden = useCallback((id: string) => {
    const byId = new Map(cuesRef.current.map((c) => [c.id, c]))
    const cue = byId.get(id)
    if (!cue) return
    const group = cue.group_id ? byId.get(cue.group_id) : undefined
    const target = group?.hidden ? group.id : id
    setRevealedIds((prev) => (prev.has(target) ? prev : new Set(prev).add(target)))
    if (group && !group.hidden) {
      setCollapsedGroups((prev) => {
        if (!prev.has(group.id)) return prev
        const next = new Set(prev)
        next.delete(group.id)
        return next
      })
    }
    setFilters((prev) => (hasActiveFilters(prev) ? emptyFilters() : prev))
    setTimeout(() => handleSearchSelect(target), 60)
  }, [handleSearchSelect])

  const handleUpdateCue = useCallback((id: string, updates: Partial<Cue>) => {
    setCues((prev) => prev.map((c) => (c.id === id ? { ...c, ...updates } : c)))
  }, [])
  const handleCellChange = useCallback((cueId: string, columnId: string, content: string) => {
    setCells((prev) => ({ ...prev, [`${cueId}:${columnId}`]: content }))
  }, [])
  const handleCellAttachmentsChange = useCallback(
    (cueId: string, columnId: string, attachments: CellAttachment[]) => {
      setCellAttachments((prev) => ({ ...prev, [`${cueId}:${columnId}`]: attachments }))
    },
    []
  )
  const handlePrivateNoteChange = useCallback((cueId: string, content: string) => {
    setPrivateNotes((prev) => ({ ...prev, [cueId]: content }))
  }, [])

  // --- Script/talent-text handlers ---
  const handleAddScript = useCallback((cueId: string) => {
    const cue = cuesRef.current.find((c) => c.id === cueId)
    if (!cue) return
    const block = newScriptBlock()
    const scripts = [...cue.scripts, block]
    setFocusScriptId(block.id)
    setCues((prev) => prev.map((c) => (c.id === cueId ? { ...c, scripts } : c)))
    trackSave(actions.updateCue(cueId, { scripts }))
  }, [rundown.id, trackSave])

  const handleScriptsChange = useCallback((cueId: string, scripts: ScriptBlock[]) => {
    const cue = cuesRef.current.find((c) => c.id === cueId)
    if (!cue) return
    const updates: Partial<Cue> = { scripts }
    if (cue.duration_mode === 'auto') {
      const words = scriptsWordCount(scripts)
      // Zero words shouldn't zero out the duration — keep the last computed value (#54 edge case).
      if (words > 0) updates.duration_ms = autoDurationMs(words)
    }
    setCues((prev) => prev.map((c) => (c.id === cueId ? { ...c, ...updates } : c)))
    trackSave(actions.updateCue(cueId, updates))
  }, [rundown.id, trackSave])

  const handleDeleteScript = useCallback((cueId: string, scriptId: string) => {
    const cue = cuesRef.current.find((c) => c.id === cueId)
    if (!cue) return
    const scripts = cue.scripts.filter((s) => s.id !== scriptId)
    const updates: Partial<Cue> = { scripts }
    if (scripts.length === 0 && cue.duration_mode === 'auto') {
      // Revert to manual, preserving the last auto-computed duration as-is.
      updates.duration_mode = 'manual'
    }
    setCues((prev) => prev.map((c) => (c.id === cueId ? { ...c, ...updates } : c)))
    trackSave(actions.updateCue(cueId, updates))
  }, [rundown.id, trackSave])

  const handleToggleScriptCollapsed = useCallback((cueId: string, scriptId: string) => {
    const cue = cuesRef.current.find((c) => c.id === cueId)
    if (!cue) return
    const scripts = cue.scripts.map((s) => (s.id === scriptId ? { ...s, collapsed: !s.collapsed } : s))
    setCues((prev) => prev.map((c) => (c.id === cueId ? { ...c, scripts } : c)))
    actions.updateCue(cueId, { scripts })
  }, [rundown.id])

  const handleSetDurationMode = useCallback((cueId: string, mode: 'manual' | 'auto') => {
    const cue = cuesRef.current.find((c) => c.id === cueId)
    if (!cue) return
    const updates: Partial<Cue> = { duration_mode: mode }
    if (mode === 'auto') {
      const words = scriptsWordCount(cue.scripts)
      if (words > 0) updates.duration_ms = autoDurationMs(words)
    }
    setCues((prev) => prev.map((c) => (c.id === cueId ? { ...c, ...updates } : c)))
    trackSave(actions.updateCue(cueId, updates))
  }, [rundown.id, trackSave])

  // Columns-dropdown bulk actions: expand/collapse every script block in the rundown at once.
  const handleSetAllScriptsCollapsed = useCallback(async (collapsed: boolean) => {
    const affected = cuesRef.current.filter((c) => c.scripts.length > 0)
    if (affected.length === 0) return
    const nextScriptsByCue = new Map(
      affected.map((c) => [c.id, c.scripts.map((s) => ({ ...s, collapsed }))])
    )
    setCues((prev) =>
      prev.map((c) => (nextScriptsByCue.has(c.id) ? { ...c, scripts: nextScriptsByCue.get(c.id)! } : c))
    )
    await Promise.all(
      affected.map((c) => actions.updateCue(c.id, { scripts: nextScriptsByCue.get(c.id)! }))
    )
  }, [rundown.id])

  // --- Batch handlers ---
  const handleSelectAll = useCallback(() => setSelectedIds(new Set(selectableIds)), [selectableIds])
  const handleClearSelection = useCallback(() => setSelectedIds(new Set()), [])

  const handleBatchDelete = useCallback(async () => {
    const ids = [...selectedIds]
    if (ids.length === 0) return
    setCues((prev) => prev.filter((c) => !selectedIds.has(c.id)))
    setSelectedIds(new Set())
    const r = await actions.deleteCues(ids)
    if (r.error) { toast.error(r.error); refreshCues(); return }
    history.push({
      label: `Delete ${ids.length} cue${ids.length > 1 ? 's' : ''}`,
      undo: async () => {
        await Promise.all(ids.map((id) => actions.restoreCue(id)))
        await refreshCues()
      },
      redo: async () => {
        setCues((prev) => prev.filter((c) => !ids.includes(c.id)))
        await actions.deleteCues(ids)
      },
    })
  }, [selectedIds, rundown.id, refreshCues, history.push])

  const handleBatchBackground = useCallback(async (color: string | null) => {
    const ids = [...selectedIds]
    if (ids.length === 0) return
    setCues((prev) => prev.map((c) => (selectedIds.has(c.id) ? { ...c, background_color: color } : c)))
    const r = await trackSave(actions.setCuesBackground(ids, color))
    if (r.error) toast.error(r.error)
  }, [selectedIds, rundown.id, trackSave])

  // --- Bulk field edit (#71.3): set a column/duration/not-final value on every
  // selected leaf cue at once. Heading rows are never touched. Each op is a
  // single undoable history entry with an Undo toast. ---
  const undoToast = useCallback((label: string) => {
    toast.success(label, { action: { label: 'Undo', onClick: () => { historyRef.current.undo() } } })
  }, [])

  const handleBulkSetCell = useCallback(async (colId: string, rawValue: string) => {
    const targets = cuesRef.current.filter((c) => selectedIds.has(c.id) && c.cue_type !== 'heading')
    if (targets.length === 0) return
    const col = columns.find((c) => c.id === colId)
    // Richtext cells store HTML; wrap the plain bulk value in a paragraph and
    // escape it. Dropdown values already arrive as a JSON array string.
    const value =
      col?.col_type === 'richtext'
        ? (rawValue.trim() ? `<p>${rawValue.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</p>` : '')
        : rawValue
    const before = targets.map((c) => ({ id: c.id, val: cellsRef.current[`${c.id}:${colId}`] ?? '' }))
    const applyValue = (v: string, forIds: string[]) =>
      setCells((m) => { const n = { ...m }; for (const id of forIds) n[`${id}:${colId}`] = v; return n })
    applyValue(value, targets.map((t) => t.id))
    await Promise.all(targets.map((t) => trackSave(actions.upsertCell(t.id, colId, value))))
    history.push({
      label: `Set ${col?.name ?? 'field'} on ${targets.length} cues`,
      undo: async () => {
        setCells((m) => { const n = { ...m }; for (const b of before) n[`${b.id}:${colId}`] = b.val; return n })
        await Promise.all(before.map((b) => actions.upsertCell(b.id, colId, b.val)))
      },
      redo: async () => {
        applyValue(value, targets.map((t) => t.id))
        await Promise.all(targets.map((t) => actions.upsertCell(t.id, colId, value)))
      },
    })
    undoToast(`Updated ${col?.name ?? 'field'} on ${targets.length} cue${targets.length > 1 ? 's' : ''}`)
  }, [selectedIds, columns, actions, trackSave, history, undoToast])

  const handleBulkSetDuration = useCallback(async (ms: number) => {
    const targets = cuesRef.current.filter((c) => selectedIds.has(c.id) && c.cue_type !== 'heading')
    if (targets.length === 0) return
    const before = targets.map((c) => ({ id: c.id, duration_ms: c.duration_ms, duration_mode: c.duration_mode }))
    setCues((prev) => prev.map((c) => (selectedIds.has(c.id) && c.cue_type !== 'heading' ? { ...c, duration_ms: ms, duration_mode: 'manual' as const } : c)))
    await Promise.all(targets.map((t) => trackSave(actions.updateCue(t.id, { duration_ms: ms, duration_mode: 'manual' }))))
    history.push({
      label: `Set duration on ${targets.length} cues`,
      undo: async () => {
        setCues((prev) => prev.map((c) => { const b = before.find((x) => x.id === c.id); return b ? { ...c, duration_ms: b.duration_ms, duration_mode: b.duration_mode } : c }))
        await Promise.all(before.map((b) => actions.updateCue(b.id, { duration_ms: b.duration_ms, duration_mode: b.duration_mode })))
      },
      redo: async () => {
        setCues((prev) => prev.map((c) => (before.some((b) => b.id === c.id) ? { ...c, duration_ms: ms, duration_mode: 'manual' as const } : c)))
        await Promise.all(targets.map((t) => actions.updateCue(t.id, { duration_ms: ms, duration_mode: 'manual' })))
      },
    })
    undoToast(`Set duration on ${targets.length} cue${targets.length > 1 ? 's' : ''}`)
  }, [selectedIds, actions, trackSave, history, undoToast])

  const handleBulkSetNotFinal = useCallback(async (value: boolean) => {
    const targets = cuesRef.current.filter((c) => selectedIds.has(c.id) && c.cue_type !== 'heading')
    if (targets.length === 0) return
    const before = targets.map((c) => ({ id: c.id, not_final: c.not_final }))
    setCues((prev) => prev.map((c) => (selectedIds.has(c.id) && c.cue_type !== 'heading' ? { ...c, not_final: value } : c)))
    await Promise.all(targets.map((t) => trackSave(actions.updateCue(t.id, { not_final: value }))))
    history.push({
      label: `${value ? 'Flag' : 'Clear'} not-final on ${targets.length} cues`,
      undo: async () => {
        setCues((prev) => prev.map((c) => { const b = before.find((x) => x.id === c.id); return b ? { ...c, not_final: b.not_final } : c }))
        await Promise.all(before.map((b) => actions.updateCue(b.id, { not_final: b.not_final })))
      },
      redo: async () => {
        setCues((prev) => prev.map((c) => (before.some((b) => b.id === c.id) ? { ...c, not_final: value } : c)))
        await Promise.all(targets.map((t) => actions.updateCue(t.id, { not_final: value })))
      },
    })
    undoToast(`${value ? 'Marked' : 'Cleared'} not-final on ${targets.length} cue${targets.length > 1 ? 's' : ''}`)
  }, [selectedIds, actions, trackSave, history, undoToast])

  // Common value of a column across the selected leaf cues (null = mixed), so
  // the bulk editor can show a "Multiple values" placeholder.
  const bulkCommonCellValue = useCallback((colId: string): string | null => {
    const targets = cuesRef.current.filter((c) => selectedIds.has(c.id) && c.cue_type !== 'heading')
    if (targets.length === 0) return ''
    const vals = new Set(targets.map((t) => cellsRef.current[`${t.id}:${colId}`] ?? ''))
    return vals.size === 1 ? [...vals][0] : null
  }, [selectedIds])

  const handleDuplicate = useCallback(async () => {
    const ids = [...selectedIds]
    if (ids.length === 0) return
    setBatchDuplicating(true)
    try {
      const r = await actions.duplicateCues(ids)
      if (r.error) return toast.error(r.error)
      await refreshCues()
      setSelectedIds(new Set())
    } finally {
      setBatchDuplicating(false)
    }
  }, [selectedIds, rundown.id, refreshCues])

  const handleGroup = useCallback(async () => {
    const ids = [...selectedIds]
    if (ids.length === 0) return
    const r = await actions.groupCues(ids)
    if (r.error) return toast.error(r.error)
    await refreshCues()
    setSelectedIds(new Set())
  }, [selectedIds, rundown.id, refreshCues])

  const handleUngroup = useCallback(async () => {
    const ids = [...selectedIds]
    if (ids.length === 0) return
    const r = await actions.ungroupCues(ids)
    if (r.error) return toast.error(r.error)
    await refreshCues()
    setSelectedIds(new Set())
  }, [selectedIds, rundown.id, refreshCues])

  const handleUngroupOne = useCallback(async (headingId: string) => {
    const r = await actions.ungroupCues([headingId])
    if (r.error) return toast.error(r.error)
    await refreshCues()
  }, [rundown.id, refreshCues])

  const handleDeleteGroup = useCallback(async (headingId: string) => {
    setCues((prev) => prev.filter((c) => c.id !== headingId))
    const r = await actions.deleteCues([headingId])
    if (r.error) { toast.error(r.error) }
    await refreshCues()
  }, [rundown.id, refreshCues])

  const handleMove = useCallback(async (target: 'top' | 'bottom' | number) => {
    const order = layout.docOrder.map((c) => c.id)
    const sel = order.filter((id) => selectedIds.has(id))
    if (sel.length === 0) return
    const rest = order.filter((id) => !selectedIds.has(id))
    const idx =
      target === 'top' ? 0 : target === 'bottom' ? rest.length : Math.max(0, Math.min(rest.length, target))
    const newOrder = [...rest.slice(0, idx), ...sel, ...rest.slice(idx)]
    const pm = new Map(newOrder.map((id, i) => [id, i]))
    setCues((prev) => prev.map((c) => ({ ...c, position: pm.get(c.id) ?? c.position })))
    const r = await actions.reorderCues(newOrder)
    if (r.error) { toast.error(r.error); refreshCues() }
  }, [layout, selectedIds, rundown.id, refreshCues])

  // --- Drag reorder (group-aware) ---
  const visibleOrderIds = useCallback(() => {
    const ids: string[] = []
    for (const item of layout.items) {
      if (item.type === 'group') {
        ids.push(item.heading.id)
        if (!collapsedGroups.has(item.heading.id)) for (const ch of item.children) ids.push(ch.id)
      } else ids.push(item.cue.id)
    }
    return ids
  }, [layout, collapsedGroups])

  // What SortableContext/JSX should actually render — visibleOrderIds() stays
  // unfiltered so drag-reorder math keeps operating on the true document order.
  // Children of a hidden group are folded into the group's hidden row.
  const renderableIds = useMemo(() => {
    const byId = new Map(cues.map((c) => [c.id, c]))
    return visibleOrderIds().filter((id) => {
      if (!visibility.cueIds.has(id) && !visibility.headingIds.has(id)) return false
      const gid = byId.get(id)?.group_id
      return !(gid && byId.get(gid)?.hidden)
    })
  }, [visibleOrderIds, visibility, cues])
  // Keyboard grid navigation skips hidden rows (they have no editable cells).
  const navIds = useMemo(() => renderableIds.filter((id) => !hiddenIds.has(id)), [renderableIds, hiddenIds])

  // Brief confirm flash on a grid cell after an imperative fill (repeat value /
  // paste). Applied after a frame so the value's own re-render doesn't wipe it.
  const flashCell = useCallback((cueId: string, colId: string) => {
    requestAnimationFrame(() => {
      const el = document.querySelector(
        `[data-row-id="${CSS.escape(cueId)}"][data-col-id="${CSS.escape(colId)}"]`
      ) as HTMLElement | null
      if (!el) return
      el.classList.remove('cf-cell-flash')
      void el.offsetWidth // restart the animation if already flashing
      el.classList.add('cf-cell-flash')
      window.setTimeout(() => el.classList.remove('cf-cell-flash'), 700)
    })
  }, [])

  // Repeat-last-value (#71.5): Ctrl/Cmd+D in focus mode copies the same column's
  // value from the row immediately above into the (empty) focused cell. Timing
  // columns are excluded, and a non-empty cell is never overwritten.
  const handleRepeatLastValue = useCallback((target: { cueId: string; colId: string }) => {
    const { cueId, colId } = target
    if (colId === 'start' || colId === 'dur') return
    const idx = renderableIds.indexOf(cueId)
    if (idx <= 0) return
    const prevId = renderableIds[idx - 1]
    const emptyText = (s: string) => stripHtml(s ?? '').trim() === ''

    if (colId === 'title') {
      const cur = cuesRef.current.find((c) => c.id === cueId)
      const prev = cuesRef.current.find((c) => c.id === prevId)
      if (!cur || !prev || !emptyText(cur.title) || emptyText(prev.title)) return
      handleUpdateCue(cueId, { title: prev.title })
      trackSave(actions.updateCue(cueId, { title: prev.title }))
      flashCell(cueId, colId)
      return
    }

    if (colId === PRIVATE_NOTES_ID) {
      const cur = privateNotesRef.current[cueId] ?? ''
      const prev = privateNotesRef.current[prevId] ?? ''
      if (!emptyText(cur) || emptyText(prev)) return
      handlePrivateNoteChange(cueId, prev)
      actions.upsertPrivateNote(cueId, prev)
      flashCell(cueId, colId)
      return
    }

    const col = columns.find((c) => c.id === colId)
    if (!col) return
    const curRaw = cellsRef.current[`${cueId}:${colId}`] ?? ''
    const prevRaw = cellsRef.current[`${prevId}:${colId}`] ?? ''
    const isEmpty = (raw: string) =>
      col.col_type === 'dropdown' ? parseDropdownCellValues(raw).length === 0 : emptyText(raw)
    if (!isEmpty(curRaw) || isEmpty(prevRaw)) return
    handleCellChange(cueId, colId, prevRaw)
    trackSave(actions.upsertCell(cueId, colId, prevRaw))
    flashCell(cueId, colId)
  }, [renderableIds, columns, handleUpdateCue, handleCellChange, handlePrivateNoteChange, actions, trackSave, flashCell])

  // Canonical leaf-cue column order (mirrors useGridNavigation.columnAxis) —
  // the axis copy/paste rectangles operate on.
  const columnAxis = useMemo(() => {
    const left = visibleColumns.slice(0, titleIndex).map((c) => c.id)
    const rightCols = visibleColumns.slice(titleIndex)
    const pnInRight = Math.max(0, privateNotesIndex - titleIndex)
    const insertAt = Math.min(Math.max(0, pnInRight), rightCols.length)
    const rightIds = rightCols.map((c) => c.id)
    rightIds.splice(insertAt, 0, PRIVATE_NOTES_ID)
    return ['start', 'dur', ...left, 'title', ...rightIds]
  }, [visibleColumns, titleIndex, privateNotesIndex])

  // Plaintext of a cell for copying to the clipboard.
  const cellPlain = useCallback((cueId: string, colId: string): string => {
    const cue = cuesRef.current.find((c) => c.id === cueId)
    if (!cue) return ''
    if (colId === 'title') return stripHtml(cue.title ?? '')
    if (colId === 'dur') return formatDuration(cue.duration_ms)
    if (colId === 'start') return ''
    if (colId === PRIVATE_NOTES_ID) return stripHtml(privateNotesRef.current[cueId] ?? '')
    const col = columns.find((c) => c.id === colId)
    const raw = cellsRef.current[`${cueId}:${colId}`] ?? ''
    return col?.col_type === 'dropdown' ? parseDropdownCellValues(raw).join(', ') : stripHtml(raw)
  }, [columns])

  // Cell copy/paste (#71.7) — an explicit, mouse-driven internal clipboard
  // (the "Copy cells" / "Paste cells" buttons in CellClipboardOverlay). ⌘C/⌘V
  // are no longer grid shortcuts: they were too easily confused with copying
  // text. The clipboard keeps the raw stored values so formatting survives a
  // paste between compatible columns.
  const [cellClipboard, setCellClipboard] = useState<CellClipboard | null>(null)

  const clipEntry = useCallback((cueId: string, colId: string): ClipEntry | null => {
    const cue = cuesRef.current.find((c) => c.id === cueId)
    if (!cue) return null
    const plain = cellPlain(cueId, colId)
    if (colId === 'start' || colId === 'dur') return { kind: 'timing', raw: plain, plain }
    if (colId === 'title') return { kind: 'title', raw: cue.title ?? '', plain }
    if (colId === PRIVATE_NOTES_ID) return { kind: 'note', raw: privateNotesRef.current[cueId] ?? '', plain }
    const col = columns.find((c) => c.id === colId)
    if (!col) return null
    return { kind: col.col_type === 'dropdown' ? 'dropdown' : 'richtext', raw: cellsRef.current[`${cueId}:${colId}`] ?? '', plain }
  }, [columns, cellPlain])

  const handleCopyCells = useCallback((cells: { cueId: string; colId: string }[]) => {
    if (cells.length === 0) return
    const isHeading = (id: string) => cuesRef.current.find((c) => c.id === id)?.cue_type === 'heading'
    let rowIds = [...new Set(cells.map((c) => c.cueId))].sort((a, b) => renderableIds.indexOf(a) - renderableIds.indexOf(b))
    // Paste only ever fills leaf cue rows, so heading rows inside a copied
    // block would shift everything below them — leave them out.
    const leafRows = rowIds.filter((id) => !isHeading(id))
    if (leafRows.length > 0) rowIds = leafRows
    const colIds = columnAxis.filter((c) => cells.some((x) => x.colId === c))
    const byKey = new Set(cells.map((c) => `${c.cueId}:${c.colId}`))
    const grid = rowIds.map((rid) => colIds.map((cid) => (byKey.has(`${rid}:${cid}`) ? clipEntry(rid, cid) : null)))
    const kept = cells.filter((c) => rowIds.includes(c.cueId))
    setCellClipboard({ cells: kept, grid })
    // Best-effort TSV on the system clipboard too, for pasting into Excel/Sheets.
    const tsv = grid.map((row) => row.map((e) => (e?.plain ?? '').replace(/\t|\n/g, ' ')).join('\t')).join('\n')
    navigator.clipboard?.writeText(tsv).catch(() => {})
    toast.success(`Copied ${kept.length} cell${kept.length > 1 ? 's' : ''} — pick a cell and click “Paste cells”`)
  }, [renderableIds, columnAxis, clipEntry])

  const handleCancelCopy = useCallback(() => setCellClipboard(null), [])

  // Paste: fill the copied block right/down from the target cell (top-left
  // anchor). Timing columns and heading rows are skipped; cells outside the
  // copied selection are left untouched; overflow past the last column/row is
  // clipped; collab-locked columns are skipped. One undoable history entry.
  const handlePasteCells = useCallback(async (
    target: { cueId: string; colId: string },
    clip: CellClipboard | null = cellClipboard
  ) => {
    if (!clip) return
    const startCol = columnAxis.indexOf(target.colId)
    if (startCol < 0) return

    const escHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    const toHtml = (s: string) => (s.trim() ? `<p>${escHtml(s)}</p>` : '')
    const asHtml = (e: ClipEntry) => (e.kind === 'title' || e.kind === 'note' || e.kind === 'richtext' ? e.raw : toHtml(e.plain))
    const before: { kind: 'title' | 'note' | 'cell'; cueId: string; colId?: string; val: string }[] = []
    const writes: Promise<unknown>[] = []
    let filled = 0

    const writeCell = (cueId: string, colId: string, entry: ClipEntry) => {
      if (colId === 'start' || colId === 'dur') return
      if (colId === 'title') {
        const cue = cuesRef.current.find((c) => c.id === cueId)!
        const html = asHtml(entry)
        before.push({ kind: 'title', cueId, val: cue.title ?? '' })
        handleUpdateCue(cueId, { title: html })
        writes.push(trackSave(actions.updateCue(cueId, { title: html })))
      } else if (colId === PRIVATE_NOTES_ID) {
        const html = asHtml(entry)
        before.push({ kind: 'note', cueId, val: privateNotesRef.current[cueId] ?? '' })
        handlePrivateNoteChange(cueId, html)
        actions.upsertPrivateNote(cueId, html)
      } else {
        const col = columns.find((c) => c.id === colId)
        if (!col) return
        if (collab && !collab.editableColumns.includes(colId)) return
        const stored = col.col_type === 'dropdown'
          ? (entry.kind === 'dropdown'
              ? entry.raw
              : JSON.stringify(entry.plain.split(',').map((x) => x.trim()).filter(Boolean)))
          : asHtml(entry)
        before.push({ kind: 'cell', cueId, colId, val: cellsRef.current[`${cueId}:${colId}`] ?? '' })
        handleCellChange(cueId, colId, stored)
        writes.push(trackSave(actions.upsertCell(cueId, colId, stored)))
      }
      filled++
    }

    let rowIdx = renderableIds.indexOf(target.cueId)
    if (rowIdx < 0) return
    for (const gridRow of clip.grid) {
      // advance to the next existing leaf row (skip heading rows)
      let cue: Cue | undefined
      while (rowIdx < renderableIds.length) {
        const c = cuesRef.current.find((x) => x.id === renderableIds[rowIdx])
        if (c && c.cue_type !== 'heading') { cue = c; break }
        rowIdx++
      }
      if (!cue) break // clip past the last row
      for (let gc = 0; gc < gridRow.length; gc++) {
        const colIdx = startCol + gc
        if (colIdx >= columnAxis.length) break // clip past the last column
        const entry = gridRow[gc]
        if (entry) writeCell(cue.id, columnAxis[colIdx], entry)
      }
      rowIdx++
    }

    if (filled === 0) { toast.info('Nothing to paste here'); return }
    await Promise.all(writes)
    const restore = async () => {
      for (const b of before) {
        if (b.kind === 'title') { handleUpdateCue(b.cueId, { title: b.val }); await actions.updateCue(b.cueId, { title: b.val }) }
        else if (b.kind === 'note') { handlePrivateNoteChange(b.cueId, b.val); await actions.upsertPrivateNote(b.cueId, b.val) }
        else { handleCellChange(b.cueId, b.colId!, b.val); await actions.upsertCell(b.cueId, b.colId!, b.val) }
      }
    }
    history.push({ label: `Paste ${filled} cells`, undo: restore, redo: async () => { await handlePasteCells(target, clip) } })
    undoToast(`Pasted ${filled} cell${filled > 1 ? 's' : ''}`)
  }, [cellClipboard, collab, renderableIds, columnAxis, columns, actions, trackSave, history, undoToast, handleUpdateCue, handleCellChange, handlePrivateNoteChange])

  // Field-value autocomplete + smart title suggestions (#71.1 / #71.6).
  const { getSuggestions: getFieldSuggestions } = useFieldSuggestions({
    rundownId: rundown.id,
    columns,
    getCues: () => cuesRef.current,
    getCells: () => cellsRef.current,
  })

  const gridNav = useGridNavigation({
    cues,
    visibleColumns,
    titleIndex,
    privateNotesIndex,
    renderableIds: navIds,
    collapsedGroups,
    setCollapsedGroups,
    onAddCueBelow: (id) => handleAddCueAt(id, 'below'),
    onAddCueAtEnd: handleAddCue,
    onRepeatLastValue: handleRepeatLastValue,
    // Esc first drops a pending cell copy, then (next press) clears focus.
    onEscape: () => {
      if (!cellClipboard) return false
      setCellClipboard(null)
      return true
    },
  })

  // ⌥/Alt+H — hide/unhide the selected cues, else the focused row. Toggles:
  // when every target is already hidden it unhides, otherwise it hides.
  const hideShortcutRef = useRef<() => void>(() => {})
  hideShortcutRef.current = () => {
    const ids = selectedIds.size > 0
      ? [...selectedIds]
      : gridNav.focusedCell ? [gridNav.focusedCell.cueId] : []
    if (ids.length === 0) return
    const allHidden = ids.every((id) => cuesRef.current.find((c) => c.id === id)?.hidden)
    handleSetHidden(ids, !allHidden)
  }
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (!e.altKey || e.metaKey || e.ctrlKey || e.code !== 'KeyH') return
      const el = e.target as HTMLElement | null
      const tag = el?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el?.isContentEditable) return
      e.preventDefault()
      if (e.repeat) return
      hideShortcutRef.current()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])

  // Imperatively highlight the rectangular cell selection (avoids threading the
  // range through every CueRow). Reapplied whenever the selection changes. While
  // a multi-cell selection is active we also suppress native text selection and
  // clear any stray range, so shift-select doesn't blue-highlight the cell text.
  useEffect(() => {
    const sel = gridNav.selectedCells
    if (sel.length <= 1) return
    const cont = cueScrollRef.current
    cont?.classList.add('cf-no-select')
    window.getSelection()?.removeAllRanges()
    const els: HTMLElement[] = []
    for (const { cueId, colId } of sel) {
      const el = document.querySelector(`[data-row-id="${CSS.escape(cueId)}"][data-col-id="${CSS.escape(colId)}"]`) as HTMLElement | null
      if (el) { el.classList.add('cf-cell-selected'); els.push(el) }
    }
    return () => {
      cont?.classList.remove('cf-no-select')
      for (const el of els) el.classList.remove('cf-cell-selected')
    }
  }, [gridNav.selectedCells])
  const [shortcutsOpen, setShortcutsOpen] = useState(false)

  // --- Find & replace (#71.4) — operates on the plaintext of cue titles and
  // richtext column cells (heading titles included; timing columns excluded).
  // Replacing a richtext cell rewrites it as plain text (formatting is lost on
  // matched cells, an accepted trade-off for cross-field replace). ---
  const [findReplaceOpen, setFindReplaceOpen] = useState(false)
  const [fr, setFr] = useState<FindReplaceState>({ find: '', replace: '', scope: 'all', matchCase: false, wholeValue: false })
  const [frIndex, setFrIndex] = useState(0)
  const setFrState = useCallback((patch: Partial<FindReplaceState>) => {
    setFr((s) => ({ ...s, ...patch }))
    setFrIndex(0)
  }, [])

  const frMatchesText = useCallback((text: string) => {
    if (!fr.find) return false
    const t = fr.matchCase ? text : text.toLowerCase()
    const q = fr.matchCase ? fr.find : fr.find.toLowerCase()
    return fr.wholeValue ? t === q : t.includes(q)
  }, [fr.find, fr.matchCase, fr.wholeValue])

  const frTargets = useMemo(() => {
    if (!fr.find) return [] as { cueId: string; field: string }[]
    const richIds = columns.filter((c) => c.col_type === 'richtext').map((c) => c.id)
    const out: { cueId: string; field: string }[] = []
    for (const cue of layout.docOrder) {
      const fields = fr.scope === 'all' ? ['title', ...richIds] : [fr.scope]
      for (const f of fields) {
        if (cue.cue_type === 'heading' && f !== 'title') continue
        const raw = f === 'title' ? (cue.title ?? '') : (cells[`${cue.id}:${f}`] ?? '')
        if (frMatchesText(stripHtml(raw))) out.push({ cueId: cue.id, field: f })
      }
    }
    return out
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fr.find, fr.scope, fr.matchCase, fr.wholeValue, columns, layout, cells])

  const frGoto = useCallback((idx: number) => {
    if (frTargets.length === 0) return
    const i = ((idx % frTargets.length) + frTargets.length) % frTargets.length
    setFrIndex(i)
    const t = frTargets[i]
    handleScrollToNotFinalCue(t.cueId)
    flashCell(t.cueId, t.field)
  }, [frTargets, handleScrollToNotFinalCue, flashCell])

  const frApply = useCallback(async (targets: { cueId: string; field: string }[]) => {
    if (targets.length === 0) return
    const escHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    const escReg = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const toHtml = (s: string) => (s.trim() ? `<p>${escHtml(s)}</p>` : '')
    const nextPlain = (plain: string) => {
      if (fr.wholeValue) return frMatchesText(plain) ? fr.replace : plain
      return plain.replace(new RegExp(escReg(fr.find), fr.matchCase ? 'g' : 'gi'), fr.replace)
    }
    const before: { cueId: string; field: string; val: string }[] = []
    const writes: Promise<unknown>[] = []
    for (const t of targets) {
      if (t.field === 'title') {
        const cue = cuesRef.current.find((c) => c.id === t.cueId)
        if (!cue) continue
        const plain = stripHtml(cue.title ?? '')
        const next = nextPlain(plain)
        if (next === plain) continue
        before.push({ cueId: t.cueId, field: 'title', val: cue.title ?? '' })
        handleUpdateCue(t.cueId, { title: toHtml(next) })
        writes.push(trackSave(actions.updateCue(t.cueId, { title: toHtml(next) })))
      } else {
        const raw = cellsRef.current[`${t.cueId}:${t.field}`] ?? ''
        const plain = stripHtml(raw)
        const next = nextPlain(plain)
        if (next === plain) continue
        before.push({ cueId: t.cueId, field: t.field, val: raw })
        handleCellChange(t.cueId, t.field, toHtml(next))
        writes.push(trackSave(actions.upsertCell(t.cueId, t.field, toHtml(next))))
      }
    }
    if (before.length === 0) return
    await Promise.all(writes)
    history.push({
      label: `Replace "${fr.find}"`,
      undo: async () => {
        for (const b of before) {
          if (b.field === 'title') { handleUpdateCue(b.cueId, { title: b.val }); await actions.updateCue(b.cueId, { title: b.val }) }
          else { handleCellChange(b.cueId, b.field, b.val); await actions.upsertCell(b.cueId, b.field, b.val) }
        }
      },
      redo: async () => { await frApply(targets) },
    })
    undoToast(`Replaced ${before.length} field${before.length > 1 ? 's' : ''}`)
  }, [fr, frMatchesText, actions, trackSave, history, undoToast, handleUpdateCue, handleCellChange])

  const frReplaceOne = useCallback(async () => {
    const t = frTargets[frTargets.length ? frIndex % frTargets.length : 0]
    if (t) await frApply([t])
  }, [frTargets, frIndex, frApply])

  const frReplaceAll = useCallback(async () => {
    if (frTargets.length === 0) return
    await frApply(frTargets)
  }, [frTargets, frApply])

  async function handleDragEnd(event: DragEndEvent) {
    const { active, over } = event
    if (!over || active.id === over.id) return
    const visible = visibleOrderIds()
    const oldIndex = visible.indexOf(active.id as string)
    const newIndex = visible.indexOf(over.id as string)
    if (oldIndex < 0 || newIndex < 0) return
    const newVisible = arrayMove(visible, oldIndex, newIndex)

    // re-attach collapsed groups' hidden children right after their heading
    const childrenByHeading = new Map<string, string[]>()
    for (const item of layout.items) {
      if (item.type === 'group') childrenByHeading.set(item.heading.id, item.children.map((c) => c.id))
    }
    const cueById = new Map(cues.map((c) => [c.id, c]))
    const fullOrder: string[] = []
    for (const id of newVisible) {
      fullOrder.push(id)
      const c = cueById.get(id)
      if (c?.cue_type === 'heading' && collapsedGroups.has(id)) {
        for (const chId of childrenByHeading.get(id) ?? []) fullOrder.push(chId)
      }
    }

    // Determine group membership change based on drop position
    const draggedCue = cueById.get(active.id as string)
    const overCue = cueById.get(over.id as string)
    let newGroupId = draggedCue?.group_id ?? null

    if (overCue?.cue_type === 'heading') {
      // Dropped on a heading: bottom half = join group, top half = leave group (place before)
      newGroupId = dragHalfRef.current === 'bottom' ? overCue.id : null
    } else if (overCue?.group_id !== undefined) {
      // Dropped on a regular cue: inherit its group membership
      newGroupId = overCue.group_id
    }

    const groupChanged = newGroupId !== (draggedCue?.group_id ?? null)

    // Capture old order before mutating
    const oldFullOrder = cues.slice().sort((a, b) => a.position - b.position).map((c) => c.id)
    const oldGroupId = draggedCue?.group_id ?? null
    const pm = new Map(fullOrder.map((id, i) => [id, i]))
    const snapshot = cues

    setCues((cs) => cs.map((c) => {
      if (c.id === active.id) return { ...c, position: pm.get(c.id) ?? c.position, group_id: newGroupId }
      return { ...c, position: pm.get(c.id) ?? c.position }
    }))

    const r = await trackSave(actions.reorderCues(fullOrder))
    if (r.error) { toast.error(r.error); setCues(snapshot); return }

    if (groupChanged && draggedCue) {
      await actions.updateCue(draggedCue.id, { group_id: newGroupId })
    }

    history.push({
      label: 'Reorder cues',
      undo: async () => {
        const pm2 = new Map(oldFullOrder.map((id, i) => [id, i]))
        setCues((cs) => cs.map((c) => {
          if (c.id === active.id) return { ...c, position: pm2.get(c.id) ?? c.position, group_id: oldGroupId }
          return { ...c, position: pm2.get(c.id) ?? c.position }
        }))
        await actions.reorderCues(oldFullOrder)
        if (groupChanged && draggedCue) await actions.updateCue(draggedCue.id, { group_id: oldGroupId })
      },
      redo: async () => {
        setCues((cs) => cs.map((c) => {
          if (c.id === active.id) return { ...c, position: pm.get(c.id) ?? c.position, group_id: newGroupId }
          return { ...c, position: pm.get(c.id) ?? c.position }
        }))
        await actions.reorderCues(fullOrder)
        if (groupChanged && draggedCue) await actions.updateCue(draggedCue.id, { group_id: newGroupId })
      },
    })
  }

  function groupAggregate(allChildren: Cue[]) {
    const children = allChildren.filter((c) => !hiddenIds.has(c.id))
    const timed = children.map((c) => timedMap[c.id]).filter(Boolean) as CueTimingOutput[]
    const durationMs = children.reduce((s, c) => s + c.duration_ms, 0)
    const startMs = timed.length ? timed[0].calculated_start_ms : 0
    const last = timed[timed.length - 1]
    const endMs = last ? last.calculated_start_ms + last.duration_ms : startMs
    return { durationMs, startMs, endMs, count: allChildren.length }
  }

  function renderHiddenRow(cue: CueTimingOutput, rawNumber: string, depth: number, groupColor?: string | null) {
    return (
      <HiddenCueRow
        key={getRenderKey(cue.id)}
        id={cue.id}
        title={cue.title}
        displayNumber={formatCueNumber(rawNumber, rundownSettings.cue_number_prefix, rundownSettings.cue_number_start, rundownSettings.cue_number_digits)}
        durationMs={cue.duration_ms}
        depth={depth}
        groupColor={groupColor}
        rowWidth={rowWidth}
        selected={selectedIds.has(cue.id)}
        onSelect={handleSelect}
        onUnhide={handleUnhideOne}
        onDelete={handleDeleteCue}
      />
    )
  }

  function renderCueRow(
    cue: CueTimingOutput,
    rawNumber: string,
    depth: number,
    groupColor?: string | null,
    groupTitle?: string,
    groupRawNumber?: string
  ) {
    const displayNumber = formatCueNumber(
      rawNumber,
      rundownSettings.cue_number_prefix,
      rundownSettings.cue_number_start,
      rundownSettings.cue_number_digits
    )
    const groupDisplayNumber =
      groupRawNumber !== undefined
        ? formatCueNumber(groupRawNumber, rundownSettings.cue_number_prefix, rundownSettings.cue_number_start, rundownSettings.cue_number_digits)
        : undefined
    return (
      <CueRow
        key={getRenderKey(cue.id)}
        cue={cue}
        displayNumber={displayNumber}
        timeFormat={rundownSettings.time_display}
        depth={depth}
        rowWidth={rowWidth}
        columns={visibleColumns}
        cells={cells}
        cellAttachments={cellAttachments}
        rundownId={rundown.id}
        selected={selectedIds.has(cue.id)}
        onSelect={handleSelect}
        onDelete={handleDeleteCue}
        onUpdate={handleUpdateCue}
        onConvertToHeading={handleConvertToHeading}
        onAddAbove={(id) => handleAddCueAt(id, 'above')}
        onAddBelow={(id) => handleAddCueAt(id, 'below')}
        onDuplicate={handleDuplicateSingle}
        duplicating={duplicatingIds.has(cue.id)}
        focusedColId={gridNav.focusedCell?.cueId === cue.id ? gridNav.focusedCell.colId : null}
        onCellFocus={gridNav.focusCell}
        onRemoveFromGroup={handleRemoveFromGroup}
        onCellChange={handleCellChange}
        getFieldSuggestions={getFieldSuggestions}
        onCellAttachmentsChange={handleCellAttachmentsChange}
        onAddScript={handleAddScript}
        onScriptsChange={handleScriptsChange}
        onDeleteScript={handleDeleteScript}
        onToggleScriptCollapsed={handleToggleScriptCollapsed}
        onSetDurationMode={handleSetDurationMode}
        focusScriptId={focusScriptId}
        live={effectiveLive.isLive}
        isActive={cue.id === effectiveLive.activeCueId}
        isNext={cue.id === effectiveLive.nextCueId}
        liveRemainingMs={cue.id === effectiveLive.activeCueId ? effectiveLive.remainingMs : null}
        liveElapsedMs={cue.id === effectiveLive.activeCueId ? effectiveLive.elapsedMs : null}
        liveGetElapsedMs={cue.id === effectiveLive.activeCueId ? effectiveLive.getElapsedMs : undefined}
        onJump={live.jumpTo}
        privateNote={privateNotes[cue.id] ?? ''}
        onPrivateNoteChange={handlePrivateNoteChange}
        privateNotesIndex={privateNotesIndex}
        titleIndex={titleIndex}
        isFirst={cue.id === firstCueId}
        nextAutoStart={nextAutoStartOf[cue.id] ?? null}
        onToggleNextAutoStart={() => toggleNextAutoStart(cue.id)}
        titleWidth={titleWidth}
        groupColor={groupColor}
        groupTitle={groupTitle}
        groupNumber={groupDisplayNumber}
        privateNotesWidth={privateNotesWidth}
        focusTitle={cue.id === focusCueId}
        selectTitleOnFocus={focusSelectAll && cue.id === focusCueId}
        ruleResult={ruleResults.get(cue.id)}
        onHide={handleHideOne}
        hideDisabledReason={hideBlockedReason([cue.id])}
      />
    )
  }

  const isEmpty = cues.length === 0
  const rowWidth = totalRowWidth(titleWidth, visibleColumns.map((c) => c.width), privateNotesWidth)

  return (
    <RundownDataProvider
      value={{ rundownId: rundown.id, mentions, variables, setMentions, setVariables, rundownSettings, onSaveSettings: handleSaveSettings, saveStatus, trackSave, actions, collab }}
    >
      <div
        className="flex flex-col h-full bg-[#09090d] overflow-hidden"
        // Every script block reads its font size from this custom property.
        style={{ [SCRIPT_FONT_SIZE_VAR]: `${scriptTextSizePx(scriptTextSize)}px` } as React.CSSProperties}
      >
        <RundownHeader
          rundown={rundown}
          columns={columns}
          onPlayClick={async () => {
            if (live.isLive) { live.end(); return }
            if (!canRunShow) return
            // Someone else is actively running the show → ask whether to resume
            // from their current cue or start over (#68), instead of silently
            // hijacking to the top.
            if (remoteActiveCue) {
              setTakeoverOpen(true)
              return
            }
            // Start from the earliest selected cue (in document order), else cue 1.
            const startId = liveCues.find((c) => selectedIds.has(c.id))?.id
            await startShow(startId)
          }}
          isLive={live.isLive}
          showStarting={showStarting}
          canRunShow={canRunShow}
          showLeaderLabel={!isShowLeader ? leader.leaderLabel : null}
          collab={collab}
          presentOthers={presentOthers}
          onOpenSettings={(tab) => {
            setSettingsTab(tab ?? 'display')
            setSettingsOpen(true)
          }}
          onOpenMentions={(tab) => {
            setMentionsTab(tab ?? 'mentions')
            setMentionsOpen(true)
          }}
          onResetTiming={() => {
            live.end()
            toast.success('Rundown timing reset')
          }}
          onOpenTrash={() => setTrashOpen(true)}
          onOpenRules={() => setRulesOpen(true)}
          onOpenFindReplace={() => setFindReplaceOpen(true)}
          onOpenShortcuts={() => setShortcutsOpen(true)}
          searchCues={searchCues}
          onSearchSelect={handleSearchSelect}
          status={rundownStatus}
          statusSaving={statusSaving}
          onChangeStatus={handleChangeStatus}
          saveStatus={saveStatus}
          cues={cues}
          cells={cells}
          filters={filters}
          onFiltersChange={setFilters}
          hiddenMenu={{
            count: hiddenCount,
            entries: hiddenEntries,
            showHidden,
            onShowHiddenChange: changeShowHidden,
            onUnhide: handleUnhideOne,
            onUnhideAll: handleUnhideAll,
            onReveal: handleRevealHidden,
          }}
          canUndo={history.canUndo}
          canRedo={history.canRedo}
          undoLabel={history.undoLabel}
          redoLabel={history.redoLabel}
          onUndo={async () => {
            if (undoExecutingRef.current) return
            undoExecutingRef.current = true
            try {
              const label = await history.undo()
              if (label) toast.success(`Undo: ${label}`)
            } finally {
              undoExecutingRef.current = false
            }
          }}
          onRedo={async () => {
            if (undoExecutingRef.current) return
            undoExecutingRef.current = true
            try {
              const label = await history.redo()
              if (label) toast.success(`Redo: ${label}`)
            } finally {
              undoExecutingRef.current = false
            }
          }}
        />

        {isShowLeader && live.isLive && <TransportBar live={live} cues={liveCues} />}
        {!isShowLeader && effectiveLive.isLive && (
          <FollowProgressBar elapsedMs={effectiveLive.elapsedMs} durationMs={effectiveLive.remainingMs + effectiveLive.elapsedMs} />
        )}

        {/* flex-1 wrapper is relative so BatchToolbar can float above content without pushing rows */}
        <div className="flex-1 overflow-hidden relative">
          <FindReplacePanel
            open={findReplaceOpen}
            onClose={() => setFindReplaceOpen(false)}
            columns={columns}
            state={fr}
            setState={setFrState}
            matchCount={frTargets.length}
            current={frTargets.length ? (frIndex % frTargets.length) + 1 : 0}
            onPrev={() => frGoto(frIndex - 1)}
            onNext={() => frGoto(frIndex + 1)}
            onReplace={frReplaceOne}
            onReplaceAll={frReplaceAll}
          />
          {selectedIds.size > 0 && (
            <div className="absolute top-0 left-0 right-0 z-50 shadow-[0_4px_20px_rgba(0,0,0,0.55)]">
              <BatchToolbar
                count={selectedIds.size}
                canUngroup={canUngroup}
                columns={columns}
                onSelectAll={handleSelectAll}
                onDuplicate={handleDuplicate}
                duplicating={batchDuplicating}
                onGroup={handleGroup}
                onUngroup={handleUngroup}
                onMove={handleMove}
                onBackground={handleBatchBackground}
                commonCellValue={bulkCommonCellValue}
                onBulkSetCell={handleBulkSetCell}
                onBulkSetDuration={handleBulkSetDuration}
                onBulkSetNotFinal={handleBulkSetNotFinal}
                onDelete={handleBatchDelete}
                onClear={handleClearSelection}
                allHidden={[...selectedIds].every((id) => cues.find((c) => c.id === id)?.hidden)}
                onSetHidden={(hidden) => handleSetHidden([...selectedIds], hidden)}
                hideDisabledReason={hideBlockedReason([...selectedIds])}
              />
            </div>
          )}

          {/* Single scroll container */}
          <div
            ref={cueScrollRef}
            data-cue-scroll="1"
            className="h-full overflow-auto bg-[#09090d]"
            onClick={(e) => {
              if (e.target === e.currentTarget) setSelectedIds(new Set())
            }}
          >
          <div ref={gridContentRef} style={{ minWidth: 'max-content', position: 'relative' }}>
          <CellClipboardOverlay
            containerRef={gridContentRef}
            scrollRef={cueScrollRef}
            headerH={CF.headerH}
            focusedCell={gridNav.focusedCell}
            selectedCells={gridNav.selectedCells}
            copiedCells={cellClipboard?.cells ?? null}
            onCopy={() => handleCopyCells(gridNav.selectedCells)}
            onPaste={(target) => { void handlePasteCells(target) }}
            onCancel={handleCancelCopy}
          />
          <div
            className="sticky top-0 z-30 bg-[#0b0b10] border-b border-[#22222a]"
            style={{ height: CF.headerH }}
          >
          <ColumnHeaders
            columns={columns}
            visibleColumns={visibleColumns}
            hiddenCount={columns.length - visibleColumns.length}
            rundownId={rundown.id}
            onColumnsChange={setColumns}
            onToggleHide={toggleHideColumn}
            onUnhideAll={unhideAllColumns}
            privateNotesIndex={privateNotesIndex}
            onPrivateNotesIndexChange={setPrivateNotesIndex}
            titleIndex={titleIndex}
            onTitleIndexChange={setTitleIndex}
            titleWidth={titleWidth}
            onTitleWidthChange={setTitleWidth}
            privateNotesWidth={privateNotesWidth}
            onPrivateNotesWidthChange={setPrivateNotesWidth}
            onExpandAllScripts={() => handleSetAllScriptsCollapsed(false)}
            onCollapseAllScripts={() => handleSetAllScriptsCollapsed(true)}
          />
          </div>

          <div
            className="py-1.5"
            onClick={(e) => {
              if (e.target === e.currentTarget) setSelectedIds(new Set())
            }}
          >
            <DndContext
              id="cue-rows-dnd"
              sensors={sensors}
              collisionDetection={closestCenter}
              onDragMove={(event: DragMoveEvent) => {
                const { active, over } = event
                if (!over || !active.rect.current.translated) return
                const overRect = over.rect
                const activeMidY = active.rect.current.translated.top + active.rect.current.translated.height / 2
                const overMidY = overRect.top + overRect.height / 2
                dragHalfRef.current = activeMidY < overMidY ? 'top' : 'bottom'
              }}
              onDragEnd={handleDragEnd}
              modifiers={[restrictToVerticalAxis]}
            >
              <SortableContext items={renderableIds} strategy={verticalListSortingStrategy}>
                {layout.items.map((item) => {
                  if (item.type === 'group') {
                    const groupNumber = formatCueNumber(item.number, rundownSettings.cue_number_prefix, rundownSettings.cue_number_start, rundownSettings.cue_number_digits)
                    // Hidden group/heading: one slim row standing in for the
                    // heading and all its cues (or nothing when hidden rows are off).
                    if (item.heading.hidden) {
                      if (!(showHiddenRows || isRevealed(item.heading.id)) || (filtersActive && !visibility.headingIds.has(item.heading.id))) return null
                      const own = item.children.filter((ch) => !ch.hidden)
                      return (
                        <HiddenCueRow
                          key={getRenderKey(item.heading.id)}
                          id={item.heading.id}
                          title={item.heading.title}
                          displayNumber={groupNumber}
                          durationMs={own.reduce((sum, ch) => sum + ch.duration_ms, 0)}
                          depth={0}
                          kind={item.children.length > 0 ? 'group' : 'heading'}
                          childCount={item.children.length}
                          rowWidth={rowWidth}
                          selected={selectedIds.has(item.heading.id)}
                          onSelect={handleSelect}
                          onUnhide={handleUnhideOne}
                          onDelete={handleDeleteGroup}
                        />
                      )
                    }
                    const collapsed = collapsedGroups.has(item.heading.id)
                    const allChildrenHidden = item.children.length > 0 && item.children.every((ch) => hiddenIds.has(ch.id))
                    // In the show a group with nothing left to run disappears too.
                    if (allChildrenHidden && effectiveLive.isLive) return null
                    const headingVisible = visibility.headingIds.has(item.heading.id) || (allChildrenHidden && !filtersActive)
                    const visibleChildren = item.children.filter((ch) => visibility.cueIds.has(ch.id))
                    if (!headingVisible && visibleChildren.length === 0) return null
                    return (
                      <Fragment key={getRenderKey(item.heading.id)}>
                        {headingVisible && (
                          <GroupHeaderRow
                            heading={item.heading}
                            number={groupNumber}
                            rundownId={rundown.id}
                            aggregate={groupAggregate(item.children.filter((ch) => !filtersActive || visibility.cueIds.has(ch.id)))}
                            collapsed={collapsed}
                            selected={selectedIds.has(item.heading.id)}
                            rowWidth={rowWidth}
                            timeFormat={rundownSettings.time_display}
                            onToggleCollapse={() => toggleCollapse(item.heading.id)}
                            onSelect={handleSelect}
                            onUpdate={handleUpdateCue}
                            onUngroup={handleUngroupOne}
                            onDelete={handleDeleteGroup}
                            onConvertToCue={handleConvertToCue}
                            onAddAbove={(id) => handleAddCueAtHeading(id, 'above')}
                            onAddBelow={(id) => handleAddCueAtHeading(id, 'below')}
                            focused={gridNav.focusedCell?.cueId === item.heading.id}
                            onCellFocus={gridNav.focusCell}
                            ruleResult={ruleResults.get(item.heading.id)}
                            dimmed={allChildrenHidden}
                            onHide={handleHideOne}
                            hideDisabledReason={hideBlockedReason([item.heading.id])}
                          />
                        )}
                        {(!headingVisible || !collapsed) &&
                          visibleChildren.map((ch) => {
                            const timed = timedMap[ch.id]
                            if (!timed) return null
                            if (hiddenIds.has(ch.id)) {
                              return renderHiddenRow(timed, layout.numberOf[ch.id] ?? '', 1, item.heading.background_color)
                            }
                            return renderCueRow(timed, layout.numberOf[ch.id] ?? '', 1, item.heading.background_color, item.heading.title, item.number)
                          })}
                      </Fragment>
                    )
                  }
                  if (!visibility.cueIds.has(item.cue.id)) return null
                  const timed = timedMap[item.cue.id]
                  if (!timed) return null
                  return hiddenIds.has(item.cue.id)
                    ? renderHiddenRow(timed, item.number, 0)
                    : renderCueRow(timed, item.number, 0)
                })}
              </SortableContext>
            </DndContext>

            {/* Add cue / heading buttons */}
            <div className={cn(isEmpty ? 'py-16 flex justify-center' : 'pt-2.5 pb-4 pl-10')}>
              {isEmpty ? (
                <div className="text-center">
                  <p className="text-[#5a5c66] text-sm mb-3">No cues yet</p>
                  <div className="flex items-center gap-2 justify-center">
                    <button
                      onClick={handleAddCue}
                      className="inline-flex items-center gap-2 h-[34px] px-4 font-cond text-[10px] font-bold uppercase tracking-[0.14em] text-[#888b96] hover:text-[#c8c9d0] border border-dashed border-[#2e2e38] hover:border-[#3a3a48] transition-colors"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      Add first cue
                    </button>
                    <button
                      onClick={handleAddHeading}
                      data-testid="add-heading-empty-btn"
                      className="inline-flex items-center gap-2 h-[34px] px-4 font-cond text-[10px] font-bold uppercase tracking-[0.14em] text-[#888b96] hover:text-[#c8c9d0] border border-dashed border-[#2e2e38] hover:border-[#3a3a48] transition-colors"
                    >
                      <HeadingIcon className="w-3.5 h-3.5" />
                      Add heading
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex items-center gap-2">
                  <button
                    onClick={handleAddCue}
                    data-testid="add-cue-btn"
                    className="inline-flex items-center gap-2 h-[34px] px-4 font-cond text-[10px] font-bold uppercase tracking-[0.14em] text-[#888b96] hover:text-[#c8c9d0] border border-dashed border-[#2e2e38] hover:border-[#3a3a48] transition-colors"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Add cue
                  </button>
                  <button
                    onClick={handleAddHeading}
                    data-testid="add-heading-btn"
                    className="inline-flex items-center gap-2 h-[34px] px-4 font-cond text-[10px] font-bold uppercase tracking-[0.14em] text-[#888b96] hover:text-[#c8c9d0] border border-dashed border-[#2e2e38] hover:border-[#3a3a48] transition-colors"
                  >
                    <HeadingIcon className="w-3.5 h-3.5" />
                    Add heading
                  </button>
                </div>
              )}
            </div>

            {/* Live spacer — lets even the last cue pin to the top */}
            {effectiveLive.isLive && <div style={{ height: '72vh' }} aria-hidden />}
          </div>{/* end rows wrapper */}
          </div>{/* end min-width wrapper */}
          </div>{/* end single scroll container */}
        </div>

        {/* Footer summary */}
        <div className="shrink-0 border-t border-[#22222a] bg-[#0b0b10] px-[22px] h-[38px] flex items-center gap-6 text-xs">
          <div className="flex items-center gap-2">
            <span className="font-cond text-[9px] font-bold uppercase tracking-[0.14em] text-[#888b96]">End of rundown</span>
            <span
              className={cn(
                'font-mono tabular-nums',
                effectiveLive.isLive ? 'text-[#5a5c66] line-through' : 'text-[#c8c9d0]'
              )}
            >
              {formatMsToTimeDisplay(plannedEndMs, rundownSettings.time_display)}
            </span>
          </div>
          {isShowLeader && live.isLive && (
            <>
              <div className="flex items-center gap-2">
                <span className="font-cond text-[9px] font-bold uppercase tracking-[0.14em] text-[#888b96]">Calculated end</span>
                <span className="font-mono tabular-nums text-[#eef0f3]">
                  {formatMsToTimeDisplay(plannedEndMs + live.overUnderMs, rundownSettings.time_display)}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <span className="font-cond text-[9px] font-bold uppercase tracking-[0.14em] text-[#888b96]">Over / Under</span>
                <span
                  className="font-mono tabular-nums"
                  style={{
                    color:
                      Math.abs(live.overUnderMs) < 1000 ? '#9ba0ab' : live.overUnderMs > 0 ? '#ff5a73' : '#18d986',
                  }}
                >
                  {Math.abs(live.overUnderMs) < 1000
                    ? 'on time'
                    : `${live.overUnderMs < 0 ? '−' : '+'}${formatDuration(Math.abs(live.overUnderMs))} ${live.overUnderMs > 0 ? 'late' : 'early'}`}
                </span>
              </div>
            </>
          )}
          <div className="ml-auto font-mono text-[#888b96]">
            {filtersActive
              ? <>{visibleCueCount} of {realCueCount} {realCueCount === 1 ? 'cue' : 'cues'} · {formatDuration(visibleDurationMs)}</>
              : <>{realCueCount} {realCueCount === 1 ? 'cue' : 'cues'} · {formatDuration(totalDurationMs)} total</>}
          </div>
        </div>

        {/* Jump back to the live cue when it's scrolled out of view */}
        {follow.showJump && (
          <button
            data-testid="jump-to-current"
            onClick={follow.resume}
            className="fixed bottom-[54px] left-1/2 -translate-x-1/2 z-40 inline-flex items-center gap-2 h-9 px-4 font-cond text-[11px] font-bold uppercase tracking-[0.12em] bg-[#f0a838] text-[#06060a] border border-[#f0a838] hover:bg-[#ffba50] shadow-[0_12px_34px_rgba(0,0,0,0.65)] transition-colors"
          >
            <ArrowUpToLine className="w-3.5 h-3.5" /> Jump to current cue
          </button>
        )}

        <RundownSettingsDialog
          open={settingsOpen}
          onOpenChange={setSettingsOpen}
          initialTab={settingsTab}
          scriptTextSize={scriptTextSize}
          onSaveScriptTextSize={handleSaveScriptTextSize}
        />

        {!collab && (
          <RulesPanel
            open={rulesOpen}
            onClose={() => setRulesOpen(false)}
            rules={rules}
            onChange={handleRulesChange}
            columns={columns}
            groups={groups}
          />
        )}

        <MentionsVariablesDialog
          open={mentionsOpen}
          onOpenChange={setMentionsOpen}
          initialTab={mentionsTab}
        />

        <RundownTrashDialog
          open={trashOpen}
          onOpenChange={setTrashOpen}
          rundownId={rundown.id}
          onRestored={refreshCues}
        />

        <FinalizeWarningDialog
          open={finalizeWarningOpen}
          onOpenChange={setFinalizeWarningOpen}
          notFinalCues={notFinalCues}
          onScrollToCue={handleScrollToNotFinalCue}
          onConfirm={() => commitStatusChange('finalized')}
        />

        <TakeShowControlDialog
          open={takeoverOpen}
          onOpenChange={setTakeoverOpen}
          leaderLabel={leader.leaderLabel}
          currentCueNumber={remoteActiveCueNumber}
          currentCueTitle={remoteActiveCue ? stripHtml(remoteActiveCue.title ?? '') : null}
          onContinue={() => startShow(effectiveLive.activeCueId ?? undefined)}
          onStartOver={() => startShow(undefined)}
        />

        <KeyboardShortcutsDialog open={shortcutsOpen} onOpenChange={setShortcutsOpen} />
      </div>
    </RundownDataProvider>
  )
}

/** Read-only progress bar for anyone following the show without driving it —
 *  mirrors TransportBar's embedded bar, but with no controls. */
function FollowProgressBar({ elapsedMs, durationMs }: { elapsedMs: number; durationMs: number }) {
  const pct = durationMs > 0 ? Math.min(100, (elapsedMs / durationMs) * 100) : 0
  const over = durationMs > 0 && elapsedMs > durationMs
  return (
    <div className="shrink-0 h-[3px] bg-[rgba(255,255,255,0.08)]">
      <div className="h-full transition-[width]" style={{ width: `${pct}%`, background: over ? '#ff2848' : '#f0a838' }} />
    </div>
  )
}
