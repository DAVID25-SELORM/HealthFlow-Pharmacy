import { useCallback, useEffect, useMemo, useState } from 'react'
import { CalendarDays, Eye, PartyPopper, Pencil, Plus, Power, RotateCcw, Trash2, Upload } from 'lucide-react'
import { EmptyState, LoadingState, ModalShell, PageHeader, StatusBadge } from '../components/ui'
import { FestiveBannerView } from '../festive/FestiveBanner'
import { FestiveLoginGreetingView } from '../festive/FestiveLoginGreeting'
import { addDays, easterSunday, occurrencesAround, resolveActiveCelebration, upcomingCelebrations, dateInZone } from '../festive/engine'
import {
  activateNow,
  backToAutomatic,
  deleteCelebration,
  getFestiveCalendar,
  restoreNormal,
  saveCelebration,
  setAutoEnabled,
  uploadArtwork,
} from '../services/festiveService'
import '../festive/festive.css'
import './FestiveAdmin.css'

const THEMES = [
  { value: 'christmas', label: 'Christmas' },
  { value: 'new_year', label: 'New Year' },
  { value: 'easter', label: 'Easter' },
  { value: 'independence_day', label: 'Ghana Independence Day' },
  { value: 'valentines', label: "Valentine's Day" },
  { value: 'mothers_day', label: "Mother's Day" },
  { value: 'fathers_day', label: "Father's Day" },
  { value: 'eid', label: 'Eid' },
  { value: 'health_day', label: 'Health awareness day' },
  { value: 'generic', label: 'Plain (HealthFlow colours)' },
]
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const NTHS = [[1, 'first'], [2, 'second'], [3, 'third'], [4, 'fourth'], [-1, 'last']]
const EMPTY_FORM = {
  name: '', description: '', theme: 'generic', rule_type: 'dated', month: 1, day: 1, weekday: 0, nth: 2, days_before: 0, days_after: 0,
  start_date: '', end_date: '', greeting_title: '', greeting_message: '', display_mode: 'once', priority: 40,
  artwork_url: '', is_enabled: true,
}

const dayFormatter = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
const showDay = (iso) => (iso ? dayFormatter.format(new Date(`${iso}T00:00:00Z`)) : '')
const showRange = (c) => (c.start === c.end ? showDay(c.start) : `${showDay(c.start)} to ${showDay(c.end)}`)

const ruleSummary = (c) => {
  if (c.rule_type === 'easter') return 'Moves with Easter every year'
  if (c.rule_type === 'weekday') return `The ${NTHS.find(([n]) => n === c.nth)?.[1]} ${WEEKDAYS[c.weekday]} of ${MONTHS[(c.month || 1) - 1]}`
  if (c.rule_type === 'fixed') return `Every ${c.day} ${MONTHS[(c.month || 1) - 1]}`
  return c.start_date ? `${showDay(c.start_date)} to ${showDay(c.end_date)} (dates you set)` : 'Dates you set'
}

const toForm = (c) => ({
  ...EMPTY_FORM,
  ...c,
  description: c.description || '',
  days_before: Math.abs(c.start_offset_days || 0),
  days_after: Math.abs(c.end_offset_days || 0),
  start_date: c.start_date || '',
  end_date: c.end_date || '',
  artwork_url: c.artwork_url || '',
  month: c.month || 1,
  day: c.day || 1,
  weekday: c.weekday ?? 0,
  nth: c.nth ?? 2,
})

export default function FestiveAdmin() {
  const [calendar, setCalendar] = useState(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [form, setForm] = useState(null)
  const [preview, setPreview] = useState(null)
  const [activateDays, setActivateDays] = useState(3)

  const load = useCallback(async () => {
    try {
      setCalendar(await getFestiveCalendar())
      setError('')
    } catch (loadError) {
      setError(loadError.message || 'Could not load the festive calendar.')
    }
  }, [])
  useEffect(() => {
    void load()
  }, [load])

  const run = async (action, doneMessage) => {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await action()
      setNotice(doneMessage)
      await load()
      return true
    } catch (actionError) {
      setError(actionError.message || 'That did not work. Try again.')
      return false
    } finally {
      setBusy(false)
    }
  }

  const celebrations = useMemo(() => calendar?.celebrations || [], [calendar])
  const settings = calendar?.settings || {}
  const now = new Date()
  const active = useMemo(() => resolveActiveCelebration(celebrations, settings, new Date()), [celebrations, settings])
  const scheduled = useMemo(
    () => resolveActiveCelebration(celebrations, { auto_enabled: settings.auto_enabled }, new Date()),
    [celebrations, settings.auto_enabled]
  )
  const upcoming = useMemo(() => upcomingCelebrations(celebrations, new Date(), 6), [celebrations])
  const nextWindow = (c) => {
    const today = dateInZone(now)
    return occurrencesAround(c, today).filter((w) => w.end >= today).sort((a, b) => (a.start < b.start ? -1 : 1))[0]
  }

  if (!calendar && !error) return <LoadingState title="Loading celebrations" description="Reading the festive calendar..." />

  const handleRestore = () =>
    run(
      () => restoreNormal(scheduled ? `${addDays(scheduled.end, 1)}T00:00:00Z` : null),
      'Normal HealthFlow branding is back. The schedule resumes after this celebration ends.'
    )

  const handleUpload = async (event) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    setBusy(true)
    setError('')
    try {
      const url = await uploadArtwork(file)
      setForm((current) => ({ ...current, artwork_url: url }))
    } catch (uploadError) {
      setError(uploadError.message)
    } finally {
      setBusy(false)
    }
  }

  const submit = async (event) => {
    event.preventDefault()
    const saved = await run(() => saveCelebration(form), form.id ? 'Celebration saved.' : 'Celebration added.')
    if (saved) setForm(null)
  }

  const set = (field) => (event) => setForm((current) => ({ ...current, [field]: event.target.type === 'checkbox' ? event.target.checked : event.target.value }))
  const previewOf = (c) => ({ ...c, name: c.name || 'Celebration', greeting_title: c.greeting_title || 'Greeting title', greeting_message: c.greeting_message || 'Your greeting message appears here.' })
  const easterNext = easterSunday(Number(dateInZone(now).slice(0, 4)))

  return (
    <div className="festive-admin">
      <PageHeader
        eyebrow="Platform"
        title="Festive & Seasonal Branding"
        description="HealthFlow greets every pharmacy on special days, then returns to normal by itself. Changes here reach everyone within an hour."
        actions={
          <button type="button" className="btn btn-primary" onClick={() => setForm({ ...EMPTY_FORM })}>
            <Plus size={16} aria-hidden="true" /> New celebration
          </button>
        }
      />

      {error && <div className="festive-admin-alert" role="alert">{error}</div>}
      {notice && <div className="festive-admin-notice" role="status">{notice}</div>}

      <section className="festive-admin-card" aria-labelledby="festive-now">
        <div className="festive-admin-card-head">
          <h2 id="festive-now"><PartyPopper size={18} aria-hidden="true" /> Showing now</h2>
          <label className="festive-switch">
            <input type="checkbox" checked={settings.auto_enabled !== false} disabled={busy}
              onChange={(event) => run(() => setAutoEnabled(event.target.checked), event.target.checked ? 'Automatic festive branding is on.' : 'Automatic festive branding is off.')} />
            <span>Automatic festive branding</span>
          </label>
        </div>
        {active ? (
          <>
            <p>
              <strong>{active.name}</strong>{' '}
              <StatusBadge tone={active.forced ? 'warning' : 'success'}>{active.forced ? 'Switched on by hand' : 'Scheduled'}</StatusBadge>
              {!active.forced && <span className="festive-admin-muted"> until {showDay(active.end)}</span>}
              {active.forced && <span className="festive-admin-muted"> until {new Date(settings.force_until).toLocaleString('en-GB', { timeZone: 'Africa/Accra' })}</span>}
            </p>
            <div className="festive-admin-actions">
              <button type="button" className="btn btn-outline" disabled={busy} onClick={handleRestore}>
                <RotateCcw size={16} aria-hidden="true" /> Restore normal branding
              </button>
            </div>
          </>
        ) : (
          <p>
            No celebration is showing, so people see normal HealthFlow.
            {settings.suppress_until && new Date(settings.suppress_until) > now && ' Normal branding was restored by hand; the schedule resumes automatically.'}
            {settings.auto_enabled === false && ' Automatic branding is switched off.'}
          </p>
        )}
        {(settings.force_celebration_id || settings.suppress_until) && (
          <div className="festive-admin-actions">
            <button type="button" className="btn btn-outline" disabled={busy} onClick={() => run(backToAutomatic, 'Back to the automatic schedule.')}>
              Go back to the automatic schedule
            </button>
          </div>
        )}
      </section>

      <section className="festive-admin-card" aria-labelledby="festive-upcoming">
        <h2 id="festive-upcoming"><CalendarDays size={18} aria-hidden="true" /> Coming up</h2>
        {upcoming.length === 0 ? (
          <p className="festive-admin-muted">Nothing scheduled. Add a celebration to get started.</p>
        ) : (
          <ul className="festive-admin-list">
            {upcoming.map((c) => (
              <li key={`${c.id}-${c.start}`}><strong>{c.name}</strong><span>{showRange(c)}</span></li>
            ))}
          </ul>
        )}
        <p className="festive-admin-muted">Easter Sunday this year is {showDay(easterNext)} (worked out automatically). Eid dates depend on the moon sighting, so enter them as dates once announced.</p>
      </section>

      <section className="festive-admin-card" aria-labelledby="festive-all">
        <div className="festive-admin-card-head">
          <h2 id="festive-all">All celebrations</h2>
          <label className="festive-days">
            Switch on by hand for
            <select value={activateDays} onChange={(event) => setActivateDays(Number(event.target.value))}>
              <option value={1}>1 day</option><option value={3}>3 days</option><option value={7}>7 days</option>
            </select>
          </label>
        </div>
        {celebrations.length === 0 ? (
          <EmptyState title="No celebrations yet" description="Add one with the New celebration button." />
        ) : (
          <ul className="festive-admin-rows">
            {celebrations.map((c) => {
              const next = nextWindow(c)
              return (
                <li key={c.id} className="festive-admin-row">
                  <div className="festive-admin-row-main">
                    <strong>{c.name}</strong>
                    {!c.is_enabled && <StatusBadge tone="neutral">Off</StatusBadge>}
                    {c.needs_confirmation && <StatusBadge tone="warning">Confirm date</StatusBadge>}
                    <span className="festive-admin-muted">{ruleSummary(c)}{next ? ` · next: ${showRange(next)}` : ''}</span>
                  </div>
                  <div className="festive-admin-row-actions">
                    <button type="button" className="btn btn-outline" onClick={() => setPreview(c)}><Eye size={16} aria-hidden="true" /> Preview</button>
                    <button type="button" className="btn btn-outline" disabled={busy} onClick={() => run(() => activateNow(c.id, activateDays), `${c.name} is on for ${activateDays} day${activateDays > 1 ? 's' : ''}.`)}>
                      <Power size={16} aria-hidden="true" /> Switch on
                    </button>
                    <button type="button" className="btn btn-outline" onClick={() => setForm(toForm(c))}><Pencil size={16} aria-hidden="true" /> Edit</button>
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </section>

      <ModalShell open={Boolean(preview)} title={preview ? `Preview: ${preview.name}` : ''} onClose={() => setPreview(null)} size="lg">
        {preview && (
          <div className="festive-admin-preview" data-festive-preview={preview.theme}>
            <p className="festive-admin-muted">Dashboard greeting</p>
            <FestiveBannerView celebration={previewOf(preview)} onClose={() => {}} />
            <p className="festive-admin-muted">Sign-in page greeting</p>
            <FestiveLoginGreetingView celebration={previewOf(preview)} />
            <div className="festive-ribbon festive-ribbon--sample" aria-hidden="true" />
          </div>
        )}
      </ModalShell>

      <ModalShell
        open={Boolean(form)}
        title={form?.id ? `Edit ${form.name}` : 'New celebration'}
        onClose={() => setForm(null)}
        size="lg"
      >
        {form && (
          <form className="festive-admin-form" onSubmit={submit}>
            <label>Name<input value={form.name} onChange={set('name')} maxLength={80} required /></label>
            <label>Short description<input value={form.description} onChange={set('description')} /></label>
            <label>Look
              <select value={form.theme} onChange={set('theme')}>
                {THEMES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
              </select>
            </label>
            <label>When
              <select value={form.rule_type} onChange={set('rule_type')}>
                <option value="dated">Exact dates I choose (best for Eid and one-off days)</option>
                <option value="fixed">Same day every year</option>
                <option value="weekday">A set weekday of a month (e.g. second Sunday of May)</option>
                <option value="easter">Moves with Easter</option>
              </select>
            </label>
            {form.rule_type === 'fixed' && (
              <div className="festive-admin-pair">
                <label>Month<select value={form.month} onChange={set('month')}>{MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}</select></label>
                <label>Day<input type="number" min="1" max="31" value={form.day} onChange={set('day')} /></label>
              </div>
            )}
            {form.rule_type === 'weekday' && (
              <div className="festive-admin-pair festive-admin-triple">
                <label>Which<select value={form.nth} onChange={set('nth')}>{NTHS.map(([n, label]) => <option key={n} value={n}>{label}</option>)}</select></label>
                <label>Weekday<select value={form.weekday} onChange={set('weekday')}>{WEEKDAYS.map((w, i) => <option key={w} value={i}>{w}</option>)}</select></label>
                <label>Month<select value={form.month} onChange={set('month')}>{MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}</select></label>
              </div>
            )}
            {form.rule_type === 'dated' && (
              <div className="festive-admin-pair">
                <label>Starts<input type="date" value={form.start_date} onChange={set('start_date')} required /></label>
                <label>Ends<input type="date" value={form.end_date} onChange={set('end_date')} required /></label>
              </div>
            )}
            {form.rule_type !== 'dated' && (
              <div className="festive-admin-pair">
                <label>Show how many days before<input type="number" min="0" max="60" value={form.days_before} onChange={set('days_before')} /></label>
                <label>Keep how many days after<input type="number" min="0" max="60" value={form.days_after} onChange={set('days_after')} /></label>
              </div>
            )}
            <label>Greeting title<input value={form.greeting_title} onChange={set('greeting_title')} maxLength={120} required /></label>
            <label>Greeting message<textarea rows={3} value={form.greeting_message} onChange={set('greeting_message')} maxLength={400} required /></label>
            <div className="festive-admin-pair">
              <label>Show the greeting
                <select value={form.display_mode} onChange={set('display_mode')}>
                  <option value="once">Once, until it is closed</option>
                  <option value="every_visit">Every visit</option>
                </select>
              </label>
              <label>Priority (higher wins an overlap)<input type="number" min="0" max="100" value={form.priority} onChange={set('priority')} /></label>
            </div>
            <div className="festive-admin-art">
              <span>Artwork (optional, shrunk automatically)</span>
              {form.artwork_url && <img src={form.artwork_url} alt="Uploaded artwork" />}
              <label className="btn btn-outline">
                <Upload size={16} aria-hidden="true" /> {form.artwork_url ? 'Replace picture' : 'Upload picture'}
                <input type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" onChange={handleUpload} hidden />
              </label>
              {form.artwork_url && <button type="button" className="btn btn-outline" onClick={() => setForm((c) => ({ ...c, artwork_url: '' }))}>Remove picture</button>}
            </div>
            <label className="festive-switch"><input type="checkbox" checked={form.is_enabled} onChange={set('is_enabled')} /><span>This celebration is switched on in the schedule</span></label>
            <div className="festive-admin-preview" data-festive-preview={form.theme}>
              <p className="festive-admin-muted">Preview</p>
              <FestiveBannerView celebration={previewOf(form)} />
            </div>
            <div className="festive-admin-form-actions">
              {form.id && (
                <button type="button" className="btn btn-outline festive-danger" disabled={busy}
                  onClick={async () => {
                    if (!window.confirm(`Delete ${form.name}? This cannot be undone.`)) return
                    if (await run(() => deleteCelebration(form.id), 'Celebration deleted.')) setForm(null)
                  }}>
                  <Trash2 size={16} aria-hidden="true" /> Delete
                </button>
              )}
              <button type="button" className="btn btn-outline" onClick={() => setForm(null)}>Cancel</button>
              <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? 'Saving...' : 'Save'}</button>
            </div>
          </form>
        )}
      </ModalShell>
    </div>
  )
}
