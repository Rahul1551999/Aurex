import { randomUUID } from 'node:crypto';
import type { AssistantEvent, Settings, UtilityCommand } from '../shared/contracts';
import type { AssistantProvider, ProviderMessage } from './providers/provider';
import { ProviderError, toProviderError } from './providers/errors';
import type { JarvisDatabase } from './storage/database';
import type { PermissionSystem, ToolExecutionResult, ToolRegistry } from './tools/contracts';
import type { ToolExecutor } from './tools/executor';

export interface ToolRuntime {
  registry: ToolRegistry;
  executor: ToolExecutor;
  permissions: PermissionSystem;
  maxToolCalls?: number;
}

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => `${JSON.stringify(key)}:${stable(item)}`).join(',')}}`;
  return JSON.stringify(value);
}

export class AssistantCore {
  private readonly generations = new Map<string, AbortController>();
  private shuttingDown = false;
  constructor(
    private readonly storage: JarvisDatabase,
    private readonly provider: AssistantProvider,
    private readonly emit: (event: AssistantEvent) => void,
    private readonly tools?: ToolRuntime,
  ) {}

  async execute(command: UtilityCommand, payload: any): Promise<unknown> {
    switch (command) {
      case 'listConversations': return this.storage.listConversations();
      case 'createConversation': return this.storage.createConversation();
      case 'getConversation': return this.storage.getConversation(payload.conversationId);
      case 'renameConversation': return this.storage.renameConversation(payload.conversationId, payload.title);
      case 'deleteConversation': return this.storage.deleteConversation(payload.conversationId);
      case 'getSettings': return this.storage.getSettings();
      case 'saveSettings': return this.storage.saveSettings(payload as Settings);
      case 'listModels': return this.provider.listModels(payload as Settings);
      case 'sendMessage': return this.startGeneration(payload.conversationId, payload.content);
      case 'cancelGeneration': return this.cancel(payload.requestId);
      case 'resolveApproval': return this.tools?.permissions.resolve(payload.approvalId, payload.approved);
      case 'listRegisteredApps': return this.storage.listRegisteredApps();
      case 'addRegisteredApp': return this.storage.addRegisteredApp(payload.name, payload.executablePath, payload.displayPath);
      case 'removeRegisteredApp': return this.storage.removeRegisteredApp(payload.appId);
      case 'listToolActivities': return this.storage.listToolActivities(payload.conversationId);
    }
  }

  private startGeneration(conversationId: string, content: string): { requestId: string; userMessage: unknown } {
    const userMessage = this.storage.addMessage(conversationId, 'user', content);
    const requestId = randomUUID();
    const controller = new AbortController();
    this.generations.set(requestId, controller);
    void this.generate(requestId, conversationId, controller);
    return { requestId, userMessage };
  }

  private async generate(requestId: string, conversationId: string, controller: AbortController): Promise<void> {
    const messageId = randomUUID();
    let text = '';
    this.emit({ type: 'generation-started', requestId, conversationId, messageId });
    try {
      const settings = this.storage.getSettings();
      if (!settings.model) throw new ProviderError('No Ollama model is selected. Open Settings and choose an installed model.', 'model-not-found');
      const conversation = this.storage.getConversation(conversationId);
      const messages: ProviderMessage[] = conversation.messages.map(({ role, content }) => ({ role, content } as ProviderMessage));
      const definitions = this.tools?.registry.modelDefinitions();
      const maximum = this.tools?.maxToolCalls ?? 6;
      let toolCallCount = 0;
      const completedActions = new Map<string, ToolExecutionResult>();

      while (true) {
        const turn = await this.provider.chat(settings, {
          model: settings.model, messages, tools: definitions, signal: controller.signal,
          onChunk: (chunk) => { text += chunk; this.emit({ type: 'generation-chunk', requestId, conversationId, messageId, chunk }); },
        });
        if (!turn.toolCalls.length) break;
        messages.push({
          role: 'assistant', content: turn.content,
          tool_calls: turn.toolCalls.map((call) => ({ type: 'function', function: { name: call.name, arguments: call.arguments } })),
        });
        for (const call of turn.toolCalls) {
          if (!this.tools) throw new ProviderError('Tool calling is not available in this build.', 'tools-unsupported');
          const fingerprint = `${call.name}:${stable(call.arguments)}`;
          let result = completedActions.get(fingerprint);
          if (!result) {
            if (toolCallCount >= maximum) throw new ProviderError(`This request exceeded the ${maximum}-tool-call safety limit. Start a new request with a smaller task.`, 'tool-limit');
            toolCallCount += 1;
            result = await this.tools.executor.execute(call, { requestId, conversationId, settings, signal: controller.signal });
            completedActions.set(fingerprint, result);
          }
          messages.push({ role: 'tool', tool_name: call.name, content: JSON.stringify(result) });
        }
      }
      if (!text.trim()) throw new ProviderError('The model completed without a final response. It may not support the tool-calling conversation format.', 'tools-unsupported');
      const message = this.storage.addMessage(conversationId, 'assistant', text, messageId);
      this.emit({ type: 'generation-complete', requestId, conversationId, message });
    } catch (error) {
      const providerError = toProviderError(error);
      if (providerError.code === 'cancelled' || controller.signal.aborted) {
        if (!this.shuttingDown) {
          const message = text ? this.storage.addMessage(conversationId, 'assistant', text, messageId) : undefined;
          this.emit({ type: 'generation-cancelled', requestId, conversationId, message });
        }
      } else {
        if (!this.shuttingDown) this.emit({ type: 'generation-error', requestId, conversationId, message: providerError.message, code: providerError.code });
      }
    } finally {
      this.tools?.permissions.cancelRequest(requestId);
      this.generations.delete(requestId);
    }
  }

  private cancel(requestId: string): void {
    this.tools?.permissions.cancelRequest(requestId);
    this.generations.get(requestId)?.abort();
  }
  shutdown(): void {
    if (this.shuttingDown) return;
    this.shuttingDown = true;
    for (const [requestId, controller] of this.generations) { this.tools?.permissions.cancelRequest(requestId); controller.abort(); }
    this.storage.close();
  }
}
