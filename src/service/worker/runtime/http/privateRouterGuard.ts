import Router from 'koa-router'

import { HeaderKeys } from '../../../../constants'
import { ServiceContext } from '../typings'

const PRIVATE_ROUTE_MATCHED_MESSAGE = 'Public traffic matched a private route'

const recordRouteMatch = (
  ctx: ServiceContext,
  routeId: string,
  privateRoute: string
) => {
  try {
    if (global.diagnosticsMetrics) {
      global.diagnosticsMetrics.incrementCounter(
        'http_private_route_matches_total',
        1,
        {
          method: ctx.method,
          private_route: privateRoute,
          route_id: routeId,
          route_type: 'public',
        }
      )
    }
  } catch {
    // Metrics must never change the response.
  }
}

const logRouteMatch = (
  ctx: ServiceContext,
  routeId: string,
  privateRoute: string
) => {
  const payload = {
    message: PRIVATE_ROUTE_MATCHED_MESSAGE,
    method: ctx.method,
    path: ctx.request.path,
    privateRoute,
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
 * Only requests that would have matched a private route are counted. Each
 * public/private route pair logs a route match once, so overlapping routes do
 * not flood the logs with a warning per request; the counter keeps the volume.
 */
export const skipPrivateRoutesForPublicTraffic = (privateRouter: Router) => {
  const loggedMatches = new Set<string>()

  return async (ctx: ServiceContext, next: () => Promise<void>) => {
    const routeId = ctx.get(HeaderKeys.COLOSSUS_ROUTE_ID)
    if (!routeId) {
      await next()
      return
    }

    const match = privateRouter.match(ctx.request.path, ctx.method)
    if (!match.route || !match.pathAndMethod.length) {
      return
    }

    const privateRoute = match.pathAndMethod[0].path
    recordRouteMatch(ctx, routeId, privateRoute)

    const matchKey = `${routeId}:${privateRoute}`
    if (!loggedMatches.has(matchKey)) {
      loggedMatches.add(matchKey)
      logRouteMatch(ctx, routeId, privateRoute)
    }
  }
}