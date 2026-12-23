import { describe, expect, it } from 'vitest';
import { AssistantCore } from '../src/assistant/core';
import type { AssistantEvent } from '../src/shared/contracts';
import type { AssistantProvider, ChatRequest } from '../src/assistant/providers/provider';
import type { Settings } from '../src/shared/contracts';
import { JarvisDatabase } from '../src/assistant/storage/database';

class WaitingProvider implements AssistantProvider {
  readonly id = 'test';
  listModels = async () => [];
  async chat(_settings: Settings, request: ChatRequest): Promise<{ content: string; toolCalls: [] }> {
    request.onChunk('partial');
    await new Promise<void>((_resolve, reject) => request.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true }));
    return { content: 'partial', toolCalls: [] };
  }
}

describe('generation cancellation', () => {
  it('aborts the provider, preserves partial text, and emits cancellation', async () => {
    const storage = new JarvisDatabase(':memory:');
    storage.saveSettings({ endpoint: 'http://localhost:11434', model: 'test:model', approvedDomains: [], autoApproveTools: [] });
    const conversation = storage.createConversation();
    let resolveCancelled!: (event: AssistantEvent) => void;
    const cancelled = new Promise<AssistantEvent>((resolve) => { resolveCancelled = resolve; });
    const events: AssistantEvent[] = [];
    const core = new AssistantCore(storage, new WaitingProvider(), (event) => {
      events.push(event);
      if (event.type === 'generation-cancelled') resolveCancelled(event);
    });

    const result = await core.execute('sendMessage', { conversationId: conversation.id, content: 'Start' }) as { requestId: string };
    await core.execute('cancelGeneration', { requestId: result.requestId });
    const event = await cancelled;

    expect(event.type).toBe('generation-cancelled');
    expect(events.some((item) => item.type === 'generation-chunk' && item.chunk === 'partial')).toBe(true);
    expect(storage.getConversation(conversation.id).messages.at(-1)?.content).toBe('partial');
    core.shutdown();
  });

  it('shuts down an active generation without writing to the closed database', async () => {
    const storage = new JarvisDatabase(':memory:');
    storage.saveSettings({ endpoint: 'http://localhost:11434', model: 'test:model', approvedDomains: [], autoApproveTools: [] });
    const conversation = storage.createConversation();
    const core = new AssistantCore(storage, new WaitingProvider(), () => undefined);

    await core.execute('sendMessage', { conversationId: conversation.id, content: 'Stop during shutdown' });
    core.shutdown();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(() => core.shutdown()).not.toThrow();
  });
});
