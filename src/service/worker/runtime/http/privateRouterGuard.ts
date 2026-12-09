import { HeaderKeys } from '../../../../constants'
import { ServiceContext } from '../typings'

/**
 * Public traffic routed by Colossus carries the X-Colossus-Route-Id header.
 * It must not reach private handlers, including the undocumented public
 * path /{account}/{workspace}/_v/graphql.
 */
export const skipPrivateRoutesForPublicTraffic = async (
  ctx: ServiceContext,
  next: () => Promise<void>
) => {
  if (ctx.get(HeaderKeys.COLOSSUS_ROUTE_ID)) {
    return
  }

  await next()
}