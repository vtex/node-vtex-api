/**
 * @jest-environment node
 */
import { createServer, Server } from 'http'
import * as jaegerClient from 'jaeger-client'
import { AddressInfo } from 'net'

import { HttpClient } from '../../HttpClient'
import { Logger } from '../../service/logger/logger'
import { UserLandTracer } from '../UserLandTracer'
import { isReportingError, writeErrorReport } from './reportingScope'

const listen = (server: Server) =>
  new Promise<string>(resolve => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)))
const close = (server: Server) => new Promise<void>(resolve => server.close(() => resolve()))
const outcome = (request: Promise<unknown>) => request.then(() => 'fulfilled', () => 'rejected')
const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

// A logger that stores its logs with a request, as some apps do after replacing `ctx.vtex.logger`.
// The store refuses every write, so each log it tries to save is itself a failed request.
const MAX_LOGS = 25

type Entry = Record<string, any>

describe('error reports written to a logger that makes requests', () => {
  let upstream: Server
  let baseURL: string
  let received: number
  let reported: Array<Entry>
  let refusedWrites: Array<Entry>

  // Every trace is sampled, and the spans stay in memory. The typings of jaeger-client leave the
  // in-memory reporter and `close` out.
  const spans = new (jaegerClient as any).InMemoryReporter()
  const jaeger = jaegerClient.initTracer(
    { serviceName: 'reporting-scope-test', sampler: { type: 'const', param: 1 } },
    { reporter: spans }
  )

  beforeAll(async () => {
    upstream = createServer((req, res) => {
      received++
      req.resume()
      req.on('end', () => {
        if (req.url?.startsWith('/ok')) {
          res.statusCode = 200
          res.setHeader('content-type', 'application/json')
          res.end('{}')
          return
        }
        res.statusCode = 403
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify({ code: 'Forbidden', message: 'cannot perform action POST' }))
      })
    })
    baseURL = await listen(upstream)
  })

  afterAll(async () => {
    await close(upstream)
    ;(jaeger as any).close()
  })

  beforeEach(() => {
    received = 0
    reported = []
    refusedWrites = []
  })

  // Waits until the upstream stops receiving requests.
  const settle = async () => {
    let seen = -1
    while (seen !== received) {
      seen = received
      await sleep(100)
    }
  }

  // An HttpClient on a sampled trace, as the runtime builds it for one request of an app.
  const clientOnSampledTrace = (
    makeLogger: (client: () => HttpClient) => { error: (log: any) => void; warn?: (log: any) => void },
    options: { concurrency?: number; memoryCache?: any } = {}
  ) => {
    const span = jaeger.startSpan('incoming-request')
    const tracer = new UserLandTracer(jaeger, span)
    tracer.lockFallbackSpan()
    const context: any = {
      account: 'acme',
      authToken: 'fake-token',
      operationId: 'operation-id',
      production: true,
      region: 'aws-us-east-1',
      requestId: 'request-id',
      tracer,
      userAgent: 'acme.app@0.0.0',
      workspace: 'master',
    }
    let client: HttpClient
    context.logger = makeLogger(() => client)
    client = new HttpClient({ ...context, baseURL, retries: 0, timeout: 5000, ...options })
    return client
  }

  const storingLogger = (client: () => HttpClient) => ({
    error: (log: any) => {
      reported.push(log)
      if (reported.length >= MAX_LOGS) {
        return
      }
      // Not awaited by the app; caught here only so the test sees the rejection.
      client().post('/logs', { message: JSON.stringify(log) }).catch(err => refusedWrites.push(err))
    },
  })

  it('does not report the failure of a request the logger made to store a report', async () => {
    const client = clientOnSampledTrace(storingLogger)

    await expect(client.post('/documents', { name: 'value' })).rejects.toThrow('Request failed with status code 403')
    await settle()

    // The failed request of the app, and the one request the logger made to store its report.
    expect(received).toBe(2)
    expect(reported).toHaveLength(1)
    expect(reported[0].message).toBe('Request failed with status code 403')
    // The request of the logger still rejects to the logger.
    expect(refusedWrites).toHaveLength(1)
    expect(refusedWrites[0].response.status).toBe(403)
  })

  it('reports again the next failure that the logger did not start', async () => {
    const client = clientOnSampledTrace(storingLogger)

    await expect(client.post('/documents', { name: 'first' })).rejects.toThrow()
    await settle()
    await expect(client.post('/documents', { name: 'second' })).rejects.toThrow()
    await settle()

    expect(reported).toHaveLength(2)
    expect(received).toBe(4)
  })

  it('reports every failure when the logger makes no requests', async () => {
    const client = clientOnSampledTrace(() => ({ error: (log: any) => reported.push(log) }))

    await expect(client.post('/documents', { name: 'first' })).rejects.toThrow()
    await expect(client.get('/documents/1')).rejects.toThrow()

    expect(reported).toHaveLength(2)
    expect(received).toBe(2)
  })

  it('keeps the requests of the logger out of the reports when they wait in the concurrency queue', async () => {
    const client = clientOnSampledTrace(storingLogger, { concurrency: 1 })

    // The writes of the logger are queued behind the requests of the app, and start when one of them finishes.
    const results = await Promise.all([
      outcome(client.post('/documents', { name: 'first' })),
      outcome(client.post('/documents', { name: 'second' })),
      outcome(client.post('/documents', { name: 'third' })),
    ])
    await settle()

    expect(results).toEqual(['rejected', 'rejected', 'rejected'])
    expect(reported).toHaveLength(3)
    expect(refusedWrites).toHaveLength(3)
    expect(received).toBe(6)
  })

  it('reports the requests of the app that wait in the concurrency queue behind a request of the logger', async () => {
    const client = clientOnSampledTrace(storingLogger, { concurrency: 2 })

    // The first failure makes the logger write, and that write takes a slot. The next requests of the app
    // are queued while it is in flight, and some of them start when it finishes.
    await expect(client.post('/documents', { name: 'first' })).rejects.toThrow()
    const results = await Promise.all([
      outcome(client.post('/documents', { name: 'second' })),
      outcome(client.post('/documents', { name: 'third' })),
      outcome(client.post('/documents', { name: 'fourth' })),
    ])
    await settle()

    expect(results).toEqual(['rejected', 'rejected', 'rejected'])
    expect(reported).toHaveLength(4)
    expect(refusedWrites).toHaveLength(4)
    expect(received).toBe(8)
  })

  it('does not report the failure of a request made by a logger that extends the platform one', async () => {
    // Apps customize the context logger by extending `Logger` or patching its methods, which keeps it an instance.
    const client = clientOnSampledTrace(getClient =>
      Object.assign(Object.create(Logger.prototype), { error: storingLogger(getClient).error })
    )

    await expect(client.post('/documents', { name: 'value' })).rejects.toThrow()
    await settle()

    expect(received).toBe(2)
    expect(reported).toHaveLength(1)
    expect(refusedWrites).toHaveLength(1)
  })

  // A cache whose storage fails on every read and write.
  const failingCache = () => ({
    get: async () => { throw new Error('cache unavailable') },
    has: async () => { throw new Error('cache unavailable') },
    set: async () => { throw new Error('cache unavailable') },
  })

  it('does not warn the logger of cache failures in the requests it makes while warning', async () => {
    const warnings: Array<Entry> = []
    const client = clientOnSampledTrace(
      getClient => ({
        error: (log: any) => reported.push(log),
        warn: (log: any) => {
          warnings.push(log)
          if (warnings.length >= MAX_LOGS) {
            return
          }
          // The logger stores its warnings with a cacheable request of the same client.
          getClient().get('/ok/logs').catch(() => undefined)
        },
      }),
      { memoryCache: failingCache() }
    )

    await client.get('/ok/documents')
    await settle()

    // The failed read of the request of the app; the one request the logger made is not warned about.
    expect(warnings.map(warning => warning.message)).toEqual(['Error reading from the HttpClient cache'])
    expect(received).toBe(2)
  })

  it('answers a cacheable request when the cache fails and the logger throws, and says so on the process output', async () => {
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined)
    const client = clientOnSampledTrace(
      () => ({
        error: (log: any) => reported.push(log),
        warn: () => {
          throw new TypeError('logger failed with a-credential')
        },
      }),
      { memoryCache: failingCache() }
    )

    await expect(client.get('/ok/documents')).resolves.toEqual({})
    expect(consoleError).toHaveBeenCalledWith('[node-vtex-api error] the logger threw while reporting an error')
    expect(JSON.stringify(consoleError.mock.calls)).not.toContain('a-credential')
    consoleError.mockRestore()
  })

  it('rejects with the failure of the request and finishes its span when the logger throws', async () => {
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined)
    const error = jest.fn(() => {
      throw new TypeError('logger failed with a-credential')
    })
    const client = clientOnSampledTrace(() => ({ error }))
    const finished = spans.spans.length

    await expect(client.post('/documents', { name: 'value' })).rejects.toThrow('Request failed with status code 403')

    const requestSpans = spans.spans.slice(finished).filter((span: any) => span._operationName === 'http-request')
    expect(requestSpans).toHaveLength(1)
    const logs = requestSpans[0]._logs.map((log: any) =>
      Object.fromEntries(log.fields.map((field: any) => [field.key, field.value]))
    )
    expect(logs.map((log: any) => log.event).filter(Boolean)).toEqual(['error', 'logger-error'])
    // Nothing of what the logger threw, on the span or on the process output: it may carry what the logger was writing.
    expect(logs.find((log: any) => log.event === 'logger-error')).toEqual({ event: 'logger-error' })
    expect(JSON.stringify(logs)).not.toContain('a-credential')
    expect(consoleError).toHaveBeenCalledWith('[node-vtex-api error] the logger threw while reporting an error')
    expect(JSON.stringify(consoleError.mock.calls)).not.toContain('a-credential')
    // Called once for the failure, not again by each outer span it goes through.
    expect(error).toHaveBeenCalledTimes(1)
    consoleError.mockRestore()
  })
})

describe('writeErrorReport', () => {
  const MESSAGE = '[node-vtex-api error] the logger threw while reporting an error'
  let consoleError: jest.SpyInstance

  beforeEach(() => {
    consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined)
  })

  afterEach(() => consoleError.mockRestore())

  it('writes nothing of what the logger threw, not even its name', () => {
    const onFailure = jest.fn()

    writeErrorReport(() => {
      throw { name: 'a-credential', message: 'a-credential' }
    }, { onFailure })

    expect(consoleError).toHaveBeenCalledWith(MESSAGE)
    expect(JSON.stringify(consoleError.mock.calls)).not.toContain('a-credential')
    expect(onFailure).toHaveBeenCalledWith()
  })

  it('does not throw when what the logger threw throws on being read', () => {
    const onFailure = jest.fn()
    const hostile = {
      get name(): string {
        throw new Error('read name')
      },
      get message(): string {
        throw new Error('read message')
      },
    }

    expect(() =>
      writeErrorReport(() => {
        throw hostile
      }, { onFailure })
    ).not.toThrow()
    expect(consoleError).toHaveBeenCalledWith(MESSAGE)
    expect(onFailure).toHaveBeenCalledTimes(1)
  })

  it('does not throw when onFailure or the process output throws', () => {
    consoleError.mockImplementation(() => {
      throw new Error('output closed')
    })
    const onFailure = jest.fn(() => {
      throw new Error('span closed')
    })

    expect(() =>
      writeErrorReport(() => {
        throw new TypeError('logger failed')
      }, { onFailure })
    ).not.toThrow()
    // A failing process output does not keep onFailure from running.
    expect(onFailure).toHaveBeenCalledTimes(1)
  })

  it('says on the process output when the logger rejects, and handles the rejection', async () => {
    const unhandled = jest.fn()
    process.on('unhandledRejection', unhandled)
    const onFailure = jest.fn()

    writeErrorReport(() => Promise.reject(new TypeError('logger failed with a-credential')) as any, { onFailure })
    await sleep(10)

    process.off('unhandledRejection', unhandled)
    expect(unhandled).not.toHaveBeenCalled()
    expect(consoleError).toHaveBeenCalledWith(MESSAGE)
    expect(JSON.stringify(consoleError.mock.calls)).not.toContain('a-credential')
    // By then the caller may have finished its span.
    expect(onFailure).not.toHaveBeenCalled()
  })

  it('says nothing when the logger resolves', async () => {
    writeErrorReport(() => Promise.resolve() as any)
    await sleep(10)

    expect(consoleError).not.toHaveBeenCalled()
  })

  it('does not throw when what the logger returns throws on being read', () => {
    const hostile = {
      get then(): unknown {
        throw new Error('read then')
      },
    }

    expect(() => writeErrorReport(() => hostile as any)).not.toThrow()
  })


  it('writes outside the scope when asked, and still does not throw when the logger throws', () => {
    const inScope: boolean[] = []

    writeErrorReport(() => { inScope.push(isReportingError()) }, { inScope: false })
    expect(() =>
      writeErrorReport(() => {
        throw new TypeError('logger failed')
      }, { inScope: false })
    ).not.toThrow()

    expect(inScope).toEqual([false])
    expect(consoleError).toHaveBeenCalledWith(MESSAGE)
  })

})
