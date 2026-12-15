import type { SupabaseClient } from '@supabase/supabase-js'

/**
 * The signed-in user's id for a server action, verified without a network
 * round trip when possible: getClaims() checks the session JWT's signature
 * against the project's (cached) public signing key. For projects that still
 * sign with a shared secret it falls back to asking the Auth server, i.e. the
 * same check as getUser(). RLS still applies to every query either way.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function requireUserId(supabase: SupabaseClient<any, any, any>): Promise<string> {
  const { data, error } = await supabase.auth.getClaims()
  const sub = data?.claims?.sub
  if (error || typeof sub !== 'string' || !sub) throw new Error('Unauthorized')
  return sub
}

/** Drop-in for `supabase.auth.getUser()` in server actions that only need
 *  the user's id: same `{ data: { user } }` shape, verified via getClaims(). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function verifiedUser(supabase: SupabaseClient<any, any, any>): Promise<{ data: { user: { id: string } | null } }> {
  const { data, error } = await supabase.auth.getClaims()
  const sub = data?.claims?.sub
  return { data: { user: !error && typeof sub === 'string' && sub ? { id: sub } : null } }
}
