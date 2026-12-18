import { HeaderKeys } from '../../../../constants'
import { ServiceContext } from '../typings'

const logBlockedRequest = (ctx: ServiceContext, routeId: string) => {
  const payload = {
    message: 'Blocked public traffic from reaching the private router',
    method: ctx.method,
    path: ctx.request.path,
    routeId,
  }

  try {
    if (ctx.vtex?.logger) {
      ctx.vtex.logger.warn(payload)
    } else {
      console.warn(JSON.stringify(payload))
    }
  } catch (err) {
    // Logging must never change the response.
    console.warn(
      JSON.stringify({ ...payload, loggerErrorName: (err as Error)?.name })
    )
  }
}

/**
 * Public traffic routed by Colossus carries the X-Colossus-Route-Id header.
 * It must not reach private handlers, including the undocumented public
 * path /{account}/{workspace}/_v/graphql.
 *
 * A blocked request is answered with 404 on purpose: answering 403 would
 * confirm that the private route exists.
 */
export const skipPrivateRoutesForPublicTraffic = async (
  ctx: ServiceContext,
  next: () => Promise<void>
) => {
  const routeId = ctx.get(HeaderKeys.COLOSSUS_ROUTE_ID)
  if (!routeId) {
    await next()
    return
  }

  ctx.status = 404
  logBlockedRequest(ctx, routeId)
}
