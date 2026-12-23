import type { ModelInfo, Settings } from '../../shared/contracts';
import type { ModelToolDefinition, ToolCall } from '../tools/contracts';

export type ProviderMessage =
  | { role: 'user' | 'system'; content: string }
  | { role: 'assistant'; content: string; tool_calls?: Array<{ type: 'function'; function: { name: string; arguments: unknown } }> }
  | { role: 'tool'; tool_name: string; content: string };

export interface ChatRequest {
  model: string;
  messages: ProviderMessage[];
  tools?: ModelToolDefinition[];
  signal: AbortSignal;
  onChunk: (chunk: string) => void;
}

export interface ChatResult { content: string; toolCalls: ToolCall[] }

export interface AssistantProvider {
  readonly id: string;
  listModels(settings: Settings, signal?: AbortSignal): Promise<ModelInfo[]>;
  chat(settings: Settings, request: ChatRequest): Promise<ChatResult>;
}

export interface ProviderFactory { create(id: string): AssistantProvider }
