import type { ProviderErrorCode } from '../../shared/contracts';

export class ProviderError extends Error {
  constructor(message: string, public readonly code: ProviderErrorCode, options?: ErrorOptions) {
    super(message, options);
    this.name = 'ProviderError';
  }
}

export function toProviderError(error: unknown): ProviderError {
  if (error instanceof ProviderError) return error;
  if (error instanceof DOMException && error.name === 'AbortError') return new ProviderError('Generation was cancelled.', 'cancelled');
  if (error instanceof Error && error.name === 'AbortError') return new ProviderError('Generation was cancelled.', 'cancelled');
  if (error instanceof TypeError) return new ProviderError('Could not connect to Ollama. Make sure Ollama is running and the endpoint is correct.', 'unavailable', { cause: error });
  return new ProviderError(error instanceof Error ? error.message : 'An unexpected provider error occurred.', 'unknown');
}
