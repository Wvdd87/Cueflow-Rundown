/** Strip colour formatting from pasted HTML so every field keeps the app's own
 *  default text colour regardless of the paste source (Word, Google Docs, web
 *  pages, other cells). Used as TipTap's `transformPastedHTML`, which covers both
 *  Cmd/Ctrl+V and right-click → Paste.
 *
 *  Only colour is removed: `color` / `background(-color)` style declarations,
 *  `color` / `bgcolor` attributes, and `<mark>` / `<font>` wrappers (unwrapped,
 *  text kept). Other inline styles — e.g. Google Docs' `font-weight:700` — are
 *  left intact so bold/italic survive the paste. */
export function stripPastedColor(html: string): string {
  if (typeof DOMParser === 'undefined') return stripPastedColorRegex(html)
  const doc = new DOMParser().parseFromString(html, 'text/html')

  for (const el of Array.from(doc.body.querySelectorAll('mark, font'))) {
    el.replaceWith(...Array.from(el.childNodes))
  }
  for (const el of Array.from(doc.body.querySelectorAll<HTMLElement>('[style], [color], [bgcolor]'))) {
    el.removeAttribute('color')
    el.removeAttribute('bgcolor')
    if (el.hasAttribute('style')) {
      el.style.removeProperty('color')
      el.style.removeProperty('background-color')
      el.style.removeProperty('background')
      if (!el.getAttribute('style')?.trim()) el.removeAttribute('style')
    }
  }
  return doc.body.innerHTML
}

/** Fallback for non-DOM environments: drops all inline styles. */
function stripPastedColorRegex(html: string): string {
  return html
    .replace(/<\/?(mark|font)\b[^>]*>/gi, '')
    .replace(/\sstyle=("[^"]*"|'[^']*')/gi, '')
    .replace(/\s(bg)?color=("[^"]*"|'[^']*')/gi, '')
}
