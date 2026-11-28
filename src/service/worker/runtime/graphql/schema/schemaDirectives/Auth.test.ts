import { AuthenticationError, ForbiddenError, UserInputError } from 'apollo-server-errors'
import axios from 'axios'
import { graphql } from 'graphql'
import { makeExecutableSchema } from 'graphql-tools'
import { URL } from 'url'

import { authTokens } from '../../../http/middlewares/authTokens'
import { RESPONSE_SANITIZER_SWITCH, sanitizeResponse } from '../../../http/middlewares/sanitizeResponse'
import { redactErrorBody } from '../../../utils/redactErrorBody'
import { Auth, authDirectiveTypeDefs } from './Auth'

const ACCOUNT = 'acme'
const USER = 'user@example.com'
const TOKEN = 'vtex-id-token+a/b&c#d'
const COOKIE_KEY = 'VtexIdclientAutCookie'
const POLICY_ENV = 'VTEX_IO_AUTH_TOKEN_SOURCE_POLICY'
const APP_TOKEN = 'app-token-0123456789abcdef'
const ADMIN_TOKEN = 'admin-token-0123456789abcdef'
const STORE_TOKEN = 'store-token-0123456789abcdef'

interface RequestConfig {
  [key: string]: any
  url: string
}

const schemaFor = (productCode = 'product', resourceCode = 'resource') =>
  makeExecutableSchema({
    resolvers: {
      Query: {
        privateField: () => 'private',
        publicField: () => 'public',
      },
    },
    schemaDirectives: { auth: Auth },
    typeDefs: `
      ${authDirectiveTypeDefs}
      type Query {
        privateField: String @auth(scope: PRIVATE, productCode: "${productCode}", resourceCode: "${resourceCode}")
        publicField: String @auth(scope: PUBLIC)
      }
    `,
  })

const defaultSchema = schemaFor()

type Headers = Record<string, string>

const contextFor = (options: {
  account?: string
  cookies?: Headers
  headers?: Headers
  routeType?: string
} = {}) => {
  const cookies = options.cookies ?? { [COOKIE_KEY]: TOKEN }
  const headers = options.headers ?? {}

  return {
    cookies: { get: (name: string) => cookies[name] },
    get: (name: string) => headers[name] ?? '',
    vtex: {
      account: options.account ?? ACCOUNT,
      authToken: APP_TOKEN,
      route: { id: 'graphql', params: {}, type: options.routeType ?? 'private' },
    },
  } as any
}

let requests: RequestConfig[]
let vtexIdData: any
let lmData: any

const run = (ctx: any, query = '{ privateField }', schema = defaultSchema) => graphql(schema, query, null, ctx)

const lmRequests = () => requests.filter(request => request.url.includes('vtexcommercestable.com.br'))

const expectDenied = async (result: any, errorType: any) => {
  expect(result.errors).toBeDefined()
  expect(result.errors[0].originalError).toBeInstanceOf(errorType)
}

beforeEach(() => {
  requests = []
  vtexIdData = { account: ACCOUNT, user: USER }
  lmData = true
  delete process.env[POLICY_ENV]
  delete process.env[RESPONSE_SANITIZER_SWITCH]

  jest.spyOn(axios, 'request').mockImplementation((config: any) => {
    const request = config as RequestConfig
    requests.push(request)

    if (request.url.includes('vtexid.vtex.com.br')) {
      return Promise.resolve({ data: vtexIdData, status: 200 }) as any
    }
    if (request.url.includes('vtexcommercestable.com.br')) {
      return Promise.resolve({ data: lmData, status: 200 }) as any
    }
    return Promise.reject(new Error(`unexpected url: ${request.url}`)) as any
  })
})

afterEach(() => {
  delete process.env[POLICY_ENV]
  delete process.env[RESPONSE_SANITIZER_SWITCH]
  jest.restoreAllMocks()
})

describe('@auth account validation', () => {
  it.each(['evil.com@acme', 'acme:443', 'acme.com', '../acme', 'acme/evil', ''])(
    'refuses account %p before any request',
    async account => {
      const result = await run(contextFor({ account }))

      await expectDenied(result, AuthenticationError)
      expect(requests).toHaveLength(0)
    }
  )
})

describe('@auth path segment validation', () => {
  it.each(['.', '..', '%2E%2E', '%2e%2e', 'a/b', 'a?b', 'a#b', 'a\\b', 'a\u0000b', ' user@example.com'])(
    'refuses user %p before the license manager request',
    async user => {
      vtexIdData = { account: ACCOUNT, user }

      const result = await run(contextFor())

      await expectDenied(result, AuthenticationError)
      expect(lmRequests()).toHaveLength(0)
    }
  )

  it.each(['.', '..', '%2E%2E'])('refuses productCode %p before the license manager request', async productCode => {
    const result = await run(contextFor(), '{ privateField }', schemaFor(productCode))

    await expectDenied(result, UserInputError)
    expect(lmRequests()).toHaveLength(0)
  })

  it.each(['.', '..', '%2E%2E'])('refuses resourceCode %p before the license manager request', async resourceCode => {
    const result = await run(contextFor(), '{ privateField }', schemaFor('product', resourceCode))

    await expectDenied(result, UserInputError)
    expect(lmRequests()).toHaveLength(0)
  })
})

describe('@auth license manager answer', () => {
  it.each([
    ['string true', 'true'],
    ['empty object', {}],
    ['number one', 1],
    ['html', '<html>true</html>'],
  ])('refuses %s instead of the boolean true', async (label, lm) => {
    lmData = lm

    const result = await run(contextFor())

    await expectDenied(result, ForbiddenError)
  })
})

describe('@auth VTEX ID answer', () => {
  it.each([
    ['no user', { account: ACCOUNT }],
    ['non-string user', { account: ACCOUNT, user: 123 }],
    ['different account', { account: 'other', user: USER }],
    ['invalid account format', { account: 'ACME', user: USER }],
    ['empty account', { account: '', user: USER }],
    ['array', []],
    ['string', 'true'],
  ])('refuses %s', async (label, data) => {
    vtexIdData = data

    const result = await run(contextFor())

    await expectDenied(result, AuthenticationError)
    expect(lmRequests()).toHaveLength(0)
  })

  it('refuses an empty account in the context', async () => {
    const result = await run(contextFor({ account: '' }))

    await expectDenied(result, AuthenticationError)
    expect(requests).toHaveLength(0)
  })
})

describe('@auth identity source guard', () => {
  it('refuses a cookie that differs from the header', async () => {
    process.env[POLICY_ENV] = 'cookie'
    const ctx = contextFor({
      cookies: { [COOKIE_KEY]: TOKEN },
      headers: { [COOKIE_KEY]: 'a-different-token-value' },
    })

    const result = await run(ctx)

    await expectDenied(result, AuthenticationError)
    expect(requests).toHaveLength(0)
  })

  it('refuses a header-only token under the cookie policy', async () => {
    process.env[POLICY_ENV] = 'cookie'
    const ctx = contextFor({ cookies: {}, headers: { [COOKIE_KEY]: TOKEN } })

    const result = await run(ctx)

    await expectDenied(result, AuthenticationError)
    expect(requests).toHaveLength(0)
  })

  it('allows a header-only token on a private route under the private-header policy', async () => {
    process.env[POLICY_ENV] = 'private-header'
    const ctx = contextFor({ cookies: {}, headers: { [COOKIE_KEY]: TOKEN }, routeType: 'private' })

    const result = await run(ctx)

    expect(result.errors).toBeUndefined()
    expect(result.data).toEqual({ privateField: 'private' })
  })

  it('refuses a header-only token on a public route under the private-header policy', async () => {
    process.env[POLICY_ENV] = 'private-header'
    const ctx = contextFor({ cookies: {}, headers: { [COOKIE_KEY]: TOKEN }, routeType: 'public' })

    const result = await run(ctx)

    await expectDenied(result, AuthenticationError)
    expect(requests).toHaveLength(0)
  })
})

describe('@auth legitimate requests', () => {
  it('encodes the token in the VTEX ID query and keeps the account in the license manager host', async () => {
    const result = await run(contextFor())

    expect(result.errors).toBeUndefined()
    expect(result.data).toEqual({ privateField: 'private' })

    const vtexIdUrl = new URL(requests[0].url)
    expect(vtexIdUrl.hostname).toBe('vtexid.vtex.com.br')
    expect(vtexIdUrl.searchParams.get('authToken')).toBe(TOKEN)
    expect(vtexIdUrl.searchParams.get('c')).toBeNull()

    const lmUrl = new URL(requests[1].url)
    expect(lmUrl.hostname).toBe(`${ACCOUNT}.vtexcommercestable.com.br`)
    expect(lmUrl.pathname).toBe(
      `/api/license-manager/pvt/accounts/${ACCOUNT}/products/product/logins/${encodeURIComponent(USER)}/resources/resource/granted`
    )
  })

  it('encodes a user with a malformed escape instead of letting it change the path', async () => {
    const user = 'user%ZZ@example.com'
    vtexIdData = { account: ACCOUNT, user }

    const result = await run(contextFor())

    expect(result.errors).toBeUndefined()
    expect(new URL(requests[1].url).pathname).toBe(
      `/api/license-manager/pvt/accounts/${ACCOUNT}/products/product/logins/${encodeURIComponent(user)}/resources/resource/granted`
    )
  })

  it('authenticates a header-only token when the guard is off', async () => {
    const result = await run(contextFor({ cookies: {}, headers: { [COOKIE_KEY]: TOKEN } }))

    expect(result.errors).toBeUndefined()
    expect(result.data).toEqual({ privateField: 'private' })
    expect(requests).toHaveLength(2)
  })

  it('does not call VTEX ID or the license manager for a public field', async () => {
    const result = await run(contextFor({ cookies: {} }), '{ publicField }')

    expect(result.errors).toBeUndefined()
    expect(result.data).toEqual({ publicField: 'public' })
    expect(requests).toHaveLength(0)
  })
})

describe('identity tokens kept for the rest of the pipeline', () => {
  const tokenContext = (cookies: Headers, headers: Headers = {}, routeType = 'private') =>
    ({
      cookies: { get: (name: string) => cookies[name] },
      get: (name: string) => headers[name] ?? '',
      vtex: { account: ACCOUNT, route: { type: routeType } },
    } as any)

  it('fills the admin and store user tokens from the cookies', async () => {
    const ctx = tokenContext({ [COOKIE_KEY]: ADMIN_TOKEN, [`${COOKIE_KEY}_${ACCOUNT}`]: STORE_TOKEN })

    await authTokens(ctx, async () => undefined)

    expect(ctx.vtex.adminUserAuthToken).toBe(ADMIN_TOKEN)
    expect(ctx.vtex.storeUserAuthToken).toBe(STORE_TOKEN)
  })

  it('does not take the admin token from the header by default', async () => {
    const ctx = tokenContext({}, { [COOKIE_KEY]: ADMIN_TOKEN })

    await authTokens(ctx, async () => undefined)

    expect(ctx.vtex.adminUserAuthToken).toBeUndefined()
  })

  it('takes the admin token from the header on a private route when the guard allows it', async () => {
    process.env[POLICY_ENV] = 'private-header'
    const ctx = tokenContext({}, { [COOKIE_KEY]: ADMIN_TOKEN })

    await authTokens(ctx, async () => undefined)

    expect(ctx.vtex.adminUserAuthToken).toBe(ADMIN_TOKEN)
  })

  it('redactErrorBody replaces the request identity tokens', () => {
    const vtex = {
      adminUserAuthToken: ADMIN_TOKEN,
      authToken: APP_TOKEN,
      logger: { warn: jest.fn() },
      storeUserAuthToken: STORE_TOKEN,
    } as any

    expect(redactErrorBody({ message: `${APP_TOKEN} ${ADMIN_TOKEN} ${STORE_TOKEN}` }, vtex)).toEqual({
      message: '[Redacted] [Redacted] [Redacted]',
    })
  })

  it('sanitizeResponse still redacts the request identity tokens', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation()
    const ctx: any = {
      body: `${APP_TOKEN} ${ADMIN_TOKEN} ${STORE_TOKEN}`,
      status: 200,
      vtex: {
        adminUserAuthToken: ADMIN_TOKEN,
        authToken: APP_TOKEN,
        route: { id: 'graphql' },
        storeUserAuthToken: STORE_TOKEN,
      },
    }

    await sanitizeResponse(ctx, async () => undefined)

    expect(ctx.body).toBe('[Redacted] [Redacted] [Redacted]')
    warn.mockRestore()
  })
})