import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AssistantCore } from '../src/assistant/core';
import type { AssistantProvider, ChatRequest, ChatResult } from '../src/assistant/providers/provider';
import { JarvisDatabase } from '../src/assistant/storage/database';
import type { PermissionSystem, ToolDefinition } from '../src/assistant/tools/contracts';
import { ToolExecutor } from '../src/assistant/tools/executor';
import { DefaultToolRegistry } from '../src/assistant/tools/registry';
import type { AssistantEvent, Settings } from '../src/shared/contracts';

const savedSettings: Settings = { endpoint: 'http://localhost:11434', model: 'tools:model', approvedDomains: [], autoApproveTools: ['get_system_info'] };
const permissions: PermissionSystem = { authorize: async () => true, resolve: () => false, cancelRequest: () => undefined };

function runtime(database: JarvisDatabase, execute: (input: { value?: number }) => Promise<unknown>, maxToolCalls = 6) {
  const registry = new DefaultToolRegistry();
  const tool: ToolDefinition<any, any> = {
    id: 'get_system_info', description: 'test tool', risk: 'read', inputSchema: z.object({ value: z.number().optional() }).strict(),
    modelParameters: () => ({ type: 'object', properties: { value: { type: 'number' } }, additionalProperties: false }),
    permission: () => 'none', approvalSummary: () => 'Run test tool', exactArguments: (input) => input,
    execute: (input) => execute(input), sanitizeResult: () => 'Test result', timeoutMs: 1_000,
  };
  registry.register(tool);
  const executor = new ToolExecutor(registry, permissions, {
    create: (input) => database.createToolActivity(input), update: (id, status, values) => database.updateToolActivity(id, status, values),
  }, () => undefined);
  return { registry, executor, permissions, maxToolCalls };
}

class SequenceProvider implements AssistantProvider {
  readonly id = 'test';
  requests: ChatRequest[] = [];
  constructor(private readonly turns: ChatResult[]) {}
  async listModels() { return []; }
  async chat(_settings: Settings, request: ChatRequest): Promise<ChatResult> {
    this.requests.push(structuredClone({ ...request, signal: undefined, onChunk: undefined }) as unknown as ChatRequest);
    const turn = this.turns.shift() ?? { content: 'Done', toolCalls: [] };
    if (turn.content) request.onChunk(turn.content);
    return turn;
  }
}

function waitForTerminal(events: AssistantEvent[]): Promise<AssistantEvent> {
  return new Promise((resolve) => {
    const timer = setInterval(() => {
      const event = events.find((item) => ['generation-complete', 'generation-error', 'generation-cancelled'].includes(item.type));
      if (event) { clearInterval(timer); resolve(event); }
    }, 1);
  });
}

describe('tool-call conversation loop', () => {
  it('feeds structured tool results back and prevents duplicate action execution', async () => {
    const database = new JarvisDatabase(':memory:'); database.saveSettings(savedSettings); const conversation = database.createConversation();
    const call = { id: 'one', name: 'get_system_info', arguments: { value: 7 } };
    const provider = new SequenceProvider([{ content: '', toolCalls: [call] }, { content: '', toolCalls: [{ ...call, id: 'duplicate' }] }, { content: 'Finished safely.', toolCalls: [] }]);
    let executions = 0;
    const events: AssistantEvent[] = [];
    const core = new AssistantCore(database, provider, (event) => events.push(event), runtime(database, async () => { executions += 1; return { value: 7 }; }));
    await core.execute('sendMessage', { conversationId: conversation.id, content: 'Use a tool' });
    expect((await waitForTerminal(events)).type).toBe('generation-complete');
    expect(executions).toBe(1);
    expect(provider.requests[1]?.messages.at(-1)).toMatchObject({ role: 'tool', tool_name: 'get_system_info' });
    expect(provider.requests[2]?.messages.filter((message) => message.role === 'tool')).toHaveLength(2);
    expect(database.getConversation(conversation.id).messages.at(-1)?.content).toBe('Finished safely.');
    core.shutdown();
  });

  it('stops before executing beyond the per-request tool-call limit', async () => {
    const database = new JarvisDatabase(':memory:'); database.saveSettings(savedSettings); const conversation = database.createConversation();
    const provider = new SequenceProvider([
      { content: '', toolCalls: [{ id: '1', name: 'get_system_info', arguments: { value: 1 } }] },
      { content: '', toolCalls: [{ id: '2', name: 'get_system_info', arguments: { value: 2 } }] },
      { content: '', toolCalls: [{ id: '3', name: 'get_system_info', arguments: { value: 3 } }] },
    ]);
    let executions = 0; const events: AssistantEvent[] = [];
    const core = new AssistantCore(database, provider, (event) => events.push(event), runtime(database, async () => { executions += 1; return {}; }, 2));
    await core.execute('sendMessage', { conversationId: conversation.id, content: 'Too many tools' });
    const terminal = await waitForTerminal(events);
    expect(terminal).toMatchObject({ type: 'generation-error', code: 'tool-limit' });
    expect(executions).toBe(2);
    core.shutdown();
  });
});
