'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { PRIVATE_NOTES_ID } from './layout'
import type { Cue, Column } from '@/lib/supabase/types'

export interface FocusedCell {
  cueId: string
  colId: string
}

/** Which keyboard handler set owns the keyboard right now.
 *  - 'grid'   — focus mode or editing a grid cell: grid shortcuts are active.
 *  - 'script' — inside a script/talent-text block (data-focus-context="script").
 *  - 'notes'  — inside a free-standing notes area (data-focus-context="notes").
 *  - 'none'   — anything else (rename boxes, search, toolbars, nothing focused). */
export type FocusedContext = 'grid' | 'script' | 'notes' | 'none'

const CELL_WRAPPER = '[data-row-id][data-col-id]'

function isEditableEl(el: Element | null): el is HTMLElement {
  if (!(el instanceof HTMLElement)) return false
  return el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable
}

/** Resolves the keyboard context from the element that holds native focus.
 *  Explicit data-focus-context markers win; otherwise an editable element is
 *  'grid' only when it lives inside a grid cell wrapper. A non-editable active
 *  element (body, a cell div) falls back to 'grid' when a cell is focused. */
export function resolveFocusedContext(active: Element | null, hasFocusedCell: boolean): FocusedContext {
  const marked = active?.closest?.('[data-focus-context]')?.getAttribute('data-focus-context')
  if (marked === 'script' || marked === 'notes') return marked
  if (isEditableEl(active)) return active.closest(CELL_WRAPPER) ? 'grid' : 'none'
  if (hasFocusedCell) return 'grid'
  return active?.closest?.('[data-cue-scroll]') ? 'grid' : 'none'
}

interface UseGridNavigationArgs {
  cues: Cue[]
  visibleColumns: Column[]
  titleIndex: number
  privateNotesIndex: number
  /** Visible row ids (cues + headings) in on-screen document order. */
  renderableIds: string[]
  collapsedGroups: Set<string>
  setCollapsedGroups: React.Dispatch<React.SetStateAction<Set<string>>>
  /** Adds a cue directly below the given row and returns focus to it. */
  onAddCueBelow: (cueId: string) => void
  /** Adds a cue at the very end of the rundown (used when Shift+Enter falls off the last row). */
  onAddCueAtEnd: () => void
  /** Ctrl/Cmd+D in focus mode: repeat the same column's value from the row above. */
  onRepeatLastValue?: (target: FocusedCell) => void
  /** Escape in focus mode: return true if it was consumed (e.g. cancelled a
   *  pending cell copy) so focus isn't also cleared. */
  onEscape?: () => boolean
}

const cellSelector = (cueId: string, colId: string) =>
  `[data-row-id="${CSS.escape(cueId)}"][data-col-id="${CSS.escape(colId)}"]`

/** Grid keyboard navigation for the cue table: focus mode (arrow keys move a
 *  cell cursor) and edit mode (Tab/Shift+Enter confirm the open editor and
 *  advance). See todo #61 for the full behavior spec. */
export function useGridNavigation({
  cues,
  visibleColumns,
  titleIndex,
  privateNotesIndex,
  renderableIds,
  collapsedGroups,
  setCollapsedGroups,
  onAddCueBelow,
  onAddCueAtEnd,
  onRepeatLastValue,
  onEscape,
}: UseGridNavigationArgs) {
  const [focusedCell, setFocusedCell] = useState<FocusedCell | null>(null)
  // Anchor of a rectangular cell selection (null = just the focused cell).
  const [selectionAnchor, setSelectionAnchor] = useState<FocusedCell | null>(null)

  const cuesRef = useRef(cues)
  cuesRef.current = cues
  const renderableIdsRef = useRef(renderableIds)
  renderableIdsRef.current = renderableIds
  const columnsRef = useRef({ visibleColumns, titleIndex, privateNotesIndex })
  columnsRef.current = { visibleColumns, titleIndex, privateNotesIndex }

  const getRowColumns = useCallback((cue: Cue): string[] => {
    if (cue.cue_type === 'heading') return ['title']
    const { visibleColumns: cols, titleIndex: ti, privateNotesIndex: pni } = columnsRef.current
    const left = cols.slice(0, ti).map((c) => c.id)
    const rightCols = cols.slice(ti)
    const pnInRight = Math.max(0, pni - ti)
    const insertAt = Math.min(Math.max(0, pnInRight), rightCols.length)
    const rightIds = rightCols.map((c) => c.id)
    rightIds.splice(insertAt, 0, PRIVATE_NOTES_ID)
    return ['start', 'dur', ...left, 'title', ...rightIds]
  }, [])

  // Canonical column order for a leaf cue — the axis rectangular selection and
  // paste operate on (headings expose only 'title' and are handled per-row).
  const columnAxis = useMemo(
    () => getRowColumns({ cue_type: 'cue' } as Cue),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [getRowColumns, visibleColumns, titleIndex, privateNotesIndex]
  )

  const selectedCells = useMemo<FocusedCell[]>(() => {
    if (!focusedCell) return []
    if (!selectionAnchor) return [focusedCell]
    const r1 = renderableIds.indexOf(selectionAnchor.cueId)
    const r2 = renderableIds.indexOf(focusedCell.cueId)
    const c1 = columnAxis.indexOf(selectionAnchor.colId)
    const c2 = columnAxis.indexOf(focusedCell.colId)
    if (r1 < 0 || r2 < 0 || c1 < 0 || c2 < 0) return [focusedCell]
    const rlo = Math.min(r1, r2), rhi = Math.max(r1, r2)
    const clo = Math.min(c1, c2), chi = Math.max(c1, c2)
    const out: FocusedCell[] = []
    for (let r = rlo; r <= rhi; r++) {
      const cue = cuesRef.current.find((c) => c.id === renderableIds[r])
      if (!cue) continue
      const rowCols = getRowColumns(cue)
      for (let c = clo; c <= chi; c++) {
        if (rowCols.includes(columnAxis[c])) out.push({ cueId: renderableIds[r], colId: columnAxis[c] })
      }
    }
    return out
  }, [focusedCell, selectionAnchor, renderableIds, columnAxis, getRowColumns])

  // Extend the rectangular selection by one cell (Shift+Arrow); anchors on the
  // current focused cell the first time, then moves the head without wrapping.
  const extendSelection = useCallback((dRow: number, dCol: number) => {
    setSelectionAnchor((a) => a ?? focusedCell)
    setFocusedCell((cur) => {
      if (!cur) return cur
      const ids = renderableIdsRef.current
      const r = ids.indexOf(cur.cueId)
      const c = columnAxis.indexOf(cur.colId)
      if (r < 0 || c < 0) return cur
      const nr = Math.min(Math.max(0, r + dRow), ids.length - 1)
      const nc = Math.min(Math.max(0, c + dCol), columnAxis.length - 1)
      const cue = cuesRef.current.find((x) => x.id === ids[nr])
      if (!cue) return cur
      const rowCols = getRowColumns(cue)
      return { cueId: ids[nr], colId: rowCols.includes(columnAxis[nc]) ? columnAxis[nc] : 'title' }
    })
  }, [focusedCell, columnAxis, getRowColumns])

  const expandIfCollapsedHeading = useCallback((cue: Cue) => {
    if (cue.cue_type === 'heading' && collapsedGroups.has(cue.id)) {
      setCollapsedGroups((prev) => {
        const next = new Set(prev)
        next.delete(cue.id)
        return next
      })
    }
  }, [collapsedGroups, setCollapsedGroups])

  const focusCell = useCallback((cueId: string, colId: string, extend = false) => {
    if (extend) setSelectionAnchor((a) => a ?? focusedCell)
    else setSelectionAnchor(null)
    setFocusedCell({ cueId, colId })
  }, [focusedCell])

  const clearFocus = useCallback(() => { setSelectionAnchor(null); setFocusedCell(null) }, [])

  const moveHorizontal = useCallback((delta: 1 | -1) => {
    setFocusedCell((current) => {
      if (!current) return current
      const ids = renderableIdsRef.current
      const rowIdx = ids.indexOf(current.cueId)
      const cue = cuesRef.current.find((c) => c.id === current.cueId)
      if (rowIdx < 0 || !cue) return current
      const cols = getRowColumns(cue)
      const colIdx = cols.indexOf(current.colId) + delta

      if (colIdx < 0) {
        const prevId = ids[rowIdx - 1]
        const prevCue = prevId ? cuesRef.current.find((c) => c.id === prevId) : undefined
        if (!prevCue) return current
        const prevCols = getRowColumns(prevCue)
        return { cueId: prevCue.id, colId: prevCols[prevCols.length - 1] }
      }
      if (colIdx >= cols.length) {
        const nextId = ids[rowIdx + 1]
        const nextCue = nextId ? cuesRef.current.find((c) => c.id === nextId) : undefined
        if (!nextCue) return current
        expandIfCollapsedHeading(nextCue)
        return { cueId: nextCue.id, colId: getRowColumns(nextCue)[0] }
      }
      return { cueId: cue.id, colId: cols[colIdx] }
    })
  }, [getRowColumns, expandIfCollapsedHeading])

  const moveVertical = useCallback((delta: 1 | -1): boolean => {
    let hitEdge = false
    setFocusedCell((current) => {
      if (!current) return current
      const ids = renderableIdsRef.current
      const rowIdx = ids.indexOf(current.cueId)
      if (rowIdx < 0) return current
      const nextRowIdx = rowIdx + delta
      if (nextRowIdx < 0 || nextRowIdx >= ids.length) {
        hitEdge = true
        return current
      }
      const nextCue = cuesRef.current.find((c) => c.id === ids[nextRowIdx])
      if (!nextCue) return current
      expandIfCollapsedHeading(nextCue)
      const cols = getRowColumns(nextCue)
      const colId = cols.includes(current.colId) ? current.colId : 'title'
      return { cueId: nextCue.id, colId }
    })
    return hitEdge
  }, [getRowColumns, expandIfCollapsedHeading])

  /** Clicks the focused cell's edit-trigger element (see data-cell-trigger). */
  const openFocusedCell = useCallback(() => {
    if (!focusedCell) return
    const wrapper = document.querySelector(cellSelector(focusedCell.cueId, focusedCell.colId))
    const trigger = (wrapper?.querySelector('[data-cell-trigger]') ?? wrapper) as HTMLElement | null
    trigger?.click()
  }, [focusedCell])

  /** Confirms whatever cell is currently being edited (blur for native inputs,
   *  a synthetic outside-click for the TipTap-based cells, which all save on
   *  click-away). Safe to call even if nothing is being edited. */
  const confirmEditing = useCallback(() => {
    const active = document.activeElement as HTMLElement | null
    if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA')) active.blur()
    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, view: window }))
  }, [])

  const isEditingFocusedCell = useCallback((): boolean => {
    if (!focusedCell) return false
    const active = document.activeElement as HTMLElement | null
    if (!active) return false
    const editable =
      active.tagName === 'INPUT' ||
      active.tagName === 'TEXTAREA' ||
      active.isContentEditable
    if (!editable) return false
    const wrapper = document.querySelector(cellSelector(focusedCell.cueId, focusedCell.colId))
    return !!wrapper && wrapper.contains(active)
  }, [focusedCell])

  // Keep focusedCell in step with native focus. Grid cells and other fields
  // (scripts, notes, rename boxes, search…) used to fight over the keyboard:
  // focusedCell stayed set after the caret moved into a script, so Space/Enter
  // and ⌘V landed on the stale cell. Now:
  //  - focus entering a non-grid field clears focusedCell (suspends the grid);
  //  - focus entering a grid cell's editor re-targets focusedCell to that cell.
  useEffect(() => {
    function onFocusIn(e: FocusEvent) {
      const target = e.target as HTMLElement | null
      if (!target) return
      // Floating editor chrome (bubble toolbar, colour picker, mention popup,
      // portalled menus) belongs to whichever cell is being edited.
      if (target.closest('[data-bubble-toolbar], .tippy-box, [data-radix-popper-content-wrapper], [data-slot="dialog-content"]')) return
      const ctx = resolveFocusedContext(target, false)
      if (ctx === 'script' || ctx === 'notes' || (ctx === 'none' && isEditableEl(target))) {
        setSelectionAnchor(null)
        setFocusedCell(null)
        return
      }
      if (ctx === 'grid' && isEditableEl(target)) {
        const wrapper = target.closest(CELL_WRAPPER)
        const cueId = wrapper?.getAttribute('data-row-id')
        const colId = wrapper?.getAttribute('data-col-id')
        if (!cueId || !colId) return
        setFocusedCell((cur) => (cur && cur.cueId === cueId && cur.colId === colId ? cur : { cueId, colId }))
      }
    }
    document.addEventListener('focusin', onFocusIn)
    return () => document.removeEventListener('focusin', onFocusIn)
  }, [])

  // Clicking anywhere that isn't a cell (grid background, empty space, page
  // chrome) deselects all cells. Clicks on UI that acts on the selection —
  // the Copy/Paste cells pills, the editor's bubble toolbar, popovers, menus,
  // dialogs — are left alone, as is dragging the scroll container's scrollbar.
  // A pending cell copy survives; only the selection is cleared.
  useEffect(() => {
    if (!focusedCell) return
    function onPointerDown(e: PointerEvent) {
      const target = e.target as HTMLElement | null
      if (!target?.closest) return
      if (target.closest(CELL_WRAPPER)) return
      if (target.closest(
        '[data-cell-clipboard], [data-bubble-toolbar], .tippy-box, [data-radix-popper-content-wrapper], ' +
        '[data-slot="dialog-content"], [data-slot="dropdown-menu-content"]'
      )) return
      if (target.hasAttribute('data-cue-scroll')) {
        const r = target.getBoundingClientRect()
        if (e.clientX - r.left >= target.clientWidth || e.clientY - r.top >= target.clientHeight) return
      }
      setSelectionAnchor(null)
      setFocusedCell(null)
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => document.removeEventListener('pointerdown', onPointerDown, true)
  }, [focusedCell])

  // Global keydown handler — bails out whenever a dialog/menu owns the keyboard,
  // or native focus isn't in the grid context.
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (document.querySelector('[data-slot="dialog-content"]')) return
      if (document.querySelector('[data-slot="dropdown-menu-content"]')) return

      // Only the grid context gets grid shortcuts. Inside a script/notes field
      // (or any other text field) Space, Enter, arrows and ⌘C/⌘V keep their
      // native editing behaviour.
      const active = document.activeElement
      if (resolveFocusedContext(active, !!focusedCell) !== 'grid') return

      // "Editing" is decided by where native focus actually is, not by whether
      // focusedCell still matches: a new cue's title is focused under its
      // optimistic temp id, which is then swapped for the real id — focusedCell
      // went stale, the editor looked "not editing", and Space was swallowed as
      // "open focused cell". Re-sync focusedCell to the edited cell instead.
      const editedCell = isEditableEl(active) ? active.closest(CELL_WRAPPER) : null
      if (editedCell) {
        const cueId = editedCell.getAttribute('data-row-id')
        const colId = editedCell.getAttribute('data-col-id')
        if (cueId && colId && (focusedCell?.cueId !== cueId || focusedCell?.colId !== colId)) {
          setFocusedCell({ cueId, colId })
        }
      }
      const editing = !!editedCell || isEditingFocusedCell()

      if (!editing) {
        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && focusedCell) {
          e.preventDefault()
          if (e.repeat) return // a held key must not add a cue per repeat
          onAddCueBelow(focusedCell.cueId)
          return
        }
        if ((e.key === 'd' || e.key === 'D') && (e.metaKey || e.ctrlKey) && focusedCell) {
          e.preventDefault()
          if (e.repeat) return
          onRepeatLastValue?.(focusedCell)
          return
        }
        // ⌘/Ctrl+C and ⌘/Ctrl+V are deliberately NOT grid shortcuts (they were
        // too easily confused with copying text) — they fall through to the
        // browser. Cell copy/paste is the explicit "Copy cells" / "Paste cells"
        // buttons rendered next to the selection.
        // Shift+Arrow extends the rectangular selection.
        if (e.shiftKey && focusedCell && (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
          e.preventDefault()
          extendSelection(
            e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0,
            e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
          )
          return
        }
        switch (e.key) {
          case 'ArrowUp':
            e.preventDefault(); setSelectionAnchor(null); moveVertical(-1); return
          case 'ArrowDown':
            e.preventDefault(); setSelectionAnchor(null); moveVertical(1); return
          case 'ArrowLeft':
            e.preventDefault(); setSelectionAnchor(null); moveHorizontal(-1); return
          case 'ArrowRight':
            e.preventDefault(); setSelectionAnchor(null); moveHorizontal(1); return
          case 'Tab':
            if (!focusedCell) return
            e.preventDefault(); moveHorizontal(e.shiftKey ? -1 : 1); return
          case 'Enter':
          case ' ':
            if (!focusedCell) return
            e.preventDefault(); openFocusedCell(); return
          case 'Escape':
            if (onEscape?.()) { e.preventDefault(); return }
            if (!focusedCell) return
            e.preventDefault(); clearFocus(); return
        }
        return
      }

      // Edit mode
      if (e.key === 'Tab') {
        e.preventDefault()
        confirmEditing()
        moveHorizontal(e.shiftKey ? -1 : 1)
        return
      }
      // Plain Enter confirms and advances to the same column, next row (creating
      // a new cue past the last row). Shift+Enter is left alone — it's the
      // multiline fields' own newline shortcut, not a navigation key.
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault()
        confirmEditing()
        const atBottom = moveVertical(1)
        if (atBottom && !e.repeat) onAddCueAtEnd()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [
    focusedCell,
    isEditingFocusedCell,
    moveVertical,
    moveHorizontal,
    openFocusedCell,
    clearFocus,
    confirmEditing,
    onAddCueBelow,
    onAddCueAtEnd,
    onRepeatLastValue,
    onEscape,
    extendSelection,
  ])

  // Keep the focused cell scrolled into view.
  useEffect(() => {
    if (!focusedCell) return
    const el = document.querySelector(cellSelector(focusedCell.cueId, focusedCell.colId))
    el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [focusedCell])

  return { focusedCell, focusCell, clearFocus, getRowColumns, selectedCells, columnAxis }
}
