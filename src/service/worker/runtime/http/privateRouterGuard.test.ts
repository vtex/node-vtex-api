import http from 'http'
import Koa from 'koa'
import Router from 'koa-router'

import { HeaderKeys } from '../../../../constants'
import { skipPrivateRoutesForPublicTraffic } from './privateRouterGuard'
import { routerFromPublicHttpHandlers } from './router'

const privateRouter = new Router().all('/:account/:workspace/_v/graphql', () => undefined)
const guard = skipPrivateRoutesForPublicTraffic(privateRouter)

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
  it('stops the chain and logs when public traffic targets a private route', async () => {
    const next = jest.fn()
    const warn = jest.fn()
    const ctx = buildCtx('home', undefined, { vtex: { logger: { warn } } })

    await guard(ctx as any, next)

    expect(next).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledWith({
      message: 'Blocked public traffic from reaching the private router',
      method: 'GET',
      path: '/store/master/_v/graphql',
      routeId: 'home',
    })
  })

  it('stops the chain without logging when no private route matches', async () => {
    const next = jest.fn()
    const warn = jest.fn()
    const ctx = buildCtx('home', '/some/public/page', { vtex: { logger: { warn } } })

    await guard(ctx as any, next)

    expect(next).not.toHaveBeenCalled()
    expect(warn).not.toHaveBeenCalled()
  })

  it('continues when the header is absent', async () => {
    const next = jest.fn()
    const warn = jest.fn()

    await guard(buildCtx(undefined, undefined, { vtex: { logger: { warn } } }) as any, next)

    expect(next).toHaveBeenCalledTimes(1)
    expect(warn).not.toHaveBeenCalled()
  })

  it('continues when the header is an empty string', async () => {
    const next = jest.fn()

    await guard(buildCtx('') as any, next)

    expect(next).toHaveBeenCalledTimes(1)
  })

  it('logs to the process output when the context logger is unavailable', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined)

    try {
      await guard(buildCtx('home') as any, jest.fn())

      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('"/store/master/_v/graphql"')
      )
    } finally {
      warn.mockRestore()
    }
  })

  it('never changes the response when the logger throws', async () => {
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
    })

    it('serves the private route to internal traffic', async () => {
      const res = await get(server, '/store/master/_v/graphql')

      expect(res.status).toBe(200)
      expect(res.body).toBe('private')
    })
  })
})
