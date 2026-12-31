import { Suspense, lazy } from 'react'
import { BrowserRouter as Router, Routes, Route, Navigate } from 'react-router-dom'
import ProtectedRoute from './components/Auth/ProtectedRoute'
import TwoStepGate from './components/Auth/TwoStepGate'
import RoleRoute from './components/Auth/RoleRoute'
import { useAuth } from './context/AuthContext'
import { useTenant } from './context/TenantContext'
import { FestiveProvider } from './festive/FestiveContext'
import {
  ACCOUNTING_ROLES,
  ACTIVITY_LOG_ROLES,
  CLAIMS_ROLES,
  EPHARMACY_ROLES,
  INVENTORY_ROLES,
  NHIS_ROLES,
  OFFLINE_SYNC_ROLES,
  PATIENT_CARE_ROLES,
  PATIENT_ROLES,
  REPORT_ROLES,
  SALES_ROLES,
  SETTINGS_ROLES,
  SYSTEM_HEALTH_ROLES,
} from './utils/roles'
import './App.css'
import { loadRouteModule } from './routes/routeModules'

const Layout = lazy(() => import('./components/Layout/Layout'))
const DashboardHome = lazy(() => loadRouteModule('/dashboard'))
const Billing = lazy(() => loadRouteModule('/billing'))
const GeneralSearch = lazy(() => import('./pages/GeneralSearch'))
const Inventory = lazy(() => loadRouteModule('/inventory'))
const Sales = lazy(() => loadRouteModule('/sales'))
const Patients = lazy(() => loadRouteModule('/patients'))
const Claims = lazy(() => loadRouteModule('/claims'))
const InsuranceBilling = lazy(() => loadRouteModule('/insurance-billing'))
const Insurers = lazy(() => loadRouteModule('/insurers'))
const Reports = lazy(() => loadRouteModule('/reports'))
const Accounting = lazy(() => loadRouteModule('/accounting'))
const Settings = lazy(() => loadRouteModule('/settings'))
const TenantAdmin = lazy(() => loadRouteModule('/tenant-admin'))
const FestiveAdmin = lazy(() => loadRouteModule('/festive-admin'))
const Login = lazy(() => import('./pages/Login'))
const Signup = lazy(() => import('./pages/Signup'))
const Terms = lazy(() => import('./pages/Terms'))
const ActivityLog = lazy(() => loadRouteModule('/activity-log'))
const SystemHealth = lazy(() => loadRouteModule('/system-health'))
const Diagnostics = lazy(() => loadRouteModule('/diagnostics'))
const OfflineInstallerReleases = lazy(() => loadRouteModule('/offline-installer-releases'))
const OfflineSync = lazy(() => loadRouteModule('/offline-sync'))
const Updates = lazy(() => loadRouteModule('/updates'))
const Support = lazy(() => loadRouteModule('/support'))
const Purchases = lazy(() => loadRouteModule('/purchases'))
const ReorderCentre = lazy(() => loadRouteModule('/reorder'))
const Nhis = lazy(() => loadRouteModule('/nhis'))
const NhisScanAttach = lazy(() => loadRouteModule('/nhis-scan-attach'))
const EPharmacy = lazy(() => loadRouteModule('/e-pharmacy'))
const PatientCare = lazy(() => loadRouteModule('/patient-care'))
const CustomerEPharmacy = lazy(() => import('./pages/CustomerEPharmacy'))
const RecycleBin = lazy(() => loadRouteModule('/recycle-bin'))
const RestrictedInventory = lazy(() => loadRouteModule('/restricted-inventory'))
const StockTransfers = lazy(() => loadRouteModule('/stock-transfers'))
const LiveDemo = lazy(() => import('./demo/LiveDemo'))

const RouteFallback = () => (
  <div className="route-fallback" role="status" aria-live="polite">
    <div className="route-fallback-spinner" aria-hidden="true" />
    <div className="route-fallback-copy">
      <strong>Loading workspace</strong>
      <p>Preparing the next screen...</p>
    </div>
  </div>
)

function App() {
  const {
    assignedRoles,
    canManageInventory,
    canViewReports,
    canManageClaims,
    canManagePurchases,
    canProcessSales,
    canManagePatients,
    canManageAccounting,
    canManageEpharmacy,
    canViewActivityLog,
    canManageRestrictedInventory,
  } = useAuth()
  const { canUseClaims, canUsePurchases, canUseNhis, canUseAccounting, organizationType } = useTenant()
  const isChemicalShop = organizationType === 'chemical_shop'
  return (
    <FestiveProvider>
    <Router>
      <Suspense fallback={<RouteFallback />}>
        <Routes>
          <Route path="/login" element={<Login />} />
          <Route path="/signup" element={<Signup />} />
          <Route path="/terms" element={<Terms />} />
          <Route path="/shop" element={<CustomerEPharmacy />} />
          <Route path="/demo/*" element={<LiveDemo />} />
          <Route
            path="/"
            element={
              <ProtectedRoute>
                <TwoStepGate>
                  <Layout />
                </TwoStepGate>
              </ProtectedRoute>
            }
          >
            <Route index element={<Navigate to="/dashboard" replace />} />
            <Route path="dashboard" element={<DashboardHome />} />
            <Route path="billing" element={<RoleRoute allowedRoles={['admin', 'super_admin']} allow={assignedRoles?.includes('admin')}><Billing /></RoleRoute>} />
            <Route path="export-notifications" element={<RoleRoute allowedRoles={['admin', 'super_admin']} allow={assignedRoles?.includes('admin')}><div /></RoleRoute>} />
            <Route path="search" element={<GeneralSearch />} />
            <Route
              path="inventory"
              element={
                <RoleRoute allowedRoles={INVENTORY_ROLES} allow={canManageInventory}>
                  <Inventory />
                </RoleRoute>
              }
            />
            <Route
              path="stock-transfers"
              element={
                <RoleRoute allowedRoles={INVENTORY_ROLES} allow={canManageInventory} featureAllowed={!isChemicalShop}>
                  <StockTransfers />
                </RoleRoute>
              }
            />
            <Route
              path="sales"
              element={
                <RoleRoute allowedRoles={SALES_ROLES} allow={canProcessSales}>
                  <Sales />
                </RoleRoute>
              }
            />
            <Route
              path="patients"
              element={
                <RoleRoute allowedRoles={PATIENT_ROLES} allow={canManagePatients} featureAllowed={!isChemicalShop}>
                  <Patients />
                </RoleRoute>
              }
            />
            <Route
              path="claims"
              element={
                <RoleRoute allowedRoles={CLAIMS_ROLES} allow={canManageClaims} featureAllowed={!isChemicalShop && canUseClaims}>
                  <Claims />
                </RoleRoute>
              }
            />
            <Route
              path="insurance-billing"
              element={
                <RoleRoute allowedRoles={CLAIMS_ROLES} allow={canManageClaims} featureAllowed={!isChemicalShop && canUseClaims}>
                  <InsuranceBilling />
                </RoleRoute>
              }
            />
            <Route
              path="insurers"
              element={
                <RoleRoute allowedRoles={CLAIMS_ROLES} allow={canManageClaims} featureAllowed={!isChemicalShop && canUseClaims}>
                  <Insurers />
                </RoleRoute>
              }
            />
            <Route
              path="purchases"
              element={
                <RoleRoute
                  allowedRoles={['admin', 'super_admin']}
                  allow={canManagePurchases}
                  featureAllowed={canUsePurchases}
                >
                  <Purchases />
                </RoleRoute>
              }
            />
            <Route
              path="reorder"
              element={
                <RoleRoute
                  allowedRoles={['admin', 'super_admin']}
                  allow={canManagePurchases}
                  featureAllowed={canUsePurchases}
                >
                  <ReorderCentre />
                </RoleRoute>
              }
            />
            <Route
              path="e-pharmacy"
              element={
                <RoleRoute allowedRoles={EPHARMACY_ROLES} allow={canManageEpharmacy}>
                  <EPharmacy />
                </RoleRoute>
              }
            />
            <Route
              path="nhis"
              element={
                <RoleRoute allowedRoles={NHIS_ROLES} featureAllowed={!isChemicalShop && canUseNhis}>
                  <Nhis />
                </RoleRoute>
              }
            />
            <Route
              path="patient-care"
              element={
                <RoleRoute allowedRoles={PATIENT_CARE_ROLES} allow={canManagePatients} featureAllowed={!isChemicalShop}>
                  <PatientCare />
                </RoleRoute>
              }
            />
            <Route
              path="reports"
              element={
                <RoleRoute allowedRoles={REPORT_ROLES} allow={canViewReports}>
                  <Reports />
                </RoleRoute>
              }
            />
            <Route
              path="accounting"
              element={
                <RoleRoute allowedRoles={ACCOUNTING_ROLES} allow={canManageAccounting} featureAllowed={canUseAccounting}>
                  <Accounting />
                </RoleRoute>
              }
            />
            <Route
              path="settings"
              element={
                <RoleRoute allowedRoles={SETTINGS_ROLES}>
                  <Settings />
                </RoleRoute>
              }
            />
            <Route
              path="tenant-admin"
              element={
                <RoleRoute allowedRoles={['super_admin']}>
                  <TenantAdmin />
                </RoleRoute>
              }
            />
            <Route
              path="nhis-scan-attach"
              element={
                <RoleRoute allowedRoles={['admin', 'claims_officer']}>
                  <NhisScanAttach />
                </RoleRoute>
              }
            />
            <Route
              path="festive-admin"
              element={
                <RoleRoute allowedRoles={['super_admin']}>
                  <FestiveAdmin />
                </RoleRoute>
              }
            />
            <Route
              path="activity-log"
              element={
                <RoleRoute allowedRoles={ACTIVITY_LOG_ROLES} allow={canViewActivityLog}>
                  <ActivityLog />
                </RoleRoute>
              }
            />
            <Route
              path="recycle-bin"
              element={
                <RoleRoute allowedRoles={['admin', 'super_admin']}>
                  <RecycleBin />
                </RoleRoute>
              }
            />
            <Route
              path="restricted-inventory"
              element={
                <RoleRoute
                  allowedRoles={['super_admin', 'compliance_admin', 'compliance_officer']}
                  allow={canManageRestrictedInventory}
                >
                  <RestrictedInventory />
                </RoleRoute>
              }
            />
            <Route
              path="system-health"
              element={
                <RoleRoute allowedRoles={SYSTEM_HEALTH_ROLES}>
                  <SystemHealth />
                </RoleRoute>
              }
            />
            <Route
              path="diagnostics"
              element={
                <RoleRoute allowedRoles={['super_admin']}>
                  <Diagnostics />
                </RoleRoute>
              }
            />
            <Route
              path="offline-installer-releases"
              element={
                <RoleRoute allowedRoles={['super_admin']}>
                  <OfflineInstallerReleases />
                </RoleRoute>
              }
            />
            <Route
              path="offline-sync"
              element={
                <RoleRoute allowedRoles={OFFLINE_SYNC_ROLES}>
                  <OfflineSync />
                </RoleRoute>
              }
            />
            <Route path="support" element={<Support />} />
            <Route path="updates" element={<Updates />} />
          </Route>
          <Route path="*" element={<Navigate to="/dashboard" replace />} />
        </Routes>
      </Suspense>
    </Router>
    </FestiveProvider>
  )
}

export default App
