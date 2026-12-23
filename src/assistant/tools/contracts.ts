import type { z } from 'zod';
import type { ApprovalRequest, NativeAction, NativeActionResult, Settings, ToolActivity, ToolName } from '../../shared/contracts';

export type JsonSchema = Record<string, unknown>;
export type ToolRisk = 'read' | 'write' | 'external-action';
export type PermissionRequirement = 'none' | 'approval';

export interface ToolExecutionContext {
  requestId: string;
  conversationId: string;
  toolCallId: string;
  settings: Settings;
  signal: AbortSignal;
}

export interface ToolDefinition<TInput = unknown, TOutput = unknown> {
  id: ToolName;
  description: string;
  risk: ToolRisk;
  inputSchema: z.ZodType<TInput>;
  modelParameters(): JsonSchema;
  permission(input: TInput, settings: Settings): PermissionRequirement;
  approvalSummary(input: TInput): string;
  exactArguments(input: TInput): Record<string, unknown>;
  execute(input: TInput, context: ToolExecutionContext): Promise<TOutput>;
  sanitizeResult(output: TOutput): string;
  timeoutMs: number;
}

export interface ModelToolDefinition {
  type: 'function';
  function: { name: ToolName; description: string; parameters: JsonSchema };
}

export interface ToolCall { id: string; name: string; arguments: unknown }
export interface ToolExecutionResult { ok: boolean; status: 'completed' | 'failed' | 'cancelled'; data?: unknown; error?: string }

export interface ToolRegistry {
  register(tool: ToolDefinition): void;
  get(id: string): ToolDefinition | undefined;
  list(): ToolDefinition[];
  modelDefinitions(): ModelToolDefinition[];
}

export interface PermissionSystem {
  authorize(request: Omit<ApprovalRequest, 'approvalId'>, signal: AbortSignal): Promise<boolean>;
  resolve(approvalId: string, approved: boolean): boolean;
  cancelRequest(requestId: string): void;
}

export interface NativeActionClient { execute(action: NativeAction, signal: AbortSignal): Promise<NativeActionResult> }
export interface ActivityRecorder {
  create(input: Omit<ToolActivity, 'id' | 'createdAt' | 'updatedAt'>): ToolActivity;
  update(id: string, status: ToolActivity['status'], values?: { sanitizedResult?: string; durationMs?: number }): ToolActivity;
}
