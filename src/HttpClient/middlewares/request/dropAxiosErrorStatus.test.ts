import { AxiosError } from 'axios'

import { dropAxiosErrorStatus } from './dropAxiosErrorStatus'

describe('dropAxiosErrorStatus', () => {
  const axiosError = () =>
    new AxiosError('Request failed', 'ERR_BAD_REQUEST', undefined, undefined, {
      config: {} as any,
      data: 'bad request',
      headers: {},
      status: 400,
      statusText: 'Bad Request',
    })

  it('removes the status of an axios error and keeps response.status', () => {
    const err = axiosError()
    expect(err.status).toBe(400)

    const result = dropAxiosErrorStatus(err)

    expect(result).toBe(err)
    expect(err.status).toBeUndefined()
    expect(err.response?.status).toBe(400)
  })

  it('keeps the status of an error that is not an axios error', () => {
    const err = Object.assign(new Error('custom'), { status: 502 })
    expect(dropAxiosErrorStatus(err).status).toBe(502)
  })

  it('returns values that are not objects as they are', () => {
    expect(dropAxiosErrorStatus(undefined)).toBeUndefined()
    expect(dropAxiosErrorStatus(null)).toBeNull()
    expect(dropAxiosErrorStatus('boom')).toBe('boom')
  })

  it('returns a frozen axios error as it is, without throwing', () => {
    const err = Object.freeze(axiosError())
    expect(() => dropAxiosErrorStatus(err)).not.toThrow()
    expect(dropAxiosErrorStatus(err)).toBe(err)
  })
})
