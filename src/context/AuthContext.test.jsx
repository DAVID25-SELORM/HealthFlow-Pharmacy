import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useEffect } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AuthProvider, useAuth } from './AuthContext'
import { syncBranchOfflinePassword } from '../services/branchServerApi'

vi.mock('../services/branchServerApi', async (importOriginal) => ({
  ...(await importOriginal()),
  syncBranchOfflinePassword: vi.fn(async () => true),
}))

const mocks = vi.hoisted(() => {
  let authStateChangeCallback = null

  const queryBuilder = {
    select: vi.fn(),
    eq: vi.fn(),
    maybeSingle: vi.fn(),
  }

  queryBuilder.select.mockImplementation(() => queryBuilder)
  queryBuilder.eq.mockImplementation(() => queryBuilder)

  const subscription = {
    unsubscribe: vi.fn(),
  }

  const auth = {
    getSession: vi.fn(),
    getUser: vi.fn(),
    refreshSession: vi.fn(),
    onAuthStateChange: vi.fn((callback) => {
      authStateChangeCallback = callback
      return { data: { subscription } }
    }),
    signInWithPassword: vi.fn(),
    signOut: vi.fn(),
    resetPasswordForEmail: vi.fn(),
    verifyOtp: vi.fn(),
    updateUser: vi.fn(),
    exchangeCodeForSession: vi.fn(),
  }

  const supabase = {
    auth,
    from: vi.fn(() => queryBuilder),
  }

  return {
    auth,
    clearSupabaseStoredSession: vi.fn(),
    getAuthStateChangeCallback: () => authStateChangeCallback,
    markSupabaseAuthActive: vi.fn(),
    queryBuilder,
    refreshSupabaseSessionOnce: vi.fn(() =>
      auth.refreshSession().then(({ data, error }) => ({
        session: data?.session || null,
        error: error || null,
      }))
    ),
    setCachedSupabaseSession: vi.fn(),
    setCachedSupabaseUser: vi.fn(),
    subscription,
    supabase,
  }
})

vi.mock('../lib/supabase', () => ({
  clearSupabaseStoredSession: mocks.clearSupabaseStoredSession,
  isSupabaseConfigured: () => true,
  markSupabaseAuthActive: mocks.markSupabaseAuthActive,
  refreshSupabaseSessionOnce: mocks.refreshSupabaseSessionOnce,
  setCachedSupabaseSession: mocks.setCachedSupabaseSession,
  setCachedSupabaseUser: mocks.setCachedSupabaseUser,
  subscribeSupabaseAuthExpired: vi.fn(() => vi.fn()),
  supabase: mocks.supabase,
  supabaseAuthStorageKey: 'sb-test-auth-token',
}))

const Probe = () => {
  const { displayName, isAuthenticated, loading } = useAuth()

  return (
    <div data-testid="auth-state">
      {loading ? 'loading' : isAuthenticated ? `signed-in:${displayName}` : 'signed-out'}
    </div>
  )
}

const RecoveryErrorProbe = () => {
  const { passwordRecoveryError, loading } = useAuth()

  return (
    <div data-testid="recovery-error-state">
      {loading ? 'loading' : passwordRecoveryError || 'none'}
    </div>
  )
}

const StateRecorder = ({ states }) => {
  const { displayName, isAuthenticated, loading } = useAuth()
  states.push(loading ? 'loading' : isAuthenticated ? `signed-in:${displayName}` : 'signed-out')
  return null
}

const RoleProbe = () => {
  const {
    role,
    assignedRoles,
    setActiveRole,
    canManageClaims,
    canDeleteNhisClaims,
  } = useAuth()
  return (
    <>
      <label>
        Active role
        <select value={role} onChange={(event) => setActiveRole(event.target.value)}>
          {assignedRoles.map((assignedRole) => (
            <option key={assignedRole} value={assignedRole}>{assignedRole}</option>
          ))}
        </select>
      </label>
      <span data-testid="claim-access">{canManageClaims ? 'claims' : 'no-claims'}</span>
      <span data-testid="delete-access">{canDeleteNhisClaims ? 'delete' : 'no-delete'}</span>
    </>
  )
}

const SignInProbe = ({ onResult }) => {
  const { signIn } = useAuth()

  return (
    <button
      type="button"
      onClick={async () => {
        try {
          await signIn('staff@example.com', 'password')
          onResult('ok')
        } catch (error) {
          onResult(error.message)
        }
      }}
    >
      Sign in
    </button>
  )
}

describe('AuthProvider', () => {
  it.each(['online', 'healthflow:retry-workspace'])('recovers a missing profile on %s without reloading or signing out', async (event) => {
    const WorkspaceProbe = () => {
      const { profileLoadError, profile } = useAuth()
      return <div data-testid="workspace">{profileLoadError || profile?.full_name || 'loading'}</div>
    }
    mocks.auth.getSession.mockResolvedValue({ data: { session: {
      access_token: 'recovery-token', expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: { id: 'recovery-user' },
    } }, error: null })
    mocks.queryBuilder.maybeSingle.mockResolvedValue({ data: null, error: null })
    render(<AuthProvider><WorkspaceProbe /></AuthProvider>)
    await waitFor(() => expect(screen.getByTestId('workspace')).toHaveTextContent('staff profile is unavailable'))
    mocks.queryBuilder.maybeSingle.mockResolvedValue({ data: {
      id: 'recovery-user', full_name: 'Recovered Staff', is_active: true,
    }, error: null })
    await act(async () => window.dispatchEvent(new Event(event)))
    await waitFor(() => expect(screen.getByTestId('workspace')).toHaveTextContent('Recovered Staff'))
    expect(mocks.auth.signOut).not.toHaveBeenCalled()
  })
  beforeEach(() => {
    vi.clearAllMocks()
    window.localStorage.clear()
    window.history.replaceState({}, '', '/')
    mocks.queryBuilder.select.mockImplementation(() => mocks.queryBuilder)
    mocks.queryBuilder.eq.mockImplementation(() => mocks.queryBuilder)
    mocks.auth.refreshSession.mockResolvedValue({
      data: { session: null },
      error: {
        status: 400,
        name: 'AuthApiError',
        message: 'refresh token is invalid',
      },
    })
    mocks.auth.exchangeCodeForSession.mockResolvedValue({
      data: { session: null },
      error: null,
    })
    mocks.auth.verifyOtp.mockResolvedValue({
      data: { session: null },
      error: null,
    })
  })

  it.each([400, 403, 500])('preserves a restored session when profile loading returns %s', async (status) => {
    const session = {access_token:'valid-token',expires_at:Math.floor(Date.now()/1000)+3600,user:{id:'test-user'}}
    mocks.auth.getSession.mockResolvedValue({data:{session},error:null})
    mocks.queryBuilder.maybeSingle.mockResolvedValue({data:null,error:{status,message:'Application request failed'}})
    render(<AuthProvider><Probe /></AuthProvider>)
    await waitFor(() => expect(screen.getByTestId('auth-state')).toHaveTextContent('signed-in:'))
    expect(mocks.clearSupabaseStoredSession).not.toHaveBeenCalled()
    expect(mocks.auth.signOut).not.toHaveBeenCalled()
  })

  it('waits for initial restoration and does not sign out on an offline transition', async () => {
    let resolveStored
    mocks.auth.getSession.mockReturnValue(new Promise(resolve => { resolveStored = resolve }))
    mocks.queryBuilder.maybeSingle.mockResolvedValue({data:{id:'test-user',is_active:true},error:null})
    render(<AuthProvider><Probe /></AuthProvider>)
    await waitFor(() => expect(mocks.auth.getSession).toHaveBeenCalled())
    expect(screen.getByTestId('auth-state')).toHaveTextContent('loading')
    await act(async () => resolveStored({data:{session:{access_token:'valid-token',expires_at:Math.floor(Date.now()/1000)+3600,user:{id:'test-user'}}},error:null}))
    await waitFor(() => expect(screen.getByTestId('auth-state')).toHaveTextContent('signed-in:'))
    await act(async () => window.dispatchEvent(new Event('offline')))
    expect(mocks.clearSupabaseStoredSession).not.toHaveBeenCalled()
    expect(mocks.auth.signOut).not.toHaveBeenCalled()
  })

  it('retains the disabled-user signout policy', async () => {
    mocks.auth.getSession.mockResolvedValue({data:{session:{access_token:'valid-token',expires_at:Math.floor(Date.now()/1000)+3600,user:{id:'test-user'}}},error:null})
    mocks.queryBuilder.maybeSingle.mockResolvedValue({data:{id:'test-user',is_active:false},error:null})
    mocks.auth.signOut.mockResolvedValue({error:null})
    render(<AuthProvider><Probe /></AuthProvider>)
    await waitFor(() => expect(mocks.auth.signOut).toHaveBeenCalledTimes(1))
    expect(screen.getByTestId('auth-state')).toHaveTextContent('signed-out')
  })

  it('switches only among roles assigned to the signed-in user', async () => {
    const validUser = {
      id: 'multi-role-user',
      email: 'staff@example.com',
      app_metadata: { role: 'assistant' },
      user_metadata: { full_name: 'Multi Role User' },
    }
    const validSession = { access_token: 'fresh-token', user: validUser }
    mocks.auth.getSession.mockResolvedValue({ data: { session: validSession }, error: null })
    mocks.auth.getUser.mockResolvedValue({ data: { user: validUser }, error: null })
    mocks.queryBuilder.maybeSingle.mockResolvedValue({
      data: {
        id: validUser.id,
        full_name: 'Multi Role User',
        role: 'assistant',
        assigned_roles: ['assistant', 'claims_officer'],
        can_manage_claims: true,
        can_delete_nhis_claims: true,
        is_active: true,
      },
      error: null,
    })

    render(
      <AuthProvider>
        <RoleProbe />
      </AuthProvider>
    )

    const roleSelect = await screen.findByLabelText('Active role')
    expect(roleSelect).toHaveValue('assistant')
    expect(screen.getByTestId('claim-access')).toHaveTextContent('no-claims')
    expect(screen.getByTestId('delete-access')).toHaveTextContent('no-delete')
    fireEvent.change(roleSelect, { target: { value: 'claims_officer' } })
    expect(roleSelect).toHaveValue('claims_officer')
    expect(screen.getByTestId('claim-access')).toHaveTextContent('claims')
    expect(screen.getByTestId('delete-access')).toHaveTextContent('delete')
    expect(window.localStorage.getItem('healthflow.active-role.multi-role-user'))
      .toBe('claims_officer')
    expect(window.localStorage.getItem('healthflow.active-role.current'))
      .toBe('claims_officer')
  })

  it('accepts a fresh sign-in after clearing an invalid stored session', async () => {
    const expiredSession = {
      access_token: 'expired-token',
      user: { id: 'expired-user', email: 'expired@example.com' },
    }
    const validUser = {
      id: 'admin-user',
      email: 'admin@example.com',
      app_metadata: { role: 'admin' },
      user_metadata: { full_name: 'Admin User' },
    }
    const validSession = {
      access_token: 'fresh-token',
      user: validUser,
    }

    mocks.auth.getSession.mockResolvedValue({
      data: { session: expiredSession },
    })
    mocks.auth.getUser
      .mockResolvedValueOnce({
        data: { user: null },
        error: {
          status: 403,
          name: 'AuthApiError',
          message: 'invalid JWT: token is expired',
        },
      })
      .mockResolvedValueOnce({
        data: { user: validUser },
        error: null,
      })
    mocks.queryBuilder.maybeSingle.mockResolvedValue({
      data: {
        id: validUser.id,
        email: validUser.email,
        full_name: 'Admin User',
        role: 'admin',
        is_active: true,
      },
      error: null,
    })

    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>
    )

    await waitFor(() => {
      expect(screen.getByTestId('auth-state')).toHaveTextContent('signed-out')
    })
    expect(mocks.clearSupabaseStoredSession).toHaveBeenCalledTimes(1)

    await act(async () => {
      mocks.getAuthStateChangeCallback()?.('SIGNED_IN', validSession)
      await Promise.resolve()
    })

    await waitFor(() => {
      expect(screen.getByTestId('auth-state')).toHaveTextContent('signed-in:Admin User')
    })
    expect(mocks.auth.getUser).toHaveBeenCalledTimes(2)
  })

  it('hands the password to the pharmacy server after an online sign-in, and not after a failed one', async () => {
    const onResult = vi.fn()
    mocks.auth.getSession.mockResolvedValue({ data: { session: null }, error: null })
    mocks.auth.signInWithPassword
      .mockResolvedValueOnce({ data: { user: null, session: null }, error: { status: 400, message: 'Invalid login credentials' } })
      .mockResolvedValueOnce({ data: { user: { id: 'staff-1' }, session: { access_token: 'cloud-token' } }, error: null })
    syncBranchOfflinePassword.mockClear()

    render(
      <AuthProvider>
        <SignInProbe onResult={onResult} />
      </AuthProvider>
    )

    await screen.findByText('Sign in')
    fireEvent.click(screen.getByText('Sign in'))
    await waitFor(() => expect(onResult).toHaveBeenCalledWith('Invalid login credentials'))
    expect(syncBranchOfflinePassword).not.toHaveBeenCalled()

    fireEvent.click(screen.getByText('Sign in'))
    await waitFor(() => expect(onResult).toHaveBeenCalledWith('ok'))
    expect(syncBranchOfflinePassword).toHaveBeenCalledWith({ accessToken: 'cloud-token', password: 'password' })
  })

  it('still signs the person in when the pharmacy server cannot remember the password', async () => {
    const onResult = vi.fn()
    mocks.auth.getSession.mockResolvedValue({ data: { session: null }, error: null })
    mocks.auth.signInWithPassword.mockResolvedValueOnce({
      data: { user: { id: 'staff-1' }, session: { access_token: 'cloud-token' } },
      error: null,
    })
    syncBranchOfflinePassword.mockRejectedValueOnce(new Error('branch server unreachable'))

    render(
      <AuthProvider>
        <SignInProbe onResult={onResult} />
      </AuthProvider>
    )

    await screen.findByText('Sign in')
    fireEvent.click(screen.getByText('Sign in'))
    await waitFor(() => expect(onResult).toHaveBeenCalledWith('ok'))
  })

  it('retries transient sign-in failures and shows a reachable-service message', async () => {
    const onResult = vi.fn()
    mocks.auth.getSession.mockResolvedValue({ data: { session: null }, error: null })
    mocks.auth.signInWithPassword
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))

    render(
      <AuthProvider>
        <SignInProbe onResult={onResult} />
      </AuthProvider>
    )

    await screen.findByText('Sign in')

    await act(async () => {
      fireEvent.click(screen.getByText('Sign in'))
      await new Promise((resolve) => setTimeout(resolve, 900))
    })

    await waitFor(() => {
      expect(onResult).toHaveBeenCalledWith('Unable to reach authentication service. Please try again.')
    })
    expect(mocks.auth.signInWithPassword).toHaveBeenCalledTimes(2)
  })

  it('coalesces concurrent sign-in attempts into one password request', async () => {
    let resolveSignIn
    const pendingSignIn = new Promise((resolve) => {
      resolveSignIn = resolve
    })
    mocks.auth.getSession.mockResolvedValue({ data: { session: null }, error: null })
    mocks.auth.signInWithPassword.mockReturnValue(pendingSignIn)

    const results = []
    const ConcurrentSignInProbe = () => {
      const { signIn } = useAuth()
      return (
        <button
          type="button"
          onClick={() => {
            results.push(signIn('staff@example.com', 'password'))
            results.push(signIn('staff@example.com', 'password'))
          }}
        >
          Sign in twice
        </button>
      )
    }

    render(
      <AuthProvider>
        <ConcurrentSignInProbe />
      </AuthProvider>
    )

    await screen.findByText('Sign in twice')
    fireEvent.click(screen.getByText('Sign in twice'))

    expect(mocks.auth.signInWithPassword).toHaveBeenCalledTimes(1)
    expect(results).toHaveLength(2)

    resolveSignIn({ data: { user: null, session: null }, error: null })
    await act(async () => {
      await Promise.all(results)
    })
  })

  it('does not coalesce concurrent sign-in attempts with corrected credentials', async () => {
    mocks.auth.getSession.mockResolvedValue({ data: { session: null }, error: null })
    mocks.auth.signInWithPassword.mockResolvedValue({
      data: { user: null, session: null },
      error: { status: 400, message: 'Invalid login credentials' },
    })

    const CorrectedSignInProbe = () => {
      const { signIn } = useAuth()
      return (
        <button
          type="button"
          onClick={() => {
            void signIn('staff@example.com', 'wrong-password').catch(() => {})
            void signIn('staff@example.com', 'corrected-password').catch(() => {})
          }}
        >
          Correct password
        </button>
      )
    }

    render(
      <AuthProvider>
        <CorrectedSignInProbe />
      </AuthProvider>
    )

    await screen.findByText('Correct password')
    fireEvent.click(screen.getByText('Correct password'))

    await waitFor(() => expect(mocks.auth.signInWithPassword).toHaveBeenCalledTimes(2))
    expect(mocks.auth.signInWithPassword).toHaveBeenNthCalledWith(1, {
      email: 'staff@example.com',
      password: 'wrong-password',
    })
    expect(mocks.auth.signInWithPassword).toHaveBeenNthCalledWith(2, {
      email: 'staff@example.com',
      password: 'corrected-password',
    })
  })

  it('finishes bootstrap as signed out when the stored session cannot be read', async () => {
    mocks.auth.getSession.mockRejectedValue({
      status: 401,
      name: 'AuthSessionMissingError',
      message: 'session missing',
    })

    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>
    )

    await waitFor(() => {
      expect(screen.getByTestId('auth-state')).toHaveTextContent('signed-out')
    })
    expect(mocks.auth.getUser).not.toHaveBeenCalled()
    expect(mocks.clearSupabaseStoredSession).not.toHaveBeenCalled()
  })

  it('keeps the user signed in when a non-signout auth event temporarily has no session', async () => {
    const validUser = {
      id: 'admin-user',
      email: 'admin@example.com',
      app_metadata: { role: 'admin' },
      user_metadata: { full_name: 'Admin User' },
    }
    const validSession = {
      access_token: 'fresh-token',
      user: validUser,
    }

    mocks.auth.getSession.mockResolvedValue({
      data: { session: validSession },
      error: null,
    })
    mocks.auth.getUser.mockResolvedValue({
      data: { user: validUser },
      error: null,
    })
    mocks.queryBuilder.maybeSingle.mockResolvedValue({
      data: {
        id: validUser.id,
        email: validUser.email,
        full_name: 'Admin User',
        role: 'admin',
        is_active: true,
      },
      error: null,
    })

    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>
    )

    await waitFor(() => {
      expect(screen.getByTestId('auth-state')).toHaveTextContent('signed-in:Admin User')
    })

    await act(async () => {
      mocks.getAuthStateChangeCallback()?.('TOKEN_REFRESHED', null)
      await Promise.resolve()
    })

    await waitFor(() => {
      expect(screen.getByTestId('auth-state')).toHaveTextContent('signed-in:Admin User')
    })
    expect(mocks.clearSupabaseStoredSession).not.toHaveBeenCalled()
  })

  it('refreshes an expired bootstrap session before validating the user', async () => {
    const now = Math.floor(Date.now() / 1000)
    const expiredUser = {
      id: 'admin-user',
      email: 'admin@example.com',
      app_metadata: { role: 'admin' },
      user_metadata: { full_name: 'Admin User' },
    }
    const expiredSession = {
      access_token: 'expired-token',
      expires_at: now - 60,
      user: expiredUser,
    }
    const refreshedSession = {
      access_token: 'fresh-token',
      expires_at: now + 3600,
      user: expiredUser,
    }

    mocks.auth.getSession.mockResolvedValue({
      data: { session: expiredSession },
      error: null,
    })
    mocks.auth.refreshSession.mockResolvedValue({
      data: { session: refreshedSession },
      error: null,
    })
    mocks.auth.getUser.mockResolvedValue({
      data: { user: expiredUser },
      error: null,
    })
    mocks.queryBuilder.maybeSingle.mockResolvedValue({
      data: {
        id: expiredUser.id,
        email: expiredUser.email,
        full_name: 'Admin User',
        role: 'admin',
        is_active: true,
      },
      error: null,
    })

    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>
    )

    await waitFor(() => {
      expect(screen.getByTestId('auth-state')).toHaveTextContent('signed-in:Admin User')
    })
    expect(mocks.auth.refreshSession).toHaveBeenCalledTimes(1)
    expect(mocks.clearSupabaseStoredSession).not.toHaveBeenCalled()
  })

  it('retries user validation after refreshing an invalid JWT', async () => {
    const validUser = {
      id: 'admin-user',
      email: 'admin@example.com',
      app_metadata: { role: 'admin' },
      user_metadata: { full_name: 'Admin User' },
    }
    const staleSession = {
      access_token: 'stale-token',
      user: validUser,
    }
    const refreshedSession = {
      access_token: 'fresh-token',
      user: validUser,
    }

    mocks.auth.getSession.mockResolvedValue({
      data: { session: staleSession },
      error: null,
    })
    mocks.auth.refreshSession.mockResolvedValue({
      data: { session: refreshedSession },
      error: null,
    })
    mocks.auth.getUser
      .mockResolvedValueOnce({
        data: { user: null },
        error: {
          status: 403,
          name: 'AuthApiError',
          message: 'invalid JWT: token has invalid claims: token is expired',
        },
      })
      .mockResolvedValueOnce({
        data: { user: validUser },
        error: null,
      })
    mocks.queryBuilder.maybeSingle.mockResolvedValue({
      data: {
        id: validUser.id,
        email: validUser.email,
        full_name: 'Admin User',
        role: 'admin',
        is_active: true,
      },
      error: null,
    })

    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>
    )

    await waitFor(() => {
      expect(screen.getByTestId('auth-state')).toHaveTextContent('signed-in:Admin User')
    })
    expect(mocks.auth.getUser).toHaveBeenCalledTimes(2)
    expect(mocks.auth.refreshSession).toHaveBeenCalledTimes(1)
    expect(mocks.clearSupabaseStoredSession).not.toHaveBeenCalled()
  })

  it('clears a stored session when user validation returns a plain 403', async () => {
    const staleSession = {
      access_token: 'stale-token',
      user: { id: 'stale-user', email: 'stale@example.com' },
    }

    mocks.auth.getSession.mockResolvedValue({
      data: { session: staleSession },
      error: null,
    })
    mocks.auth.getUser.mockResolvedValue({
      data: { user: null },
      error: {
        status: 403,
        message: 'Forbidden',
      },
    })

    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>
    )

    await waitFor(() => {
      expect(screen.getByTestId('auth-state')).toHaveTextContent('signed-out')
    })
    expect(mocks.auth.refreshSession).toHaveBeenCalledTimes(1)
    expect(mocks.clearSupabaseStoredSession).toHaveBeenCalledTimes(1)
  })

  it('keeps the current session when a refresh race reports a temporary auth failure', async () => {
    const validUser = {
      id: 'admin-user',
      email: 'admin@example.com',
      app_metadata: { role: 'admin' },
      user_metadata: { full_name: 'Admin User' },
    }
    const validSession = {
      access_token: 'fresh-token',
      user: validUser,
    }

    mocks.auth.getSession.mockResolvedValue({
      data: { session: validSession },
      error: null,
    })
    mocks.auth.getUser
      .mockResolvedValueOnce({
        data: { user: validUser },
        error: null,
      })
      .mockResolvedValueOnce({
        data: { user: null },
        error: {
          status: 401,
          name: 'AuthSessionMissingError',
          message: 'session missing while the browser refreshes auth state',
        },
      })
    mocks.queryBuilder.maybeSingle.mockResolvedValue({
      data: {
        id: validUser.id,
        email: validUser.email,
        full_name: 'Admin User',
        role: 'admin',
        is_active: true,
      },
      error: null,
    })

    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>
    )

    await waitFor(() => {
      expect(screen.getByTestId('auth-state')).toHaveTextContent('signed-in:Admin User')
    })

    await act(async () => {
      mocks.getAuthStateChangeCallback()?.('TOKEN_REFRESHED', validSession)
      await Promise.resolve()
    })

    await waitFor(() => {
      expect(screen.getByTestId('auth-state')).toHaveTextContent('signed-in:Admin User')
    })
    expect(mocks.clearSupabaseStoredSession).not.toHaveBeenCalled()
  })

  it('keeps the current session when Supabase auth validation temporarily fails to fetch', async () => {
    const validUser = {
      id: 'admin-user',
      email: 'admin@example.com',
      app_metadata: { role: 'admin' },
      user_metadata: { full_name: 'Admin User' },
    }
    const validSession = {
      access_token: 'fresh-token',
      user: validUser,
    }

    mocks.auth.getSession.mockResolvedValue({
      data: { session: validSession },
      error: null,
    })
    mocks.auth.getUser
      .mockResolvedValueOnce({
        data: { user: validUser },
        error: null,
      })
      .mockResolvedValueOnce({
        data: { user: null },
        error: new TypeError('Failed to fetch'),
      })
    mocks.queryBuilder.maybeSingle.mockResolvedValue({
      data: {
        id: validUser.id,
        email: validUser.email,
        full_name: 'Admin User',
        role: 'admin',
        is_active: true,
      },
      error: null,
    })

    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>
    )

    await waitFor(() => {
      expect(screen.getByTestId('auth-state')).toHaveTextContent('signed-in:Admin User')
    })

    await act(async () => {
      mocks.getAuthStateChangeCallback()?.('TOKEN_REFRESHED', validSession)
      await Promise.resolve()
    })

    await waitFor(() => {
      expect(screen.getByTestId('auth-state')).toHaveTextContent('signed-in:Admin User')
    })
    expect(mocks.clearSupabaseStoredSession).not.toHaveBeenCalled()
  })

  it('does not remount protected content for a background token refresh', async () => {
    const states = []
    const validUser = {
      id: 'admin-user',
      email: 'admin@example.com',
      app_metadata: { role: 'admin' },
      user_metadata: { full_name: 'Admin User' },
    }
    const validSession = {
      access_token: 'fresh-token',
      user: validUser,
    }

    mocks.auth.getSession.mockResolvedValue({
      data: { session: validSession },
      error: null,
    })
    mocks.auth.getUser.mockResolvedValue({
      data: { user: validUser },
      error: null,
    })
    mocks.queryBuilder.maybeSingle.mockResolvedValue({
      data: {
        id: validUser.id,
        email: validUser.email,
        full_name: 'Admin User',
        role: 'admin',
        is_active: true,
      },
      error: null,
    })

    render(
      <AuthProvider>
        <StateRecorder states={states} />
      </AuthProvider>
    )

    await waitFor(() => {
      expect(states.at(-1)).toBe('signed-in:Admin User')
    })
    states.length = 0

    await act(async () => {
      mocks.getAuthStateChangeCallback()?.('TOKEN_REFRESHED', validSession)
      await Promise.resolve()
    })

    await waitFor(() => {
      expect(states.at(-1)).toBe('signed-in:Admin User')
    })
    expect(states).not.toContain('loading')
  })

  it('revalidates a stray sign-out event before clearing the current session', async () => {
    const validUser = {
      id: 'admin-user',
      email: 'admin@example.com',
      app_metadata: { role: 'admin' },
      user_metadata: { full_name: 'Admin User' },
    }
    const validSession = {
      access_token: 'fresh-token',
      user: validUser,
    }

    mocks.auth.getSession.mockResolvedValue({
      data: { session: validSession },
      error: null,
    })
    mocks.auth.getUser.mockResolvedValue({
      data: { user: validUser },
      error: null,
    })
    mocks.queryBuilder.maybeSingle.mockResolvedValue({
      data: {
        id: validUser.id,
        email: validUser.email,
        full_name: 'Admin User',
        role: 'admin',
        is_active: true,
      },
      error: null,
    })

    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>
    )

    await waitFor(() => {
      expect(screen.getByTestId('auth-state')).toHaveTextContent('signed-in:Admin User')
    })

    await act(async () => {
      mocks.getAuthStateChangeCallback()?.('SIGNED_OUT', null)
      await Promise.resolve()
    })

    await waitFor(() => {
      expect(screen.getByTestId('auth-state')).toHaveTextContent('signed-in:Admin User')
    })
    expect(mocks.clearSupabaseStoredSession).not.toHaveBeenCalled()
  })

  it('restores the stored session when INITIAL_SESSION is temporarily empty during bootstrap', async () => {
    const validUser = {
      id: 'admin-user',
      email: 'admin@example.com',
      app_metadata: { role: 'admin' },
      user_metadata: { full_name: 'Admin User' },
    }
    const validSession = {
      access_token: 'fresh-token',
      user: validUser,
    }

    let resolveBootstrapSession
    const bootstrapSessionPromise = new Promise((resolve) => {
      resolveBootstrapSession = resolve
    })

    mocks.auth.getSession
      .mockReturnValueOnce(bootstrapSessionPromise)
      .mockResolvedValueOnce({
        data: { session: validSession },
        error: null,
      })
      .mockResolvedValue({
        data: { session: validSession },
        error: null,
      })
    mocks.auth.getUser.mockResolvedValue({
      data: { user: validUser },
      error: null,
    })
    mocks.queryBuilder.maybeSingle.mockResolvedValue({
      data: {
        id: validUser.id,
        email: validUser.email,
        full_name: 'Admin User',
        role: 'admin',
        is_active: true,
      },
      error: null,
    })

    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>
    )

    await waitFor(() => {
      expect(mocks.auth.onAuthStateChange).toHaveBeenCalledTimes(1)
    })

    await act(async () => {
      mocks.getAuthStateChangeCallback()?.('INITIAL_SESSION', null)
      await Promise.resolve()
    })

    resolveBootstrapSession({
      data: { session: validSession },
      error: null,
    })

    await waitFor(() => {
      expect(screen.getByTestId('auth-state')).toHaveTextContent('signed-in:Admin User')
    })
    expect(mocks.clearSupabaseStoredSession).not.toHaveBeenCalled()
  })

  it('keeps password recovery sessions available for password updates without profile checks', async () => {
    const recoveryUser = {
      id: 'recovery-user',
      email: 'recovery@example.com',
      app_metadata: {},
      user_metadata: {},
    }
    const recoverySession = {
      access_token: 'recovery-token',
      user: recoveryUser,
    }

    mocks.auth.getSession.mockResolvedValue({
      data: { session: null },
      error: null,
    })

    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>
    )

    await waitFor(() => {
      expect(screen.getByTestId('auth-state')).toHaveTextContent('signed-out')
    })

    await act(async () => {
      mocks.getAuthStateChangeCallback()?.('PASSWORD_RECOVERY', recoverySession)
      await Promise.resolve()
    })

    await waitFor(() => {
      expect(screen.getByTestId('auth-state')).toHaveTextContent('signed-in:recovery@example.com')
    })
    expect(mocks.auth.getUser).not.toHaveBeenCalled()
    expect(mocks.queryBuilder.maybeSingle).not.toHaveBeenCalled()
    expect(mocks.auth.signOut).not.toHaveBeenCalled()
    expect(mocks.clearSupabaseStoredSession).not.toHaveBeenCalled()
  })

  it('does not run the staff-profile sign-in checks for the SIGNED_IN that a reset link triggers', async () => {
    window.history.replaceState({}, '', '/login?mode=recovery')
    const recoveryUser = { id: 'recovery-user', email: 'recovery@example.com', app_metadata: {}, user_metadata: {} }
    const recoverySession = { access_token: 'recovery-token', user: recoveryUser }

    mocks.auth.getSession.mockResolvedValue({ data: { session: null }, error: null })

    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>
    )

    await waitFor(() => {
      expect(screen.getByTestId('auth-state')).toHaveTextContent('signed-out')
    })

    await act(async () => {
      mocks.getAuthStateChangeCallback()?.('SIGNED_IN', recoverySession)
      await Promise.resolve()
    })

    await waitFor(() => {
      expect(screen.getByTestId('auth-state')).toHaveTextContent('signed-in:recovery@example.com')
    })
    expect(mocks.queryBuilder.maybeSingle).not.toHaveBeenCalled()
    expect(mocks.auth.signOut).not.toHaveBeenCalled()
    expect(mocks.clearSupabaseStoredSession).not.toHaveBeenCalled()
  })

  it('preserves a recovery session restored from the recovery redirect URL', async () => {
    window.history.replaceState({}, '', '/login?mode=recovery')
    const recoveryUser = {
      id: 'recovery-user',
      email: 'recovery@example.com',
      app_metadata: {},
      user_metadata: {},
    }
    const recoverySession = {
      access_token: 'recovery-token',
      user: recoveryUser,
    }

    mocks.auth.getSession.mockResolvedValue({
      data: { session: recoverySession },
      error: null,
    })

    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>
    )

    await waitFor(() => {
      expect(screen.getByTestId('auth-state')).toHaveTextContent('signed-in:recovery@example.com')
    })
    expect(mocks.auth.getUser).not.toHaveBeenCalled()
    expect(mocks.queryBuilder.maybeSingle).not.toHaveBeenCalled()
    expect(mocks.auth.signOut).not.toHaveBeenCalled()
    expect(mocks.clearSupabaseStoredSession).not.toHaveBeenCalled()
  })

  it('verifies a browser-independent recovery token opened on another device', async () => {
    window.history.replaceState(
      {},
      '',
      '/login?mode=recovery&type=recovery&token_hash=phone-recovery-token'
    )
    const recoveryUser = {
      id: 'phone-recovery-user',
      email: 'phone@example.com',
      app_metadata: {},
      user_metadata: {},
    }
    const recoverySession = {
      access_token: 'phone-recovery-session',
      user: recoveryUser,
    }
    mocks.auth.verifyOtp.mockResolvedValue({
      data: { session: recoverySession, user: recoveryUser },
      error: null,
    })

    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>
    )

    await waitFor(() => {
      expect(screen.getByTestId('auth-state')).toHaveTextContent('signed-in:phone@example.com')
    })
    expect(mocks.auth.verifyOtp).toHaveBeenCalledWith({
      token_hash: 'phone-recovery-token',
      type: 'recovery',
    })
    expect(mocks.auth.exchangeCodeForSession).not.toHaveBeenCalled()
    expect(mocks.auth.getUser).not.toHaveBeenCalled()
    expect(mocks.queryBuilder.maybeSingle).not.toHaveBeenCalled()
    expect(window.location.search).toBe('?mode=recovery')
  })

  it('clears an invalid browser-independent recovery token and shows a controlled error', async () => {
    window.history.replaceState(
      {},
      '',
      '/login?mode=recovery&type=recovery&token_hash=expired-phone-token'
    )
    mocks.auth.verifyOtp.mockResolvedValue({
      data: { session: null },
      error: { message: 'Token has expired or is invalid' },
    })
    mocks.auth.getSession.mockResolvedValue({ data: { session: null }, error: null })

    render(
      <AuthProvider>
        <Probe />
        <RecoveryErrorProbe />
      </AuthProvider>
    )

    await waitFor(() => {
      expect(screen.getByTestId('recovery-error-state')).toHaveTextContent(/expired or already been used/i)
    })
    expect(mocks.auth.verifyOtp).toHaveBeenCalledTimes(1)
    expect(mocks.auth.exchangeCodeForSession).not.toHaveBeenCalled()
    expect(window.location.search).toBe('?mode=recovery')
  })

  it('uses the PKCE session resolved by Supabase without exchanging the recovery code twice', async () => {
    window.history.replaceState({}, '', '/login?mode=recovery&code=recovery-code-123')
    const recoveryUser = {
      id: 'recovery-user',
      email: 'recovery@example.com',
      app_metadata: {},
      user_metadata: {},
    }
    const recoverySession = {
      access_token: 'recovery-token',
      user: recoveryUser,
    }

    mocks.auth.getSession.mockResolvedValue({
      data: { session: recoverySession },
      error: null,
    })

    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>
    )

    await waitFor(() => {
      expect(screen.getByTestId('auth-state')).toHaveTextContent('signed-in:recovery@example.com')
    })
    expect(mocks.auth.exchangeCodeForSession).not.toHaveBeenCalled()
    expect(mocks.auth.getUser).not.toHaveBeenCalled()
    expect(mocks.queryBuilder.maybeSingle).not.toHaveBeenCalled()
    expect(window.location.search).toBe('?mode=recovery')
  })

  it('surfaces a recovery error when Supabase cannot resolve the recovery code', async () => {
    window.history.replaceState({}, '', '/login?mode=recovery&code=recovery-code-456')

    mocks.auth.getSession.mockResolvedValue({
      data: { session: null },
      error: null,
    })

    render(
      <AuthProvider>
        <Probe />
        <RecoveryErrorProbe />
      </AuthProvider>
    )

    await waitFor(() => {
      expect(screen.getByTestId('auth-state')).toHaveTextContent('signed-out')
    })
    await waitFor(() => {
      expect(screen.getByTestId('recovery-error-state')).not.toHaveTextContent('none')
    })
    expect(screen.getByTestId('recovery-error-state')).toHaveTextContent(
      /could not be verified/i
    )
    expect(mocks.auth.exchangeCodeForSession).not.toHaveBeenCalled()
    // The failed code must not be left sitting in the URL for a retry loop.
    expect(window.location.search).toBe('?mode=recovery')
  })

  it('surfaces a recovery error when a legacy recovery redirect has no resolved session', async () => {
    window.history.replaceState({}, '', '/login?mode=recovery')
    mocks.auth.getSession.mockResolvedValue({
      data: { session: null },
      error: null,
    })

    render(
      <AuthProvider>
        <Probe />
        <RecoveryErrorProbe />
      </AuthProvider>
    )

    await waitFor(() => {
      expect(screen.getByTestId('recovery-error-state')).toHaveTextContent(
        /could not be verified/i
      )
    })
    expect(mocks.auth.verifyOtp).not.toHaveBeenCalled()
    expect(window.location.search).toBe('?mode=recovery')
  })

  describe('offline staff sign-in on an offline server', () => {
    const saveOfflineSignIn = (extra = {}) => window.localStorage.setItem(
      'healthflow_branch_user_session',
      JSON.stringify({
        token: 'invented-session', offline: true, role: 'cashier',
        expiresAt: Math.floor(Date.now() / 1000) + 3600,
        user: { id: 'test-cashier', email: 'cashier@example.test', fullName: 'Invented Cashier' },
        profile: { id: 'test-cashier', full_name: 'Invented Cashier', role: 'cashier', assigned_roles: ['cashier'] },
        ...extra,
      })
    )

    // A screen sends requests as soon as it appears, so it records the saved role at that very moment.
    const rolesSeenByFirstScreen = []
    const FirstScreen = () => {
      useEffect(() => {
        rolesSeenByFirstScreen.push(window.localStorage.getItem('healthflow.active-role.current'))
      }, [])
      return null
    }
    const SignedInScreen = () => {
      const { isAuthenticated, loading, role } = useAuth()
      if (loading) return <div data-testid="offline-state">loading</div>
      return (
        <div data-testid="offline-state">
          {isAuthenticated ? <>signed-in:{role}<FirstScreen /></> : 'signed-out'}
        </div>
      )
    }

    beforeEach(() => {
      rolesSeenByFirstScreen.length = 0
      mocks.auth.getSession.mockResolvedValue({ data: { session: null }, error: null })
    })

    it('stays signed in after a refresh, with its own role saved before the first screen asks for anything', async () => {
      saveOfflineSignIn()
      render(<AuthProvider><SignedInScreen /></AuthProvider>)

      await waitFor(() => expect(screen.getByTestId('offline-state')).toHaveTextContent('signed-in:cashier'))
      expect(rolesSeenByFirstScreen[0]).toBe('cashier')
      await waitFor(() => expect(window.localStorage.getItem('healthflow.active-role.current')).toBe('cashier'))
    })

    it.each([
      ['has expired', { expiresAt: Math.floor(Date.now() / 1000) - 60 }],
      ['was not an offline sign-in', { offline: false }],
    ])('is not restored when the saved sign-in %s', async (_reason, change) => {
      saveOfflineSignIn(change)
      render(<AuthProvider><SignedInScreen /></AuthProvider>)

      await waitFor(() => expect(screen.getByTestId('offline-state')).toHaveTextContent('signed-out'))
    })
  })
})
