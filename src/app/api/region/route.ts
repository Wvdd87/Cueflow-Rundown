// TEMPORARY diagnostic route — must not be merged. Returns only the function
// region, the x-vercel-id request header and Supabase round-trip timings.
// No URL, key, Supabase header value or data is returned or logged.
export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  const base = process.env.NEXT_PUBLIC_SUPABASE_URL
  const times: number[] = []
  let ok = true
  if (base) {
    for (let i = 0; i < 5; i++) {
      const t0 = performance.now()
      try {
        const res = await fetch(new URL('/rest/v1/', base), { method: 'HEAD', cache: 'no-store' })
        await res.arrayBuffer().catch(() => undefined)
      } catch {
        ok = false
      }
      times.push(Math.round(performance.now() - t0))
    }
  }
  const sorted = [...times].sort((a, b) => a - b)
  return Response.json(
    {
      region: process.env.VERCEL_REGION ?? null,
      vercelId: request.headers.get('x-vercel-id'),
      supabaseRoundTripsMs: sorted.length
        ? { n: sorted.length, min: sorted[0], median: sorted[Math.floor(sorted.length / 2)], max: sorted[sorted.length - 1], sequence: times, allReachable: ok }
        : null,
    },
    { headers: { 'cache-control': 'no-store' } },
  )
}
