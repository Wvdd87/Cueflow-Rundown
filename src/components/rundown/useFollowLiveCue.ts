'use client'

import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { CF } from './layout'

/**
 * Keeps the live cue pinned just below the sticky column header of a cue
 * scroll container. Driven purely by the (synced) `activeCueId`, so it behaves
 * the same for whoever runs the show, collaborators and read-only viewers —
 * including on load mid-show (the first activeCueId that arrives is followed).
 *
 * `pauseOnManualScroll`: a viewer who scrolls away by hand (wheel, touch,
 * scrollbar drag) stops being followed until they hit `resume()` (the "Jump to
 * current cue" pill). Following re-arms whenever a new show starts. When off
 * (the show runner), every advance re-pins and manual scrolls in between are
 * left alone — the pill only appears while the live cue is out of view.
 */
export function useFollowLiveCue({
  scrollRef,
  activeCueId,
  isLive,
  pauseOnManualScroll,
}: {
  scrollRef: RefObject<HTMLElement | null>
  activeCueId: string | null
  isLive: boolean
  pauseOnManualScroll: boolean
}) {
  const [following, setFollowing] = useState(true)
  const [activeOutOfView, setActiveOutOfView] = useState(false)
  const programmaticRef = useRef(false)
  const programmaticTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  /** Scroll a row to just below the sticky header, flagged as programmatic so
   *  the manual-scroll watcher doesn't mistake it for the viewer. */
  const scrollRowToTop = useCallback((row: HTMLElement, behavior: ScrollBehavior = 'smooth') => {
    const cont = scrollRef.current
    if (!cont) return
    const cr = cont.getBoundingClientRect()
    const rr = row.getBoundingClientRect()
    programmaticRef.current = true
    clearTimeout(programmaticTimer.current)
    programmaticTimer.current = setTimeout(() => { programmaticRef.current = false }, 700)
    cont.scrollTo({ top: cont.scrollTop + (rr.top - cr.top) - (CF.headerH + 8), behavior })
  }, [scrollRef])

  const scrollToActive = useCallback(() => {
    const cont = scrollRef.current
    if (!cont || !activeCueId) return
    const row = cont.querySelector<HTMLElement>(`[data-cue-id="${activeCueId}"]`)
    if (row) scrollRowToTop(row)
  }, [scrollRef, activeCueId, scrollRowToTop])

  /** Re-engage following and jump to the live cue. */
  const resume = useCallback(() => {
    setFollowing(true)
    scrollToActive()
  }, [scrollToActive])

  /** Stop following (e.g. the viewer jumped elsewhere via search). */
  const pause = useCallback(() => setFollowing(false), [])

  // Re-arm following at the start of every show (a viewer who scrolled around
  // before it started must still be taken to the first cue).
  const wasLiveRef = useRef(isLive)
  useEffect(() => {
    if (isLive && !wasLiveRef.current) setFollowing(true)
    wasLiveRef.current = isLive
  }, [isLive])

  // Pin the live cue whenever it changes (and when following resumes).
  const followed = !pauseOnManualScroll || following
  const lastPinnedRef = useRef<string | null>(null)
  useEffect(() => {
    const id = isLive ? activeCueId : null
    if (!id) { lastPinnedRef.current = null; return }
    if (!followed || id === lastPinnedRef.current) return
    lastPinnedRef.current = id
    // Let the newly-active row render/measure before pinning.
    const raf = requestAnimationFrame(() => scrollToActive())
    return () => cancelAnimationFrame(raf)
  }, [isLive, activeCueId, followed, scrollToActive])
  // Pausing forgets the last pin, so resuming on the same cue still re-pins.
  useEffect(() => { if (!followed) lastPinnedRef.current = null }, [followed])

  // Manual scroll breaks away from following (followers only, while live).
  useEffect(() => {
    const cont = scrollRef.current
    if (!cont || !pauseOnManualScroll || !isLive) return
    const disengage = () => {
      if (!programmaticRef.current) setFollowing(false)
    }
    // Grabbing the scrollbar: the pointer lands on the container itself,
    // outside its client area.
    const onPointerDown = (e: PointerEvent) => {
      if (e.target !== cont) return
      const r = cont.getBoundingClientRect()
      if (e.clientX - r.left > cont.clientWidth || e.clientY - r.top > cont.clientHeight) disengage()
    }
    cont.addEventListener('wheel', disengage, { passive: true })
    cont.addEventListener('touchmove', disengage, { passive: true })
    cont.addEventListener('pointerdown', onPointerDown)
    return () => {
      cont.removeEventListener('wheel', disengage)
      cont.removeEventListener('touchmove', disengage)
      cont.removeEventListener('pointerdown', onPointerDown)
    }
  }, [scrollRef, pauseOnManualScroll, isLive])

  // Is the live cue fully hidden (under the sticky header or below the fold)?
  useEffect(() => {
    const cont = scrollRef.current
    if (!cont || !isLive || !activeCueId) { setActiveOutOfView(false); return }
    const check = () => {
      const row = cont.querySelector<HTMLElement>(`[data-cue-id="${activeCueId}"]`)
      if (!row) { setActiveOutOfView(false); return }
      const cr = cont.getBoundingClientRect()
      const rr = row.getBoundingClientRect()
      setActiveOutOfView(rr.bottom - cr.top <= CF.headerH + 2 || rr.top - cr.top >= cr.height - 2)
    }
    cont.addEventListener('scroll', check, { passive: true })
    check()
    return () => cont.removeEventListener('scroll', check)
  }, [scrollRef, isLive, activeCueId])

  useEffect(() => () => clearTimeout(programmaticTimer.current), [])

  return {
    /** Whether the view is currently following the live cue. */
    following: followed,
    /** Show the "Jump to current cue" pill. */
    showJump: isLive && (pauseOnManualScroll ? !following : activeOutOfView),
    resume,
    pause,
    scrollRowToTop,
  }
}
