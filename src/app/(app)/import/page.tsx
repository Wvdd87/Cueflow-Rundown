import { notFound } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { ImportWizard } from '@/components/import/ImportWizard'
import { importEnabled } from '@/lib/import/flag'
import type { Event, Rundown, Column } from '@/lib/supabase/types'
import type { TemplateColumn } from '@/lib/import/types'

export const metadata = { title: 'Import rundown' }

/** CSV / XLSX import. Files are read in the browser; only the final import
 *  call reaches the database (import_rundown RPC, schema_phase29.sql). */
export default async function ImportPage() {
  if (!importEnabled()) notFound()

  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) notFound()
  const { data: profileData } = await supabase.from('profiles').select('team_id').eq('id', user.id).single()
  const teamId = (profileData as { team_id: string | null } | null)?.team_id
  if (!teamId) notFound()

  const [{ data: eventsData }, { data: templatesData }] = await Promise.all([
    supabase.from('events').select('*').eq('team_id', teamId).eq('archived', false).order('event_date', { ascending: true, nullsFirst: true }),
    supabase.from('rundowns').select('*').eq('team_id', teamId).eq('is_template', true).is('deleted_at', null).order('name'),
  ])
  const templates = (templatesData ?? []) as Rundown[]
  const { data: colsData } = templates.length
    ? await supabase.from('columns').select('*').in('rundown_id', templates.map((t) => t.id)).is('deleted_at', null).order('position')
    : { data: [] }

  const templateColumns: Record<string, TemplateColumn[]> = {}
  for (const c of (colsData ?? []) as Column[]) {
    ;(templateColumns[c.rundown_id] ??= []).push({
      id: c.id, name: c.name, col_type: c.col_type, position: c.position, width: c.width, options: c.options, option_colors: c.option_colors,
    })
  }

  return (
    <ImportWizard
      events={((eventsData ?? []) as Event[]).map((e) => ({ id: e.id, name: e.name }))}
      templates={templates.map((t) => ({ id: t.id, name: t.name, columns: templateColumns[t.id] ?? [] }))}
    />
  )
}
