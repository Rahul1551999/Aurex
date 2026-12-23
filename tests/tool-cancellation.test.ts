import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ApprovalBroker } from '../src/assistant/tools/approval';
import { ToolExecutor } from '../src/assistant/tools/executor';
import { DefaultToolRegistry } from '../src/assistant/tools/registry';
import type { ToolActivity } from '../src/shared/contracts';

describe('tool cancellation', () => {
  it('cancels a pending exact approval without executing the action', async () => {
    const approvalEvents: any[] = [];
    const broker = new ApprovalBroker((event) => approvalEvents.push(event));
    const registry = new DefaultToolRegistry();
    let executed = false;
    registry.register({
      id: 'create_note', description: 'test', risk: 'write', inputSchema: z.object({ content: z.string() }).strict(),
      modelParameters: () => ({ type: 'object' }), permission: () => 'approval', approvalSummary: () => 'Create exact note',
      exactArguments: (input: any) => ({ content: input.content }), execute: async () => { executed = true; return {}; }, sanitizeResult: () => 'done', timeoutMs: 1_000,
    });
    const stored: ToolActivity[] = [];
    const executor = new ToolExecutor(registry, broker, {
      create: (input) => { const now = new Date().toISOString(); const item = { ...input, id: crypto.randomUUID(), createdAt: now, updatedAt: now }; stored.push(item); return item; },
      update: (id, status, values = {}) => { const index = stored.findIndex((item) => item.id === id); const item = { ...stored[index]!, ...values, status, updatedAt: new Date().toISOString() }; stored[index] = item; return item; },
    }, () => undefined);
    const controller = new AbortController();
    const requestId = crypto.randomUUID();
    const resultPromise = executor.execute({ id: 'call', name: 'create_note', arguments: { content: 'hello' } }, {
      requestId, conversationId: crypto.randomUUID(), settings: { endpoint: 'http://localhost', model: 'x', approvedDomains: [], autoApproveTools: [] }, signal: controller.signal,
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(approvalEvents[0].approval.exactArguments).toEqual({ content: 'hello' });
    broker.cancelRequest(requestId); controller.abort();
    expect(await resultPromise).toMatchObject({ status: 'cancelled' });
    expect(executed).toBe(false);
    expect(stored.at(-1)?.status).toBe('cancelled');
    expect(approvalEvents.at(-1)).toMatchObject({ type: 'approval-resolved', approved: false });
    expect(broker.resolve(approvalEvents[0].approval.approvalId, true)).toBe(false);
  });
});
