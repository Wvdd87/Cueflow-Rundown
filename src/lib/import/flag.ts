/** The import feature stays hidden until its database function exists.
 *  Enable with IMPORT_ENABLED=1 (server-side env var) after applying
 *  supabase/schema_phase29.sql. Read on the server only. */
export function importEnabled(): boolean {
  return process.env.IMPORT_ENABLED === '1'
}
