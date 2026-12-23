import type { ModelToolDefinition, ToolDefinition, ToolRegistry } from './contracts';

export class DefaultToolRegistry implements ToolRegistry {
  private readonly tools = new Map<string, ToolDefinition>();
  register(tool: ToolDefinition): void {
    if (this.tools.has(tool.id)) throw new Error(`Tool already registered: ${tool.id}`);
    this.tools.set(tool.id, tool);
  }
  get(id: string): ToolDefinition | undefined { return this.tools.get(id); }
  list(): ToolDefinition[] { return [...this.tools.values()]; }
  modelDefinitions(): ModelToolDefinition[] {
    return this.list().map((tool) => ({ type: 'function', function: { name: tool.id, description: tool.description, parameters: tool.modelParameters() } }));
  }
}
