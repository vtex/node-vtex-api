/**
 * axios 1.x sets `status` on every `AxiosError` that has a response; axios 0.30 did not. Apps
 * written against 0.30 read `err.status` in a `catch` and rely on it being `undefined`, for example
 * `ctx.status = err.status || 500` or `code: err.status`. The same value is still available as
 * `err.response.status`, which is what the SDK itself reads.
 *
 * It runs on the final rejection only, after the retries and after axios has built the error, so
 * the property is not set again. It never throws: a frozen error is returned as it is.
 */
export const dropAxiosErrorStatus = <T>(err: T): T => {
  if (err === null || typeof err !== 'object') {
    return err
  }
  const error = err as Record<string, any>
  if (error.isAxiosError && Object.prototype.hasOwnProperty.call(error, 'status')) {
    try {
      delete error.status
    } catch {
      // A frozen or non-configurable property cannot be removed.
    }
  }
  return err
}
