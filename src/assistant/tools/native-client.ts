import { randomUUID } from 'node:crypto';
import type { NativeAction, NativeActionResult } from '../../shared/contracts';
import type { NativeActionClient } from './contracts';

export class UtilityNativeActionClient implements NativeActionClient {
  private readonly pending = new Map<string, { resolve: (result: NativeActionResult) => void; cleanup: () => void }>();
  constructor(private readonly send: (message: unknown) => void) {}

  execute(action: NativeAction, signal: AbortSignal): Promise<NativeActionResult> {
    if (signal.aborted) return Promise.resolve({ ok: false, error: 'Action cancelled.' });
    const id = randomUUID();
    return new Promise((resolve) => {
      const onAbort = () => { this.pending.delete(id); resolve({ ok: false, error: 'Action cancelled.' }); };
      signal.addEventListener('abort', onAbort, { once: true });
      this.pending.set(id, { resolve, cleanup: () => signal.removeEventListener('abort', onAbort) });
      this.send({ type: 'native-request', id, action });
    });
  }

  handleResponse(message: { id: string; result: NativeActionResult }): boolean {
    const pending = this.pending.get(message.id);
    if (!pending) return false;
    this.pending.delete(message.id); pending.cleanup(); pending.resolve(message.result);
    return true;
  }
}
