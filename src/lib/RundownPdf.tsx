import {
  Document,
  Page,
  View,
  Text,
  StyleSheet,
  Svg,
  Path,
} from '@react-pdf/renderer'
import type { Style } from '@react-pdf/types'
import type { ExportRow } from './rundownExport'
import type { RichLine, RichSegment } from './cellHtml'
import type { Column } from './supabase/types'

// Left-border colour for cues with no assigned colour. Deliberately a light
// neutral so it can't be mistaken for the palette's own dark gray (#3f3f46)
// or any other category colour.
const NEUTRAL_BORDER = '#d4d4d8'

// Fixed column widths (pt). Yoga boxes are border-box, so these include the
// divider and padding. Sub-cue rows shift right by CHILD_INDENT and shrink
// their number cell by the same amount, so every column edge stays aligned.
const NUM_W = 44
const TIME_W = 48
const DUR_W = 42
const CHILD_INDENT = 16
const ROW_PAD_LEFT = 4
const DIVIDER = '#e5e5e5'

const cell = {
  borderLeftWidth: 1,
  borderLeftColor: DIVIDER,
  paddingLeft: 4,
  paddingRight: 5,
  paddingVertical: 4,
} as const

const styles = StyleSheet.create({
  page: {
    paddingTop: 28,
    paddingBottom: 36,
    paddingHorizontal: 28,
    fontSize: 8,
    fontFamily: 'Helvetica',
    color: '#18181b',
  },
  title: { fontSize: 16, fontFamily: 'Helvetica-Bold', marginBottom: 2 },
  meta: { fontSize: 8, color: '#71717a', marginBottom: 10 },

  headerRow: {
    flexDirection: 'row',
    alignItems: 'stretch',
    borderBottomWidth: 1,
    borderBottomColor: '#18181b',
    borderLeftWidth: 3,
    borderLeftColor: '#ffffff',
    paddingLeft: ROW_PAD_LEFT,
    fontFamily: 'Helvetica-Bold',
    fontSize: 6.5,
    letterSpacing: 0.4,
    textTransform: 'uppercase',
    color: '#52525b',
    backgroundColor: '#ffffff',
  },
  headerCell: { paddingTop: 0, paddingBottom: 3 },

  // Section bands. Numbered bands (groups acting as parent cues) share the cue
  // rows' fixed column grid so their TITLE aligns; unnumbered bands are pure
  // dividers and start flush left.
  // Light band (never solid black — too heavy in print): #f0f0f0 fill, dark
  // text, and a 3px left border in the group's accent colour.
  section: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#f0f0f0',
    paddingVertical: 5,
    paddingLeft: ROW_PAD_LEFT,
    paddingRight: 6,
    marginTop: 10,
    marginBottom: 4,
    borderRadius: 2,
    borderLeftWidth: 3,
  },
  sectionNum: {
    width: NUM_W,
    paddingRight: 4,
    fontFamily: 'Helvetica-Bold',
    fontSize: 9,
    color: '#52525b',
  },
  sectionTime: { width: TIME_W, paddingLeft: 5, paddingRight: 4, fontSize: 7.5, color: '#52525b' },
  sectionDur: { width: DUR_W, paddingLeft: 5, paddingRight: 5, fontSize: 7.5, color: '#52525b' },
  sectionTitle: {
    fontFamily: 'Helvetica-Bold',
    fontSize: 9,
    letterSpacing: 0.6,
    textTransform: 'uppercase',
    color: '#1a1a1a',
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 0,
    paddingLeft: 5,
    paddingRight: 8,
  },

  // Cells stretch to the row height so the 1px column dividers run the full
  // height of every row, whatever each cell contains.
  row: {
    flexDirection: 'row',
    alignItems: 'stretch',
    borderLeftWidth: 3,
    paddingLeft: ROW_PAD_LEFT,
  },
  rowRule: { borderBottomWidth: 0.5, borderBottomColor: '#e4e4e7' },
  // Sub-cues (1.1, 1.2…): the whole row (colour bar included) is indented,
  // with the number at 90% size and lighter.
  childRow: { marginLeft: CHILD_INDENT },
  childCell: { paddingVertical: 2.5 },

  num: { width: NUM_W, paddingRight: 4, paddingVertical: 4, fontFamily: 'Helvetica-Bold' },
  numChild: { width: NUM_W - CHILD_INDENT, fontSize: 7.2, color: '#71717a' },
  time: { ...cell, width: TIME_W, color: '#3f3f46' },
  dur: { ...cell, width: DUR_W, color: '#3f3f46' },

  titleCol: { ...cell, flexGrow: 1.4, flexShrink: 1, flexBasis: 120, paddingRight: 8 },
  sub: { color: '#71717a', fontSize: 7 },

  col: { ...cell, flexGrow: 1, flexShrink: 1, flexBasis: 70 },

  // Optional script text: a row under its cue whose first three cells are
  // empty (keeping the dividers continuous) and whose last cell spans the
  // Title + custom columns. Kept on one page with its cue (see below).
  scriptSpan: { ...cell, flexGrow: 1, flexShrink: 1, flexBasis: 0, paddingTop: 0, paddingBottom: 5, paddingRight: 8 },
  // Thin rule separating the row's metadata from its script.
  scriptRule: { borderTopWidth: 1, borderTopColor: '#eeeeee', marginBottom: 3 },
  // Script container: subtle left border + very light fill. Text is 1pt
  // smaller than the 8pt cue title and #444.
  scriptBox: {
    borderLeftWidth: 2,
    borderLeftColor: '#dddddd',
    backgroundColor: '#fafafa',
    paddingLeft: 8,
    paddingRight: 6,
    paddingVertical: 3,
  },
  scriptText: { fontSize: 7, color: '#444444', lineHeight: 1.35 },

  // Badges (dropdown values and highlighted tags) — one style everywhere:
  // light tint fill, 1px border and text in the same readable ink. Centred
  // with flexbox (PDF renderers ignore vertical-align/line-height), stacked
  // vertically when a cell holds several.
  badgeStack: { flexDirection: 'column', alignItems: 'flex-start', gap: 4, marginBottom: 2 },
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 3,
    paddingHorizontal: 8,
    borderWidth: 1,
    borderRadius: 2,
  },
  badgeText: { fontSize: 7, fontFamily: 'Helvetica-Bold', lineHeight: 1 },
  richLine: { flexDirection: 'row', marginBottom: 1 },
  richLineText: { flexGrow: 1, flexShrink: 1 },
  // A line containing arrows: text pieces and drawn arrows flow in a row.
  arrowLine: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', marginBottom: 1 },
  arrow: { marginHorizontal: 2.5 },

  // Hidden cues (only printed when "Include hidden cues" is on).
  hiddenRow: { opacity: 0.45 },
  hiddenTag: {
    fontSize: 5.5,
    fontFamily: 'Helvetica-Bold',
    letterSpacing: 0.6,
    color: '#71717a',
    marginBottom: 1.5,
  },

  footer: {
    position: 'absolute',
    bottom: 14,
    left: 28,
    right: 28,
    flexDirection: 'row',
    justifyContent: 'space-between',
    fontSize: 7,
    color: '#a1a1aa',
  },
})

/** Drop stored text colours that would be unreadable on white paper (the app
 *  editor runs on a dark theme, so near-white text colours are common). */
function printableColor(c: string | undefined): string | undefined {
  if (!c) return undefined
  let r = -1, g = -1, b = -1
  const hex = c.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i)?.[1]
  if (hex) {
    const h = hex.length === 3 ? hex.split('').map((x) => x + x).join('') : hex
    r = parseInt(h.slice(0, 2), 16); g = parseInt(h.slice(2, 4), 16); b = parseInt(h.slice(4, 6), 16)
  } else {
    const m = c.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i)
    if (m) { r = +m[1]; g = +m[2]; b = +m[3] }
    else if (/^white$/i.test(c)) return undefined
  }
  if (r >= 0 && (r * 299 + g * 587 + b * 114) / 1000 > 215) return undefined
  return c
}

function parseRgb(c: string): [number, number, number] | null {
  const hex = c.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i)?.[1]
  if (hex) {
    const h = hex.length === 3 ? hex.split('').map((x) => x + x).join('') : hex
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)]
  }
  const m = c.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i)
  return m ? [+m[1], +m[2], +m[3]] : null
}
const toHex = (rgb: number[]) => '#' + rgb.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')

/** `color` at `alpha` opacity over white paper, as an opaque hex. */
function tintOnWhite(color: string, alpha: number): string | undefined {
  const rgb = parseRgb(color)
  return rgb ? toHex(rgb.map((v) => 255 - (255 - v) * alpha)) : undefined
}

/** A colour dark enough to read as text/border on white: light colours
 *  (e.g. pale yellow) are darkened, dark ones are kept as-is. */
function inkOnWhite(color: string | undefined): string {
  const rgb = color ? parseRgb(color) : null
  if (!rgb) return '#52525b'
  const brightness = (rgb[0] * 299 + rgb[1] * 587 + rgb[2] * 114) / 1000
  return brightness > 150 ? toHex(rgb.map((v) => v * 0.45)) : toHex(rgb)
}

function segmentStyle(s: RichSegment, baseBold: boolean) {
  // The editor's HeadingSize mark renders 1.25×/1.05×/0.9× the base size, all
  // bold, with level 3 uppercase — mirror that against the 8pt body size.
  const bold = baseBold || s.bold || !!s.hsize
  const st: Style = {
    fontFamily:
      bold && s.italic ? 'Helvetica-BoldOblique'
      : bold ? 'Helvetica-Bold'
      : s.italic ? 'Helvetica-Oblique'
      : 'Helvetica',
  }
  if (s.hsize) {
    st.fontSize = s.hsize === 1 ? 10 : s.hsize === 2 ? 8.5 : 7.2
    if (s.hsize === 3) {
      st.textTransform = 'uppercase'
      st.letterSpacing = 0.4
    }
  }
  const deco = [
    (s.underline || s.link) && 'underline',
    s.strike && 'line-through',
  ].filter(Boolean)
  if (deco.length) st.textDecoration = deco.join(' ') as Style['textDecoration']
  const color = s.link ? '#2563eb' : printableColor(s.color)
  if (color) st.color = color
  // Highlights print as a ~20% tint of their colour so the (dark) text on top
  // stays readable — a solid dark fill made the text disappear.
  const tint = s.highlight ? tintOnWhite(s.highlight, 0.2) : undefined
  if (tint) st.backgroundColor = tint
  return st
}

function headingStyle(level: number | undefined) {
  if (!level) return undefined
  return { fontSize: level === 1 ? 10 : level === 2 ? 9 : 8.5 }
}

interface Badge { text: string; color?: string }

function Badges({ badges }: { badges: Badge[] }) {
  return (
    <View style={styles.badgeStack}>
      {badges.map((b, i) => {
        const ink = inkOnWhite(b.color)
        const fill = (b.color && tintOnWhite(b.color, 0.15)) || '#f4f4f5'
        return (
          <View key={i} style={[styles.badge, { borderColor: ink, backgroundColor: fill }]}>
            <Text style={[styles.badgeText, { color: ink }]}>{b.text}</Text>
          </View>
        )
      })}
    </View>
  )
}

/** Pull highlighted runs out of a line as badges; what's left stays text.
 *  Leftover separators (", ", " > " between two tags…) are dropped. */
function splitBadges(segments: RichSegment[]): { badges: Badge[]; rest: RichSegment[] } {
  const badges: Badge[] = []
  const rest: RichSegment[] = []
  let prevHl: string | undefined
  for (const s of segments) {
    if (s.highlight) {
      const last = badges[badges.length - 1]
      if (last && prevHl === s.highlight) last.text += s.text
      else badges.push({ text: s.text, color: s.highlight })
    } else {
      rest.push(s)
    }
    prevHl = s.highlight
  }
  for (const b of badges) b.text = b.text.trim()
  const onlyPunct = /^[\s,;:/|>→–—-]*$/
  if (rest.every((s) => onlyPunct.test(s.text))) return { badges: badges.filter((b) => b.text), rest: [] }
  if (badges.length) {
    // Tidy the seams left where badges were cut out.
    rest[0] = { ...rest[0], text: rest[0].text.replace(/^[\s,;:]+/, '') }
    const l = rest.length - 1
    rest[l] = { ...rest[l], text: rest[l].text.replace(/[\s,;:]+$/, '') }
  }
  return { badges: badges.filter((b) => b.text), rest }
}

// "A > B", "A -> B", "A → B". Standard PDF fonts have no → glyph, so arrows
// are drawn as vector paths instead.
const ARROW_RE = /\s*(?:-+>|>|→)\s*/

function ArrowGlyph({ color = '#3f3f46' }: { color?: string }) {
  return (
    <Svg width={9} height={6} viewBox="0 0 9 6" style={styles.arrow}>
      <Path d="M0.5 3 H8 M5.5 0.8 L8 3 L5.5 5.2" stroke={color} strokeWidth={0.9} fill="none" />
    </Svg>
  )
}

/** Rich-text block: styled inline segments, list markers, nested indents.
 *  `cell` turns dropdown values and highlights into badges and draws arrows;
 *  `noHyphen` only breaks words at spaces. */
function RichText({
  lines,
  baseBold = false,
  textStyle,
  cell = false,
  noHyphen = false,
}: {
  lines: RichLine[]
  baseBold?: boolean
  textStyle?: Style
  cell?: boolean
  noHyphen?: boolean
}) {
  if (!lines.length) return null
  const hyphenationCallback = noHyphen ? (w: string) => [w] : undefined
  const renderSegs = (segs: RichSegment[], heading: number | undefined) =>
    segs.map((s, j) => (
      <Text key={j} style={segmentStyle(s, baseBold || !!heading)}>
        {s.text}
      </Text>
    ))

  return (
    <View>
      {lines.map((l, i) => {
        if (l.chips) return <Badges key={i} badges={l.chips} />

        const { badges, rest } = cell ? splitBadges(l.segments) : { badges: [], rest: l.segments }
        const marker = l.marker ? (
          <Text style={[{ width: l.marker === '•' ? 7 : 13 }, textStyle ?? {}]}>{l.marker}</Text>
        ) : null
        const indent = l.indent ? { paddingLeft: l.indent * 8 } : {}
        let body: React.ReactNode = null

        if (rest.length && cell && rest.some((s) => ARROW_RE.test(s.text))) {
          // Split every segment on arrows; text pieces and drawn arrows flow
          // in a wrapping row, each piece keeping its segment's styling.
          const pieces: React.ReactNode[] = []
          rest.forEach((s, j) => {
            s.text.split(ARROW_RE).forEach((t, k) => {
              if (k > 0) pieces.push(<ArrowGlyph key={`a${j}-${k}`} />)
              if (t) {
                pieces.push(
                  <Text key={`t${j}-${k}`} style={[textStyle ?? {}, headingStyle(l.heading) ?? {}, segmentStyle(s, baseBold || !!l.heading)]}>
                    {t}
                  </Text>
                )
              }
            })
          })
          body = <View style={[styles.arrowLine, indent]}>{marker}{pieces}</View>
        } else if (rest.length) {
          body = (
            <View style={[styles.richLine, indent]}>
              {marker}
              <Text
                style={[styles.richLineText, textStyle ?? {}, headingStyle(l.heading) ?? {}]}
                hyphenationCallback={hyphenationCallback}
              >
                {renderSegs(rest, l.heading)}
              </Text>
            </View>
          )
        }
        if (!badges.length) return <View key={i}>{body}</View>
        return (
          <View key={i}>
            <Badges badges={badges} />
            {body}
          </View>
        )
      })}
    </View>
  )
}

/** Rough height (pt) of a cue's script, to decide whether the cue + script
 *  can be kept together on one page. */
function estimateScriptHeight(r: ExportRow): number {
  const charsPerLine = 150
  const lines = r.scriptRich.reduce(
    (n, l) => n + Math.max(1, Math.ceil(l.segments.reduce((c, s) => c + s.text.length, 0) / charsPerLine)),
    0
  )
  return lines * 9.5 + 14
}
// Taller than this and the block is allowed to break (a cue + script that
// doesn't fit on any page can't be kept whole).
const KEEP_TOGETHER_MAX = 380

export function RundownPdf({
  title,
  showDate,
  columns,
  rows,
}: {
  title: string
  showDate: string | null
  columns: Column[]
  rows: ExportRow[]
}) {
  // Hide rows that carry no content (empty wrapper cues, untitled empty headings).
  const visible = rows.filter((r) => !r.isEmpty)
  // Drop columns that are empty on every visible cue — no point printing 80 blanks.
  const colIndexes = columns
    .map((_, i) => i)
    .filter((i) => visible.some((r) => !r.isGroup && r.cells[i]?.trim()))
  const cueCount = visible.filter((r) => !r.isGroup && !r.isHidden).length
  const noHyphen = (w: string) => [w]

  return (
    <Document title={title}>
      <Page size="A4" orientation="landscape" style={styles.page}>
        <Text style={styles.title}>{title}</Text>
        <Text style={styles.meta}>
          {showDate ? `${showDate} · ` : ''}
          {cueCount} cues
        </Text>

        <View style={styles.headerRow} fixed>
          <Text style={[styles.num, styles.headerCell]}>#</Text>
          <Text style={[styles.time, styles.headerCell]}>Start</Text>
          <Text style={[styles.dur, styles.headerCell]}>Dur.</Text>
          <Text style={[styles.titleCol, styles.headerCell]}>Title</Text>
          {colIndexes.map((i) => (
            <Text key={columns[i].id} style={[styles.col, styles.headerCell]}>
              {columns[i].name}
            </Text>
          ))}
        </View>

        {visible.map((r, i) => {
          if (r.isGroup) {
            // Section band. minPresenceAhead keeps it from stranding at a page
            // bottom without at least its first child row beneath it.
            return (
              <View
                key={i}
                style={[styles.section, { borderLeftColor: r.color ?? NEUTRAL_BORDER }, ...(r.isHidden ? [styles.hiddenRow] : [])]}
                wrap={false}
                minPresenceAhead={44}
              >
                {r.number ? (
                  <>
                    <Text style={styles.sectionNum}>{r.number}</Text>
                    <Text style={styles.sectionTime}>{r.start}</Text>
                    <Text style={styles.sectionDur}>{r.duration}</Text>
                  </>
                ) : null}
                <Text style={styles.sectionTitle} hyphenationCallback={noHyphen}>
                  {r.isHidden ? 'HIDDEN · ' : ''}{r.title}
                </Text>
              </View>
            )
          }

          const hasScript = r.scriptRich.length > 0
          const bar = { borderLeftColor: r.color ?? NEUTRAL_BORDER }
          const rowStyle = [styles.row, bar, ...(r.isChild ? [styles.childRow] : [])]
          const pad = r.isChild ? [styles.childCell] : []
          const numStyle = [styles.num, ...pad, ...(r.isChild ? [styles.numChild] : [])]
          // The cue row and its script form one block that doesn't split across
          // pages (unless the script alone is too long to ever fit).
          const keepTogether = !hasScript || estimateScriptHeight(r) < KEEP_TOGETHER_MAX
          return (
            <View key={i} style={r.isHidden ? [styles.rowRule, styles.hiddenRow] : styles.rowRule} wrap={!keepTogether}>
              <View style={rowStyle} wrap={false} minPresenceAhead={hasScript ? 24 : 0}>
                <Text style={numStyle}>{r.number}</Text>
                <Text style={[styles.time, ...pad]}>{r.start}</Text>
                <Text style={[styles.dur, ...pad]}>{r.duration}</Text>
                <View style={[styles.titleCol, ...pad]}>
                  {r.isHidden ? <Text style={styles.hiddenTag}>HIDDEN</Text> : null}
                  <RichText lines={r.titleRich} baseBold={!r.isChild} noHyphen />
                  {r.subtitleRich.length ? (
                    <RichText lines={r.subtitleRich} textStyle={styles.sub} noHyphen />
                  ) : null}
                </View>
                {colIndexes.map((ci) => (
                  <View key={ci} style={[styles.col, ...pad]}>
                    <RichText lines={r.cellsRich[ci]} cell />
                  </View>
                ))}
              </View>
              {hasScript ? (
                <View style={rowStyle}>
                  <View style={[...numStyle, { paddingVertical: 0 }]} />
                  <View style={[styles.time, { paddingVertical: 0 }]} />
                  <View style={[styles.dur, { paddingVertical: 0 }]} />
                  <View style={styles.scriptSpan}>
                    <View style={styles.scriptRule} />
                    <View style={styles.scriptBox}>
                      <RichText lines={r.scriptRich} textStyle={styles.scriptText} />
                    </View>
                  </View>
                </View>
              ) : null}
            </View>
          )
        })}

        <View style={styles.footer} fixed>
          <Text>
            {title}
            {showDate ? ` · ${showDate}` : ''}
          </Text>
          <Text render={({ pageNumber, totalPages }) => `${pageNumber} / ${totalPages}`} />
        </View>
      </Page>
    </Document>
  )
}
