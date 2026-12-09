/** Retry failed discovery on a later request without caching a rejected promise forever. */
export function retryOidcInitialization<
  T extends { promise: Promise<unknown> },
>(initialize: () => T, now = Date.now, cooldownMs = 5_000): T {
  let context = initialize();
  let failedAt: number | undefined;

  const observe = (attempt: T) => {
    // Observe rejection immediately, including when discovery precedes a request.
    // Authentication still awaits the original promise and fails closed.
    void attempt.promise.catch(() => {
      if (context === attempt) failedAt = now();
    });
  };
  observe(context);

  return Object.defineProperty({ ...context }, 'promise', {
    enumerable: true,
    get() {
      if (failedAt !== undefined && now() - failedAt >= cooldownMs) {
        // One pending attempt is shared by simultaneous sign-in/refresh requests.
        context = initialize();
        failedAt = undefined;
        observe(context);
      }
      return context.promise;
    },
  });
}
