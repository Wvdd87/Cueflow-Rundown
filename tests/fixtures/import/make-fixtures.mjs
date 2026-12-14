// Generates the synthetic import fixtures (fictional names only).
// Run: node tests/fixtures/import/make-fixtures.mjs
// Real files for local testing go in tests/fixtures/private/ (gitignored).
import { writeFile } from 'node:fs/promises'
import ExcelJS from 'exceljs'

const dir = new URL('./', import.meta.url)

// ── 1. Dutch Excel CSV: semicolons, Windows-1252, info rows above the header ──
// Groups (11 → 11.1, 11.2), a deeper level (11.2.1), a group row with its own
// content (12), multi-value cells, 24h times in two notations, mixed duration
// notations, a multi-line script with a blank line and bullets, an empty row,
// an unreadable duration, and a start time that breaks the running time.
const nl = [
  ['Draaiboek Voorjaarsgala 2027', '', '', '', '', '', ''],
  ['Versie 3 – concept', '', '', '', '', '', ''],
  ['', '', '', '', '', '', ''],
  ['Nr', 'Onderdeel', 'Tijd', 'Duur', 'Tekst', 'Opmerking', 'Presentatie'],
  ['10', 'Deuren open', '19:30', '30:00', '', 'Zaallicht op 50%', ''],
  ['11', 'Opening', '', '', '', '', ''],
  ['11.1', 'Welkom', '20.00', "2'30", 'Goedenavond en welkom!\n\n- Dank aan de sponsors\n- Café open tot 23:00 (€ 2,50 per consumptie)', '', 'Noor, Daan'],
  ['11.2', 'Openingsact', '', '5 min', '', 'Let op: rookmachine', 'Daan'],
  ['11.2.1', 'Toegift', '', '1:30', '', '', 'Daan'],
  ['', '', '', '', '', '', ''],
  ['12', 'Interview', '20:15', '8:00', 'Vragen staan op de kaartjes.', '', 'Noor, Lotte'],
  ['12.1', 'Publieksvragen', '', 'ca. 5', '', 'Microfoon in de zaal', 'Lotte'],
  ['13', 'Pauze', '20:45', '15:00', '', '', ''],
  ['14', 'Afsluiting', '21:05', '3:00', 'Bedankt en tot volgend jaar!', 'Één keer applaus', 'Noor, Daan, Lotte'],
]
const csvField = (v) => (/[";\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)
const nlText = nl.map((r) => r.map(csvField).join(';')).join('\r\n') + '\r\n'
// Windows-1252 encode (all characters used here are in Latin-1 except – and €).
const cp1252 = { '€': 0x80, '–': 0x96 }
const nlBytes = Uint8Array.from([...nlText].map((ch) => cp1252[ch] ?? ch.charCodeAt(0)))
await writeFile(new URL('nl-semicolon-cp1252.csv', dir), nlBytes)

// ── 2. English CSV: commas, UTF-8 with BOM, 12h start times only ─────────────
const en = [
  ['Cue', 'Title', 'Start', 'Notes', 'Crew'],
  ['1', 'Pre-show', '7:00 PM', 'House music', 'Kai'],
  ['2', 'Welcome', '7:30 pm', '', 'Kai, Mira'],
  ['3', 'Keynote', '7:35 PM', 'Clicker on lectern', 'Mira'],
  ['4', 'Panel', '8:05 PM', '', 'Kai, Mira, Jun'],
  ['5', 'Close', '8:50 PM', '', 'Jun'],
]
const enCsv = en.map((r) => r.map((v) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)).join(',')).join('\n') + '\n'
await writeFile(new URL('en-comma-12h.csv', dir), '﻿' + enCsv)

// ── 3. Messy XLSX: two sheets, merged title, header on row 4, rich text,
//      real Excel times/durations, a formula, an empty column, heading rows ──
const wb = new ExcelJS.Workbook()
const notes = wb.addWorksheet('Notes')
notes.getCell('A1').value = 'Contact list lives elsewhere'
const ws = wb.addWorksheet('Run of show')
ws.mergeCells('A1:F1')
ws.getCell('A1').value = 'Riverside Awards – run of show'
ws.getCell('A2').value = 'Printed for crew'
ws.getRow(4).values = ['#', 'Segment', 'Start', 'Length', '', 'Script', 'Crew']
const t = (h, m, s = 0) => new Date(Date.UTC(1899, 11, 30, h, m, s))
const rows = [
  ['', 'ARRIVALS', '', '', '', '', ''],
  [1, 'Red carpet', t(18, 0), t(0, 45), '', 'Live stream starts.', 'Ines, Theo'],
  [2, 'Seating', t(18, 45), t(0, 15), '', '', 'Theo'],
  ['', 'CEREMONY', '', '', '', '', ''],
  [3, 'Host intro', t(19, 0), t(0, 4, 30), '', { richText: [{ text: 'Welcome to the ' }, { text: 'Riverside Awards', font: { bold: true } }, { text: '!\n' }, { text: 'Pause for applause', font: { italic: true } }] }, 'Ines'],
  [4, 'Best newcomer', { formula: 'C9+D9', result: t(19, 4, 30) }, t(0, 6), '', 'Nominees: <b>A</b> & "B"', 'Ines, Theo'],
  [5, 'Lifetime award', t(19, 10, 30), 0.006944444444444444, '', '', 'Theo'],
]
rows.forEach((r, i) => { ws.getRow(5 + i).values = r })
for (let r = 5; r <= 11; r++) {
  ws.getCell(`C${r}`).numFmt = 'hh:mm'
  ws.getCell(`D${r}`).numFmt = '[h]:mm:ss'
}
await writeFile(new URL('messy.xlsx', dir), Buffer.from(await wb.xlsx.writeBuffer()))

console.log('fixtures written')
