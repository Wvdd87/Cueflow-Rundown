# Maintenance

- `find-test-data.sql` — **read-only** queries (SQL Editor) that list the accounts old browser-test runs created, what they own, safety checks and storage files.
- `remove-test-data.mjs` — one-off cleanup for a project whose only real users are the accounts you keep. Deletes **every other account** and everything their teams own.
  - Target: only the project in `.env.local`, and only if it is in the production hash list in `tests/e2e/target.mjs`.
  - Key: a secret / service-role key read from a file (default `~/.supabase-cleanup-key`, `chmod 600`), never from arguments or environment. Delete the key in Supabase afterwards.
  - Pass the accounts to keep on the command line (`--keep-email`, repeatable); never write them into a file.
  - Dry run by default. It prints counts per table, what the kept accounts own, and safety checks; only test-pattern emails are printed.
  - `--execute --confirm-count <dry-run total>` deletes, in order: attachment files (Storage API) → teams (cascade) → leftover check → accounts (Auth admin API). It then verifies that only the kept accounts remain and everything they own is unchanged.

```bash
node supabase/maintenance/remove-test-data.mjs --keep-email <you@…>                       # dry run
node supabase/maintenance/remove-test-data.mjs --keep-email <you@…> --execute --confirm-count <N>
```
