import Router from 'koa-router'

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
 * A request with the header can reach this guard after a public handler has
 * already answered it (the handler called `next()`), so the guard never
 * touches the response: it only stops the chain. When nothing answered, Koa
 * replies 404, which does not confirm that the private route exists.
 *
 * Only requests that would have matched a private route are logged, so the
 * log records real attempts instead of every public handler calling `next()`.
 */
export const skipPrivateRoutesForPublicTraffic = (privateRouter: Router) =>
  async (ctx: ServiceContext, next: () => Promise<void>) => {
    const routeId = ctx.get(HeaderKeys.COLOSSUS_ROUTE_ID)
    if (!routeId) {
      await next()
      return
    }

    if (privateRouter.match(ctx.request.path, ctx.method).route) {
      logBlockedRequest(ctx, routeId)
    }
  }
