import { randomUUID } from 'node:crypto';
import type { AssistantProvider, ChatRequest, ChatResult } from './provider';
import type { ModelInfo, Settings } from '../../shared/contracts';
import { ProviderError, toProviderError } from './errors';

function url(endpoint: string, path: string): string { return `${endpoint.replace(/\/$/, '')}${path}`; }

async function checkedFetch(input: string, init: RequestInit, modelRequest = false): Promise<Response> {
  try {
    const response = await fetch(input, init);
    if (response.status === 404 && modelRequest) throw new ProviderError('The selected Ollama model is not installed. Choose an installed model in Settings.', 'model-not-found');
    if (!response.ok) {
      const detail = (await response.text()).slice(0, 1_000);
      if (/does not support tools|tool.*not supported|does not support.*function/i.test(detail)) {
        throw new ProviderError('The selected Ollama model does not support tool calling. Choose a tool-capable model in Settings.', 'tools-unsupported');
      }
      throw new ProviderError(`Ollama returned ${response.status} ${response.statusText}${detail ? `: ${detail}` : '.'}`, 'invalid-response');
    }
    return response;
  } catch (error) { throw toProviderError(error); }
}

export class OllamaProvider implements AssistantProvider {
  readonly id = 'ollama';

  async listModels(settings: Settings, signal?: AbortSignal): Promise<ModelInfo[]> {
    const response = await checkedFetch(url(settings.endpoint, '/api/tags'), { signal });
    try {
      const data = await response.json() as { models?: Array<{ name: string; size?: number; modified_at?: string }> };
      if (!Array.isArray(data.models)) throw new Error('Missing models array');
      return data.models.map((model) => ({ name: model.name, size: model.size, modifiedAt: model.modified_at }));
    } catch (error) { throw new ProviderError('Ollama returned an invalid model list.', 'invalid-response', { cause: error }); }
  }

  async chat(settings: Settings, request: ChatRequest): Promise<ChatResult> {
    const response = await checkedFetch(url(settings.endpoint, '/api/chat'), {
      method: 'POST', signal: request.signal, headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: request.model, messages: request.messages, tools: request.tools, stream: true }),
    }, true);
    if (!response.body) throw new ProviderError('Ollama returned an empty response stream.', 'invalid-response');
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let content = '';
    const toolCalls: ChatResult['toolCalls'] = [];
    try {
      while (true) {
        const { value, done } = await reader.read();
        buffer += decoder.decode(value, { stream: !done });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';
        for (const line of lines) this.consumeLine(line, request.onChunk, toolCalls, (chunk) => { content += chunk; });
        if (done) break;
      }
      if (buffer.trim()) this.consumeLine(buffer, request.onChunk, toolCalls, (chunk) => { content += chunk; });
    } catch (error) { throw toProviderError(error); }
    return { content, toolCalls };
  }

  private consumeLine(line: string, onChunk: (chunk: string) => void, toolCalls: ChatResult['toolCalls'], collect: (chunk: string) => void): void {
    if (!line.trim()) return;
    try {
      const item = JSON.parse(line) as { message?: { content?: string; tool_calls?: Array<{ id?: string; function?: { index?: number; name?: string; arguments?: unknown } }> }; error?: string };
      if (item.error) {
        const missing = /model.*not found|pull model/i.test(item.error);
        throw new ProviderError(missing ? 'The selected Ollama model is not installed. Choose an installed model in Settings.' : item.error, missing ? 'model-not-found' : 'invalid-response');
      }
      if (item.message?.content) { collect(item.message.content); onChunk(item.message.content); }
      for (const call of item.message?.tool_calls ?? []) {
        if (!call.function?.name) continue;
        toolCalls.push({ id: call.id ?? randomUUID(), name: call.function.name, arguments: call.function.arguments ?? {} });
      }
    } catch (error) {
      if (error instanceof ProviderError) throw error;
      throw new ProviderError('Ollama returned malformed streaming data.', 'invalid-response', { cause: error });
    }
  }
}
