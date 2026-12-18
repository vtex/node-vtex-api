import { HeaderKeys } from '../../../../constants'
import { skipPrivateRoutesForPublicTraffic } from './privateRouterGuard'

const buildCtx = (routeId?: string, extra: Record<string, any> = {}) => ({
  get: (key: string) =>
    key === HeaderKeys.COLOSSUS_ROUTE_ID ? routeId ?? '' : '',
  method: 'GET',
  request: { path: '/_v/graphql' },
  status: 200,
  ...extra,
})

describe('skipPrivateRoutesForPublicTraffic', () => {
  it('skips private routes when the Colossus route id is present', async () => {
    const next = jest.fn()
    const warn = jest.fn()
    const ctx = buildCtx('home', { vtex: { logger: { warn } } })

    await skipPrivateRoutesForPublicTraffic(ctx as any, next)

    expect(next).not.toHaveBeenCalled()
    expect(ctx.status).toBe(404)
    expect(warn).toHaveBeenCalledWith({
      message: 'Blocked public traffic from reaching the private router',
      method: 'GET',
      path: '/_v/graphql',
      routeId: 'home',
    })
  })

  it('continues when the header is absent', async () => {
    const next = jest.fn()
    const warn = jest.fn()
    const ctx = buildCtx(undefined, { vtex: { logger: { warn } } })

    await skipPrivateRoutesForPublicTraffic(ctx as any, next)

    expect(next).toHaveBeenCalledTimes(1)
    expect(warn).not.toHaveBeenCalled()
    expect(ctx.status).toBe(200)
  })

  it('continues when the header is an empty string', async () => {
    const next = jest.fn()

    await skipPrivateRoutesForPublicTraffic(buildCtx('') as any, next)

    expect(next).toHaveBeenCalledTimes(1)
  })

  it('logs to the process output when the context logger is unavailable', async () => {
    const next = jest.fn()
    const warn = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined)

    try {
      await skipPrivateRoutesForPublicTraffic(buildCtx('home') as any, next)

      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('"/_v/graphql"')
      )
    } finally {
      warn.mockRestore()
    }
  })
})
