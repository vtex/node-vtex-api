import { IOClients } from '../../../../../clients/IOClients'
import { ParamsContext, RecorderState, ServiceContext } from '../../typings'
import { readIdentityToken, VTEX_ID_COOKIE_KEY } from '../../utils/authTokenSource'

const JANUS_ENV_COOKIE_KEY = 'vtex-commerce-env'

export async function authTokens <
  T extends IOClients,
  U extends RecorderState,
  V extends ParamsContext
> (ctx: ServiceContext<T, U, V>, next: () => Promise<void>) {
  const { vtex: { account } } = ctx

  ctx.vtex.adminUserAuthToken = readIdentityToken(ctx)
  ctx.vtex.storeUserAuthToken = readIdentityToken(ctx, { name: `${VTEX_ID_COOKIE_KEY}_${account}` })
  ctx.vtex.janusEnv = ctx.cookies.get(JANUS_ENV_COOKIE_KEY)

  await next()
}
