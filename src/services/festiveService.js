import { supabase } from '../lib/supabase'

export const FESTIVE_CACHE_KEY = 'healthflow.festive.v1'
export const FESTIVE_UPDATED_EVENT = 'healthflow:festive-updated'
export const ARTWORK_BUCKET = 'festive-artwork'
const MAX_ARTWORK_SIDE = 512

// After a save, forget the saved copy and tell the page to read the calendar again.
export const refreshFestiveCalendar = () => {
  try {
    window.localStorage.removeItem(FESTIVE_CACHE_KEY)
  } catch {
    // Nothing to forget.
  }
  window.dispatchEvent(new Event(FESTIVE_UPDATED_EVENT))
}

const unwrap = ({ data, error }) => {
  if (error) throw new Error(error.message || 'Could not save the change.')
  return data
}

export const getFestiveCalendar = async () => {
  const [celebrations, settings] = await Promise.all([
    supabase.from('festive_celebrations').select('*').order('name'),
    supabase.from('festive_settings').select('*').eq('id', 1).maybeSingle(),
  ])
  return { celebrations: unwrap(celebrations) || [], settings: unwrap(settings) || { auto_enabled: true } }
}

const updateSettings = async (changes) => {
  unwrap(await supabase.from('festive_settings').update({ ...changes, updated_at: new Date().toISOString() }).eq('id', 1).select())
  refreshFestiveCalendar()
}

export const setAutoEnabled = (enabled) => updateSettings({ auto_enabled: Boolean(enabled) })

// Show a celebration now, for a set number of days. The schedule carries on and takes over again afterwards.
export const activateNow = (id, days) =>
  updateSettings({
    force_celebration_id: id,
    force_until: new Date(Date.now() + days * 86400000).toISOString(),
    suppress_until: null,
  })

// Back to the normal look until the given time (the end of the running celebration), then the schedule resumes.
export const restoreNormal = (untilIso) => updateSettings({ force_celebration_id: null, force_until: null, suppress_until: untilIso })

export const backToAutomatic = () => updateSettings({ force_celebration_id: null, force_until: null, suppress_until: null })

const clean = (value) => (typeof value === 'string' ? value.trim() : value)

export const slugFromName = (name) =>
  String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 50)

// Only the fields an administrator can change are sent.
export const saveCelebration = async (form) => {
  const row = {
    name: clean(form.name),
    description: clean(form.description) || null,
    theme: form.theme || 'generic',
    rule_type: form.rule_type,
    month: form.rule_type === 'fixed' || form.rule_type === 'weekday' ? Number(form.month) : null,
    day: form.rule_type === 'fixed' ? Number(form.day) : null,
    weekday: form.rule_type === 'weekday' ? Number(form.weekday) : null,
    nth: form.rule_type === 'weekday' ? Number(form.nth) : null,
    needs_confirmation: false,
    start_offset_days: form.rule_type === 'dated' ? 0 : -Math.abs(Number(form.days_before) || 0),
    end_offset_days: form.rule_type === 'dated' ? 0 : Math.abs(Number(form.days_after) || 0),
    start_date: form.rule_type === 'dated' ? form.start_date || null : null,
    end_date: form.rule_type === 'dated' ? form.end_date || null : null,
    greeting_title: clean(form.greeting_title),
    greeting_message: clean(form.greeting_message),
    display_mode: form.display_mode === 'every_visit' ? 'every_visit' : 'once',
    priority: Math.min(100, Math.max(0, Number(form.priority) || 0)),
    artwork_url: form.artwork_url || null,
    is_enabled: form.is_enabled !== false,
    updated_at: new Date().toISOString(),
  }
  if (!row.name) throw new Error('Give the celebration a name.')
  if (!row.greeting_title || !row.greeting_message) throw new Error('Write the greeting title and message.')
  if (row.rule_type === 'fixed' && (!row.month || !row.day)) throw new Error('Choose the month and day.')
  if (row.rule_type === 'dated' && (!row.start_date || !row.end_date || row.end_date < row.start_date)) {
    throw new Error('Choose a start date, and an end date on or after it.')
  }
  if (form.id) unwrap(await supabase.from('festive_celebrations').update(row).eq('id', form.id).select())
  else {
    const slug = slugFromName(row.name)
    if (!slug) throw new Error('Give the celebration a name with letters or numbers.')
    unwrap(await supabase.from('festive_celebrations').insert({ ...row, slug: `${slug}_${Date.now().toString(36)}` }).select())
  }
  refreshFestiveCalendar()
}

export const deleteCelebration = async (id) => {
  unwrap(await supabase.from('festive_celebrations').delete().eq('id', id).select())
  refreshFestiveCalendar()
}

// Shrinks a picture to at most 512 px on its longest side so it loads fast. SVG is used as it is.
const shrinkImage = (file) =>
  new Promise((resolve, reject) => {
    if (file.type === 'image/svg+xml') return resolve(file)
    const url = URL.createObjectURL(file)
    const image = new Image()
    image.onload = () => {
      URL.revokeObjectURL(url)
      const scale = Math.min(1, MAX_ARTWORK_SIDE / Math.max(image.width, image.height))
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.round(image.width * scale))
      canvas.height = Math.max(1, Math.round(image.height * scale))
      canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height)
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Could not prepare the picture.'))), 'image/webp', 0.85)
    }
    image.onerror = () => {
      URL.revokeObjectURL(url)
      reject(new Error('That file is not a picture we can read.'))
    }
    image.src = url
  })

export const uploadArtwork = async (file) => {
  if (!/^image\/(png|jpeg|webp|svg\+xml)$/.test(file.type)) throw new Error('Use a PNG, JPG, WebP or SVG picture.')
  const body = await shrinkImage(file)
  if (body.size > 512 * 1024) throw new Error('The picture is too large. Use one under 500 KB.')
  const ext = body.type === 'image/svg+xml' ? 'svg' : 'webp'
  const path = `art-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`
  const { error } = await supabase.storage.from(ARTWORK_BUCKET).upload(path, body, { contentType: body.type, cacheControl: '31536000' })
  if (error) throw new Error(error.message || 'Upload failed.')
  return supabase.storage.from(ARTWORK_BUCKET).getPublicUrl(path).data.publicUrl
}
