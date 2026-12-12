// Per-visitor limits for public actions (sign-up, customer orders), kept in the database by
// public.consume_public_rate_limit. If the limiter cannot be reached (for example the database
// update has not been applied yet) the request is allowed and the problem is logged, so a
// limiter fault never locks genuine customers out.
type RpcClient = {
  rpc: (name: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: unknown }>
}

const sha256Hex = async (value: string) => {
  const bytes = new TextEncoder().encode(value)
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

// The visitor's address as the platform reports it; the first entry is the original client.
export const getClientAddress = (request: Request) => {
  const forwarded = request.headers.get('cf-connecting-ip') || request.headers.get('x-forwarded-for') || ''
  return forwarded.split(',')[0].trim() || 'unknown'
}

export const isWithinRateLimit = async (
  client: RpcClient,
  bucket: string,
  key: string,
  max: number,
  windowSeconds: number,
) => {
  // No address to count against: do not lump every such visitor into one shared allowance.
  if (key === 'unknown') return true
  try {
    const { data, error } = await client.rpc('consume_public_rate_limit', {
      p_bucket: bucket,
      p_key_hash: await sha256Hex(`${bucket}:${key.trim().toLowerCase()}`),
      p_max: max,
      p_window_seconds: windowSeconds,
    })
    if (error) {
      console.error('rate limit unavailable:', error)
      return true
    }
    return data !== false
  } catch (error) {
    console.error('rate limit unavailable:', error)
    return true
  }
}

export const TOO_MANY_REQUESTS_MESSAGE = 'Too many attempts. Please wait a while and try again.'
