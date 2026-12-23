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

import http from 'http'
import Koa from 'koa'

import { HeaderKeys } from '../../../constants'
import { startWorker } from '../index'

const get = (server: http.Server, path: string, headers: Record<string, string> = {}) =>
  new Promise<number | undefined>((resolve, reject) => {
    const { port } = server.address() as { port: number }
    http
      .get({ port, path, headers }, (res) => {
        res.resume()
        res.on('end', () => resolve(res.statusCode))
      })
      .on('error', reject)
  })

describe('startWorker wiring', () => {
  let server: http.Server
  let warn: jest.SpyInstance

  beforeAll(() => {
    // Mount only the last two middlewares (guard + private router) as wired by
    // startWorker, skipping the observability stack mounted before them.
    const app = startWorker({ workers: 1 } as any)
    const tail = new Koa()
    app.middleware.slice(-2).forEach((mw) => tail.use(mw))
    server = tail.listen(0)
  })

  beforeEach(() => {
    warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined)
  })

  afterEach(() => warn.mockRestore())
  afterAll(() => server.close())

  it('serves private runtime routes to internal traffic', async () => {
    expect(await get(server, '/healthcheck')).toBe(200)
  })

  it('blocks public traffic before the private router', async () => {
    expect(await get(server, '/healthcheck', { [HeaderKeys.COLOSSUS_ROUTE_ID]: 'home' })).toBe(404)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"path":"/healthcheck"'))
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('"message":"Public traffic matched a private route"')
    )
  })
})
