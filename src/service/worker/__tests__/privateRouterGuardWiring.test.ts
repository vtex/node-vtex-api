jest.mock('../../loaders', () => ({
  getService: () => ({ config: { routes: {}, clients: {} } }),
}))
jest.mock('../listeners', () => ({
  addProcessListeners: () => undefined,
  logger: { error: () => undefined, info: () => undefined, warn: () => undefined },
}))
jest.mock('../../tracing/TracerSingleton', () => ({
  TracerSingleton: { getTracer: () => ({}) },
}))
jest.mock('../../tracing/tracingMiddlewares', () => ({
  addTracingMiddleware: () => (ctx: any, next: any) => next(),
}))
jest.mock('@vtex/diagnostics-nodejs', () => ({
  Instrumentation: {
    Middlewares: {
      ContextMiddlewares: {
        Koa: { ContextPropagationMiddleware: () => (ctx: any, next: any) => next() },
      },
    },
  },
}))

import { startWorker } from '../index'
import { skipPrivateRoutesForPublicTraffic } from '../runtime/http/privateRouterGuard'

describe('startWorker wiring', () => {
  it('mounts the public-traffic guard immediately before the private router', () => {
    const app = startWorker({ workers: 1 } as any)
    const guardIndex = app.middleware.indexOf(
      skipPrivateRoutesForPublicTraffic as any
    )

    expect(guardIndex).toBeGreaterThan(-1)
    expect(guardIndex).toBe(app.middleware.length - 2)
  })
})