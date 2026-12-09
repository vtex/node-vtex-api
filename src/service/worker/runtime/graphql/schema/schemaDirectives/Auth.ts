import { AuthenticationError, ForbiddenError, UserInputError } from 'apollo-server-errors'
import axios from 'axios'
import { defaultFieldResolver, GraphQLField } from 'graphql'
import { SchemaDirectiveVisitor } from 'graphql-tools'

import { ServiceContext } from '../../../typings'
import { readIdentityToken } from '../../../utils/authTokenSource'

interface AuthDirectiveArgs {
  readonly productCode: string
  readonly resourceCode: string
  readonly scope: 'PRIVATE' | 'PUBLIC'
}

interface VtexIdParsedToken {
  user: string
  account: string
}

const ACCOUNT_PATTERN = /^[a-z0-9][a-z0-9-]*$/
const CONTROL_CHARACTER_PATTERN = /[\u0000-\u001f\u007f]/
const PATH_SEPARATOR_PATTERN = /[/\\?#]/

const isValidAccount = (account: unknown): account is string =>
  typeof account === 'string' && ACCOUNT_PATTERN.test(account)

const decodePathSegment = (value: string): string => {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

const isValidPathSegment = (value: unknown): value is string => {
  if (typeof value !== 'string' || value.length === 0) {
    return false
  }
  return [value, decodePathSegment(value)].every(candidate =>
    candidate !== '.' &&
    candidate !== '..' &&
    !PATH_SEPARATOR_PATTERN.test(candidate) &&
    !CONTROL_CHARACTER_PATTERN.test(candidate) &&
    candidate === candidate.trim()
  )
}

type PathSegmentError = new (message: string) => Error

const assertPathSegment = (name: string, value: unknown, errorType: PathSegmentError): string => {
  if (!isValidPathSegment(value)) {
    throw new errorType(`Invalid ${name}.`)
  }
  return value
}

async function parseIdToken(authToken: string, vtexIdToken: string): Promise<VtexIdParsedToken | void> {
  const url = `vtexid.vtex.com.br/api/vtexid/pub/authenticated/user?authToken=${encodeURIComponent(vtexIdToken)}`
  const req = await axios.request({
    headers: {
      'Accept': 'application/json',
      'Proxy-Authorization': authToken,
      'X-VTEX-Proxy-To': `https://${url}`,
    },
    method: 'get',
    url: `http://${url}`,
  })
  if (!req.data || typeof req.data !== 'object' || Array.isArray(req.data)) {
    return undefined
  }
  const { account, user } = req.data as { account?: unknown, user?: unknown }
  if (!isValidAccount(account) || typeof user !== 'string' || user.length === 0) {
    return undefined
  }
  return { account, user }
}

async function getUserCanAccessResource (authToken: string, account: string, userEmail: string, productCode: string, resourceCode: string): Promise<boolean> {
  const url = `http://${account}.vtexcommercestable.com.br/api/license-manager/pvt/accounts/${encodeURIComponent(account)}/products/${encodeURIComponent(productCode)}/logins/${encodeURIComponent(userEmail)}/resources/${encodeURIComponent(resourceCode)}/granted`
  const req = await axios.request({
    headers: {
      'Authorization': authToken,
    },
    method: 'get',
    url,
  })
  return req.data === true
}

async function auth (ctx: ServiceContext, authArgs: AuthDirectiveArgs): Promise<void> {
  const account = ctx.vtex.account
  if (!isValidAccount(account)) {
    throw new AuthenticationError('Invalid account.')
  }

  const vtexIdToken = readIdentityToken(ctx, { headerByDefault: true, throwOnConflict: true })
  if (!vtexIdToken) {
    throw new AuthenticationError('VtexIdclientAutCookie not found.')
  }

  const parsedToken = await parseIdToken(ctx.vtex.authToken, vtexIdToken)
  if (!parsedToken || parsedToken.account !== account) {
    throw new AuthenticationError('Could not find user specified by VtexIdclientAutCookie.')
  }

  const userEmail = assertPathSegment('user', parsedToken.user, AuthenticationError)
  const productCode = assertPathSegment('productCode', authArgs.productCode, UserInputError)
  const resourceCode = assertPathSegment('resourceCode', authArgs.resourceCode, UserInputError)

  const userCanAccessResource = await getUserCanAccessResource(
    ctx.vtex.authToken,
    account,
    userEmail,
    productCode,
    resourceCode
  )
  if (!userCanAccessResource) {
    throw new ForbiddenError('User indicated by VtexIdclientAutCookie is not authorized to access the indicated resource.')
  }
}

function parseArgs (authArgs: AuthDirectiveArgs): AuthDirectiveArgs {
  if (authArgs.scope === 'PUBLIC') {
    return authArgs
  }

  if (!authArgs.productCode || !authArgs.resourceCode) {
    throw new UserInputError('Invalid auth schema directive args. Usage: @auth(scope: IOAuthScope, productCode: String, resourceCode: String).')
  }
  return authArgs
}

export class Auth extends SchemaDirectiveVisitor {
  public visitFieldDefinition (field: GraphQLField<any, any>) {
    const {resolve = defaultFieldResolver} = field
    field.resolve = async (root, args, ctx, info) => {
      const authArgs = parseArgs(this.args as AuthDirectiveArgs)
      if (!authArgs.scope || authArgs.scope === 'PRIVATE') {
        await auth(ctx, authArgs)
      }
      return resolve(root, args, ctx, info)
    }
  }
}

export const authDirectiveTypeDefs = `

enum IOAuthScope {
  PUBLIC
  PRIVATE
}

directive @auth(
  scope: IOAuthScope
  productCode: String
  resourceCode: String
) on FIELD_DEFINITION
`
