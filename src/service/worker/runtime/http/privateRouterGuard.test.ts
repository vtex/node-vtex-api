import { COLOSSUS_ROUTE_ID_HEADER } from '../../../../constants'
import { skipPrivateRoutesForPublicTraffic } from './privateRouterGuard'

const buildCtx = (routeId?: string) => ({
  get: (key: string) => (key === COLOSSUS_ROUTE_ID_HEADER ? routeId ?? '' : ''),
})

describe('skipPrivateRoutesForPublicTraffic', () => {
  it('skips private routes when the Colossus route id is present', async () => {
    const next = jest.fn()

    await skipPrivateRoutesForPublicTraffic(buildCtx('home') as any, next)

    expect(next).not.toHaveBeenCalled()
  })

  it('continues when the header is absent', async () => {
    const next = jest.fn()

    await skipPrivateRoutesForPublicTraffic(buildCtx() as any, next)

    expect(next).toHaveBeenCalledTimes(1)
  })

  it('continues when the header is an empty string', async () => {
    const next = jest.fn()

    await skipPrivateRoutesForPublicTraffic(buildCtx('') as any, next)

    expect(next).toHaveBeenCalledTimes(1)
  })
})