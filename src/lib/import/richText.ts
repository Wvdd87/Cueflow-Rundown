/** Turns imported cell text into the editor's HTML. File content is ALWAYS
 *  escaped — it never becomes markup. Only tags we emit ourselves exist:
 *  <p>, <ul>/<li>, <strong>, <em> (all in the TipTap StarterKit schema). */
import type { SrcCell, TextRun } from './types'

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function runHtml(r: TextRun): string {
  let h = escapeHtml(r.text)
  if (!h) return ''
  if (r.italic) h = `<em>${h}</em>`
  if (r.bold) h = `<strong>${h}</strong>`
  return h
}

/** Split a cell into lines, keeping each line's formatting runs. */
function cellLines(cell: SrcCell): TextRun[][] {
  const runs = cell.runs ?? [{ text: cell.text }]
  const lines: TextRun[][] = [[]]
  for (const r of runs) {
    const parts = r.text.split('\n')
    parts.forEach((part, i) => {
      if (i > 0) lines.push([])
      if (part) lines[lines.length - 1].push({ ...r, text: part })
    })
  }
  return lines
}

const lineText = (line: TextRun[]) => line.map((r) => r.text).join('')
const BULLET = /^\s*(?:[-*•‣◦·]|•)\s+/

function stripBullet(line: TextRun[]): TextRun[] {
  const out = [...line]
  for (let i = 0; i < out.length; i++) {
    const t = out[i].text
    if (!t.trim()) continue
    out[i] = { ...out[i], text: t.replace(BULLET, '') }
    break
  }
  return out
}

const lineHtml = (line: TextRun[]) => line.map(runHtml).join('')

/** Multi-line block text (scripts, rich-text columns, notes). Blank lines are
 *  kept as empty paragraphs; "- " / "• " lines become a bullet list. */
export function blockHtml(cell: SrcCell): string {
  if (!cell.text.trim()) return ''
  const lines = cellLines(cell)
  // Drop leading/trailing blank lines; keep the ones in between.
  while (lines.length && !lineText(lines[0]).trim()) lines.shift()
  while (lines.length && !lineText(lines[lines.length - 1]).trim()) lines.pop()
  let html = ''
  let list: string[] = []
  const flush = () => {
    if (list.length) html += `<ul>${list.map((li) => `<li><p>${li}</p></li>`).join('')}</ul>`
    list = []
  }
  for (const line of lines) {
    if (BULLET.test(lineText(line))) {
      list.push(lineHtml(stripBullet(line)))
    } else {
      flush()
      html += `<p>${lineHtml(line)}</p>`
    }
  }
  flush()
  return html
}

/** Single-line text (titles, subtitles): line breaks become spaces. */
export function inlineParagraphHtml(cell: SrcCell): string {
  if (!cell.text.trim()) return ''
  const runs = (cell.runs ?? [{ text: cell.text }]).map((r) => ({ ...r, text: r.text.replace(/\s*\n\s*/g, ' ') }))
  // Trim the outer whitespace across runs.
  const first = runs.findIndex((r) => r.text.trim())
  let last = -1
  for (let i = runs.length - 1; i >= 0; i--) if (runs[i].text.trim()) { last = i; break }
  if (first < 0) return ''
  const kept = runs.slice(first, last + 1)
  kept[0] = { ...kept[0], text: kept[0].text.trimStart() }
  kept[kept.length - 1] = { ...kept[kept.length - 1], text: kept[kept.length - 1].text.trimEnd() }
  return `<p>${kept.map(runHtml).join('')}</p>`
}
