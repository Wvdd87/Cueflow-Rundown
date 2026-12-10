'use client'

import { useState, useRef, useEffect, useCallback } from 'react'
import { ChevronDown, ChevronRight, Trash2 } from 'lucide-react'
import { useEditor, EditorContent } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import { TextStyle, Color } from '@tiptap/extension-text-style'
import Highlight from '@tiptap/extension-highlight'
import { HeadingSize } from './HeadingSize'
import { BubbleTipTapToolbar } from './RichTextCell'
import { wordCount, scriptCollapsedPreview, type ScriptBlock } from '@/lib/scripts'
import { stripPastedColor } from '@/lib/pasteSanitize'
import { visibleRowStyle, FULL_ROW_RIGHT_PAD } from './layout'

const LABEL = 'font-cond text-[9px] font-bold uppercase tracking-[0.16em] text-[#5a5c66]'

interface ScriptDrawerProps {
  scripts: ScriptBlock[]
  focusScriptId?: string | null
  indent: number
  /** Total row content width (px). The drawer is never wider than this nor than
   *  the visible scroll area, and stays put when the grid scrolls sideways. */
  width: number
  onChange: (scripts: ScriptBlock[]) => void
  onDelete: (scriptId: string) => void
  onToggleCollapsed: (scriptId: string) => void
}

/** Full-width drawer of script/talent-text blocks, rendered below a cue's main row. */
export function ScriptDrawer({
  scripts,
  focusScriptId,
  indent,
  width,
  onChange,
  onDelete,
  onToggleCollapsed,
}: ScriptDrawerProps) {
  // Block expanded by a click on its collapsed body — mounts straight into edit
  // mode with the caret at the end, like any other text field.
  const [expandFocusId, setExpandFocusId] = useState<string | null>(null)
  if (scripts.length === 0) return null
  return (
    <div
      // Marks this subtree as the 'script' keyboard context: grid shortcuts
      // (Space/Enter/arrows/⌘V) are suspended while focus is in here.
      data-focus-context="script"
      data-testid="script-drawer"
      className="flex flex-col gap-1.5 [&>*]:max-w-[var(--script-max-width)]"
      style={{ ...visibleRowStyle(width), paddingLeft: indent, paddingRight: FULL_ROW_RIGHT_PAD, marginTop: -2, marginBottom: 6 }}
    >
      {scripts.map((block) =>
        block.collapsed ? (
          <CollapsedScript
            key={block.id}
            block={block}
            onExpand={() => { setExpandFocusId(block.id); onToggleCollapsed(block.id) }}
            onDelete={() => onDelete(block.id)}
          />
        ) : (
          <ExpandedScript
            key={block.id}
            block={block}
            autoFocus={block.id === focusScriptId || block.id === expandFocusId}
            onSave={(content) => onChange(scripts.map((s) => (s.id === block.id ? { ...s, content } : s)))}
            onCollapse={() => onToggleCollapsed(block.id)}
            onDelete={() => onDelete(block.id)}
          />
        )
      )}
    </div>
  )
}

/** Shared header for both drawer states — identical markup keeps the chevron/delete
 *  buttons pixel-aligned when toggling, instead of jumping between two different layouts. */
function ScriptHeader({
  words,
  expanded,
  onToggle,
  onDelete,
}: {
  words: number
  expanded: boolean
  onToggle: () => void
  onDelete: () => void
}) {
  return (
    <div className="flex items-center justify-between px-3 pt-2 pb-1">
      <span className={LABEL}>Script</span>
      <div className="flex items-center gap-2.5">
        <span className="font-mono text-[10px] text-[#454750]">
          {words} word{words === 1 ? '' : 's'}
        </span>
        <button onClick={(e) => { e.stopPropagation(); onToggle() }} title={expanded ? 'Collapse script' : 'Expand script'} className="text-[#7c7e8a] hover:text-[#eef0f3] transition-colors">
          {expanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
        </button>
        <button onClick={(e) => { e.stopPropagation(); onDelete() }} title="Delete script" className="text-[#7c7e8a] hover:text-[#ff5a73] transition-colors">
          <Trash2 className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  )
}

function CollapsedScript({
  block,
  onExpand,
  onDelete,
}: {
  block: ScriptBlock
  onExpand: () => void
  onDelete: () => void
}) {
  const preview = scriptCollapsedPreview(block.content)
  // The whole collapsed block is a click target: expand + focus the editor.
  return (
    <div
      role="button"
      tabIndex={0}
      title="Expand script"
      data-testid="script-collapsed"
      onClick={onExpand}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onExpand() }
      }}
      className="bg-[#111116] border border-[#1d1d24] cursor-text hover:border-[#2a2a33] transition-colors"
    >
      <ScriptHeader words={wordCount(block.content)} expanded={false} onToggle={onExpand} onDelete={onDelete} />
      <div className="px-3 pb-2.5 text-[length:var(--script-font-size,13px)]" style={{ color: 'rgba(238,240,243,0.55)' }}>
        {preview.first ? (
          <>
            <p className="truncate">{preview.first}</p>
            {preview.last && <p className="truncate">{preview.last}</p>}
          </>
        ) : (
          <p className="italic opacity-70">Empty script</p>
        )}
      </div>
    </div>
  )
}

function ExpandedScript({
  block,
  autoFocus,
  onSave,
  onCollapse,
  onDelete,
}: {
  block: ScriptBlock
  autoFocus?: boolean
  onSave: (content: string) => void
  onCollapse: () => void
  onDelete: () => void
}) {
  const [editing, setEditing] = useState(!!autoFocus)
  const [liveWords, setLiveWords] = useState<number | null>(null)

  const words = liveWords ?? wordCount(block.content)
  const isEmpty = !block.content || block.content === '<p></p>'

  function handleSave(html: string) {
    setEditing(false)
    setLiveWords(null)
    if (html !== block.content) onSave(html)
  }

  return (
    <div className="bg-[#111116] border border-[#1d1d24]">
      <ScriptHeader words={words} expanded onToggle={onCollapse} onDelete={onDelete} />

      {editing ? (
        <ScriptTipTap
          initialContent={block.content}
          onLiveChange={(html) => setLiveWords(wordCount(html))}
          onSave={handleSave}
        />
      ) : (
        <button
          onClick={() => setEditing(true)}
          className="block w-full text-left px-3 pb-2.5 text-[length:var(--script-font-size,13px)] leading-[1.6] break-words [overflow-wrap:anywhere]"
          style={{ color: isEmpty ? '#5a5c66' : 'rgba(238,240,243,0.6)' }}
        >
          {isEmpty ? (
            <span className="italic">Click to write the script…</span>
          ) : (
            <span className="tiptap-cell" dangerouslySetInnerHTML={{ __html: block.content }} />
          )}
        </button>
      )}
    </div>
  )
}

/** Mounted only while a script block is being edited. */
function ScriptTipTap({
  initialContent,
  onLiveChange,
  onSave,
}: {
  initialContent: string
  onLiveChange: (html: string) => void
  onSave: (html: string) => void
}) {
  const wrapperRef = useRef<HTMLDivElement>(null)
  const savedRef = useRef(false)

  const editor = useEditor({
    immediatelyRender: false,
    extensions: [
      StarterKit.configure({
        heading: false,
        blockquote: false,
        code: false,
        codeBlock: false,
        horizontalRule: false,
      }),
      HeadingSize,
      TextStyle,
      Color,
      Highlight.configure({ multicolor: true }),
    ],
    content: initialContent || '',
    autofocus: 'end',
    editorProps: {
      attributes: {
        class: 'tiptap-cell focus:outline-none w-full text-[length:var(--script-font-size,13px)] leading-[1.6] text-[#eef0f3] break-words [overflow-wrap:anywhere]',
      },
      // Scripts must always render in the app's own readable colour — strip any
      // text/background colour a paste source (Word, Docs, web pages) brings along.
      transformPastedHTML: stripPastedColor,
    },
    onUpdate: ({ editor }) => onLiveChange(editor.getHTML()),
  })

  const save = useCallback(() => {
    if (!editor || savedRef.current) return
    savedRef.current = true
    let html = editor.getHTML()
    if (html === '<p></p>') html = ''
    onSave(html)
  }, [editor, onSave])

  useEffect(() => {
    function onDocMouseDown(e: MouseEvent) {
      const path = e.composedPath()
      const inSkipZone = path.some(
        (n) => n instanceof HTMLElement && (n === wrapperRef.current || n.hasAttribute('data-bubble-toolbar'))
      )
      if (inSkipZone) return
      save()
    }
    document.addEventListener('mousedown', onDocMouseDown)
    return () => document.removeEventListener('mousedown', onDocMouseDown)
  }, [save])

  if (!editor) return null

  return (
    <div
      ref={wrapperRef}
      className="px-3 pb-2.5"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault()
          save()
        }
      }}
    >
      <BubbleTipTapToolbar editor={editor} />
      <EditorContent editor={editor} />
    </div>
  )
}
