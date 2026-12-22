// Everything in the live demo is invented. No real pharmacy, patient or staff member appears here.

export const money = (value) =>
  `GHS ${Number(value).toLocaleString('en-GH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

export const LOW_STOCK_AT = 12

export const products = [
  { id: 1, name: 'Artemether / Lumefantrine', strength: '20/120 mg', price: 34.5, stock: 42, category: 'Antimalarial' },
  { id: 2, name: 'Paracetamol', strength: '500 mg', price: 8, stock: 184, category: 'Pain relief' },
  { id: 3, name: 'Amoxicillin', strength: '500 mg', price: 22, stock: 9, category: 'Antibiotic' },
  { id: 4, name: 'ORS Sachets', strength: '200 ml', price: 6.5, stock: 0, category: 'Wellness' },
  { id: 5, name: 'Metformin', strength: '500 mg', price: 15, stock: 63, category: 'Diabetes' },
  { id: 6, name: 'Amlodipine', strength: '5 mg', price: 18.5, stock: 11, category: 'Blood pressure' },
]

export const stockStatus = (product) => {
  if (product.stock === 0) return { key: 'out', label: 'Out of stock' }
  if (product.stock < LOW_STOCK_AT) return { key: 'low', label: 'Low stock' }
  return { key: 'ok', label: 'In stock' }
}

export const patients = [
  { id: 101, name: 'Ama Example', detail: 'NHIS member · 3 visits this year' },
  { id: 102, name: 'Kojo Demonstration', detail: 'Cash patient · regular blood pressure refills' },
  { id: 103, name: 'Esi Sample', detail: 'NHIS member · 1 open claim' },
]

export const branches = ['Main Branch', 'Osu Branch', 'Tema Branch']

export const initialStaff = [
  { id: 1, name: 'Demo Administrator', email: 'admin@demo.healthflow', roles: ['Administrator'], branch: 'Main Branch', active: true },
  { id: 2, name: 'Demo Pharmacist', email: 'pharmacist@demo.healthflow', roles: ['Pharmacist'], branch: 'Main Branch', active: true },
  { id: 3, name: 'Demo Claims Officer', email: 'claims@demo.healthflow', roles: ['Claims Officer'], branch: 'Osu Branch', active: true },
  { id: 4, name: 'Demo Cashier', email: 'cashier@demo.healthflow', roles: ['Cashier'], branch: '', active: true },
]

export const roleOptions = ['Administrator', 'Pharmacist', 'Claims Officer', 'Cashier']

export const initialBackups = [
  { id: 'a3', kind: 'Automatic', when: 'Today, 02:07', size: '412 MB' },
  { id: 'a2', kind: 'Automatic', when: 'Yesterday, 02:06', size: '409 MB' },
  { id: 'a1', kind: 'Automatic', when: '2 days ago, 02:06', size: '405 MB' },
  { id: 'm1', kind: 'Manual', when: '9 days ago, 16:40', size: '398 MB' },
]

export const BACKUP_TABLE_COUNT = 49
export const MONTHLY_CHARGE = 150

// Pages, in the order they appear in the side menu. Grouped so a long list stays easy to scan.
export const navGroups = [
  { label: 'Daily work', items: [['dashboard', 'Dashboard'], ['pos', 'Point of Sale'], ['inventory', 'Inventory'], ['patients', 'Patients']] },
  { label: 'Claims and reports', items: [['nhis', 'NHIS Claims'], ['reports', 'Reports']] },
  { label: 'Administration', items: [['staff', 'Staff and access'], ['backup', 'Data and backup'], ['billing', 'Billing'], ['settings', 'Settings']] },
  { label: 'Reliability', items: [['offline', 'Offline Mode']] },
]

export const pageTitles = Object.fromEntries(navGroups.flatMap((group) => group.items))
