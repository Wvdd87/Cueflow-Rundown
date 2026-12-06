'use client'

import { useCallback, useEffect, useLayoutEffect, useState } from 'react'
import { Copy, ClipboardPaste, X } from 'lucide-react'
import type { FocusedCell } from './useGridNavigation'

interface Rect { left: number; top: number; width: number; height: number }

interface CellClipboardOverlayProps {
  /** Positioned (relative) wrapper of the grid content; overlay coords are relative to it. */
  containerRef: React.RefObject<HTMLDivElement | null>
  /** Scroll container — used to keep the buttons clear of the sticky header. */
  scrollRef: React.RefObject<HTMLDivElement | null>
  /** Height of the sticky column header inside the scroll container. */
  headerH: number
  focusedCell: FocusedCell | null
  selectedCells: FocusedCell[]
  /** Cells of the pending copy (dashed border), or null when nothing is copied. */
  copiedCells: FocusedCell[] | null
  onCopy: () => void
  onPaste: (target: FocusedCell) => void
  onCancel: () => void
}

const cellSel = (c: FocusedCell) =>
  `[data-row-id="${CSS.escape(c.cueId)}"][data-col-id="${CSS.escape(c.colId)}"]`

function blockRect(container: HTMLElement, cells: FocusedCell[]): Rect | null {
  const base = container.getBoundingClientRect()
  let l = Infinity, t = Infinity, r = -Infinity, b = -Infinity
  for (const c of cells) {
    const el = container.querySelector(cellSel(c))
    if (!el) continue
    const rr = el.getBoundingClientRect()
    if (rr.width === 0 && rr.height === 0) continue
    l = Math.min(l, rr.left); t = Math.min(t, rr.top)
    r = Math.max(r, rr.right); b = Math.max(b, rr.bottom)
  }
  if (!isFinite(l)) return null
  return { left: l - base.left, top: t - base.top, width: r - l, height: b - t }
}

/** True while native focus is inside a grid cell's editor (edit mode). */
function isEditingCell(): boolean {
  const a = document.activeElement as HTMLElement | null
  if (!a) return false
  const editable = a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.isContentEditable
  return editable && !!a.closest('[data-row-id][data-col-id]')
}

const PILL =
  'pointer-events-auto inline-flex items-center gap-1 h-[20px] px-2 font-cond text-[9.5px] font-bold uppercase tracking-[0.12em] border shadow-[0_6px_18px_rgba(0,0,0,0.6)] transition-colors'

/** Explicit mouse-driven cell copy/paste (replaces the old ⌘C/⌘V grid
 *  shortcuts, which were too easily confused with copying text):
 *  - "Copy cells" floats at the top-right corner of the current selection.
 *  - Once copied, the source block gets a dashed border and the focused cell
 *    shows "Paste cells" plus "✕ Cancel". */
export function CellClipboardOverlay({
  containerRef,
  scrollRef,
  headerH,
  focusedCell,
  selectedCells,
  copiedCells,
  onCopy,
  onPaste,
  onCancel,
}: CellClipboardOverlayProps) {
  const [selRect, setSelRect] = useState<Rect | null>(null)
  const [copiedRect, setCopiedRect] = useState<Rect | null>(null)
  const [targetRect, setTargetRect] = useState<Rect | null>(null)
  const [scrollTop, setScrollTop] = useState(0)
  const [editing, setEditing] = useState(false)
  const [tick, setTick] = useState(0)

  const measure = useCallback(() => {
    const cont = containerRef.current
    if (!cont) return
    setSelRect(selectedCells.length ? blockRect(cont, selectedCells) : null)
    setCopiedRect(copiedCells?.length ? blockRect(cont, copiedCells) : null)
    setTargetRect(focusedCell ? blockRect(cont, [focusedCell]) : null)
  }, [containerRef, selectedCells, copiedCells, focusedCell])

  useLayoutEffect(() => { measure() }, [measure, tick])

  // Re-measure when the grid reflows (rows grow while editing, columns resize…).
  useEffect(() => {
    const cont = containerRef.current
    if (!cont || typeof ResizeObserver === 'undefined') return
    let raf = 0
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => setTick((t) => t + 1))
    })
    ro.observe(cont)
    return () => { ro.disconnect(); cancelAnimationFrame(raf) }
  }, [containerRef])

  useEffect(() => {
    const sc = scrollRef.current
    if (!sc) return
    let raf = 0
    const onScroll = () => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => setScrollTop(sc.scrollTop))
    }
    sc.addEventListener('scroll', onScroll, { passive: true })
    return () => { sc.removeEventListener('scroll', onScroll); cancelAnimationFrame(raf) }
  }, [scrollRef])

  // Hide the buttons while a cell is open for editing — they're focus-mode UI.
  // focusin/focusout alone aren't enough: when an editor confirms by
  // unmounting (Escape, click-away) the browser drops focus without firing
  // focusout, so also re-check after every key/mouse release.
  useEffect(() => {
    const sync = () => requestAnimationFrame(() => setEditing(isEditingCell()))
    const evts = ['focusin', 'focusout', 'keyup', 'mouseup'] as const
    for (const ev of evts) document.addEventListener(ev, sync)
    return () => { for (const ev of evts) document.removeEventListener(ev, sync) }
  }, [])
  useEffect(() => { setEditing(isEditingCell()) }, [focusedCell, selectedCells])

  // Anchor a pill at a rect's top-right corner, just above the border; flip it
  // below the rect when that would tuck it under the sticky header.
  const pillPos = (r: Rect): React.CSSProperties => {
    const above = r.top - 22 >= scrollTop + headerH
    return {
      position: 'absolute',
      left: r.left + r.width,
      top: above ? r.top : r.top + r.height,
      transform: above ? 'translate(-100%, calc(-100% - 2px))' : 'translate(-100%, 2px)',
    }
  }

  // Keep focus (and the grid selection) where it is when a pill is pressed.
  const keepFocus = (e: React.MouseEvent) => e.preventDefault()

  const showCopy = !copiedCells && !editing && !!focusedCell && !!selRect
  const showPaste = !!copiedCells && !editing && !!focusedCell && !!targetRect

  return (
    <div data-cell-clipboard className="pointer-events-none absolute inset-0 z-[25]" aria-hidden={!showCopy && !showPaste}>
      {copiedRect && (
        <div
          data-testid="copied-cells-border"
          className="absolute"
          style={{
            left: copiedRect.left,
            top: copiedRect.top,
            width: copiedRect.width,
            height: copiedRect.height,
            border: '1.5px dashed #f0a838',
            background: 'rgba(240,168,56,0.05)',
          }}
        />
      )}

      {showCopy && (
        <div style={pillPos(selRect!)}>
          <button
            type="button"
            data-testid="copy-cells-btn"
            onMouseDown={keepFocus}
            onClick={(e) => { e.stopPropagation(); onCopy() }}
            className={`${PILL} bg-[#16161c] border-[#3a3a48] text-[#c8c9d0] hover:text-[#eef0f3] hover:border-[#f0a838]`}
          >
            <Copy className="w-2.5 h-2.5" />
            Copy {selectedCells.length > 1 ? `${selectedCells.length} cells` : 'cell'}
          </button>
        </div>
      )}

      {showPaste && (
        <div className="flex items-center gap-1" style={pillPos(targetRect!)}>
          <button
            type="button"
            data-testid="paste-cells-btn"
            onMouseDown={keepFocus}
            onClick={(e) => { e.stopPropagation(); onPaste(focusedCell!) }}
            className={`${PILL} bg-[#f0a838] border-[#f0a838] text-[#0b0b10] hover:bg-[#ffbb55]`}
          >
            <ClipboardPaste className="w-2.5 h-2.5" />
            Paste cells
          </button>
          <button
            type="button"
            data-testid="cancel-copy-btn"
            onMouseDown={keepFocus}
            onClick={(e) => { e.stopPropagation(); onCancel() }}
            title="Clear copied cells (Esc)"
            className={`${PILL} bg-[#16161c] border-[#3a3a48] text-[#888b96] hover:text-[#eef0f3]`}
          >
            <X className="w-2.5 h-2.5" />
            Cancel
          </button>
        </div>
      )}
    </div>
  )
}
