# Importing a rundown from CSV or Excel

Cueflow can turn a spreadsheet (`.csv`, `.tsv`, `.txt` or `.xlsx`) into a **new** rundown.
The file is read entirely in your browser; only the finished rundown is sent to the database.
Existing rundowns are never changed.

Limits: 5 MB per file, 500 cues, 50 columns.

## How to import

1. **Open the importer.** On the dashboard, click **Import**, or open **New rundown** and click **Import from file…**.
2. **Pick a file**: drop it on the page or click **Choose file**. Optionally choose a **template**: its columns are offered as targets for your spreadsheet columns.
3. **Map the columns.** For a file that matches the Cueflow template exactly, this step is skipped.
   - **File**: encoding and delimiter (CSV) or sheet (Excel) are detected automatically. Change them if the preview looks garbled.
   - **Header row**: click the row number of the row that holds your column names. Rows above it are ignored. Switch on **No header row** if the file has none.
   - **Roles**: each column gets a role:
     - Title, Subtitle, Start time, Duration, Script or Private note
     - Source cue number, which is used only to detect groups; numbers are recalculated
     - An existing template column
     - A new text column or a new dropdown column. For a dropdown, set the separator for cells holding several values, e.g. `,`.
     - **Ignore**

     Roles are guessed from Dutch and English column names.
   - **Times**: choose the duration format and 12h/24h start times. You can also:
     - derive durations from the next row's start time
     - estimate durations from the script at 150 words per minute
   - **Rows**:
     - Untick a row to leave it out.
     - Use **Cue/Group** to override the automatic group detection.
     - Click a cell in the preview to fix its value.

     Empty rows are skipped automatically.
4. **Review.** Check the preview, the warnings (click one to jump to its row) and the rundown name, which defaults to "*file name* (imported)". Then click **Import as new rundown**.
5. **Choose the event.** A dialog asks where the rundown goes:
   - one of your team's events. The event you imported into last time is preselected; this is remembered in this browser.
   - **+ New event…**, with a name prefilled from the file name. The event is created together with the rundown, and only if the import succeeds.

   **Import** stays disabled until an event is chosen or a name is filled in. **Cancel** returns to the review screen without importing anything.
6. **Done.** The summary names the event and links to the new rundown and to each cue that has a warning.

### What the importer does with your data

- **Groups.** Rows numbered `11`, `11.1`, `11.2` become a group "11" with two cues. A row with only a title also becomes a group header. Deeper levels such as `11.2.1` are flattened into the group, with a warning. If a group row has its own content (script, duration…), it becomes a group header plus a first cue holding that content.
- **Start times.**
  - The first start time becomes a hard start.
  - A later start time that doesn't match the running time is kept as a hard start, with a warning.
  - With start times but no durations, every start time is kept as a hard start.
- **Unreadable values.** Values such as `ca. 5` are left empty, marked **Not final**, and listed as a warning.
- **Formatting.** Bold and italic from Excel, line breaks and bullet lines (`-`, `*`, `•`) are kept. Everything else is imported as plain text; nothing from the file is interpreted as HTML.

## Template, presets and remembered mappings

- **Download template CSV** (on the first step) gives a file with the column layout Cueflow recognises. Files that use exactly that header skip the mapping step.
- **Remembered mappings.** After a successful import, the mapping is saved in this browser under the file's set of column names. The next file with the same columns opens with the same roles and time settings.
- **Presets.** On the mapping screen, **Save as preset** stores the current roles and time settings under a name. **Apply** reuses them on another file: columns with the same name get the saved role, and other columns keep their guessed role. Presets and remembered mappings live in your browser's local storage. They are not shared with your team and are not synced between devices.

## Enabling the feature (admins)

The importer is hidden until both of these steps are done. Until then, `/import` returns 404 and the Import buttons aren't shown.

1. **Apply the database function.** Run `supabase/schema_phase29.sql` and then `supabase/schema_phase30.sql` in the Supabase SQL editor. Phase 30 replaces `public.import_rundown(jsonb)` with the version that can also create the new event; it contains the complete function, so applying only phase 30 works too.
2. **Check the permissions** with the queries at the bottom of that file:
   - `anon` and `public` must NOT have EXECUTE.
   - `authenticated` must have EXECUTE.
   - The function must be `security invoker`, so `prosecdef = false`, with a fixed `search_path`.
3. **Turn on the flag.**
   - On Vercel, add the environment variable `IMPORT_ENABLED` with value `1` (Production and/or Preview), then redeploy.
   - Locally, add `IMPORT_ENABLED=1` to `.env.local` and restart `npm run dev`.

**Rollback:**

- Remove `IMPORT_ENABLED`, or set it to anything other than `1`, and redeploy.
- Optionally run `drop function if exists public.import_rundown(jsonb);`.

Rundowns that were already imported are ordinary rundowns and stay.

## For developers

- Parsing, mapping and building are pure modules in `src/lib/import/` and are unit-tested: `npm test`.
- Test fixtures live in `tests/fixtures/import/`; regenerate them with `node tests/fixtures/import/make-fixtures.mjs`. All names in them are fictional.
- Real customer files belong only in `tests/fixtures/private/`, which is gitignored.
- The rundown is created in one transaction by the `import_rundown` RPC, which is called from the browser to avoid server-action body limits.
  - The client-generated rundown id is the idempotency key: a retried call returns the same rundown instead of creating a second one.
  - Row-level security and the function's own checks (team membership, event ownership, size and count limits) apply.
  - An optional `new_event: { name }` in the payload creates the event in the caller's team in the same transaction (phase 30).
- Database tests run the function in PGlite against all `supabase/schema*.sql` files:
  ```bash
  npm i --no-save @electric-sql/pglite
  npx vitest run --config tests/db/vitest.db.mts   # writes fixture payloads to the temp dir
  node tests/db/import-rpc.pglite.mjs
  ```
