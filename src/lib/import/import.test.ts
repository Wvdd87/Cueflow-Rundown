import { describe, expect, it } from 'vitest'
import { readFile } from 'node:fs/promises'
import { decodeBytes, detectDelimiter, detectEncoding, normalizeGrid, parseCsv, parseXlsx } from './parseFile'
import { clockToMs, parseClock, parseDuration } from './time'
import { blockHtml, escapeHtml, inlineParagraphHtml } from './richText'
import { guessHeaderRow, guessRoles, templateCsv, templateRoles, TEMPLATE_HEADERS } from './roles'
import { buildImport, type BuildResult } from './build'
import { guessSettings, headersOf, initialSettings, isTemplateFile } from './setup'
import { parseDropdownCellValues } from '@/lib/dropdownValues'
import type { ColumnRole, ImportSettings, SrcRow } from './types'
import { eventNameFromFile, initialEventId, MAX_EVENT_NAME, targetReady, withTarget } from './target'

const grid = (rows: string[][]): SrcRow[] => rows.map((r) => r.map((text) => ({ text })))
const noOverrides = { excluded: [], kind: {} }
const settings = (roles: ColumnRole['kind'][], extra: Partial<ImportSettings> = {}): ImportSettings => ({
  headerRow: 0,
  roles: roles.map((kind) => (kind === 'new_dropdown' ? { kind, name: 'Crew', separator: ',' } : kind === 'new_text' ? { kind, name: 'Cam' } : { kind })),
  durationFormat: 'auto',
  startFormat: '24h',
  deriveDurations: false,
  scriptAutoDuration: false,
  ...extra,
})
const cueByTitle = (r: BuildResult, t: string) => r.payload.cues.find((c) => c.title === `<p>${t}</p>`)!

// ── Encoding + delimiter ─────────────────────────────────────────────────────
describe('encoding', () => {
  it('detects UTF-8 (with and without BOM) and falls back to Windows-1252', () => {
    expect(detectEncoding(new TextEncoder().encode('Café'))).toBe('utf-8')
    expect(detectEncoding(Uint8Array.from([0xef, 0xbb, 0xbf, 0x41]))).toBe('utf-8')
    expect(detectEncoding(Uint8Array.from([0x43, 0x61, 0x66, 0xe9]))).toBe('windows-1252')
    expect(detectEncoding(Uint8Array.from([0xff, 0xfe, 0x41, 0x00]))).toBe('utf-16le')
  })
  it('decodes Windows-1252 specials and strips a UTF-8 BOM', () => {
    expect(decodeBytes(Uint8Array.from([0x80, 0x20, 0x96, 0x20, 0xe9]), 'windows-1252')).toBe('€ – é')
    expect(decodeBytes(Uint8Array.from([0xef, 0xbb, 0xbf, 0x41]), 'utf-8')).toBe('A')
  })
})

describe('delimiter', () => {
  it('picks semicolon over commas inside fields', () => {
    expect(detectDelimiter('a;b;c\n1;"x, y";3\n2;z;4')).toBe(';')
    expect(detectDelimiter('a,b,c\n1,"x; y",3')).toBe(',')
    expect(detectDelimiter('a\tb\n1\t2')).toBe('\t')
  })
  it('keeps multi-line quoted cells together', async () => {
    const rows = await parseCsv('t;s\nA;"line 1\n\nline 3"\nB;x', ';')
    expect(rows).toHaveLength(3)
    expect(rows[1][1].text).toBe('line 1\n\nline 3')
  })
})

// ── Header row ───────────────────────────────────────────────────────────────
describe('header row', () => {
  it('skips title/info rows above the header', () => {
    const rows = normalizeGrid(grid([['Show 2027', '', ''], ['', '', ''], ['Nr', 'Titel', 'Duur'], ['1', 'A', '2:00']]))
    expect(guessHeaderRow(rows)).toBe(2)
  })
  it('supports "no header row" (every row is data)', () => {
    const rows = grid([['1', 'Intro', '2:00'], ['2', 'Talk', '5:00']])
    const r = buildImport(rows, settings(['source_number', 'title', 'duration'], { headerRow: null }), noOverrides, [])
    expect(r.payload.cues).toHaveLength(2)
    expect(headersOf(rows, null)).toEqual(['Column 1', 'Column 2', 'Column 3'])
  })
})

// ── Durations ────────────────────────────────────────────────────────────────
describe('parseDuration', () => {
  const cases: [string, number][] = [
    ['2:30', 150000], ['02:30', 150000], ['1:02:15', 3735000], ["2'30", 150000], ['2’30”', 150000], ["5'", 300000],
    ['90s', 90000], ['90 sec', 90000], ['5 min', 300000], ['5min', 300000], ['1h 30m', 5400000], ['2 min 30 sec', 150000],
    ['1u30', 5400000], ['5', 300000], ['2,5', 150000], ['30:00', 1800000],
  ]
  it.each(cases)('auto: %s', (raw, ms) => expect(parseDuration(raw, 'auto')).toBe(ms))
  it('explicit formats', () => {
    expect(parseDuration('1:30', 'mmss')).toBe(90000)
    expect(parseDuration('1:30', 'hmmss')).toBe(5400000)
    expect(parseDuration('1:30:00', 'hmmss')).toBe(5400000)
    expect(parseDuration('90', 'seconds')).toBe(90000)
    expect(parseDuration('2.5', 'minutes')).toBe(150000)
    expect(parseDuration("3'15", 'quote')).toBe(195000)
    expect(parseDuration('abc', 'seconds')).toBeNull()
  })
  it('empty vs unreadable', () => {
    expect(parseDuration('', 'auto')).toBeUndefined()
    expect(parseDuration('  - ', 'auto')).toBeUndefined()
    expect(parseDuration('ca. 5', 'auto')).toBeNull()
    expect(parseDuration('25:00:00', 'auto')).toBeNull()
  })
})

describe('parseClock', () => {
  it('24h notations', () => {
    expect(parseClock('20:00', '24h')).toBe('20:00:00')
    expect(parseClock('20.05', '24h')).toBe('20:05:00')
    expect(parseClock('9:05:30', '24h')).toBe('09:05:30')
    expect(parseClock('2130', '24h')).toBe('21:30:00')
    expect(parseClock('20u30', '24h')).toBe('20:30:00')
    expect(parseClock('20:00 uur', '24h')).toBe('20:00:00')
  })
  it('12h notations, AM/PM always wins', () => {
    expect(parseClock('7:30 PM', '12h')).toBe('19:30:00')
    expect(parseClock('7:30pm', '24h')).toBe('19:30:00')
    expect(parseClock('12:15 am', '12h')).toBe('00:15:00')
    expect(parseClock('12:15 PM', '12h')).toBe('12:15:00')
    expect(parseClock('9 p.m.', '12h')).toBe('21:00:00')
    expect(parseClock('9', '12h')).toBe('09:00:00')
  })
  it('rejects nonsense', () => {
    expect(parseClock('25:00', '24h')).toBeNull()
    expect(parseClock('13:00 PM', '12h')).toBeNull()
    expect(parseClock('9', '24h')).toBeNull()
    expect(parseClock('soon', '24h')).toBeNull()
    expect(parseClock('', '24h')).toBeUndefined()
  })
})

// ── Timing rules ─────────────────────────────────────────────────────────────
describe('timing', () => {
  it('derives durations from the next start (across midnight) and anchors the first start', () => {
    const rows = grid([['Title', 'Start'], ['A', '23:50'], ['B', '00:10'], ['C', '00:40']])
    const r = buildImport(rows, settings(['title', 'start'], { deriveDurations: true }), noOverrides, [])
    expect(cueByTitle(r, 'A')).toMatchObject({ start_type: 'hard', start_time_override: '23:50:00', duration_ms: 20 * 60000 })
    expect(cueByTitle(r, 'B')).toMatchObject({ start_type: 'soft', duration_ms: 30 * 60000 })
    expect(cueByTitle(r, 'C').not_final).toBe(true) // last cue: nothing to derive from
    expect(r.warnings.some((w) => w.message.includes('no next start'))).toBe(true)
  })
  it('warns and keeps a hard start when start and duration disagree', () => {
    const rows = grid([['Title', 'Start', 'Duur'], ['A', '20:00', '10:00'], ['B', '20:10', '5:00'], ['C', '20:20', '5:00']])
    const r = buildImport(rows, settings(['title', 'start', 'duration']), noOverrides, [])
    expect(cueByTitle(r, 'B').start_type).toBe('soft')
    expect(cueByTitle(r, 'C')).toMatchObject({ start_type: 'hard', start_time_override: '20:20:00' })
    expect(r.warnings.find((w) => w.message.startsWith('Start 20:20:00'))?.message).toContain('20:15:00')
  })
  it('flags unreadable values as not final', () => {
    const rows = grid([['Title', 'Start', 'Duur'], ['A', 'soon', 'ca. 5']])
    const r = buildImport(rows, settings(['title', 'start', 'duration']), noOverrides, [])
    expect(cueByTitle(r, 'A').not_final).toBe(true)
    expect(r.warnings.map((w) => w.message)).toEqual(expect.arrayContaining(['Could not read duration “ca. 5”', 'Could not read start time “soon”']))
  })
  it('script auto-duration at 150 wpm when no duration is given', () => {
    const words = Array.from({ length: 150 }, (_, i) => `w${i}`).join(' ')
    const rows = grid([['Title', 'Script'], ['A', words]])
    const r = buildImport(rows, settings(['title', 'script'], { scriptAutoDuration: true }), noOverrides, [])
    expect(cueByTitle(r, 'A')).toMatchObject({ duration_ms: 60000, duration_mode: 'auto' })
  })
  it('start times without any duration info become hard starts with one hint', () => {
    const rows = grid([['Title', 'Start'], ['A', '20:00'], ['B', '20:10']])
    const r = buildImport(rows, settings(['title', 'start']), noOverrides, [])
    expect(r.payload.cues.every((c) => c.start_type === 'hard')).toBe(true)
    expect(r.warnings.filter((w) => w.row === null)).toHaveLength(1)
  })
})

// ── Structure ────────────────────────────────────────────────────────────────
describe('groups and sub-cues', () => {
  it('builds groups from the number hierarchy and flattens deeper levels', () => {
    const rows = grid([['Nr', 'Titel', 'Duur'], ['1', 'Intro', '1:00'], ['2', 'Opening', ''], ['2.1', 'Welkom', '2:00'], ['2.1.1', 'Detail', '1:00'], ['3', 'Slot', '1:00']])
    const r = buildImport(rows, settings(['source_number', 'title', 'duration']), noOverrides, [])
    const g = cueByTitle(r, 'Opening')
    expect(g.cue_type).toBe('heading')
    expect(cueByTitle(r, 'Welkom').group_id).toBe(g.id)
    expect(cueByTitle(r, 'Detail').group_id).toBe(g.id)
    expect(cueByTitle(r, 'Slot').group_id).toBeNull()
    expect(r.warnings.some((w) => w.message.includes('nested deeper'))).toBe(true)
    expect(r.preview.map((p) => p.number)).toEqual(['1', '2', '2.1', '2.2', '3'])
    expect(r.stats).toMatchObject({ cues: 4, groups: 1 })
  })
  it('suggests title-only rows as headings; cues follow until the next heading', () => {
    const rows = grid([['Title', 'Dur'], ['PART ONE', ''], ['A', '1:00'], ['B', '1:00'], ['PART TWO', ''], ['C', '1:00']])
    const r = buildImport(rows, settings(['title', 'duration']), noOverrides, [])
    const one = cueByTitle(r, 'PART ONE'), two = cueByTitle(r, 'PART TWO')
    expect([one.cue_type, two.cue_type]).toEqual(['heading', 'heading'])
    expect(cueByTitle(r, 'B').group_id).toBe(one.id)
    expect(cueByTitle(r, 'C').group_id).toBe(two.id)
  })
  it('per-row toggle overrides the suggestion, and unticked rows are left out', () => {
    const rows = grid([['Title', 'Dur'], ['PART ONE', ''], ['A', '1:00'], ['B', '1:00']])
    const r = buildImport(rows, settings(['title', 'duration']), { excluded: [3], kind: { 1: 'cue', 2: 'heading' } }, [])
    expect(cueByTitle(r, 'PART ONE').cue_type).toBe('cue')
    expect(cueByTitle(r, 'A').cue_type).toBe('heading')
    expect(r.payload.cues.find((c) => c.title === '<p>B</p>')).toBeUndefined()
    expect(r.preview.find((p) => p.src === 3)?.included).toBe(false)
  })
  it('a parent row with its own content becomes heading + first sub-cue', () => {
    const rows = grid([['Nr', 'Titel', 'Start', 'Duur', 'Cam'], ['5', 'Interview', '20:00', '8:00', 'CAM 1'], ['5.1', 'Vragen', '', '5:00', '']])
    const r = buildImport(rows, settings(['source_number', 'title', 'start', 'duration', 'new_text']), noOverrides, [])
    const cues = r.payload.cues
    expect(cues.map((c) => [c.cue_type, c.title])).toEqual([['heading', '<p>Interview</p>'], ['cue', '<p>Interview</p>'], ['cue', '<p>Vragen</p>']])
    expect(cues[1]).toMatchObject({ group_id: cues[0].id, duration_ms: 480000, start_type: 'hard', start_time_override: '20:00:00' })
    expect(cues[0].duration_ms).toBe(0)
    expect(r.payload.cells).toEqual([{ cue_id: cues[1].id, column_id: r.payload.columns[0].id, content: '<p>CAM 1</p>' }])
    expect(r.warnings.some((w) => w.message.includes('group heading plus a first sub-cue'))).toBe(true)
  })
  it('a sub-cue without its group row is imported as a normal cue with a warning', () => {
    const rows = grid([['Nr', 'Titel', 'Duur'], ['7.1', 'Orphan', '1:00']])
    const r = buildImport(rows, settings(['source_number', 'title', 'duration']), noOverrides, [])
    expect(cueByTitle(r, 'Orphan').group_id).toBeNull()
    expect(r.warnings[0].message).toContain('no group row 7')
  })
  it('skips empty rows', () => {
    const rows = grid([['Title'], ['A'], [''], ['B']])
    const r = buildImport(rows, settings(['title']), noOverrides, [])
    expect(r.payload.cues).toHaveLength(2)
    expect(r.stats.skippedEmpty).toBe(1)
  })
})

// ── Columns ──────────────────────────────────────────────────────────────────
describe('custom columns', () => {
  it('splits multi-value cells into dropdown values and collects options', () => {
    const rows = grid([['Title', 'Crew'], ['A', 'Noor, Daan'], ['B', 'Daan'], ['C', 'noor ,  Lotte, Lotte']])
    const r = buildImport(rows, settings(['title', 'new_dropdown']), noOverrides, [])
    const col = r.payload.columns[0]
    expect(col).toMatchObject({ name: 'Crew', col_type: 'dropdown', options: ['Noor', 'Daan', 'Lotte'] })
    const byCue = (t: string) => parseDropdownCellValues(r.payload.cells.find((c) => c.cue_id === cueByTitle(r, t).id)!.content)
    expect(byCue('A')).toEqual(['Noor', 'Daan'])
    expect(byCue('B')).toEqual(['Daan'])
    expect(byCue('C')).toEqual(['Noor', 'Lotte'])
  })
  it('copies template columns and fills an existing dropdown, extending its options', () => {
    const tpl = [{ id: 'tpl-1', name: 'Talent', col_type: 'dropdown' as const, position: 0, width: 160, options: ['Noor'], option_colors: { Noor: '#f00' } }]
    const rows = grid([['Title', 'Talent'], ['A', 'Noor, Kai']])
    const s = settings(['title', 'ignore'])
    s.roles[1] = { kind: 'existing', columnId: 'tpl-1', separator: ',' }
    const r = buildImport(rows, s, noOverrides, tpl)
    expect(r.payload.columns).toHaveLength(1)
    expect(r.payload.columns[0]).toMatchObject({ name: 'Talent', options: ['Noor', 'Kai'], option_colors: { Noor: '#f00' } })
    expect(r.payload.columns[0].id).not.toBe('tpl-1')
  })
  it('blocks import without a title column, with duplicate roles, or over 500 cues', () => {
    expect(buildImport(grid([['x'], ['a']]), settings(['subtitle']), noOverrides, []).errors[0]).toContain('title')
    expect(buildImport(grid([['a', 'b'], ['1', '2']]), settings(['title', 'title']), noOverrides, []).errors[0]).toContain('More than one')
    const many = grid([['Title'], ...Array.from({ length: 501 }, (_, i) => [`Cue ${i}`])])
    expect(buildImport(many, settings(['title']), noOverrides, []).errors.join(' ')).toContain('maximum is 500')
  })
})

// ── Rich text ────────────────────────────────────────────────────────────────
describe('rich text', () => {
  it('escapes file content — it never becomes markup', () => {
    expect(escapeHtml(`<img src=x onerror="alert(1)">&'`)).toBe('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;&amp;&#39;')
    expect(inlineParagraphHtml({ text: '<b>Hi</b>' })).toBe('<p>&lt;b&gt;Hi&lt;/b&gt;</p>')
    expect(blockHtml({ text: '<script>x</script>' })).toBe('<p>&lt;script&gt;x&lt;/script&gt;</p>')
  })
  it('keeps blank lines, builds bullet lists and bold/italic runs', () => {
    expect(blockHtml({ text: 'Hello\n\n- one\n• two\nBye' })).toBe('<p>Hello</p><p></p><ul><li><p>one</p></li><li><p>two</p></li></ul><p>Bye</p>')
    expect(blockHtml({ text: 'a b', runs: [{ text: 'a', bold: true }, { text: ' ' }, { text: 'b', italic: true }] })).toBe('<p><strong>a</strong> <em>b</em></p>')
  })
  it('titles become one line', () => {
    expect(inlineParagraphHtml({ text: '  Two\nlines ' })).toBe('<p>Two lines</p>')
  })
})

// ── Header guessing + template ───────────────────────────────────────────────
describe('role guessing', () => {
  it('recognises Dutch and English headers', () => {
    const roles = guessRoles(['Nr', 'Titel', 'Begin', 'Lengte', 'Talent text', 'Opmerkingen', 'Camera'], grid([['1', 'A', '20:00', '1:00', 'x', 'y', 'CAM 1'], ['2', 'B', '', '', '', '', 'CAM 2']]), [])
    expect(roles.map((r) => r.kind)).toEqual(['source_number', 'title', 'start', 'duration', 'script', 'private_note', 'new_text'])
    expect(guessRoles(['#', 'Name', 'Time', 'Duration', 'Tekst', 'Notes'], [], []).map((r) => r.kind)).toEqual(['source_number', 'title', 'start', 'duration', 'script', 'private_note'])
  })
  it('suggests dropdowns for short repeating values and existing template columns by name', () => {
    const data = grid([['Noor, Daan'], ['Daan'], ['Noor'], ['Lotte, Noor']])
    expect(guessRoles(['Presentatie'], data, [])[0]).toMatchObject({ kind: 'new_dropdown', separator: ',' })
    const tpl = [{ id: 't', name: 'Presentatie', col_type: 'dropdown' as const, position: 0, width: 160, options: null, option_colors: null }]
    expect(guessRoles(['presentatie'], data, tpl)[0]).toMatchObject({ kind: 'existing', columnId: 't' })
  })
  it('detects the template CSV exactly', async () => {
    const rows = await parseCsv(templateCsv(), detectDelimiter(templateCsv()))
    expect(isTemplateFile(rows, 0)).toBe(true)
    expect(templateRoles([...TEMPLATE_HEADERS.slice(0, -1), 'Other'])).toBeNull()
    const s = guessSettings(rows, 0, [])
    const r = buildImport(normalizeGrid(rows), s, noOverrides, [])
    expect(r.errors).toEqual([])
    expect(r.stats).toMatchObject({ groups: 1, cues: 4 })
  })
})

// ── Fixtures end-to-end: file → parse → guess → build → payload ──────────────
describe('fixtures', () => {
  const fx = (name: string) => readFile(new URL(`../../../tests/fixtures/import/${name}`, import.meta.url))

  it('Dutch semicolon CSV in Windows-1252 with info rows above the header', async () => {
    const bytes = new Uint8Array(await fx('nl-semicolon-cp1252.csv'))
    expect(detectEncoding(bytes)).toBe('windows-1252')
    const text = decodeBytes(bytes, 'windows-1252')
    expect(detectDelimiter(text)).toBe(';')
    const rows = normalizeGrid(await parseCsv(text, ';'))
    const s = initialSettings(rows, [])
    expect(s.headerRow).toBe(3)
    expect(s.roles.map((r) => r.kind)).toEqual(['source_number', 'title', 'start', 'duration', 'script', 'private_note', 'new_dropdown'])
    const r = buildImport(rows, s, noOverrides, [])
    expect(r.errors).toEqual([])
    expect(r.stats).toMatchObject({ groups: 2, cues: 8, skippedEmpty: 2 }) // blank row + trailing newline
    const opening = cueByTitle(r, 'Opening')
    expect(opening.cue_type).toBe('heading')
    const welkom = cueByTitle(r, 'Welkom')
    expect(welkom).toMatchObject({ group_id: opening.id, duration_ms: 150000 })
    expect(welkom.scripts[0].content).toBe('<p>Goedenavond en welkom!</p><p></p><ul><li><p>Dank aan de sponsors</p></li><li><p>Café open tot 23:00 (€ 2,50 per consumptie)</p></li></ul>')
    expect(cueByTitle(r, 'Toegift').group_id).toBe(opening.id)
    // 12 has its own content → heading + first sub-cue
    expect(r.payload.cues.filter((c) => c.title === '<p>Interview</p>').map((c) => c.cue_type)).toEqual(['heading', 'cue'])
    expect(cueByTitle(r, 'Publieksvragen').not_final).toBe(true) // "ca. 5"
    expect(r.payload.columns[0]).toMatchObject({ name: 'Presentatie', col_type: 'dropdown', options: ['Noor', 'Daan', 'Lotte'] })
    expect(r.payload.notes.find((n) => n.cue_id === cueByTitle(r, 'Afsluiting').id)?.content).toBe('<p>Één keer applaus</p>')
    // 19:30 anchors; 20.00 after 30:00 agrees; 20:15 after 2:30+5:00+1:30 (=20:09) → hard + warning
    expect(cueByTitle(r, 'Deuren open')).toMatchObject({ start_type: 'hard', start_time_override: '19:30:00' })
    expect(welkom.start_type).toBe('soft')
    expect(r.warnings.some((w) => w.message.startsWith('Start 20:15:00'))).toBe(true)
  })

  it('English UTF-8 CSV with a BOM, 12h start times only (derived durations)', async () => {
    const bytes = new Uint8Array(await fx('en-comma-12h.csv'))
    expect(detectEncoding(bytes)).toBe('utf-8')
    const text = decodeBytes(bytes, 'utf-8')
    const rows = normalizeGrid(await parseCsv(text, detectDelimiter(text)))
    expect(rows[0][0].text).toBe('Cue') // BOM stripped
    const s = initialSettings(rows, [])
    expect(s).toMatchObject({ headerRow: 0, startFormat: '12h', deriveDurations: true })
    const r = buildImport(rows, s, noOverrides, [])
    expect(cueByTitle(r, 'Pre-show')).toMatchObject({ start_type: 'hard', start_time_override: '19:00:00', duration_ms: 30 * 60000 })
    expect(cueByTitle(r, 'Panel')).toMatchObject({ start_type: 'soft', duration_ms: 45 * 60000 })
    expect(r.payload.columns.find((c) => c.name === 'Crew')).toMatchObject({ col_type: 'dropdown', options: ['Kai', 'Mira', 'Jun'] })
  })

  it('messy XLSX: sheet picker, merged title, header on row 4, rich text, Excel times', async () => {
    const buf = await fx('messy.xlsx')
    const sheets = await parseXlsx(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer)
    expect(sheets.map((x) => x.name)).toEqual(['Notes', 'Run of show'])
    const rows = normalizeGrid(sheets[1].rows)
    const s = initialSettings(rows, [])
    expect(s.headerRow).toBe(3)
    expect(s.roles.map((r) => r.kind)).toEqual(['source_number', 'title', 'start', 'duration', 'ignore', 'script', 'new_dropdown'])
    const r = buildImport(rows, s, noOverrides, [])
    expect(r.errors).toEqual([])
    expect(r.stats).toMatchObject({ groups: 2, cues: 5 })
    expect(cueByTitle(r, 'Red carpet')).toMatchObject({ start_type: 'hard', start_time_override: '18:00:00', duration_ms: 45 * 60000 })
    const host = cueByTitle(r, 'Host intro')
    expect(host.duration_ms).toBe(270000)
    expect(host.scripts[0].content).toBe('<p>Welcome to the <strong>Riverside Awards</strong>!</p><p><em>Pause for applause</em></p>')
    expect(cueByTitle(r, 'Best newcomer').scripts[0].content).toBe('<p>Nominees: &lt;b&gt;A&lt;/b&gt; &amp; &quot;B&quot;</p>')
    expect(cueByTitle(r, 'Lifetime award').duration_ms).toBe(10 * 60000)
    // Everything after the anchor agrees with the running time → no hard starts.
    expect(r.payload.cues.filter((c) => c.start_type === 'hard')).toHaveLength(1)
    expect(r.warnings).toEqual([])
  })
})

it('payload round-trips through JSON within the size cap', () => {
  const rows = grid([['Title', 'Start'], ['A', '20:00']])
  const r = buildImport(rows, settings(['title', 'start']), noOverrides, [])
  const json = JSON.parse(JSON.stringify(r.payload))
  expect(json.cues[0]).toMatchObject({ cue_type: 'cue', start_type: 'hard', start_time_override: '20:00:00', duration_mode: 'manual', scripts: [] })
  expect(clockToMs('01:00:00')).toBe(3600000)
})

// ── Import target: existing event or new event (phase 30) ───────────────────
describe('import target', () => {
  const ids = ['e1', 'e2']
  it('prefills the new event name from the file name without extension', () => {
    expect(eventNameFromFile('Gala 2027.xlsx')).toBe('Gala 2027')
    expect(eventNameFromFile('draaiboek.v3.csv')).toBe('draaiboek.v3')
    expect(eventNameFromFile('  notes  ')).toBe('notes')
    expect(eventNameFromFile('.csv')).toBe('.csv')
    expect(eventNameFromFile('x'.repeat(300) + '.csv')).toHaveLength(MAX_EVENT_NAME)
  })
  it('confirm is only allowed with an offered event or a filled-in new name', () => {
    expect(targetReady(null, ids)).toBe(false)
    expect(targetReady({ kind: 'existing', eventId: 'e2' }, ids)).toBe(true)
    expect(targetReady({ kind: 'existing', eventId: 'gone' }, ids)).toBe(false)
    expect(targetReady({ kind: 'new', name: 'Gala' }, ids)).toBe(true)
    expect(targetReady({ kind: 'new', name: '   ' }, ids)).toBe(false)
    expect(targetReady({ kind: 'new', name: 'x'.repeat(201) }, ids)).toBe(false)
  })
  it('preselects the remembered event only if it is still offered', () => {
    expect(initialEventId(ids, 'e2')).toBe('e2')
    expect(initialEventId(ids, 'archived')).toBe('')
    expect(initialEventId(ids, null)).toBe('')
  })
  it('puts either event_id or new_event in the payload, never both', () => {
    const body = { columns: [], cues: [], cells: [], notes: [] }
    const a = withTarget({ id: 'k', name: 'R' }, body, { kind: 'existing', eventId: 'e1' })
    expect(a.rundown).toEqual({ id: 'k', name: 'R', event_id: 'e1' })
    expect(a.new_event).toBeNull()
    const b = withTarget({ id: 'k', name: 'R' }, body, { kind: 'new', name: '  Gala  ' })
    expect(b.rundown.event_id).toBeNull()
    expect(b.new_event).toEqual({ name: 'Gala' })
  })
})
