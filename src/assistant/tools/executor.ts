import type { Settings, ToolActivity } from '../../shared/contracts';
import type { ActivityRecorder, PermissionSystem, ToolCall, ToolExecutionResult, ToolRegistry } from './contracts';

export class ToolExecutor {
  constructor(
    private readonly registry: ToolRegistry,
    private readonly permissions: PermissionSystem,
    private readonly activities: ActivityRecorder,
    private readonly onActivity: (activity: ToolActivity) => void,
  ) {}

  async execute(call: ToolCall, context: { requestId: string; conversationId: string; settings: Settings; signal: AbortSignal }): Promise<ToolExecutionResult> {
    const tool = this.registry.get(call.name);
    const base = { requestId: context.requestId, conversationId: context.conversationId, toolCallId: call.id, toolName: call.name };
    if (!tool) return this.recordImmediateFailure(base, `Unknown tool requested: ${call.name}`);
    const parsed = tool.inputSchema.safeParse(call.arguments);
    if (!parsed.success) return this.recordImmediateFailure(base, `Invalid ${tool.id} input: ${parsed.error.issues.map((issue) => issue.message).join('; ')}`);
    const input = parsed.data;
    const summary = tool.approvalSummary(input);
    let activity = this.activities.create({ ...base, status: 'requested', summary });
    this.onActivity(activity);
    const started = Date.now();
    try {
      if (tool.permission(input, context.settings) === 'approval') {
        activity = this.activities.update(activity.id, 'awaiting_approval'); this.onActivity(activity);
        const approved = await this.permissions.authorize({
          requestId: context.requestId, conversationId: context.conversationId, toolCallId: call.id,
          toolName: tool.id, summary, exactArguments: tool.exactArguments(input),
        }, context.signal);
        if (!approved) {
          activity = this.activities.update(activity.id, 'cancelled', { sanitizedResult: 'Permission denied or request cancelled.', durationMs: Date.now() - started });
          this.onActivity(activity);
          return { ok: false, status: 'cancelled', error: 'Permission denied or request cancelled.' };
        }
      }
      if (context.signal.aborted) throw new DOMException('Aborted', 'AbortError');
      activity = this.activities.update(activity.id, 'running'); this.onActivity(activity);
      const timeout = AbortSignal.timeout(tool.timeoutMs);
      const signal = AbortSignal.any([context.signal, timeout]);
      let removeAbortListener: () => void = () => undefined;
      const interrupted = new Promise<never>((_resolve, reject) => {
        const onAbort = () => reject(context.signal.aborted
          ? new DOMException('Aborted', 'AbortError')
          : new Error(`${tool.id} timed out after ${tool.timeoutMs} ms.`));
        signal.addEventListener('abort', onAbort, { once: true });
        removeAbortListener = () => signal.removeEventListener('abort', onAbort);
      });
      const output = await Promise.race([tool.execute(input, { ...context, toolCallId: call.id, signal }), interrupted]).finally(removeAbortListener);
      const sanitizedResult = tool.sanitizeResult(output).slice(0, 2_000);
      activity = this.activities.update(activity.id, 'completed', { sanitizedResult, durationMs: Date.now() - started }); this.onActivity(activity);
      return { ok: true, status: 'completed', data: output };
    } catch (error) {
      const cancelled = context.signal.aborted || (error instanceof Error && error.name === 'AbortError');
      const message = cancelled ? 'Tool execution cancelled.' : error instanceof Error ? error.message : 'Tool execution failed.';
      activity = this.activities.update(activity.id, cancelled ? 'cancelled' : 'failed', { sanitizedResult: message.slice(0, 500), durationMs: Date.now() - started }); this.onActivity(activity);
      return { ok: false, status: cancelled ? 'cancelled' : 'failed', error: message };
    }
  }

  private recordImmediateFailure(base: { requestId: string; conversationId: string; toolCallId: string; toolName: string }, message: string): ToolExecutionResult {
    const activity = this.activities.create({ ...base, status: 'failed', summary: message, sanitizedResult: message, durationMs: 0 });
    this.onActivity(activity);
    return { ok: false, status: 'failed', error: message };
  }
}
