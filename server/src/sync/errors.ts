// A provider's error, classified for the one retry policy and carrying the provider's own words,
// which a failed change shows as they are ("The requested event was modified by another client.
// (409 Conflict)"). Adapters throw these. Anything else a check throws counts as transient,
// and as Setpoint's own fault where a source's health or a change says why (`sourceFailure`).
import type {ProviderErrorKind} from '../domain/retry.ts';

export class ProviderError extends Error {
  readonly kind: ProviderErrorKind;
  readonly status: number | null;
  readonly retryAfterMs: number | null;

  constructor(kind: ProviderErrorKind, message: string, {status = null, retryAfterMs = null}: {status?: number | null; retryAfterMs?: number | null} = {}) {
    super(message);
    this.name = 'ProviderError';
    this.kind = kind;
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

/** The kind an HTTP status means (for adapters over HTTP). */
export function kindOfStatus(status: number): ProviderErrorKind {
  if (status === 401) return 'auth';
  if (status === 429) return 'rate_limited';
  if (status >= 500 || status === 408) return 'transient';
  return 'permanent';
}

/**
 * What a source's check or change failed on. A provider's error keeps its own words, and one fetch
 * couldn't send says the provider wasn't reached. Anything else thrown is a fault of Setpoint's
 * own: `own` says so in plain words, and `detail` is the raw error.
 */
export function sourceFailure(caught: unknown, provider: string, own: string): {error: ProviderError; detail: string | null} {
  const error = asProviderError(caught);
  if (error === caught || isTimeout(caught)) return {error, detail: null};
  if (caught instanceof TypeError && (caught.message === 'fetch failed' || caught.message === 'terminated')) {
    const code = caught.cause instanceof Error ? (caught.cause as NodeJS.ErrnoException).code : undefined;
    return {error: new ProviderError('transient', `Couldn't reach ${provider}${code ? ` (${code})` : ''}.`), detail: null};
  }
  return {error: new ProviderError(error.kind, own), detail: error.message};
}

const isTimeout = (error: unknown) => error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');

export function asProviderError(error: unknown): ProviderError {
  if (error instanceof ProviderError) return error;
  if (isTimeout(error)) return new ProviderError('transient', 'The provider didn\'t answer in time.');
  return new ProviderError('transient', error instanceof Error ? error.message : String(error));
}
