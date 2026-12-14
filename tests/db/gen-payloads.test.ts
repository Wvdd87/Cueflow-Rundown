// Writes import_rundown payloads for the three fixtures (input for import-rpc.pglite.mjs).
import { it } from 'vitest'
import { readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { decodeBytes, detectDelimiter, detectEncoding, normalizeGrid, parseCsv, parseXlsx } from '@/lib/import/parseFile'
import { initialSettings } from '@/lib/import/setup'
import { buildImport } from '@/lib/import/build'

const dir = new URL('../fixtures/import/', import.meta.url)
const none = { excluded: [], kind: {} }
it('gen', async () => {
  const out: Record<string, unknown> = {}
  for (const f of ['nl-semicolon-cp1252.csv', 'en-comma-12h.csv']) {
    const bytes = new Uint8Array(await readFile(new URL(f, dir)))
    const text = decodeBytes(bytes, detectEncoding(bytes))
    const rows = normalizeGrid(await parseCsv(text, detectDelimiter(text)))
    out[f] = buildImport(rows, initialSettings(rows, []), none, []).payload
  }
  const buf = await readFile(new URL('messy.xlsx', dir))
  const sheets = await parseXlsx(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer)
  const rows = normalizeGrid(sheets[1].rows)
  out['messy.xlsx'] = buildImport(rows, initialSettings(rows, []), none, []).payload
  await writeFile(process.env.PAYLOADS ?? join(tmpdir(), 'cueflow-import-payloads.json'), JSON.stringify(out))
})
