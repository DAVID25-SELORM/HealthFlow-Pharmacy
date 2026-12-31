export const routeModuleLoaders = {
  '/billing': () => import('../pages/Billing'),
  '/dashboard': () => import('../pages/DashboardHome'),
  '/inventory': () => import('../pages/Inventory'),
  '/sales': () => import('../pages/Sales'),
  '/patients': () => import('../pages/Patients'),
  '/claims': () => import('../pages/Claims'),
  '/insurance-billing': () => import('../pages/InsuranceBilling'),
  '/insurers': () => import('../pages/Insurers'),
  '/reports': () => import('../pages/Reports'),
  '/accounting': () => import('../pages/Accounting'),
  '/settings': () => import('../pages/Settings'),
  '/tenant-admin': () => import('../pages/TenantAdmin'),
  '/festive-admin': () => import('../pages/FestiveAdmin'),
  '/activity-log': () => import('../pages/ActivityLog'),
  '/system-health': () => import('../pages/SystemHealth'),
  '/diagnostics': () => import('../pages/Diagnostics'),
  '/offline-installer-releases': () => import('../pages/OfflineInstallerReleases'),
  '/offline-sync': () => import('../pages/OfflineSync'),
  '/updates': () => import('../pages/Updates'),
  '/support': () => import('../pages/Support'),
  '/purchases': () => import('../pages/Purchases'),
  '/reorder': () => import('../pages/ReorderCentre'),
  '/nhis': () => import('../pages/Nhis'),
  '/nhis-scan-attach': () => import('../pages/NhisScanAttach'),
  '/e-pharmacy': () => import('../pages/EPharmacy'),
  '/patient-care': () => import('../pages/PatientCare'),
  '/recycle-bin': () => import('../pages/RecycleBin'),
  '/restricted-inventory': () => import('../pages/RestrictedInventory'),
  '/stock-transfers': () => import('../pages/StockTransfers'),
}

const routeModulePromises = new Map()

export const loadRouteModule = (path) => {
  const loader = routeModuleLoaders[path]
  if (!loader) return Promise.resolve(null)
  if (!routeModulePromises.has(path)) {
    routeModulePromises.set(path, loader().catch((error) => {
      routeModulePromises.delete(path)
      throw error
    }))
  }
  return routeModulePromises.get(path)
}

export const preloadRouteModule = (path) => {
  void loadRouteModule(path).catch(() => {})
}
