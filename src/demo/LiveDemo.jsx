import { useEffect, useMemo, useState } from 'react'
import { Link, NavLink, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import {
  BarChart3,
  Boxes,
  ClipboardCheck,
  CreditCard,
  DatabaseBackup,
  FileText,
  LayoutDashboard,
  Menu,
  Pill,
  Settings as SettingsIcon,
  ShoppingCart,
  UserCog,
  Users,
  Wifi,
  X,
} from 'lucide-react'
import { navGroups, pageTitles } from './demoData'
import { Backup, Billing, Dashboard, Inventory, Nhis, Offline, POS, Patients, Reports, Settings, Staff, Welcome } from './DemoPages'
import './LiveDemo.css'

const icons = {
  dashboard: LayoutDashboard,
  pos: ShoppingCart,
  inventory: Boxes,
  patients: Users,
  nhis: ClipboardCheck,
  reports: BarChart3,
  staff: UserCog,
  backup: DatabaseBackup,
  billing: CreditCard,
  settings: SettingsIcon,
  offline: Wifi,
}

function DemoLayout() {
  const [cart, setCart] = useState([])
  const [query, setQuery] = useState('')
  const [offline, setOffline] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const navigate = useNavigate()
  const location = useLocation()
  const onWelcome = location.pathname.replace(/\/+$/, '') === '/demo'

  const add = (product) => setCart((items) => (
    items.some((x) => x.id === product.id)
      ? items.map((x) => (x.id === product.id ? { ...x, qty: x.qty + 1 } : x))
      : [...items, { ...product, qty: 1 }]
  ))
  const total = useMemo(() => cart.reduce((sum, x) => sum + x.price * x.qty, 0), [cart])
  // "Reset demo" returns the demo to how a new visitor finds it. Page-level choices reset too,
  // because the pages remount when we move to the dashboard.
  const reset = () => {
    setCart([])
    setQuery('')
    setOffline(false)
    setSyncing(false)
    setMenuOpen(false)
    navigate('/demo/dashboard', { replace: true, state: { fresh: Date.now() } })
  }
  const ctx = { cart, setCart, query, setQuery, offline, setOffline, syncing, setSyncing, add, total, navigate }

  useEffect(() => { setMenuOpen(false) }, [location.pathname])
  useEffect(() => {
    if (!menuOpen) return undefined
    const onKey = (event) => { if (event.key === 'Escape') setMenuOpen(false) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [menuOpen])
  useEffect(() => {
    const slug = location.pathname.split('/')[2]
    document.title = `${pageTitles[slug] || 'Live demo'} · HealthFlow live demo`
  }, [location.pathname])

  const networkLabel = syncing ? 'Syncing' : offline ? 'Offline, using the main computer' : 'Online'

  return (
    <div className="demo-app">
      <a className="demo-skip" href="#demo-main">Skip to main content</a>
      {menuOpen && <button type="button" className="demo-backdrop" aria-label="Close menu" onClick={() => setMenuOpen(false)} />}
      <aside id="demo-menu" className={menuOpen ? 'demo-sidebar open' : 'demo-sidebar'} aria-label="Demo menu">
        <div className="demo-brand">
          <Pill aria-hidden="true" />
          <span>HealthFlow <b>DEMO</b></span>
          <button type="button" className="demo-close" aria-label="Close menu" onClick={() => setMenuOpen(false)}><X aria-hidden="true" /></button>
        </div>
        <p className="demo-facility">HealthFlow Demo Pharmacy<br /><small>Accra · Main Branch</small></p>
        <nav aria-label="Demo pages">
          {navGroups.map((group) => (
            <div key={group.label} className="demo-nav-group">
              <p>{group.label}</p>
              {group.items.map(([id, label]) => {
                const Icon = icons[id] || FileText
                return <NavLink key={id} to={`/demo/${id}`}><Icon aria-hidden="true" />{label}</NavLink>
              })}
            </div>
          ))}
        </nav>
        <div className="demo-side-bottom">
          <button type="button" onClick={reset}>Reset demo</button>
          <Link to="/login">Exit demo</Link>
        </div>
      </aside>
      <div className="demo-body">
        <header className="demo-top">
          <button type="button" className="demo-menu" onClick={() => setMenuOpen(true)} aria-label="Open menu" aria-expanded={menuOpen} aria-controls="demo-menu"><Menu aria-hidden="true" /></button>
          <span className="demo-pill">Live demo · made-up data only</span>
          <span className={offline ? 'demo-network offline' : 'demo-network'} role="status">{networkLabel}</span>
          <span className="demo-user" aria-label="Signed in as Demo Administrator"><b aria-hidden="true">DA</b><span>Demo Administrator</span></span>
        </header>
        <main id="demo-main" className={onWelcome ? 'demo-main welcome' : 'demo-main'}>
          <Routes>
            <Route index element={<Welcome />} />
            <Route path="dashboard" element={<Dashboard ctx={ctx} />} />
            <Route path="pos" element={<POS ctx={ctx} />} />
            <Route path="inventory" element={<Inventory ctx={ctx} />} />
            <Route path="nhis" element={<Nhis />} />
            <Route path="patients" element={<Patients />} />
            <Route path="reports" element={<Reports />} />
            <Route path="staff" element={<Staff key={location.state?.fresh || 'staff'} />} />
            <Route path="backup" element={<Backup key={location.state?.fresh || 'backup'} />} />
            <Route path="billing" element={<Billing />} />
            <Route path="settings" element={<Settings />} />
            <Route path="offline" element={<Offline ctx={ctx} />} />
            <Route path="*" element={<Navigate to="/demo/dashboard" replace />} />
          </Routes>
        </main>
      </div>
    </div>
  )
}

export default function LiveDemo() {
  return <DemoLayout />
}
