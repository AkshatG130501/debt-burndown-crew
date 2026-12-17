function isTransientReadError(error: unknown): boolean {
  if (!(error instanceof Error) || error.name === "AbortError") {
    return false;
  }

  return (
    (error instanceof TypeError && error.message === "fetch failed") ||
    error.name === "TimeoutError" ||
    /^HTTP (?:408|429|5\d{2})\b/.test(error.message)
  );
}

export async function retryRead<T>(
  read: () => Promise<T>,
  retries: number,
  deadline: number,
  onRetry: (attempt: number, delayMs: number) => void,
  now: () => number = Date.now,
  sleep: (ms: number) => Promise<void> = (ms) =>
    new Promise<void>((resolve) => setTimeout(resolve, ms)),
): Promise<T> {
  if (!Number.isInteger(retries) || retries < 0 || retries > 5) {
    throw new RangeError("retries must be an integer between 0 and 5");
  }

  let lastFailure: unknown = new Error("Read deadline exceeded");

  for (let attempt = 0; ; attempt++) {
    if (!(now() < deadline)) {
      throw lastFailure;
    }

    try {
      return await read();
    } catch (error: unknown) {
      if (attempt >= retries || !isTransientReadError(error)) {
        throw error;
      }

      lastFailure = error;
      const delayMs = Math.min(1000 * 2 ** attempt, 30000);

      if (!(now() + delayMs < deadline)) {
        throw error;
      }

      onRetry(attempt + 1, delayMs);
      await sleep(delayMs);
    }
  }
}
