import { randomUUID } from 'node:crypto';
import type { ApprovalRequest, AssistantEvent } from '../../shared/contracts';
import type { PermissionSystem } from './contracts';

interface PendingApproval { requestId: string; resolve: (approved: boolean) => void; cleanup: () => void }

export class ApprovalBroker implements PermissionSystem {
  private readonly pending = new Map<string, PendingApproval>();
  constructor(private readonly emit: (event: AssistantEvent) => void) {}

  authorize(request: Omit<ApprovalRequest, 'approvalId'>, signal: AbortSignal): Promise<boolean> {
    if (signal.aborted) return Promise.resolve(false);
    const approvalId = randomUUID();
    return new Promise<boolean>((resolve) => {
      const onAbort = () => this.finish(approvalId, false);
      signal.addEventListener('abort', onAbort, { once: true });
      const cleanup = () => signal.removeEventListener('abort', onAbort);
      this.pending.set(approvalId, { requestId: request.requestId, resolve, cleanup });
      this.emit({ type: 'approval-requested', approval: { ...request, approvalId } });
    });
  }

  resolve(approvalId: string, approved: boolean): boolean {
    if (!this.pending.has(approvalId)) return false;
    this.finish(approvalId, approved);
    this.emit({ type: 'approval-resolved', approvalId, approved });
    return true;
  }

  cancelRequest(requestId: string): void {
    for (const [approvalId, pending] of this.pending) {
      if (pending.requestId !== requestId) continue;
      this.finish(approvalId, false);
      this.emit({ type: 'approval-resolved', approvalId, approved: false });
    }
  }

  private finish(id: string, approved: boolean): void {
    const pending = this.pending.get(id);
    if (!pending) return;
    this.pending.delete(id); pending.cleanup(); pending.resolve(approved);
  }
}
