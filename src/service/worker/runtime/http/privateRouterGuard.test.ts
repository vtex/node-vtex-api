import http from 'http'
import Koa from 'koa'
import Router from 'koa-router'

import { HeaderKeys } from '../../../../constants'
import { skipPrivateRoutesForPublicTraffic } from './privateRouterGuard'
import { routerFromPublicHttpHandlers } from './router'

const privateRouter = new Router().all('/:account/:workspace/_v/graphql', () => undefined)

const createGuard = (router = privateRouter) =>
  skipPrivateRoutesForPublicTraffic(router)

const buildCtx = (
  routeId?: string,
  path = '/store/master/_v/graphql',
  extra: Record<string, any> = {}
) => ({
  get: (key: string) =>
    key === HeaderKeys.COLOSSUS_ROUTE_ID ? routeId ?? '' : '',
  method: 'GET',
  request: { path },
  ...extra,
})

const get = (server: http.Server, path: string, headers: Record<string, string> = {}) =>
  new Promise<{ status?: number; body: string }>((resolve, reject) => {
    const { port } = server.address() as { port: number }
    http
      .get({ port, path, headers }, (res) => {
        let body = ''
        res.on('data', (chunk) => (body += chunk))
        res.on('end', () => resolve({ status: res.statusCode, body }))
      })
      .on('error', reject)
  })

describe('skipPrivateRoutesForPublicTraffic', () => {
  let incrementCounter: jest.Mock

  beforeEach(() => {
    incrementCounter = jest.fn()
    global.diagnosticsMetrics = { incrementCounter } as any
  })

  afterEach(() => {
    delete (global as any).diagnosticsMetrics
  })

  it('stops the chain and records the route match when public traffic targets a private route', async () => {
    const guard = createGuard()
    const next = jest.fn()
    const warn = jest.fn()
    const ctx = buildCtx('home', undefined, { vtex: { logger: { warn } } })

    await guard(ctx as any, next)

    expect(next).not.toHaveBeenCalled()
    expect(incrementCounter).toHaveBeenCalledWith(
      'http_private_route_matches_total',
      1,
      {
        method: 'GET',
        private_route: '/:account/:workspace/_v/graphql',
        route_id: 'home',
        route_type: 'public',
      }
    )
    expect(warn).toHaveBeenCalledWith({
      message: 'Public traffic matched a private route',
      method: 'GET',
      path: '/store/master/_v/graphql',
      privateRoute: '/:account/:workspace/_v/graphql',
      routeId: 'home',
    })
  })

  it('stops the chain without logging or counting when no private route matches', async () => {
    const guard = createGuard()
    const next = jest.fn()
    const warn = jest.fn()
    const ctx = buildCtx('home', '/some/public/page', { vtex: { logger: { warn } } })

    await guard(ctx as any, next)

    expect(next).not.toHaveBeenCalled()
    expect(warn).not.toHaveBeenCalled()
    expect(incrementCounter).not.toHaveBeenCalled()
  })

  it('continues when the header is absent', async () => {
    const guard = createGuard()
    const next = jest.fn()
    const warn = jest.fn()

    await guard(buildCtx(undefined, undefined, { vtex: { logger: { warn } } }) as any, next)

    expect(next).toHaveBeenCalledTimes(1)
    expect(warn).not.toHaveBeenCalled()
    expect(incrementCounter).not.toHaveBeenCalled()
  })

  it('continues when the header is an empty string', async () => {
    const guard = createGuard()
    const next = jest.fn()

    await guard(buildCtx('') as any, next)

    expect(next).toHaveBeenCalledTimes(1)
  })

  it('counts every match but logs once per public/private route pair', async () => {
    const guard = createGuard()
    const warn = jest.fn()
    const ctx = buildCtx('home', undefined, { vtex: { logger: { warn } } })

    await guard(ctx as any, jest.fn())
    await guard(ctx as any, jest.fn())

    expect(incrementCounter).toHaveBeenCalledTimes(2)
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it('logs each public route that matches the same private route', async () => {
    const guard = createGuard()
    const warn = jest.fn()

    await guard(buildCtx('home', undefined, { vtex: { logger: { warn } } }) as any, jest.fn())
    await guard(buildCtx('other', undefined, { vtex: { logger: { warn } } }) as any, jest.fn())

    expect(warn).toHaveBeenCalledTimes(2)
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ routeId: 'home' }))
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ routeId: 'other' }))
  })

  it('logs to the process output when the context logger is unavailable', async () => {
    const guard = createGuard()
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined)

    try {
      await guard(buildCtx('home') as any, jest.fn())

      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('"/store/master/_v/graphql"')
      )
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('"message":"Public traffic matched a private route"')
      )
    } finally {
      warn.mockRestore()
    }
  })

  it('never changes the response when the logger throws', async () => {
    const guard = createGuard()
    const consoleWarn = jest.spyOn(console, 'warn').mockImplementation(() => undefined)
    const ctx: any = buildCtx('home', undefined, {
      vtex: { logger: { warn: () => { throw new TypeError('boom') } } },
    })

    try {
      await expect(guard(ctx, jest.fn())).resolves.toBeUndefined()
      expect(ctx.status).toBeUndefined()
      expect(consoleWarn).toHaveBeenCalledWith(expect.stringContaining('"loggerErrorName":"TypeError"'))
    } finally {
      consoleWarn.mockRestore()
    }
  })

  it('never changes the response when the counter throws', async () => {
    const guard = createGuard()
    incrementCounter.mockImplementation(() => { throw new TypeError('boom') })
    const warn = jest.fn()
    const ctx: any = buildCtx('home', undefined, { vtex: { logger: { warn } } })

    await expect(guard(ctx, jest.fn())).resolves.toBeUndefined()
    expect(ctx.status).toBeUndefined()
    expect(warn).toHaveBeenCalledTimes(1)
  })

  describe('mounted between the public and private routers', () => {
    let server: http.Server
    let warn: jest.SpyInstance

    beforeAll(() => {
      const pvt = new Router().all('/:account/:workspace/_v/graphql', (ctx) => {
        ctx.body = 'private'
      })
      const app = new Koa()
      app.use(routerFromPublicHttpHandlers({
        home: {
          handler: async (ctx: any, next: () => Promise<void>) => {
            ctx.status = 200
            ctx.body = { ok: true }
            await next()
          },
          path: '/',
        },
        passthrough: {
          handler: (_: any, next: () => Promise<void>) => next(),
          path: '/_v/*path',
        },
      }) as any)
      app.use(skipPrivateRoutesForPublicTraffic(pvt) as any)
      app.use(pvt.routes())
      server = app.listen(0)
    })

    beforeEach(() => {
      warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined)
    })

    afterEach(() => warn.mockRestore())
    afterAll(() => server.close())

    it('keeps the response of a public handler that calls next()', async () => {
      const res = await get(server, '/', { [HeaderKeys.COLOSSUS_ROUTE_ID]: 'home' })

      expect(res.status).toBe(200)
      expect(JSON.parse(res.body)).toEqual({ ok: true })
      expect(warn).not.toHaveBeenCalled()
    })

    it('answers 404 to public traffic on a private path', async () => {
      const res = await get(server, '/store/master/_v/graphql', {
        [HeaderKeys.COLOSSUS_ROUTE_ID]: 'passthrough',
      })

      expect(res.status).toBe(404)
      expect(res.body).not.toContain('private')
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('"routeId":"passthrough"'))
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('"message":"Public traffic matched a private route"')
      )
    })

    it('serves the private route to internal traffic', async () => {
      const res = await get(server, '/store/master/_v/graphql')

      expect(res.status).toBe(200)
      expect(res.body).toBe('private')
    })
  })
})
