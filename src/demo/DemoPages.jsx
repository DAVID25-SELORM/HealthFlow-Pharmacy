import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { AlertTriangle, CheckCircle2, DatabaseBackup, Info, Pill, Upload } from 'lucide-react'
import { requestAppConfirmation } from '../utils/appDialog'
import {
  BACKUP_TABLE_COUNT,
  MONTHLY_CHARGE,
  branches,
  initialBackups,
  initialStaff,
  money,
  patients,
  products,
  roleOptions,
  stockStatus,
} from './demoData'

// A page title block. The heading takes focus when the page changes so keyboard and
// screen-reader users land at the top of the new page.
export function Page({ title, subtitle, children }) {
  const heading = useRef(null)
  useEffect(() => {
    heading.current?.focus({ preventScroll: true })
  }, [title])
  return (
    <section className="demo-page" aria-labelledby="demo-page-title">
      <header className="demo-page-title">
        <h1 id="demo-page-title" ref={heading} tabIndex={-1}>{title}</h1>
        <p>{subtitle}</p>
      </header>
      {children}
    </section>
  )
}

const Notice = ({ tone = 'info', children }) => {
  const Icon = tone === 'ok' ? CheckCircle2 : tone === 'warn' ? AlertTriangle : Info
  return (
    <p className={`demo-notice ${tone}`}>
      <Icon aria-hidden="true" size={18} />
      <span>{children}</span>
    </p>
  )
}

const StatusTag = ({ tone, children }) => <span className={`demo-tag ${tone}`}>{children}</span>

export function Welcome() {
  const features = [
    ['Sell', 'Search medicines, build a sale and complete it in seconds.'],
    ['Stock', 'Import a spreadsheet in safe batches, then see what is low or out.'],
    ['NHIS claims', 'See exactly what a claim still needs before it is exported.'],
    ['Staff and access', 'Give each person a role and a branch.'],
    ['Nightly backup', 'Every pharmacy is backed up automatically. The last 7 nights are kept.'],
    ['Offline mode', 'Keep working when the internet drops. Work syncs when it returns.'],
  ]
  return (
    <section className="demo-welcome" aria-labelledby="demo-welcome-title">
      <Pill aria-hidden="true" />
      <h1 id="demo-welcome-title">HealthFlow Pharmacy</h1>
      <p className="demo-lead">Run your pharmacy smarter. Try every part of it below with made-up data.</p>
      <Link className="demo-primary" to="/demo/dashboard">Start the live demo</Link>
      <small>No account needed. Nothing you do here is saved or sent anywhere.</small>
      <ul className="demo-feature-list">
        {features.map(([title, text]) => (
          <li key={title}><strong>{title}</strong><span>{text}</span></li>
        ))}
      </ul>
    </section>
  )
}

export function Dashboard({ ctx }) {
  const lowCount = products.filter((p) => stockStatus(p).key !== 'ok').length
  const week = [['Mon', 42], ['Tue', 65], ['Wed', 48], ['Thu', 79], ['Fri', 58], ['Sat', 90], ['Sun', 72]]
  return (
    <Page title="Good morning, Demo Administrator" subtitle="Here is your pharmacy at a glance.">
      <ul className="demo-stats" aria-label="Today's numbers">
        {[['Today’s sales', money(4860.5)], ['Transactions', '84'], ['NHIS claims', '27'], ['Needs restocking', String(lowCount)]].map(([label, value]) => (
          <li key={label}><span>{label}</span><strong>{value}</strong><small>Demo data</small></li>
        ))}
      </ul>
      <div className="demo-grid">
        <section className="demo-card" aria-labelledby="demo-trend">
          <h2 id="demo-trend">Sales this week</h2>
          <div className="demo-bars" role="img" aria-label={`Sales this week, as a percentage of the best day: ${week.map(([d, n]) => `${d} ${n}`).join(', ')}`}>
            {week.map(([day, n]) => <div key={day}><i style={{ height: `${n}%` }} /><span>{day}</span></div>)}
          </div>
        </section>
        <section className="demo-card" aria-labelledby="demo-needs">
          <h2 id="demo-needs">Needs your attention</h2>
          <ul className="demo-plain-list">
            <li><AlertTriangle aria-hidden="true" size={16} /> {lowCount} medicines are low or out of stock. <Link to="/demo/inventory">Open stock</Link></li>
            <li><AlertTriangle aria-hidden="true" size={16} /> 1 staff member has no branch. <Link to="/demo/staff">Fix in Staff</Link></li>
            <li><CheckCircle2 aria-hidden="true" size={16} /> Last automatic backup: today, 02:07. <Link to="/demo/backup">View backups</Link></li>
          </ul>
        </section>
      </div>
      <section className="demo-card demo-tour-card" aria-labelledby="demo-try">
        <h2 id="demo-try">Try these in order</h2>
        <ol className="demo-steps">
          <li><button type="button" onClick={() => ctx.navigate('/demo/pos')}>Make a sale</button></li>
          <li><button type="button" onClick={() => ctx.navigate('/demo/inventory')}>Import stock</button></li>
          <li><button type="button" onClick={() => ctx.navigate('/demo/nhis')}>Check an NHIS claim</button></li>
          <li><button type="button" onClick={() => ctx.navigate('/demo/staff')}>Give someone a branch</button></li>
          <li><button type="button" onClick={() => ctx.navigate('/demo/backup')}>Back up now</button></li>
          <li><button type="button" onClick={() => ctx.navigate('/demo/offline')}>Go offline</button></li>
        </ol>
      </section>
    </Page>
  )
}

export function POS({ ctx }) {
  const [done, setDone] = useState(false)
  const list = products.filter((p) => p.name.toLowerCase().includes(ctx.query.toLowerCase()))
  return (
    <Page title="Point of Sale" subtitle="Complete a pretend sale with made-up products.">
      <div className="demo-pos">
        <section aria-labelledby="demo-find">
          <h2 id="demo-find" className="demo-visually-hidden">Find medicines</h2>
          <label className="demo-field">
            <span>Search medicines</span>
            <input type="search" placeholder="Type a name, for example paracetamol" value={ctx.query} onChange={(e) => ctx.setQuery(e.target.value)} />
          </label>
          <p className="demo-count" role="status">{list.length} of {products.length} medicines shown</p>
          <ul className="demo-products">
            {list.map((p) => {
              const status = stockStatus(p)
              return (
                <li key={p.id}>
                  <strong>{p.name}</strong>
                  <span>{p.strength} · {p.category}</span>
                  <span><StatusTag tone={status.key}>{status.label}</StatusTag> {p.stock > 0 && `${p.stock} left`}</span>
                  <b>{money(p.price)}</b>
                  <button type="button" disabled={!p.stock} onClick={() => { ctx.add(p); setDone(false) }} aria-label={`Add ${p.name} ${p.strength} to the sale`}>{p.stock ? 'Add to sale' : 'Unavailable'}</button>
                </li>
              )
            })}
          </ul>
        </section>
        <aside className="demo-cart" aria-labelledby="demo-cart-title">
          <h2 id="demo-cart-title">Current sale</h2>
          {ctx.cart.length ? (
            <ul>{ctx.cart.map((x) => <li key={x.id}><span>{x.qty} × {x.name}</span><b>{money(x.qty * x.price)}</b></li>)}</ul>
          ) : <p>Add a medicine to start a sale.</p>}
          <p className="demo-total">Total <strong>{money(ctx.total)}</strong></p>
          <button type="button" className="demo-primary" disabled={!ctx.cart.length} onClick={() => { setDone(true); ctx.setCart([]) }}>Complete demo sale</button>
          <div role="status">{done && <Notice tone="ok">Sale complete. Receipt DEMO-2026-084 created. No payment was taken.</Notice>}</div>
        </aside>
      </div>
    </Page>
  )
}

const IMPORT_BATCH = 50

export function Inventory({ ctx }) {
  const [filter, setFilter] = useState('all')
  const [mode, setMode] = useState('replace')
  const [branch, setBranch] = useState(branches[0])
  const [progress, setProgress] = useState(null)
  const timer = useRef(null)
  useEffect(() => () => clearInterval(timer.current), [])

  const shown = products.filter((p) => {
    const matches = p.name.toLowerCase().includes(ctx.query.toLowerCase())
    const key = stockStatus(p).key
    return matches && (filter === 'all' || (filter === 'low' && key === 'low') || (filter === 'out' && key === 'out'))
  })

  const runImport = () => {
    const rows = 1745
    const batches = Math.ceil(rows / IMPORT_BATCH)
    let done = 0
    clearInterval(timer.current)
    setProgress({ done: 0, batches, rows, finished: false })
    timer.current = setInterval(() => {
      done += 1
      if (done >= batches) {
        clearInterval(timer.current)
        setProgress({ done: batches, batches, rows, finished: true })
      } else {
        setProgress({ done, batches, rows, finished: false })
      }
    }, 90)
  }

  return (
    <Page title="Inventory" subtitle="Made-up stock. Changes stay in this browser tab only.">
      <section className="demo-card" aria-labelledby="demo-stock-list">
        <h2 id="demo-stock-list">Medicines</h2>
        <div className="demo-toolbar">
          <label className="demo-field">
            <span>Search</span>
            <input type="search" placeholder="Search stock" value={ctx.query} onChange={(e) => ctx.setQuery(e.target.value)} />
          </label>
          <label className="demo-field">
            <span>Show</span>
            <select value={filter} onChange={(e) => setFilter(e.target.value)}>
              <option value="all">All medicines</option>
              <option value="low">Low stock</option>
              <option value="out">Out of stock</option>
            </select>
          </label>
        </div>
        <p className="demo-count" role="status">Showing {shown.length} of {products.length} medicines</p>
        <div className="demo-table-wrap" role="region" aria-label="Medicines table" tabIndex={0}>
          <table>
            <caption className="demo-visually-hidden">Medicines with strength, stock, price and status</caption>
            <thead><tr><th scope="col">Medicine</th><th scope="col">Strength</th><th scope="col">In stock</th><th scope="col">Selling price</th><th scope="col">Status</th></tr></thead>
            <tbody>
              {shown.map((p) => {
                const status = stockStatus(p)
                return <tr key={p.id}><th scope="row">{p.name}</th><td>{p.strength}</td><td>{p.stock}</td><td>{money(p.price)}</td><td><StatusTag tone={status.key}>{status.label}</StatusTag></td></tr>
              })}
              {!shown.length && <tr><td colSpan={5}>No medicines match. Clear the search to see them all.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>

      <section className="demo-card" aria-labelledby="demo-import">
        <h2 id="demo-import"><Upload aria-hidden="true" size={18} /> Import stock from a spreadsheet</h2>
        <p>Big files are sent in batches of {IMPORT_BATCH} rows, so a file with thousands of medicines does not time out. Try a pretend file of 1,745 rows.</p>
        <fieldset className="demo-choice">
          <legend>What should the import do?</legend>
          <label><input type="radio" name="import-mode" checked={mode === 'replace'} onChange={() => setMode('replace')} /> <span><strong>Replace current stock</strong> for this branch. Use this to correct counts.</span></label>
          <label><input type="radio" name="import-mode" checked={mode === 'add'} onChange={() => setMode('add')} /> <span><strong>Add to current stock.</strong> Use this when new goods arrive.</span></label>
        </fieldset>
        <label className="demo-field">
          <span>Branch to import into</span>
          <select value={branch} onChange={(e) => setBranch(e.target.value)}>{branches.map((b) => <option key={b}>{b}</option>)}</select>
        </label>
        <button type="button" className="demo-primary" onClick={runImport} disabled={progress && !progress.finished}>Import 1,745 rows (demo)</button>
        <div role="status" aria-live="polite">
          {progress && !progress.finished && <Notice>Importing batch {progress.done} of {progress.batches}…</Notice>}
          {progress?.finished && <Notice tone="ok">Done. {progress.rows.toLocaleString()} rows were imported into {branch} in {progress.batches} batches ({mode === 'replace' ? 'stock replaced' : 'stock added'}).</Notice>}
        </div>
      </section>
    </Page>
  )
}

export function Nhis() {
  const [ccc, setCcc] = useState('')
  const valid = /^\d{5}$/.test(ccc)
  const checks = ['Patient information', 'Diagnosis', 'Medicines', 'Duration', 'Tariff', 'Attachments']
  return (
    <Page title="NHIS Claims" subtitle="See what a claim needs before it can be exported.">
      <div className="demo-grid">
        <section className="demo-card" aria-labelledby="demo-claim">
          <h2 id="demo-claim">Claim DEMO-NHIS-027</h2>
          <dl className="demo-facts">
            <div><dt>Patient</dt><dd>Ama Example (demo membership GH-DEMO-1027)</dd></div>
            <div><dt>Treatment</dt><dd>Malaria. Artemether/Lumefantrine 20/120 mg, 2 tablets twice daily for 3 days</dd></div>
            <div><dt>Claim total</dt><dd>{money(103.5)}</dd></div>
          </dl>
          <label className="demo-field">
            <span>CCC code (5 digits)</span>
            <input inputMode="numeric" autoComplete="off" value={ccc} aria-describedby="demo-ccc-help" onChange={(e) => setCcc(e.target.value.replace(/\D/g, '').slice(0, 5))} placeholder="For example 12345" />
          </label>
          <p id="demo-ccc-help" className="demo-help">The claim cannot be completed without a CCC code.</p>
          <div role="status">
            {valid ? <Notice tone="ok">CCC code accepted. This claim is ready for a pretend export.</Notice> : <Notice tone="warn">A CCC code is needed before this claim can be completed.</Notice>}
          </div>
        </section>
        <section className="demo-card" aria-labelledby="demo-ready">
          <h2 id="demo-ready">Claim readiness</h2>
          <ul className="demo-plain-list">
            {checks.map((item) => <li key={item}><CheckCircle2 aria-hidden="true" size={16} /> {item}: complete</li>)}
            <li>{valid ? <CheckCircle2 aria-hidden="true" size={16} /> : <AlertTriangle aria-hidden="true" size={16} />} CCC code: {valid ? 'complete' : 'missing'}</li>
          </ul>
          <p className="demo-help">Demo only. No request is sent to NHIA or CLAIM-it.</p>
        </section>
      </div>
    </Page>
  )
}

export function Patients() {
  const [query, setQuery] = useState('')
  const list = patients.filter((p) => p.name.toLowerCase().includes(query.toLowerCase()))
  return (
    <Page title="Patients" subtitle="Made-up profiles only.">
      <section className="demo-card" aria-labelledby="demo-patients">
        <h2 id="demo-patients">Patient list</h2>
        <label className="demo-field"><span>Search patients</span><input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Type a name" /></label>
        <ul className="demo-rows">
          {list.map((p) => <li key={p.id}><strong>{p.name}</strong><span>Demo patient {p.id} · {p.detail}</span></li>)}
          {!list.length && <li>No patients match.</li>}
        </ul>
      </section>
    </Page>
  )
}

export function Reports() {
  const payments = [['Cash', 73], ['Mobile money', 45], ['NHIS', 61], ['Card', 35], ['Credit', 52]]
  return (
    <Page title="Reports" subtitle="Demo figures for today, this week and this month.">
      <div className="demo-grid">
        <section className="demo-card" aria-labelledby="demo-pay">
          <h2 id="demo-pay">How customers paid</h2>
          <ul className="demo-hbars">
            {payments.map(([name, n]) => (
              <li key={name}><span>{name}</span><div aria-hidden="true"><i style={{ width: `${n}%` }} /></div><b>{n}%</b></li>
            ))}
          </ul>
        </section>
        <section className="demo-card" aria-labelledby="demo-top">
          <h2 id="demo-top">Top medicines</h2>
          <ol className="demo-plain-list">
            <li>Paracetamol · 126 units</li>
            <li>Artemether/Lumefantrine · 68 units</li>
            <li>ORS Sachets · 53 units</li>
          </ol>
        </section>
      </div>
    </Page>
  )
}

export function Staff() {
  const [staff, setStaff] = useState(initialStaff)
  const [saved, setSaved] = useState('')
  const [form, setForm] = useState({ name: '', email: '', roles: [], branch: branches[0], password: '' })
  const [error, setError] = useState('')
  const [added, setAdded] = useState('')
  const missing = staff.filter((s) => !s.branch).length

  const setBranch = (id, branch) => {
    setStaff((list) => list.map((s) => (s.id === id ? { ...s, branch } : s)))
    const person = staff.find((s) => s.id === id)
    setSaved(branch ? `${person.name} now works at ${branch}. They sign out and in again to see that branch’s data.` : '')
  }
  const toggleRole = (role) => setForm((f) => ({ ...f, roles: f.roles.includes(role) ? f.roles.filter((r) => r !== role) : [...f.roles, role] }))
  const submit = (event) => {
    event.preventDefault()
    setAdded('')
    if (!form.name.trim() || !/^\S+@\S+\.\S+$/.test(form.email)) return setError('Enter a name and a valid email address.')
    if (!form.roles.length) return setError('Choose at least one role.')
    if (form.password.length < 10) return setError('The temporary password needs at least 10 characters.')
    setError('')
    setStaff((list) => [...list, { id: Date.now(), name: form.name.trim(), email: form.email.trim(), roles: form.roles, branch: form.branch, active: true }])
    setAdded(`${form.name.trim()} was added to ${form.branch}. They must change the temporary password when they first sign in.`)
    setForm({ name: '', email: '', roles: [], branch: branches[0], password: '' })
  }

  return (
    <Page title="Staff and access" subtitle="Who can sign in, what they can do and which branch they work at.">
      {missing > 0 && <Notice tone="warn">{missing} staff member{missing > 1 ? 's have' : ' has'} no branch. They cannot see any branch data until you choose one below.</Notice>}
      <section className="demo-card" aria-labelledby="demo-team">
        <h2 id="demo-team">Your team</h2>
        <ul className="demo-staff">
          {staff.map((s) => (
            <li key={s.id}>
              <div className="demo-staff-info">
                <strong>{s.name}</strong>
                <span>{s.email}</span>
                <span>{s.roles.join(', ')} · {s.branch || 'Branch: not assigned'}</span>
                <StatusTag tone={s.branch ? 'ok' : 'low'}>{s.branch ? 'Active' : 'Needs a branch'}</StatusTag>
              </div>
              <label className="demo-field">
                <span>Branch for {s.name}</span>
                <select value={s.branch} onChange={(e) => setBranch(s.id, e.target.value)}>
                  <option value="">Not assigned</option>
                  {branches.map((b) => <option key={b}>{b}</option>)}
                </select>
              </label>
            </li>
          ))}
        </ul>
        <div role="status">{saved && <Notice tone="ok">{saved}</Notice>}</div>
      </section>

      <section className="demo-card" aria-labelledby="demo-onboard">
        <h2 id="demo-onboard">Add a staff member</h2>
        <form onSubmit={submit} noValidate className="demo-form">
          <label className="demo-field"><span>Full name</span><input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} autoComplete="off" /></label>
          <label className="demo-field"><span>Email address</span><input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} autoComplete="off" /></label>
          <label className="demo-field"><span>Branch</span><select value={form.branch} onChange={(e) => setForm({ ...form, branch: e.target.value })}>{branches.map((b) => <option key={b}>{b}</option>)}</select></label>
          <label className="demo-field"><span>Temporary password (10 or more characters)</span><input type="text" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} autoComplete="off" /></label>
          <fieldset className="demo-choice demo-wide">
            <legend>Roles</legend>
            <div className="demo-roles">
              {roleOptions.map((role) => <label key={role}><input type="checkbox" checked={form.roles.includes(role)} onChange={() => toggleRole(role)} /> {role}</label>)}
            </div>
          </fieldset>
          <div className="demo-wide">
            <button type="submit" className="demo-primary">Add staff member (demo)</button>
            <div role="status">
              {error && <Notice tone="warn">{error}</Notice>}
              {added && <Notice tone="ok">{added}</Notice>}
            </div>
          </div>
        </form>
      </section>
    </Page>
  )
}

export function Backup() {
  const [backups, setBackups] = useState(initialBackups)
  const [running, setRunning] = useState(null)
  const timer = useRef(null)
  useEffect(() => () => clearInterval(timer.current), [])

  const start = () => {
    let done = 0
    setRunning(0)
    timer.current = setInterval(() => {
      done += 7
      if (done >= BACKUP_TABLE_COUNT) {
        clearInterval(timer.current)
        setRunning(null)
        setBackups((list) => [{ id: `m${Date.now()}`, kind: 'Manual', when: 'Just now', size: '413 MB' }, ...list])
      } else {
        setRunning(done)
      }
    }, 220)
  }

  return (
    <Page title="Data and backup" subtitle="Your records are copied every night, and you can copy them yourself at any time.">
      <section className="demo-card" aria-labelledby="demo-auto">
        <h2 id="demo-auto"><DatabaseBackup aria-hidden="true" size={18} /> Automatic nightly backup</h2>
        <Notice tone="ok">Last automatic backup: today at 02:07. The newest 7 nights are kept, older ones are removed.</Notice>
        <p>Each backup contains your sales, stock, patients, claims, staff, audit trail and Recycle Bin. It is stored privately and only an administrator can download it.</p>
        <button type="button" className="demo-primary" onClick={start} disabled={running !== null}>Back up now</button>
        <div role="status" aria-live="polite">
          {running !== null && <Notice>Backing up… {Math.min(running, BACKUP_TABLE_COUNT)} of {BACKUP_TABLE_COUNT} tables</Notice>}
        </div>
      </section>
      <section className="demo-card" aria-labelledby="demo-saved">
        <h2 id="demo-saved">Saved backups</h2>
        <ul className="demo-rows">
          {backups.map((b) => (
            <li key={b.id}>
              <strong>{b.when}</strong>
              <span><StatusTag tone={b.kind === 'Automatic' ? 'ok' : 'low'}>{b.kind}</StatusTag> {b.size}</span>
            </li>
          ))}
        </ul>
        <p className="demo-help">In the real app each row has a Save (zip) button. It is switched off in the demo.</p>
      </section>
    </Page>
  )
}

export function Billing() {
  const [months, setMonths] = useState(1)
  const [receipt, setReceipt] = useState('')
  const total = months * MONTHLY_CHARGE
  return (
    <Page title="Billing" subtitle="Your HealthFlow subscription. Demo figures only.">
      <ul className="demo-stats" aria-label="Billing summary">
        <li><span>Monthly charge</span><strong>{money(MONTHLY_CHARGE)}</strong><small>Suggested from facility size</small></li>
        <li><span>Paid until</span><strong>31 Jan 2027</strong><small>Demo data</small></li>
        <li><span>Outstanding</span><strong>{money(0)}</strong><small>Nothing due</small></li>
        <li><span>Facility size</span><strong>Medium</strong><small>3 branches · 4 staff</small></li>
      </ul>
      <section className="demo-card" aria-labelledby="demo-ahead">
        <h2 id="demo-ahead">Pay ahead</h2>
        <p>Pay for the next 1 to 12 months on one receipt.</p>
        <label className="demo-field">
          <span>Months to pay for</span>
          <select value={months} onChange={(e) => { setMonths(Number(e.target.value)); setReceipt('') }}>
            {Array.from({ length: 12 }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n} month{n > 1 ? 's' : ''}</option>)}
          </select>
        </label>
        <p className="demo-total">Total <strong>{money(total)}</strong></p>
        <button type="button" className="demo-primary" onClick={() => setReceipt(`Receipt DEMO-PAY-${months}${String(total).slice(-2)} for ${months} month${months > 1 ? 's' : ''}, ${money(total)}. No money was taken.`)}>Record payment (demo)</button>
        <div role="status">{receipt && <Notice tone="ok">{receipt}</Notice>}</div>
      </section>
    </Page>
  )
}

export function Settings() {
  const [requireCcc, setRequireCcc] = useState(true)
  const [privateName, setPrivateName] = useState(false)
  const [name, setName] = useState('HealthFlow Demo Pharmacy')
  const [saved, setSaved] = useState('')
  return (
    <Page title="Settings" subtitle="Examples of the settings your administrator controls.">
      <section className="demo-card" aria-labelledby="demo-claims-set">
        <h2 id="demo-claims-set">Claim export</h2>
        <label className="demo-check">
          <input type="checkbox" checked={requireCcc} onChange={(e) => { setRequireCcc(e.target.checked); setSaved('') }} />
          <span><strong>Require a CCC code before a claim is exported</strong><small>Stops incomplete claims from being rejected later.</small></span>
        </label>
      </section>
      <section className="demo-card" aria-labelledby="demo-privacy-set">
        <h2 id="demo-privacy-set">Pharmacy name privacy</h2>
        <label className="demo-check">
          <input type="checkbox" checked={privateName} onChange={(e) => { setPrivateName(e.target.checked); setSaved('') }} />
          <span><strong>Keep my pharmacy name private in NHIS refill alerts</strong><small>Other pharmacies see “another facility” instead of {name}.</small></span>
        </label>
      </section>
      <section className="demo-card" aria-labelledby="demo-brand-set">
        <h2 id="demo-brand-set">Facility branding</h2>
        <label className="demo-field"><span>Pharmacy name on receipts</span><input value={name} onChange={(e) => { setName(e.target.value); setSaved('') }} /></label>
        <button type="button" className="demo-primary" onClick={() => setSaved('Saved for this demo only. Nothing leaves your browser.')}>Save settings</button>
        <div role="status">{saved && <Notice tone="ok">{saved}</Notice>}</div>
      </section>
    </Page>
  )
}

export function Offline({ ctx }) {
  const restore = () => {
    ctx.setSyncing(true)
    setTimeout(() => { ctx.setOffline(false); ctx.setSyncing(false) }, 900)
  }
  const preview = () => requestAppConfirmation({
    title: 'Production verification preview',
    message: 'This is a demonstration only. The live demo does not disconnect your internet or start a local server.',
    details: [
      { label: 'Outage', value: 'Staff can keep doing supported work during an outage.' },
      { label: 'Local work', value: 'Supported work is saved on the main computer.' },
      { label: 'Reconnection', value: 'Queued work syncs safely when internet returns.' },
      { label: 'Reconciliation', value: 'Stock and records match up without duplicate transactions.' },
    ],
    confirmText: 'Close preview',
    cancelText: 'Close preview',
  })
  return (
    <Page title="Offline Mode" subtitle="A pretend outage. It never changes your network or starts a server.">
      <ul className="demo-stats" aria-label="Offline readiness">
        <li><span>Main computer</span><strong>Connected</strong></li>
        <li><span>Offline data</span><strong>Ready</strong></li>
        <li><span>Staff access</span><strong>6 ready · 2 need a PIN</strong></li>
        <li><span>Unsynced work</span><strong>{ctx.offline ? '1 queued' : '0'}</strong></li>
      </ul>
      <section className="demo-card" aria-labelledby="demo-off">
        <h2 id="demo-off">Offline mode is ready</h2>
        <div role="status" aria-live="polite">
          {ctx.offline && <Notice tone="warn">The internet is down. HealthFlow is using the pharmacy’s main computer. Supported work is queued.</Notice>}
          {ctx.syncing && <Notice>Syncing queued work…</Notice>}
        </div>
        <div className="demo-actions">
          {ctx.offline
            ? <button type="button" className="demo-primary" onClick={restore} disabled={ctx.syncing}>Restore internet</button>
            : <button type="button" className="demo-primary" onClick={() => ctx.setOffline(true)}>Simulate an internet outage</button>}
          <button type="button" className="demo-secondary" onClick={preview}>Preview production verification</button>
        </div>
      </section>
    </Page>
  )
}
