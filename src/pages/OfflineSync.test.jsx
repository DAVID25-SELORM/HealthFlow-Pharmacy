import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import OfflineSync from './OfflineSync'

const mocks = vi.hoisted(() => ({
  notify: vi.fn(),
  checkBranchCloudConnection: vi.fn(),
  getBranchInventory: vi.fn(),
  runBranchSync: vi.fn(),
  checkBranchServerUpdates: vi.fn(),
  getBranchServerConfig: vi.fn(),
  getBranchServerHealth: vi.fn(),
  getBranchDeploymentStatus: vi.fn(),
  getBranchOfflineReadiness: vi.fn(),
  getBranchRecentSales: vi.fn(),
  listBranchSyncIssues: vi.fn(),
  reconnectBranchSync: vi.fn(),
  retryBranchSyncIssue: vi.fn(),
  listBranchOfflineAccess: vi.fn(),
  getBranchSyncStatus: vi.fn(),
  getBranchUpdateStatus: vi.fn(),
  installBranchServerUpdate: vi.fn(),
  listBranchSyncSetupOptions: vi.fn(),
  listBranchSyncClients: vi.fn(),
  registerBranchSyncClient: vi.fn(),
  deactivateBranchSyncClient: vi.fn(),
  getActiveOfflineInstallerRelease: vi.fn(),
  requestOfflineInstallerDownload: vi.fn(),
  recordOfflineInstallerInstallationStatus: vi.fn(),
  applyBranchCloudConfiguration: vi.fn(),
  useAuth: vi.fn(),
  useTenant: vi.fn(),
}))

vi.mock('../context/AuthContext', () => ({
  useAuth: mocks.useAuth,
}))

vi.mock('../context/TenantContext', () => ({
  useTenant: mocks.useTenant,
}))

vi.mock('../context/NotificationContext', () => ({
  useNotification: () => ({ notify: mocks.notify }),
}))

vi.mock('../services/tenantAdminService', () => ({
  listBranchSyncSetupOptions: mocks.listBranchSyncSetupOptions,
  listBranchSyncClients: mocks.listBranchSyncClients,
  registerBranchSyncClient: mocks.registerBranchSyncClient,
  deactivateBranchSyncClient: mocks.deactivateBranchSyncClient,
}))

vi.mock('../services/branchServerApi', () => ({
  applyBranchCloudConfiguration: mocks.applyBranchCloudConfiguration,
  checkBranchServerUpdates: mocks.checkBranchServerUpdates,
  createNhiaBatch: vi.fn(),
  downloadNhiaBatchExport: vi.fn(),
  getBranchInventory: mocks.getBranchInventory,
  checkBranchCloudConnection: mocks.checkBranchCloudConnection,
  getBranchServerConfig: mocks.getBranchServerConfig,
  getBranchServerHealth: mocks.getBranchServerHealth,
  getBranchDeploymentStatus: mocks.getBranchDeploymentStatus,
  getBranchOfflineReadiness: mocks.getBranchOfflineReadiness,
  getBranchRecentSales: mocks.getBranchRecentSales,
  getSavedBranchToken: vi.fn(() => ''),
  getBranchSyncStatus: mocks.getBranchSyncStatus,
  getBranchUpdateStatus: mocks.getBranchUpdateStatus,
  getNhiaSummary: vi.fn(async () => null),
  listNhiaClaims: vi.fn(async () => []),
  listBranchOfflineAccess: mocks.listBranchOfflineAccess,
  listBranchSyncIssues: mocks.listBranchSyncIssues,
  installBranchServerUpdate: mocks.installBranchServerUpdate,
  pullBranchInventory: vi.fn(),
  pullBranchReferenceData: vi.fn(),
  repairBranchSync: vi.fn(),
  reconnectBranchSync: mocks.reconnectBranchSync,
  retryBranchSyncIssue: mocks.retryBranchSyncIssue,
  runBranchSync: mocks.runBranchSync,
  saveBranchToken: vi.fn((token) => token),
  submitPendingNhiaClaims: vi.fn(),
}))

vi.mock('../services/nhisService', () => ({
  getNhiaApiSettings: vi.fn(async () => null),
  saveNhiaApiSettings: vi.fn(),
}))

vi.mock('../services/offlinePosCache', () => ({
  saveOfflinePosSnapshot: vi.fn(),
}))

vi.mock('../services/offlineInstallerReleaseService', () => ({
  getActiveOfflineInstallerRelease: mocks.getActiveOfflineInstallerRelease,
  requestOfflineInstallerDownload: mocks.requestOfflineInstallerDownload,
  recordOfflineInstallerInstallationStatus: mocks.recordOfflineInstallerInstallationStatus,
}))

const renderAdvanced = () => {
  const view = render(<OfflineSync />)
  const toggle = screen.queryByRole('button', { name: 'Advanced / Technical Details' })
  if (toggle) fireEvent.click(toggle)
  return view
}

const showSecrets = () => fireEvent.click(screen.getByRole('button', { name: 'Show secrets' }))

describe('OfflineSync branch registration', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    window.localStorage.clear()
    mocks.getBranchServerConfig.mockReturnValue({ enabled: false, token: '', url: '' })
    mocks.useAuth.mockReturnValue({
      organization: null,
      role: 'super_admin',
      user: { id: 'user-1' },
      profile: null,
      branch: null,
    })
    mocks.useTenant.mockReturnValue({ canUseOfflineInstaller: false })
    mocks.getActiveOfflineInstallerRelease.mockResolvedValue(null)
    mocks.getBranchOfflineReadiness.mockResolvedValue(null)
    mocks.getBranchDeploymentStatus.mockResolvedValue(null)
    mocks.getBranchRecentSales.mockResolvedValue([])
    mocks.getBranchInventory.mockResolvedValue([])
    mocks.checkBranchCloudConnection.mockResolvedValue({ organizationId: 'org-1', branchId: 'branch-1' })
    mocks.listBranchOfflineAccess.mockResolvedValue([])
    mocks.listBranchSyncIssues.mockResolvedValue([])
    mocks.reconnectBranchSync.mockResolvedValue({ status: { pending: 0, failed: 0 } })
    mocks.retryBranchSyncIssue.mockResolvedValue({})
    mocks.requestOfflineInstallerDownload.mockResolvedValue(null)
    mocks.recordOfflineInstallerInstallationStatus.mockResolvedValue(null)
    mocks.listBranchSyncSetupOptions.mockResolvedValue({
      organizations: [
        {
          id: 'org-1',
          name: 'Ark Medical Centre',
          subdomain: 'ark',
          status: 'active',
        },
      ],
      branches: [
        {
          id: 'branch-1',
          organization_id: 'org-1',
          name: 'Ark Main',
          code: 'MAIN',
        },
      ],
    })
    mocks.listBranchSyncClients.mockResolvedValue([
      {
        id: 'client-existing',
        name: 'Dispensary server',
        branchId: 'branch-1',
        branchName: 'Ark Main',
        branchCode: 'MAIN',
        isActive: true,
        lastSeenAt: null,
      },
    ])
    mocks.registerBranchSyncClient.mockResolvedValue({
      syncClientId: 'client-new',
      organizationId: 'org-1',
      branchId: 'branch-1',
      branchSyncToken: 'sync-token-returned-by-server',
      activationExpiresAt: '2026-07-28T12:00:00Z',
    })
  })

  it('registers the selected facility machine and displays a complete one-time environment block', async () => {
    renderAdvanced()

    await screen.findByText('Dispensary server')
    fireEvent.change(screen.getByLabelText('Branch sync token'), {
      target: { value: 'a'.repeat(32) },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Register Sync Client' }))

    await waitFor(() => {
      expect(mocks.registerBranchSyncClient).toHaveBeenCalledWith(
        expect.objectContaining({
          organizationId: 'org-1',
          branchId: 'branch-1',
          branchAutoGenerated: false,
          name: 'Main branch server',
          branchSyncToken: 'a'.repeat(32),
        })
      )
    })

    const setupBlock = await screen.findByText(/PORT=4780/)
    showSecrets()
    expect(setupBlock).not.toHaveTextContent('BRANCH_SERVER_TOKEN=')
    expect(setupBlock).toHaveTextContent('NHIA_CONFIG_SECRET_KEY=')
    expect(setupBlock).toHaveTextContent('ORGANIZATION_ID=org-1')
    expect(setupBlock).toHaveTextContent('BRANCH_ID=branch-1')
    expect(setupBlock).toHaveTextContent('BRANCH_SYNC_TOKEN=sync-token-returned-by-server')
    expect(setupBlock).toHaveTextContent('SUPABASE_URL=')
    expect(setupBlock).toHaveTextContent('SUPABASE_SYNC_KEY=')
    expect(screen.getByText(/unused setup blocks expire automatically/i)).toBeInTheDocument()
  })

  describe('registering the same client name again', () => {
    beforeEach(() => {
      mocks.listBranchSyncSetupOptions.mockResolvedValue({
        organizations: [{ id: 'org-1', name: 'Quillbrook Test Pharmacy', status: 'active' }],
        branches: [{ id: 'branch-1', organization_id: 'org-1', name: 'Quillbrook Counter' }],
      })
      mocks.listBranchSyncClients.mockResolvedValue([
        { id: 'client-existing', name: 'Pretend till', branchId: 'branch-1', isActive: true },
      ])
      // Echo the submitted token, as the cloud service does.
      mocks.registerBranchSyncClient.mockImplementation(async ({ branchSyncToken }) => ({
        syncClientId: 'client-new',
        organizationId: 'org-1',
        branchId: 'branch-1',
        branchSyncToken,
      }))
    })

    const tokenField = () => screen.getByLabelText('Branch sync token')
    const submittedToken = (call) => mocks.registerBranchSyncClient.mock.calls[call][0].branchSyncToken

    const register = async (expectedCalls) => {
      const button = screen.getByRole('button', { name: 'Register Sync Client' })
      await waitFor(() => expect(button).toBeEnabled())
      fireEvent.click(button)
      await waitFor(() => expect(mocks.registerBranchSyncClient).toHaveBeenCalledTimes(expectedCalls))
      await waitFor(() => expect(button).toBeEnabled())
    }

    const openSetup = async () => {
      renderAdvanced()
      await screen.findByText('Pretend till')
    }

    it('generates a new token each time and never puts it in the token field', async () => {
      await openSetup()

      await register(1)
      expect(submittedToken(0).length).toBeGreaterThanOrEqual(32)
      expect(tokenField()).toHaveValue('')

      await register(2)
      expect(submittedToken(1).length).toBeGreaterThanOrEqual(32)
      expect(submittedToken(1)).not.toBe(submittedToken(0))
      expect(tokenField()).toHaveValue('')
      showSecrets()
      expect(screen.getByText(/PORT=4780/)).toHaveTextContent(`BRANCH_SYNC_TOKEN=${submittedToken(1)}`)
    })

    it('uses a typed token once, then clears it', async () => {
      await openSetup()
      fireEvent.change(tokenField(), { target: { value: 'invented-token-'.repeat(3) } })

      await register(1)
      expect(submittedToken(0)).toBe('invented-token-'.repeat(3))
      expect(tokenField()).toHaveValue('')

      await register(2)
      expect(submittedToken(1)).not.toBe(submittedToken(0))
    })

    it('keeps the previous setup block when a later attempt fails, even while the token field is edited', async () => {
      await openSetup()
      await register(1)
      const firstToken = submittedToken(0)

      mocks.registerBranchSyncClient.mockRejectedValueOnce(new Error('That token was already used.'))
      fireEvent.change(tokenField(), { target: { value: 'reused-invented-token-'.repeat(2) } })
      await register(2)

      expect(mocks.notify).toHaveBeenCalledWith('That token was already used.', 'error')
      expect(tokenField()).toHaveValue('reused-invented-token-'.repeat(2))
      fireEvent.change(tokenField(), { target: { value: '' } })
      showSecrets()
      expect(screen.getByText(/PORT=4780/)).toHaveTextContent(`BRANCH_SYNC_TOKEN=${firstToken}`)
      expect(screen.getByRole('button', { name: /Download setup file/ })).toBeInTheDocument()
    })
  })

  describe('secrets in the setup block', () => {
    const TOKEN = 'made-up-sync-token-'.repeat(2)
    const HIDDEN = '••••••••'
    const NHIA_KEY = /NHIA_CONFIG_SECRET_KEY=([A-Za-z0-9+/=]{44})/

    beforeEach(() => {
      mocks.listBranchSyncSetupOptions.mockResolvedValue({
        organizations: [{ id: 'org-1', name: 'Quillbrook Test Pharmacy', status: 'active' }],
        branches: [{ id: 'branch-1', organization_id: 'org-1', name: 'Quillbrook Counter' }],
      })
      mocks.listBranchSyncClients.mockResolvedValue([
        { id: 'client-existing', name: 'Pretend till', branchId: 'branch-1', isActive: true },
      ])
      mocks.registerBranchSyncClient.mockResolvedValue({
        syncClientId: 'client-new',
        organizationId: 'org-1',
        branchId: 'branch-1',
        branchSyncToken: TOKEN,
      })
    })

    afterEach(() => {
      delete window.navigator.clipboard
    })

    const stubClipboard = (writeText) =>
      Object.defineProperty(window.navigator, 'clipboard', { configurable: true, value: { writeText } })

    const registerAndFindBlock = async () => {
      await screen.findByText('Pretend till')
      fireEvent.click(screen.getByRole('button', { name: 'Register Sync Client' }))
      return screen.findByText(/PORT=4780/)
    }

    const expectMasked = (block) => {
      expect(block).toHaveTextContent(`BRANCH_SYNC_TOKEN=${HIDDEN}`)
      expect(block).toHaveTextContent(`NHIA_CONFIG_SECRET_KEY=${HIDDEN}`)
      expect(block).toHaveTextContent('ORGANIZATION_ID=org-1')
      expect(block.textContent).not.toMatch(NHIA_KEY)
      expect(document.body.innerHTML).not.toContain(TOKEN)
    }

    it('are hidden until asked for, and can be hidden again', async () => {
      renderAdvanced()
      const block = await registerAndFindBlock()
      expectMasked(block)

      showSecrets()
      expect(block).toHaveTextContent(`BRANCH_SYNC_TOKEN=${TOKEN}`)
      expect(block.textContent).toMatch(NHIA_KEY)

      fireEvent.click(screen.getByRole('button', { name: 'Hide secrets' }))
      expectMasked(block)
    })

    it('are hidden again after the next registration', async () => {
      renderAdvanced()
      const block = await registerAndFindBlock()
      showSecrets()

      fireEvent.click(screen.getByRole('button', { name: 'Register Sync Client' }))

      await screen.findByRole('button', { name: 'Show secrets' })
      expectMasked(block)
    })

    it('are copied in full while hidden on screen', async () => {
      const writeText = vi.fn().mockResolvedValue()
      stubClipboard(writeText)
      renderAdvanced()
      const block = await registerAndFindBlock()

      fireEvent.click(screen.getByRole('button', { name: 'Copy' }))
      await screen.findByRole('button', { name: 'Copied!' })

      const copied = writeText.mock.calls[0][0]
      expect(copied).toContain(`BRANCH_SYNC_TOKEN=${TOKEN}`)
      expect(copied).toMatch(NHIA_KEY)
      expect(copied).not.toContain(HIDDEN)
      expectMasked(block)
    })

    it('says how to get them when copying fails', async () => {
      stubClipboard(vi.fn().mockRejectedValue(new Error('blocked')))
      renderAdvanced()
      await registerAndFindBlock()

      fireEvent.click(screen.getByRole('button', { name: 'Copy' }))

      await waitFor(() =>
        expect(mocks.notify).toHaveBeenCalledWith(expect.stringMatching(/Could not copy.*Show secrets/), 'error')
      )
    })

    it('reach the setup files and the local server in full while hidden on screen', async () => {
      vi.resetModules()
      vi.stubEnv('VITE_SUPABASE_URL', 'https://invented-project.example.test')
      vi.stubEnv('VITE_SUPABASE_PUBLISHABLE_KEY', 'invented-publishable-key')
      vi.stubEnv('VITE_HEALTHFLOW_INSTALLER_URL', 'https://cdn.example.test/invented-installer.zip')
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 200 })))
      mocks.getBranchServerConfig.mockReturnValue({ enabled: true, token: 'test', url: 'http://localhost:4780' })
      mocks.getBranchServerHealth.mockResolvedValue({ ok: true })
      mocks.getBranchSyncStatus.mockResolvedValue({})
      mocks.getBranchUpdateStatus.mockResolvedValue(null)
      mocks.applyBranchCloudConfiguration.mockResolvedValue({})
      const savedFiles = []
      window.URL.createObjectURL = vi.fn((blob) => {
        savedFiles.push(blob)
        return 'blob:setup'
      })
      window.URL.revokeObjectURL = vi.fn()
      const clickSpy = vi.spyOn(window.HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
      const readFile = (blob) => new Promise((resolve) => {
        const reader = new window.FileReader()
        reader.onload = () => resolve(reader.result)
        reader.readAsText(blob)
      })
      const expectRealValues = async (blob) => {
        const content = await readFile(blob)
        expect(content).toContain(`BRANCH_SYNC_TOKEN=${TOKEN}`)
        expect(content).toMatch(NHIA_KEY)
        expect(content).not.toContain(HIDDEN)
      }
      const { default: FreshOfflineSync } = await import('./OfflineSync')

      render(<FreshOfflineSync />)
      fireEvent.click(screen.getByRole('button', { name: 'Advanced / Technical Details' }))
      const block = await registerAndFindBlock()

      fireEvent.click(screen.getByRole('button', { name: /Download setup file/ }))
      expect(savedFiles).toHaveLength(1)
      await expectRealValues(savedFiles[0])

      const apply = screen.getByRole('button', { name: 'Apply to Local Server' })
      await waitFor(() => expect(apply).toBeEnabled())
      fireEvent.click(apply)
      await waitFor(() => expect(mocks.applyBranchCloudConfiguration).toHaveBeenCalledWith(
        expect.objectContaining({
          branchSyncToken: TOKEN,
          nhiaConfigSecretKey: expect.stringMatching(/^[A-Za-z0-9+/=]{44}$/),
        })
      ))

      window.addEventListener('healthflow:app-dialog', (event) => {
        event.detail.markHandled()
        event.detail.resolve(true)
      }, { once: true })
      const oneTap = screen.getByRole('button', { name: /Set up offline on a computer/ })
      await waitFor(() => expect(oneTap).toBeEnabled())
      fireEvent.click(oneTap)
      await waitFor(() => expect(savedFiles).toHaveLength(2))
      await expectRealValues(savedFiles[1])
      expectMasked(block)
      clickSpy.mockRestore()
    })
  })

  it('offers the one-tap offline setup, switched off with the reason while no installer is published', async () => {
    renderAdvanced()
    await screen.findByText('Dispensary server')

    const oneTap = screen.getByRole('button', { name: /Set up offline on a computer/ })
    expect(oneTap).toBeDisabled()
    expect(oneTap).toHaveAttribute('title', expect.stringMatching(/published installer/i))
    // Nothing is registered by looking at it.
    expect(mocks.registerBranchSyncClient).not.toHaveBeenCalled()
  })

  it('does not hand out a setup file the installer would refuse (no cloud address or key in this deployment)', async () => {
    const createObjectURL = vi.fn(() => 'blob:setup')
    window.URL.createObjectURL = createObjectURL
    window.URL.revokeObjectURL = vi.fn()

    renderAdvanced()
    await screen.findByText('Dispensary server')
    fireEvent.click(screen.getByRole('button', { name: 'Register Sync Client' }))
    await screen.findByText(/PORT=4780/)

    fireEvent.click(screen.getByRole('button', { name: /Download setup file/ }))

    expect(mocks.notify).toHaveBeenCalledWith(
      expect.stringMatching(/needs the HealthFlow Cloud address and key/i),
      'error'
    )
    expect(createObjectURL).not.toHaveBeenCalled()
  })

  it('checks and starts a signed localhost update from the admin controls', async () => {
    mocks.getBranchServerConfig.mockReturnValue({
      enabled: true,
      token: 'branch-token',
      url: 'http://localhost:4780',
    })
    mocks.getBranchServerHealth.mockResolvedValue({ ok: true, version: '1.0.0' })
    mocks.getBranchSyncStatus.mockResolvedValue({})
    mocks.getBranchUpdateStatus.mockResolvedValue({
      configured: true,
      currentVersion: '1.0.0',
      latestVersion: '1.1.0',
      channel: 'stable',
      state: 'available',
      available: true,
      platform: 'linux',
      installerSupported: true,
      installerReady: true,
      message: 'HealthFlow 1.1.0 is available.',
    })
    mocks.checkBranchServerUpdates.mockResolvedValue({
      configured: true,
      currentVersion: '1.0.0',
      latestVersion: '1.1.0',
      channel: 'stable',
      state: 'available',
      available: true,
      platform: 'linux',
      installerSupported: true,
      installerReady: true,
      message: 'HealthFlow 1.1.0 is available.',
    })
    mocks.installBranchServerUpdate.mockResolvedValue({
      state: 'installing',
      restartRequired: true,
    })
    renderAdvanced()

    expect(screen.getByRole('heading', { name: 'Install HealthFlow Offline' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Download and Install' })).toBeInTheDocument()
    await screen.findByText('HealthFlow 1.1.0 is available.')
    fireEvent.click(screen.getByRole('button', { name: 'Check for Updates' }))
    await waitFor(() => expect(mocks.checkBranchServerUpdates).toHaveBeenCalledTimes(1))

    window.addEventListener('healthflow:app-dialog', (event) => {
      event.detail.markHandled()
      event.detail.resolve(true)
    }, { once: true })
    fireEvent.click(screen.getByRole('button', { name: 'Download Update' }))
    await waitFor(() => expect(mocks.installBranchServerUpdate).toHaveBeenCalledTimes(1))
    expect(mocks.notify).toHaveBeenCalledWith(
      'Update installation started. The localhost app will restart briefly.',
      'success'
    )
  })

  it('translates branch readiness and staff enrollment into the guided setup dashboard', async () => {
    mocks.useAuth.mockReturnValue({ role: 'super_admin', organization: { id: 'org-1' }, branch: { id: 'branch-1' } })
    mocks.getBranchServerConfig.mockReturnValue({
      enabled: true,
      token: 'branch-token',
      url: 'http://localhost:4780',
    })
    mocks.getBranchServerHealth.mockResolvedValue({ ok: true, version: '1.4.4' })
    mocks.getBranchSyncStatus.mockResolvedValue({ summary: { pending: 0, failed: 0, synced: 12 } })
    mocks.getBranchUpdateStatus.mockResolvedValue(null)
    mocks.getBranchOfflineReadiness.mockResolvedValue({
      ready: true,
      organizationId: 'org-1', branchId: 'branch-1',
      staff: { offlinePinReady: 1, missingOfflinePin: 1 },
      version: '1.4.4',
      checks: [],
      summary: { warnings: 0 },
    })
    mocks.listBranchOfflineAccess.mockResolvedValue([
      { id: 'staff-1', fullName: 'Ready Staff', isActive: true, offlineAccessEnabled: true, offlinePinEnrolled: true },
      { id: 'staff-2', fullName: 'Needs PIN', isActive: true, offlineAccessEnabled: true, offlinePinEnrolled: false },
    ])

    renderAdvanced()

    expect(await screen.findByText('1 Ready. 1 need to sign in online once')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'View Staff' }))
    expect(screen.getByText(/Needs PIN: Sign in online once, or set a PIN/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Test Offline Mode' })).toBeEnabled()
    fireEvent.click(screen.getByRole('button', { name: 'Advanced / Technical Details' }))
    expect(screen.getByText('Internet required:')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'NHIA / CLAIM-it', hidden: true }).closest('.offline-technical-details'))
      .not.toHaveClass('is-open')
    fireEvent.click(screen.getByRole('button', { name: 'Advanced / Technical Details' }))
    expect(screen.getByRole('heading', { name: 'NHIA / CLAIM-it', hidden: true }).closest('.offline-technical-details'))
      .toHaveClass('is-open')
  })


  const setReadyFacility = () => {
    mocks.useAuth.mockReturnValue({ role: 'admin', user: { id: 'user-1' }, organization: { id: 'org-1', name: 'Test Facility' }, branch: { id: 'branch-1', name: 'Main' } })
    mocks.getBranchServerConfig.mockReturnValue({ enabled: true, token: 'test', url: 'http://localhost:4780' })
    mocks.getBranchServerHealth.mockResolvedValue({ ok: true })
    mocks.getBranchSyncStatus.mockResolvedValue({ pending: 0, failed: 0 })
    mocks.getBranchOfflineReadiness.mockResolvedValue({ ready: true, state: 'HEALTHY', organizationId: 'org-1', branchId: 'branch-1', snapshots: { inventory: { state: 'healthy' } }, staff: { offlinePinReady: 1, missingOfflinePin: 0 }, checks: [] })
  }

  it('passes the read-only test without running sync or creating an acceptance sale', async () => {
    setReadyFacility()
    render(<OfflineSync />)
    await screen.findByRole('heading', { name: 'Ready to Test' })
    fireEvent.click(screen.getByRole('button', { name: 'Test Offline Mode' }))
    await screen.findByRole('heading', { name: 'Offline Mode Ready' })
    expect(mocks.checkBranchCloudConnection).toHaveBeenCalledOnce()
    expect(mocks.getBranchInventory).toHaveBeenCalledWith({ branchId: 'branch-1', limit: 1 })
    expect(mocks.runBranchSync).not.toHaveBeenCalled()
    expect(mocks.reconnectBranchSync).not.toHaveBeenCalled()
    expect(mocks.getBranchRecentSales).not.toHaveBeenCalled()
  })

  it('fails the test if the cloud connection cannot be validated', async () => {
    setReadyFacility()
    mocks.checkBranchCloudConnection.mockRejectedValueOnce(new Error('private server trace'))
    render(<OfflineSync />)
    await screen.findByRole('heading', { name: 'Ready to Test' })
    fireEvent.click(screen.getByRole('button', { name: 'Test Offline Mode' }))
    await screen.findByText(/Offline test could not pass/)
    expect(screen.queryByRole('heading', { name: 'Offline Mode Ready' })).not.toBeInTheDocument()
    expect(screen.getByText('private server trace')).not.toBeVisible()
  })

  it('reuses reconciliation once during preparation', async () => {
    setReadyFacility()
    mocks.getBranchOfflineReadiness.mockResolvedValue({ ready: false, state: 'DEGRADED', organizationId: 'org-1', branchId: 'branch-1', checks: [] })
    render(<OfflineSync />)
    await screen.findByText('Main Computer')
    await waitFor(() => expect(screen.getByRole('button', { name: 'Prepare Offline Mode' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: 'Prepare Offline Mode' }))
    await waitFor(() => expect(mocks.reconnectBranchSync).toHaveBeenCalledOnce())
    await screen.findByText(/Preparation needs attention. Check your connection/)
    expect(mocks.runBranchSync).not.toHaveBeenCalled()
  })

  const NOT_CONFIGURED_MESSAGE =
    'The HealthFlow Offline installer has not been configured for this environment. Contact system administration.'
  const CONFIGURED_INSTALLER_URL = 'https://cdn.healthflowgh.com/releases/HealthFlow-Offline-2.4.0.zip'

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('refuses to open the installer when no environment variable is configured (default state)', async () => {
    // No vi.stubEnv call: this exercises the real current default, where
    // VITE_HEALTHFLOW_INSTALLER_URL is unset in this repository.
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null)

    renderAdvanced()

    fireEvent.click(screen.getByRole('button', { name: 'Download and Install' }))

    await waitFor(() => expect(mocks.notify).toHaveBeenCalledWith(NOT_CONFIGURED_MESSAGE, 'error'))
    expect(openSpy).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('hides installer downloads from facility users until Super Admin enables the privilege', async () => {
    mocks.useAuth.mockReturnValue({
      organization: { id: 'org-1' },
      role: 'admin',
      user: { id: 'user-1' },
      profile: { organization_id: 'org-1' },
      branch: null,
    })
    mocks.useTenant.mockReturnValue({ canUseOfflineInstaller: false })
    vi.stubEnv('VITE_HEALTHFLOW_INSTALLER_URL', CONFIGURED_INSTALLER_URL)
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null)

    renderAdvanced()

    expect(screen.getByRole('button', { name: 'Download and Install' })).toBeDisabled()
    expect(screen.getByText(
      'Offline installer downloads are not enabled for this facility. Please contact HealthFlow support.'
    )).toBeInTheDocument()
    expect(mocks.getActiveOfflineInstallerRelease).not.toHaveBeenCalled()
    expect(openSpy).not.toHaveBeenCalled()
  })

  it('refuses to open the installer when the environment variable is an empty string', async () => {
    vi.resetModules()
    vi.stubEnv('VITE_HEALTHFLOW_INSTALLER_URL', '')
    const { default: FreshOfflineSync } = await import('./OfflineSync')
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null)

    render(<FreshOfflineSync />)
    fireEvent.click(screen.getByRole('button', { name: 'Advanced / Technical Details' }))

    fireEvent.click(screen.getByRole('button', { name: 'Download and Install' }))

    await waitFor(() => expect(mocks.notify).toHaveBeenCalledWith(NOT_CONFIGURED_MESSAGE, 'error'))
    expect(openSpy).not.toHaveBeenCalled()
  })

  it('refuses to open the installer when the environment variable equals the known placeholder', async () => {
    vi.resetModules()
    vi.stubEnv(
      'VITE_HEALTHFLOW_INSTALLER_URL',
      'https://healthflowcloud.com/downloads/HealthFlow-Installer.zip'
    )
    const { default: FreshOfflineSync } = await import('./OfflineSync')
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null)

    render(<FreshOfflineSync />)
    fireEvent.click(screen.getByRole('button', { name: 'Advanced / Technical Details' }))

    fireEvent.click(screen.getByRole('button', { name: 'Download and Install' }))

    await waitFor(() => expect(mocks.notify).toHaveBeenCalledWith(NOT_CONFIGURED_MESSAGE, 'error'))
    expect(openSpy).not.toHaveBeenCalled()
  })

  it('refuses to open a configured but malformed installer URL', async () => {
    vi.resetModules()
    vi.stubEnv('VITE_HEALTHFLOW_INSTALLER_URL', 'not a url')
    const { default: FreshOfflineSync } = await import('./OfflineSync')
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null)

    render(<FreshOfflineSync />)
    fireEvent.click(screen.getByRole('button', { name: 'Advanced / Technical Details' }))

    fireEvent.click(screen.getByRole('button', { name: 'Download and Install' }))

    await waitFor(() => expect(mocks.notify).toHaveBeenCalledWith(NOT_CONFIGURED_MESSAGE, 'error'))
    expect(openSpy).not.toHaveBeenCalled()
  })

  it('refuses to open a configured installer URL using an unsafe protocol', async () => {
    vi.resetModules()
    vi.stubEnv('VITE_HEALTHFLOW_INSTALLER_URL', 'http://cdn.healthflowgh.com/HealthFlow-Offline.zip')
    const { default: FreshOfflineSync } = await import('./OfflineSync')
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null)

    render(<FreshOfflineSync />)
    fireEvent.click(screen.getByRole('button', { name: 'Advanced / Technical Details' }))

    fireEvent.click(screen.getByRole('button', { name: 'Download and Install' }))

    await waitFor(() => expect(mocks.notify).toHaveBeenCalledWith(NOT_CONFIGURED_MESSAGE, 'error'))
    expect(openSpy).not.toHaveBeenCalled()
  })

  it('opens an explicitly configured, reachable installer URL (existing working behavior unchanged)', async () => {
    vi.resetModules()
    vi.stubEnv('VITE_HEALTHFLOW_INSTALLER_URL', CONFIGURED_INSTALLER_URL)
    const { default: FreshOfflineSync } = await import('./OfflineSync')
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null)

    render(<FreshOfflineSync />)
    fireEvent.click(screen.getByRole('button', { name: 'Advanced / Technical Details' }))

    fireEvent.click(screen.getByRole('button', { name: 'Download and Install' }))

    await waitFor(() => expect(openSpy).toHaveBeenCalledTimes(1))
    expect(openSpy).toHaveBeenCalledWith(CONFIGURED_INSTALLER_URL, '_blank', 'noopener,noreferrer')
    expect(fetchMock).toHaveBeenCalledWith(CONFIGURED_INSTALLER_URL, expect.objectContaining({ method: 'HEAD' }))
    expect(mocks.notify).not.toHaveBeenCalledWith(NOT_CONFIGURED_MESSAGE, 'error')
    expect(mocks.notify).not.toHaveBeenCalledWith(
      'Installer availability could not be verified before opening. Proceeding with the configured download.',
      'warning'
    )
  })

  it('does not open an explicitly configured installer URL that returns 404', async () => {
    vi.resetModules()
    vi.stubEnv('VITE_HEALTHFLOW_INSTALLER_URL', CONFIGURED_INSTALLER_URL)
    const { default: FreshOfflineSync } = await import('./OfflineSync')
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 404 }))
    vi.stubGlobal('fetch', fetchMock)
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null)

    render(<FreshOfflineSync />)
    fireEvent.click(screen.getByRole('button', { name: 'Advanced / Technical Details' }))

    fireEvent.click(screen.getByRole('button', { name: 'Download and Install' }))

    await waitFor(() =>
      expect(mocks.notify).toHaveBeenCalledWith(
        'The installer package could not be found at the configured location. Contact system administration.',
        'error'
      )
    )
    expect(openSpy).not.toHaveBeenCalled()
  })

  it('does not open an explicitly configured installer URL that returns 410', async () => {
    vi.resetModules()
    vi.stubEnv('VITE_HEALTHFLOW_INSTALLER_URL', CONFIGURED_INSTALLER_URL)
    const { default: FreshOfflineSync } = await import('./OfflineSync')
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 410 }))
    vi.stubGlobal('fetch', fetchMock)
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null)

    render(<FreshOfflineSync />)
    fireEvent.click(screen.getByRole('button', { name: 'Advanced / Technical Details' }))

    fireEvent.click(screen.getByRole('button', { name: 'Download and Install' }))

    await waitFor(() =>
      expect(mocks.notify).toHaveBeenCalledWith(
        'The installer package could not be found at the configured location. Contact system administration.',
        'error'
      )
    )
    expect(openSpy).not.toHaveBeenCalled()
  })

  it.each([405, 401, 403, 408, 409, 425, 429, 500, 502, 503])(
    'treats HTTP %i as inconclusive — opens the installer with a warning instead of blocking it',
    async (status) => {
      vi.resetModules()
      vi.stubEnv('VITE_HEALTHFLOW_INSTALLER_URL', CONFIGURED_INSTALLER_URL)
      const { default: FreshOfflineSync } = await import('./OfflineSync')
      const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status }))
      vi.stubGlobal('fetch', fetchMock)
      const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null)

      render(<FreshOfflineSync />)
    fireEvent.click(screen.getByRole('button', { name: 'Advanced / Technical Details' }))

      fireEvent.click(screen.getByRole('button', { name: 'Download and Install' }))

      await waitFor(() => expect(openSpy).toHaveBeenCalledTimes(1))
      expect(openSpy).toHaveBeenCalledWith(CONFIGURED_INSTALLER_URL, '_blank', 'noopener,noreferrer')
      expect(mocks.notify).toHaveBeenCalledWith(
        'Installer availability could not be verified before opening. Proceeding with the configured download.',
        'warning'
      )
      expect(mocks.notify).not.toHaveBeenCalledWith(
        'The installer package could not be found at the configured location. Contact system administration.',
        'error'
      )
    }
  )

  it('opens an explicitly configured installer URL when the check is inconclusive, and says so', async () => {
    vi.resetModules()
    vi.stubEnv('VITE_HEALTHFLOW_INSTALLER_URL', CONFIGURED_INSTALLER_URL)
    const { default: FreshOfflineSync } = await import('./OfflineSync')
    const fetchMock = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
    vi.stubGlobal('fetch', fetchMock)
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null)

    render(<FreshOfflineSync />)
    fireEvent.click(screen.getByRole('button', { name: 'Advanced / Technical Details' }))

    fireEvent.click(screen.getByRole('button', { name: 'Download and Install' }))

    await waitFor(() => expect(openSpy).toHaveBeenCalledTimes(1))
    expect(openSpy).toHaveBeenCalledWith(CONFIGURED_INSTALLER_URL, '_blank', 'noopener,noreferrer')
    expect(mocks.notify).toHaveBeenCalledWith(
      'Installer availability could not be verified before opening. Proceeding with the configured download.',
      'warning'
    )
  })

  it('uses a secure signed URL for runtime installer releases', async () => {
    mocks.getActiveOfflineInstallerRelease.mockResolvedValue({
      id: 'release-1',
      version: '2.1.0',
      downloadUrl: 'https://healthflowcloud.com/offline-installer/HealthFlow-Offline-Installer-2.1.0.zip',
      fileName: 'HealthFlow-Offline-Installer-2.1.0.zip',
      fileSize: 180000000,
      publishedAt: '2026-07-24T00:00:00Z',
    })
    mocks.requestOfflineInstallerDownload.mockResolvedValue({
      downloadUrl: 'https://signed.example.test/installer.zip?token=short-lived',
      expiresAt: '2026-07-24T00:10:00Z',
    })
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null)

    renderAdvanced()

    await screen.findByText('Offline installer 2.1.0 available')
    fireEvent.click(screen.getByRole('button', { name: 'Download and Install' }))

    await waitFor(() => expect(mocks.requestOfflineInstallerDownload).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(openSpy).toHaveBeenCalledWith(
      'https://signed.example.test/installer.zip?token=short-lived',
      '_blank',
      'noopener,noreferrer'
    ))
    expect(fetchMock).toHaveBeenCalledWith(
      'https://signed.example.test/installer.zip?token=short-lived',
      expect.objectContaining({ method: 'HEAD' })
    )
  })

  it('does not fall back to a stored runtime URL when secure download preparation fails', async () => {
    mocks.getActiveOfflineInstallerRelease.mockResolvedValue({
      id: 'release-1',
      version: '2.1.0',
      downloadUrl: 'https://healthflowcloud.com/offline-installer/HealthFlow-Offline-Installer-2.1.0.zip',
      fileName: 'HealthFlow-Offline-Installer-2.1.0.zip',
      fileSize: 180000000,
      publishedAt: '2026-07-24T00:00:00Z',
    })
    mocks.requestOfflineInstallerDownload.mockRejectedValue(new Error('storage unavailable'))
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null)

    renderAdvanced()

    await screen.findByText('Offline installer 2.1.0 available')
    fireEvent.click(screen.getByRole('button', { name: 'Download and Install' }))

    await waitFor(() => expect(mocks.notify).toHaveBeenCalledWith(
      'Unable to prepare the secure installer download. Please contact HealthFlow support.',
      'error'
    ))
    expect(fetchMock).not.toHaveBeenCalled()
    expect(openSpy).not.toHaveBeenCalled()
  })
})
