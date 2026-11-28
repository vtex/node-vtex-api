import { AuthenticationError } from 'apollo-server-errors'

export const VTEX_ID_COOKIE_KEY = 'VtexIdclientAutCookie'

export const AUTH_TOKEN_SOURCE_POLICY_ENV = 'VTEX_IO_AUTH_TOKEN_SOURCE_POLICY'

export type AuthTokenSourcePolicy = 'any' | 'cookie' | 'private-header'

interface IdentityTokenContext {
  cookies: {
    get: (name: string) => string | undefined
  }
  get: (name: string) => string
  vtex?: {
    route?: {
      type?: string
    }
  }
}

interface ReadIdentityTokenOptions {
  headerByDefault?: boolean
  name?: string
  throwOnConflict?: boolean
}

export const authTokenSourcePolicy = (): AuthTokenSourcePolicy => {
  const policy = process.env[AUTH_TOKEN_SOURCE_POLICY_ENV]
  return policy === 'cookie' || policy === 'private-header' ? policy : 'any'
}

const headerToken = (ctx: IdentityTokenContext, name: string): string | undefined => ctx.get(name) || undefined

export const readIdentityToken = (
  ctx: IdentityTokenContext,
  options: ReadIdentityTokenOptions = {}
): string | undefined => {
  const { headerByDefault = false, name = VTEX_ID_COOKIE_KEY, throwOnConflict = false } = options
  const cookie = ctx.cookies.get(name) || undefined
  const header = headerToken(ctx, name)
  const policy = authTokenSourcePolicy()

  if (policy === 'any') {
    return cookie || (headerByDefault ? header : undefined)
  }

  if (cookie && header && cookie !== header && throwOnConflict) {
    throw new AuthenticationError('Conflicting VtexIdclientAutCookie cookie and header.')
  }

  if (policy === 'cookie') {
    return cookie
  }

  return cookie || (ctx.vtex?.route?.type === 'private' ? header : undefined)
}