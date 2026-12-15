# Action feedback and speed

Every user action that writes data uses one pattern. The logic lives in
`src/lib/actionFeedback.ts` (pure, unit-tested) and the UI pieces live in
`src/components/feedback/feedback.tsx`.

## Which pattern to use

| Kind of action | Pattern | Example |
|---|---|---|
| Editing rows (add, duplicate, delete, move, hide, group, paste, bulk edit, status, rename) | **Optimistic**: `opt.run({ label, apply, rollback, commit, pendingIds, onSuccess })` | duplicate cue |
| Waiting for a result (create rundown, share link, export, import, Run show) | **`<ActionButton pending pendingLabel>`** | "Starting…" |
| Bulk actions | one progress message: `bulkProgress('Duplicating 12 cues…')` | batch duplicate |
| Menu items | the menu closes at once; the pending state shows on the row | gear → Duplicate |

Rules built into the helpers:

- **Optimistic**: the change applies at once. Affected rows get `data-pending`: they dim at once and show a spinner after 150 ms. If the server write fails, the change is rolled back and a toast offers **Retry**.
- **ActionButton**: the button is disabled and `aria-busy` immediately. The spinner and the pending label appear only after 150 ms and then stay at least 300 ms, so there is no flicker. Keep `pending` true until the result is ready.
- **Double triggers**: `opt.lock.run(key, fn)` ignores a second run while one is in flight. Keyboard shortcuts ignore `event.repeat`. Owner inserts use client-generated ids with `ON CONFLICT DO NOTHING`, so a repeated request never creates a second row.
- **De-duplication**: `refreshCues()` merges by id (`mergeById`), so a confirmed optimistic row is never shown twice. Own rows that are still in flight are kept.
- **Sync indicator** (header): Saving… / Saved / Offline, retrying / Save failed. Every editor write goes through `trackActions`, so it is counted. While anything is unsaved, leaving the page asks first. Idempotent writes are re-sent after a network failure (about 1, 2 and 4 s later, or as soon as the browser is back online). After that the write fails and is rolled back.
- Spinners use `motion-safe:animate-spin`. Under `prefers-reduced-motion` they stay still.

## Why actions were slow (and the rules that keep them fast)

1. **No `revalidatePath` in editor actions.** Any revalidation inside a server action, for any path, makes Next re-render the page the action was called from into the action's response. For the rundown page that is an auth call plus 6 queries. The editor keeps its own state, so it does not need that. Dashboard actions still revalidate.
2. **One action, not N.** The Next client sends server actions one at a time, so `Promise.all(ids.map(action))` runs serially. Use the bulk actions instead: `updateCues`, `upsertCells`, `restoreCues`, `moveCues`, `duplicateWithIds`, `groupWithId` and `insertCueAt`. They run their queries in parallel on the server.
3. **No extra auth round trip.** `requireUserId` / `verifiedUser` (`src/lib/supabase/auth.ts`) use `getClaims()`, which verifies the ES256 session JWT locally against the cached signing key. RLS still applies to every query.
4. **No per-row writes.** Rundown copy (duplicate, template, save as template) now inserts columns, cues and cells in bulk with generated ids.
5. **Region.** Vercel functions must run in the same region as Supabase (now `dub1` for `eu-west-1`). In `iad1` every database round trip crossed the Atlantic (about 130 ms measured).
6. **Cells RLS policy left as is.** A faster rewrite of the `cells` policy (a correlated `EXISTS` instead of `cue_id IN (all team cues)`) was evaluated for duplicate and left out: the measured gain was small and it would change a security rule.

## Measuring

In the browser console on any deployment:

```js
localStorage.setItem('debug:timing', '1')   // off: removeItem('debug:timing')
```

Every editor action then logs `[timing] <action> <ms>ms`, with the action name and duration only (no data, ids, keys or URLs). `insertCueAt` and `duplicateWithIds` also print their server-side stage times, e.g. `(server: auth 8, insert 45, positions 60, cells 30, total 70ms)`. Dashboard creates and export log the same way.

## Browser tests

`tests/action-feedback.spec.mjs` and `tests/run-show-loading.spec.mjs` sign up accounts and write data, so they run **only** through the guarded runner against a separate test Supabase project, never production:

```bash
E2E_ALLOW_WRITES=1 E2E_SUPABASE_URL=… E2E_SUPABASE_ANON_KEY=… E2E_SUPABASE_SERVICE_ROLE_KEY=… \
  node tests/e2e/run.mjs tests/action-feedback.spec.mjs tests/run-show-loading.spec.mjs
```

The runner refuses the production project and the `.env.local` project, and deletes its accounts and their data afterwards. Setup, checks and cleanup: [docs/import.md → "Running the browser tests safely"](import.md#running-the-browser-tests-safely).
