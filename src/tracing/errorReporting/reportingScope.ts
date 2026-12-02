import * as asyncHooks from 'async_hooks'

interface ReportingScope {
  getStore(): true | undefined
  run<R>(store: true | undefined, callback: () => R): R
}

// `AsyncLocalStorage` exists from Node 12.17 on. The typings this package builds with (`@types/node` 12.x)
// predate it, and on an older Node the scope is simply absent: reports are then written as before.
const AsyncLocalStorage: (new () => ReportingScope) | undefined = (asyncHooks as any).AsyncLocalStorage

const scope = AsyncLocalStorage && new AsyncLocalStorage()

/**
 * Whether the current asynchronous context was started by a logger while it was writing an error
 * report: a request the logger itself made, a retry of it, a timer it set.
 */
export const isReportingError = () => scope?.getStore() === true

/**
 * Runs `write`, marking everything asynchronous it starts as started by error reporting. Code that
 * runs after `write` returns, and requests that were already in flight, are not marked.
 */
export const whileReportingError = <R>(write: () => R): R => (scope ? scope.run(true, write) : write())

/**
 * Says on the process output that a logger threw while reporting an error, where the caller keeps going
 * without it. Only the name of the thrown value is written: its message may carry what the logger was writing.
 */
export const noteLoggerFailure = (loggerError: unknown) => {
  console.error('[node-vtex-api error] the logger threw while reporting an error', (loggerError as Error)?.name)
}

/**
 * Binds `fn` to whether the current context is reporting an error, so it keeps that when it runs from another
 * context. A queue such as the `concurrency` limit of `HttpClient` starts a waiting request when the previous
 * one finishes, inside the context of that one: without this, a request of the app queued behind one of the
 * logger would be taken as the logger's, and a request of the logger queued behind one of the app would not.
 */
export const bindToCallerScope = <R>(fn: () => R): (() => R) => {
  if (!scope) {
    return fn
  }
  const store = scope.getStore()
  // `getStore` does not enable the hooks of `AsyncLocalStorage`, `run` does: it is only called when the
  // context the queue runs `fn` in differs from the caller's.
  return () => (scope.getStore() === store ? fn() : scope.run(store, fn))
}
