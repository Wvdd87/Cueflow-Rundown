'use client'

import { useState, useRef, useEffect } from 'react'
import Link from 'next/link'
import Image from 'next/image'
import {
  Play,
  ChevronDown,
  LayoutDashboard,
  Settings as SettingsIcon,
  AtSign,
  DollarSign,
  Share2,
  MonitorPlay,
  FileDown,
  Code,
  Trash2,
  RotateCcw,
  LayoutTemplate,
  Undo2,
  Redo2,
  Keyboard,
  Sparkles,
  Replace,
} from 'lucide-react'
import {
  renameRundown,
  saveAsTemplate,
} from '@/app/actions/rundowns'
import { ExportDialog } from './ExportDialog'
import { HiddenCuesMenu } from './HiddenCuesMenu'
import { ShareDialog } from './ShareDialog'
import { SaveIndicator } from './SaveIndicator'
import type { SaveStatus } from './RundownDataContext'
import { RundownSearch } from './RundownSearch'
import type { SearchCue } from './RundownSearch'
import { CueFilterButton, CueFilterChipsRow } from './CueFilterBar'
import { hasActiveFilters, type CueFilterState } from './cueFilters'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { toast } from 'sonner'
import {
  STATUS_CONFIG,
  RUNDOWN_STATUSES,
  type RundownStatus,
} from '@/lib/rundownStatus'
import type { Rundown, Column, Cue } from '@/lib/supabase/types'
import type { CollabContext } from './RundownDataContext'
import { useRundownData } from './RundownDataContext'
import { ActionButton, Spinner, reportActionError, useBulkProgress, useDelayedPending } from '@/components/feedback/feedback'
import type { PresenceUser } from './liveSync'

interface RundownHeaderProps {
  rundown: Rundown
  columns: Column[]
  onPlayClick: () => void
  /** True from the "Run show" click until live mode is on (spinner, disabled). */
  showStarting?: boolean
  isLive: boolean
  canRunShow: boolean
  /** Set to another leader's label (e.g. a collaboration link) when they're
   *  currently driving the show instead of the owner. */
  showLeaderLabel?: string | null
  /** Present when viewed via a collaboration link — hides project-management
   *  controls (rename, Settings, Trash, Save as template, Share, Dashboard)
   *  and points exports at the token-gated routes. */
  collab?: CollabContext | null
  /** Everyone else who currently has this rundown open (owner + other links). */
  presentOthers?: PresenceUser[]
  onOpenSettings: (tab?: 'display' | 'numbering') => void
  onOpenMentions: (tab?: 'mentions' | 'variables') => void
  onResetTiming: () => void
  onOpenTrash: () => void
  onOpenRules: () => void
  onOpenFindReplace: () => void
  onOpenShortcuts: () => void
  canUndo: boolean
  canRedo: boolean
  undoLabel?: string
  redoLabel?: string
  onUndo: () => void
  onRedo: () => void
  searchCues: SearchCue[]
  onSearchSelect: (id: string) => void
  status: RundownStatus
  statusSaving?: boolean
  onChangeStatus: (next: RundownStatus) => void
  saveStatus: SaveStatus
  cues: Cue[]
  cells: Record<string, string>
  filters: CueFilterState
  onFiltersChange: (next: CueFilterState) => void
  /** Hidden-cues button + popover next to Filter (rendered only while ≥1 cue is hidden). */
  hiddenMenu?: React.ComponentProps<typeof HiddenCuesMenu>
}

const STATUS_DESC: Record<RundownStatus, string> = {
  draft: 'Work in progress',
  awaiting_data: 'Waiting on data',
  approved: 'Signed off',
  finalized: 'Locked for show',
  rejected: 'Needs changes',
}

// Shared CueFlow dropdown item class for the Rundown menu
const MENU_ITEM =
  'gap-2.5 px-4 py-2.5 font-cond text-[11px] font-bold uppercase tracking-[0.1em] text-[#c8c9d0] focus:bg-[#16161c] focus:text-[#eef0f3] cursor-pointer'

export function RundownHeader({
  rundown,
  columns,
  onPlayClick,
  showStarting = false,
  isLive,
  canRunShow,
  showLeaderLabel,
  collab,
  presentOthers = [],
  onOpenSettings,
  onOpenMentions,
  onResetTiming,
  onOpenTrash,
  onOpenRules,
  onOpenFindReplace,
  onOpenShortcuts,
  canUndo,
  canRedo,
  undoLabel,
  redoLabel,
  onUndo,
  onRedo,
  searchCues,
  onSearchSelect,
  status,
  statusSaving,
  onChangeStatus,
  saveStatus,
  cues,
  cells,
  filters,
  onFiltersChange,
  hiddenMenu,
}: RundownHeaderProps) {
  const [name, setName] = useState(rundown.name)
  const [editing, setEditing] = useState(false)
  const [statusOpen, setStatusOpen] = useState(false)
  const [shareOpen, setShareOpen] = useState(false)
  const [exportOpen, setExportOpen] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (editing) inputRef.current?.select()
  }, [editing])

  const { trackSave } = useRundownData()
  const bulkProgress = useBulkProgress()
  // Status saves are optimistic: the badge is locked while saving and shows a
  // spinner only if the save takes longer than ~150 ms.
  const statusSpinner = useDelayedPending(!!statusSaving)

  async function saveName() {
    setEditing(false)
    if (name.trim() === rundown.name || !name.trim()) {
      setName(rundown.name)
      return
    }
    // Optimistic: the new name is already shown; put the old one back (with
    // Retry) if the save fails. No page re-render (revalidate: false).
    const next = name
    const result = await trackSave(renameRundown(rundown.id, next, { revalidate: false }))
    if (result?.error) {
      setName(rundown.name)
      reportActionError(`Rename failed: ${result.error}`, () => {
        setName(next)
        void trackSave(renameRundown(rundown.id, next, { revalidate: false })).then((r) => {
          if (r?.error) { setName(rundown.name); reportActionError(`Rename failed: ${r.error}`) }
        })
      })
    }
  }

  function changeStatus(next: RundownStatus) {
    setStatusOpen(false)
    onChangeStatus(next)
  }

  async function handleSaveTemplate() {
    // Menu item: the menu closes at once; progress shows as one message.
    const done = bulkProgress('Saving as template…')
    const result = await saveAsTemplate(rundown.id, { revalidate: false }).finally(done)
    if (result?.error) reportActionError(`Save as template failed: ${result.error}`, () => { void handleSaveTemplate() })
    else toast.success('Saved as template')
  }

  const cf = STATUS_CONFIG[status].cf

  return (
    <header className="flex flex-col border-b border-[#1d1d24] bg-[#07070a] shrink-0">
    <div className="flex items-center gap-3 px-5 h-14">
      {/* Logo / back-to-dashboard */}
      <Link
        href="/dashboard"
        title="Back to dashboard"
        className="shrink-0 transition-[filter] hover:brightness-110"
      >
        <Image src="/icon-512.png" alt="Back to dashboard" width={30} height={30} />
      </Link>

      {/* Editable rundown name — read-only for collaborators (renaming is
          project management, kept with the owner) */}
      {editing ? (
        <input
          ref={inputRef}
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={saveName}
          onKeyDown={(e) => {
            if (e.key === 'Enter') saveName()
            if (e.key === 'Escape') { setEditing(false); setName(rundown.name) }
          }}
          className="bg-transparent text-[#eef0f3] font-semibold text-base outline-none border-b border-[#f0a838] w-64 shrink-0"
        />
      ) : collab ? (
        <span className="text-[#eef0f3] font-semibold text-base tracking-[-0.01em] truncate max-w-md shrink-0">
          {name}
        </span>
      ) : (
        <button
          onClick={() => setEditing(true)}
          className="text-[#eef0f3] hover:text-white font-semibold text-base tracking-[-0.01em] truncate max-w-md text-left shrink-0 transition-colors"
        >
          {name}
        </button>
      )}

      {/* Status badge + selector */}
      <DropdownMenu open={statusSaving ? false : statusOpen} onOpenChange={setStatusOpen}>
        <DropdownMenuTrigger
          render={
            <button
              data-testid="status-badge"
              title={statusSaving ? 'Saving status…' : 'Change status'}
              disabled={statusSaving}
              className="inline-flex items-center gap-1.5 px-[7px] py-[3px] font-cond text-[10px] font-bold uppercase tracking-[0.14em] cursor-pointer shrink-0 disabled:cursor-wait"
              style={{ background: cf.bg, border: `1px solid ${cf.bd}`, color: cf.fg }}
            />
          }
        >
          {statusSpinner
            ? <Spinner className="w-2.5 h-2.5" />
            : <span className="w-1.5 h-1.5 rounded-full" style={{ background: 'currentColor' }} />}
          {STATUS_CONFIG[status].label}
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          className="bg-[#111116] border-[#3a3a48] text-[#c8c9d0] w-56 p-0"
        >
          {RUNDOWN_STATUSES.map((s) => {
            const sc = STATUS_CONFIG[s].cf
            const sel = status === s
            return (
              <DropdownMenuItem
                key={s}
                onClick={() => changeStatus(s)}
                className="gap-2.5 px-3 py-2.5 cursor-pointer focus:bg-[#16161c] data-[sel=true]:bg-[rgba(240,168,56,0.10)]"
                data-sel={sel}
                style={sel ? { borderLeft: '2px solid #f0a838', paddingLeft: 10 } : undefined}
              >
                <span className="w-[7px] h-[7px] rounded-full shrink-0" style={{ background: sc.dot }} />
                <span className="flex-1 min-w-0">
                  <span className={sel ? 'block text-[12.5px] text-[#eef0f3]' : 'block text-[12.5px] text-[#c8c9d0]'}>
                    {STATUS_CONFIG[s].label}
                  </span>
                  <span className="block font-mono text-[10.5px] text-[#7c7e8a] mt-px">
                    {STATUS_DESC[s]}
                  </span>
                </span>
                {sel && <span className="font-mono text-[11px] text-[#f0a838]">✓</span>}
              </DropdownMenuItem>
            )
          })}
        </DropdownMenuContent>
      </DropdownMenu>

      <div className="flex-1" />

      <CueFilterButton columns={columns} cues={cues} cells={cells} filters={filters} onChange={onFiltersChange} />

      {hiddenMenu && <HiddenCuesMenu {...hiddenMenu} />}

      <RundownSearch cues={searchCues} onSelect={onSearchSelect} />

      <SaveIndicator status={saveStatus} />

      {presentOthers.length > 0 && (
        <div data-testid="presence-list" className="flex items-center gap-1 shrink-0" title={presentOthers.map((u) => u.label).join(', ')}>
          {presentOthers.slice(0, 5).map((u) => (
            <span
              key={u.id}
              className="w-2 h-2 rounded-full shrink-0"
              style={{ background: u.color }}
            />
          ))}
          <span className="font-cond text-[10px] font-bold uppercase tracking-[0.1em] text-[#7c7e8a] ml-0.5">
            {presentOthers.length} active
          </span>
        </div>
      )}

      {collab && (
        <span
          data-testid="collab-label-badge"
          className="font-cond text-[10px] font-bold uppercase tracking-[0.12em] text-[#f0a838] border border-[#f0a838]/40 bg-[rgba(240,168,56,0.08)] px-2 py-0.5 shrink-0"
        >
          {collab.label}
        </span>
      )}

      {/* Undo / Redo */}
      <div className="flex items-center">
        <button
          onClick={onUndo}
          disabled={!canUndo}
          title={canUndo ? `Undo: ${undoLabel} (⌘Z)` : 'Nothing to undo'}
          className="w-8 h-8 flex items-center justify-center text-[#9ba0ab] hover:text-[#eef0f3] hover:bg-[#16161c] transition-colors disabled:opacity-30 disabled:cursor-not-allowed disabled:hover:bg-transparent"
        >
          <Undo2 className="w-4 h-4" />
        </button>
        <button
          onClick={onRedo}
          disabled={!canRedo}
          title={canRedo ? `Redo: ${redoLabel} (⌘⇧Z)` : 'Nothing to redo'}
          className="w-8 h-8 flex items-center justify-center text-[#9ba0ab] hover:text-[#eef0f3] hover:bg-[#16161c] transition-colors disabled:opacity-30 disabled:cursor-not-allowed disabled:hover:bg-transparent"
        >
          <Redo2 className="w-4 h-4" />
        </button>
        <button
          data-testid="keyboard-shortcuts-btn"
          onClick={onOpenShortcuts}
          title="Keyboard shortcuts"
          className="w-8 h-8 flex items-center justify-center text-[#9ba0ab] hover:text-[#eef0f3] hover:bg-[#16161c] transition-colors"
        >
          <Keyboard className="w-4 h-4" />
        </button>
      </div>

      {/* Run show / End show — hidden entirely for a link without canRunShow */}
      {canRunShow && !isLive && showLeaderLabel && (
        <span
          title="Clicking Run show will reclaim control from them"
          className="font-cond text-[10px] font-bold uppercase tracking-[0.1em] text-[#7c7e8a] shrink-0"
        >
          {showLeaderLabel} is running the show
        </span>
      )}
      {canRunShow && (isLive ? (
        <button
          onClick={onPlayClick}
          className="inline-flex items-center gap-2 h-9 px-4 font-cond text-[11px] font-bold uppercase tracking-[0.14em] bg-[rgba(255,40,72,0.12)] text-[#ff4663] border border-[#ff2848] hover:bg-[rgba(255,40,72,0.20)] cursor-pointer transition-colors"
        >
          <span className="live-dot w-[7px] h-[7px] rounded-full bg-[#ff2848] inline-block" />
          End show
        </button>
      ) : (
        <ActionButton
          onClick={onPlayClick}
          pending={showStarting}
          pendingLabel="Starting…"
          icon={<Play className="w-[11px] h-[11px] fill-[#06060a]" />}
          spinnerClassName="w-[11px] h-[11px]"
          data-testid="run-show-btn"
          className="inline-flex items-center gap-2 h-9 px-5 font-cond text-[11px] font-bold uppercase tracking-[0.14em] bg-[#f0a838] text-[#06060a] border border-[#f0a838] hover:bg-[#ffba50] hover:border-[#ffba50] cursor-pointer transition-colors disabled:hover:bg-[#f0a838] disabled:hover:border-[#f0a838]"
        >
          Run show
        </ActionButton>
      ))}

      {/* Rundown menu */}
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <button
              data-testid="rundown-menu"
              className="inline-flex items-center gap-1.5 h-9 px-3.5 font-cond text-[11px] font-bold uppercase tracking-[0.12em] bg-[#111116] text-[#c8c9d0] border border-[#22222a] hover:border-[#3a3a48] hover:bg-[#16161c] cursor-pointer transition-colors"
            />
          }
        >
          Rundown
          <ChevronDown className="w-3 h-3 text-[#9ba0ab]" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="bg-[#111116] border-[#2e2e38] text-[#c8c9d0] w-60 p-0">
          {!collab && (
            <>
              <DropdownMenuItem render={<Link href="/dashboard" />} className={MENU_ITEM}>
                <LayoutDashboard className="w-3.5 h-3.5 text-[#9ba0ab]" /> Dashboard
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => onOpenSettings()} className={MENU_ITEM}>
                <SettingsIcon className="w-3.5 h-3.5 text-[#9ba0ab]" /> Settings
              </DropdownMenuItem>
              <DropdownMenuItem data-testid="open-rules-menu-item" onClick={onOpenRules} className={MENU_ITEM}>
                <Sparkles className="w-3.5 h-3.5 text-[#9ba0ab]" /> Rules
              </DropdownMenuItem>
              <DropdownMenuItem data-testid="open-find-replace-menu-item" onClick={onOpenFindReplace} className={MENU_ITEM}>
                <Replace className="w-3.5 h-3.5 text-[#9ba0ab]" /> Find &amp; replace
              </DropdownMenuItem>

              <DropdownMenuSeparator className="bg-[#1d1d24]" />
            </>
          )}

          <DropdownMenuItem onClick={() => onOpenMentions('mentions')} className={MENU_ITEM}>
            <AtSign className="w-3.5 h-3.5 text-[#9ba0ab]" /> Mentions
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => onOpenMentions('variables')} className={MENU_ITEM}>
            <DollarSign className="w-3.5 h-3.5 text-[#9ba0ab]" /> Text variables
          </DropdownMenuItem>
          {!collab && (
            <DropdownMenuItem onClick={onOpenTrash} data-testid="open-trash-menu-item" className={MENU_ITEM}>
              <Trash2 className="w-3.5 h-3.5 text-[#9ba0ab]" /> Trash
            </DropdownMenuItem>
          )}

          <DropdownMenuSeparator className="bg-[#1d1d24]" />

          {!collab && (
            <>
              <DropdownMenuItem data-testid="save-as-template" onClick={handleSaveTemplate} className={MENU_ITEM}>
                <LayoutTemplate className="w-3.5 h-3.5 text-[#9ba0ab]" /> Save as template
              </DropdownMenuItem>
              <DropdownMenuItem data-testid="share-menu-item" onClick={() => setShareOpen(true)} className={MENU_ITEM}>
                <Share2 className="w-3.5 h-3.5 text-[#9ba0ab]" /> Share
              </DropdownMenuItem>
            </>
          )}
          {/* One entry → Export dialog: choose PDF / CSV + optional script text. */}
          <DropdownMenuItem data-testid="export-menu-item" onClick={() => setExportOpen(true)} className={MENU_ITEM}>
            <FileDown className="w-3.5 h-3.5 text-[#9ba0ab]" /> Export…
          </DropdownMenuItem>
          <SoonItem icon={<MonitorPlay className="w-3.5 h-3.5" />} label="Generate output" />
          <SoonItem icon={<Code className="w-3.5 h-3.5" />} label="API docs" />

          <DropdownMenuSeparator className="bg-[#1d1d24]" />

          <DropdownMenuItem onClick={onResetTiming} className={MENU_ITEM}>
            <RotateCcw className="w-3.5 h-3.5 text-[#9ba0ab]" /> Reset rundown timing
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <ExportDialog
        open={exportOpen}
        onOpenChange={setExportOpen}
        baseUrl={collab ? `/share/collab/${collab.token}/export` : `/rundown/${rundown.id}/export`}
      />

      {!collab && (
        <ShareDialog
          rundownId={rundown.id}
          columns={columns}
          open={shareOpen}
          onOpenChange={setShareOpen}
        />
      )}
    </div>

    {hasActiveFilters(filters) && (
      <CueFilterChipsRow
        columns={columns}
        filters={filters}
        onChange={onFiltersChange}
        className="px-5 py-2 border-t border-[#1d1d24]"
      />
    )}
    </header>
  )
}

function SoonItem({ icon, label }: { icon: React.ReactNode; label: string }) {
  return (
    <DropdownMenuItem
      disabled
      className="gap-2.5 px-4 py-2.5 font-cond text-[11px] font-bold uppercase tracking-[0.1em] text-[#5a5c66] justify-between cursor-not-allowed"
    >
      <span className="flex items-center gap-2.5">
        <span className="text-[#5a5c66]">{icon}</span> {label}
      </span>
      <span className="text-[9px] text-[#5a5c66] border border-[#2e2e38] px-1 normal-case tracking-normal">
        Soon
      </span>
    </DropdownMenuItem>
  )
}
