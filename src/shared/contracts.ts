import { z } from 'zod';

export const IdSchema = z.string().uuid();
export const ToolNameSchema = z.enum(['open_app', 'open_website', 'get_system_info', 'get_battery_status', 'create_note', 'list_notes', 'read_note']);
export type ToolName = z.infer<typeof ToolNameSchema>;

export const DomainSchema = z.string().trim().toLowerCase().max(253).regex(/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/, 'Enter a hostname without a scheme or path');
export const SettingsSchema = z.object({
  endpoint: z.string().url().refine((value) => ['http:', 'https:'].includes(new URL(value).protocol), 'Endpoint must use HTTP or HTTPS'),
  model: z.string().max(200),
  approvedDomains: z.array(DomainSchema).max(100),
  autoApproveTools: z.array(ToolNameSchema).max(7),
}).strict();
export type Settings = z.infer<typeof SettingsSchema>;

export const SendMessageSchema = z.object({ conversationId: IdSchema, content: z.string().trim().min(1).max(100_000) }).strict();
export const ConversationIdSchema = z.object({ conversationId: IdSchema }).strict();
export const RenameConversationSchema = ConversationIdSchema.extend({ title: z.string().trim().min(1).max(120) });
export const DeleteConversationSchema = ConversationIdSchema;
export const CancelGenerationSchema = z.object({ requestId: IdSchema }).strict();
export const ResolveApprovalSchema = z.object({ approvalId: IdSchema, approved: z.boolean() }).strict();
export const RemoveRegisteredAppSchema = z.object({ appId: z.string().min(1).max(80).regex(/^[a-z0-9-]+$/) }).strict();
export const RegisterAppSchema = z.object({ name: z.string().trim().min(1).max(80), selectionToken: IdSchema }).strict();
export const InternalRegisterAppSchema = z.object({
  name: z.string().trim().min(1).max(80),
  executablePath: z.string().min(1).max(32_767),
  displayPath: z.string().min(1).max(32_767),
}).strict();

export type MessageRole = 'user' | 'assistant' | 'system';
export interface Message { id: string; conversationId: string; role: MessageRole; content: string; createdAt: string }
export interface Conversation { id: string; title: string; preview: string; createdAt: string; updatedAt: string }
export interface ConversationDetail extends Conversation { messages: Message[] }
export interface ModelInfo { name: string; size?: number; modifiedAt?: string }
export interface RegisteredApp { id: string; name: string; displayPath: string; createdAt: string }
export interface ExecutableSelection { selectionToken: string; fileName: string; displayPath: string }

export type ConnectionStatus =
  | { state: 'checking'; label: string }
  | { state: 'connected'; label: string }
  | { state: 'disconnected'; label: string; detail?: string };

export type ToolActivityStatus = 'requested' | 'awaiting_approval' | 'running' | 'completed' | 'failed' | 'cancelled';
export interface ToolActivity {
  id: string;
  requestId: string;
  conversationId: string;
  toolCallId: string;
  toolName: ToolName | string;
  status: ToolActivityStatus;
  summary: string;
  sanitizedResult?: string;
  durationMs?: number;
  createdAt: string;
  updatedAt: string;
}
export interface ApprovalRequest {
  approvalId: string;
  requestId: string;
  conversationId: string;
  toolCallId: string;
  toolName: ToolName;
  summary: string;
  exactArguments: Record<string, unknown>;
}

export type AssistantEvent =
  | { type: 'assistant-unavailable'; message: string }
  | { type: 'generation-started'; requestId: string; conversationId: string; messageId: string }
  | { type: 'generation-chunk'; requestId: string; conversationId: string; messageId: string; chunk: string }
  | { type: 'generation-complete'; requestId: string; conversationId: string; message: Message }
  | { type: 'generation-cancelled'; requestId: string; conversationId: string; message?: Message }
  | { type: 'generation-error'; requestId: string; conversationId: string; message: string; code: ProviderErrorCode }
  | { type: 'tool-activity'; activity: ToolActivity }
  | { type: 'approval-requested'; approval: ApprovalRequest }
  | { type: 'approval-resolved'; approvalId: string; approved: boolean };

export type ProviderErrorCode = 'unavailable' | 'model-not-found' | 'tools-unsupported' | 'tool-limit' | 'cancelled' | 'invalid-response' | 'unknown';

export const NativeActionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('launch-app'), executablePath: z.string().min(1).max(32_767) }).strict(),
  z.object({ kind: z.literal('open-url'), url: z.string().url().max(8_192) }).strict(),
]);
export type NativeAction = z.infer<typeof NativeActionSchema>;
export interface NativeActionResult { ok: boolean; data?: Record<string, unknown>; error?: string }

export interface JarvisApi {
  listen(): Promise<string>;
  startWakeWord(): Promise<void>;
  setInterfaceMode(input: { mode: 'orb' | 'chat' | 'settings' }): Promise<void>;
  onWakeWord(callback: () => void): string;
  removeWakeWordListener(subscriptionId: string): void;
  listConversations(): Promise<Conversation[]>;
  createConversation(): Promise<ConversationDetail>;
  getConversation(input: { conversationId: string }): Promise<ConversationDetail>;
  renameConversation(input: { conversationId: string; title: string }): Promise<Conversation>;
  deleteConversation(input: { conversationId: string }): Promise<void>;
  getSettings(): Promise<Settings>;
  saveSettings(input: Settings): Promise<Settings>;
  listModels(input: Settings): Promise<ModelInfo[]>;
  sendMessage(input: { conversationId: string; content: string }): Promise<{ requestId: string; userMessage: Message }>;
  cancelGeneration(input: { requestId: string }): Promise<void>;
  resolveApproval(input: { approvalId: string; approved: boolean }): Promise<void>;
  listRegisteredApps(): Promise<RegisteredApp[]>;
  pickExecutable(): Promise<ExecutableSelection | null>;
  registerApp(input: { name: string; selectionToken: string }): Promise<RegisteredApp>;
  removeRegisteredApp(input: { appId: string }): Promise<void>;
  listToolActivities(input: { conversationId: string }): Promise<ToolActivity[]>;
  onAssistantEvent(callback: (event: AssistantEvent) => void): string;
  removeAssistantEventListener(subscriptionId: string): void;
}

export const utilityCommands = [
  'listConversations', 'createConversation', 'getConversation', 'renameConversation', 'deleteConversation',
  'getSettings', 'saveSettings', 'listModels', 'sendMessage', 'cancelGeneration', 'resolveApproval',
  'listRegisteredApps', 'removeRegisteredApp', 'listToolActivities', 'addRegisteredApp',
] as const;
export type UtilityCommand = (typeof utilityCommands)[number];
export const rendererCommands: readonly UtilityCommand[] = utilityCommands.filter((command) => command !== 'addRegisteredApp');

export const commandSchemas: Record<UtilityCommand, z.ZodType> = {
  listConversations: z.undefined(), createConversation: z.undefined(), getConversation: ConversationIdSchema,
  renameConversation: RenameConversationSchema, deleteConversation: DeleteConversationSchema,
  getSettings: z.undefined(), saveSettings: SettingsSchema, listModels: SettingsSchema,
  sendMessage: SendMessageSchema, cancelGeneration: CancelGenerationSchema, resolveApproval: ResolveApprovalSchema,
  listRegisteredApps: z.undefined(), removeRegisteredApp: RemoveRegisteredAppSchema,
  listToolActivities: ConversationIdSchema, addRegisteredApp: InternalRegisterAppSchema,
};

export function validateCommand(command: string, payload: unknown): { command: UtilityCommand; payload: unknown } {
  if (!utilityCommands.includes(command as UtilityCommand)) throw new Error('Unknown IPC command');
  const validCommand = command as UtilityCommand;
  return { command: validCommand, payload: commandSchemas[validCommand].parse(payload) };
}

export function validateRendererCommand(command: string, payload: unknown): { command: UtilityCommand; payload: unknown } {
  if (!rendererCommands.includes(command as UtilityCommand)) throw new Error('Unknown IPC command');
  return validateCommand(command, payload);
}
