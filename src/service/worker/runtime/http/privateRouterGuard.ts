import { COLOSSUS_ROUTE_ID_HEADER } from '../../../../constants'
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
  if (ctx.get(COLOSSUS_ROUTE_ID_HEADER)) {
    return
  }

  await next()
}