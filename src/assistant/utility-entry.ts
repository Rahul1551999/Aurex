import path from 'node:path';
import { validateCommand, type AssistantEvent } from '../shared/contracts';
import { AssistantCore } from './core';
import { OllamaProvider } from './providers/ollama';
import { JarvisDatabase } from './storage/database';
import { ApprovalBroker } from './tools/approval';
import { createBuiltInTools } from './tools/builtin';
import { ToolExecutor } from './tools/executor';
import { UtilityNativeActionClient } from './tools/native-client';
import { NoteStore } from './tools/notes';
import { DefaultToolRegistry } from './tools/registry';

interface UtilityRequest { id: string; command: string; payload: unknown }
const parentPort = process.parentPort;
if (!parentPort) throw new Error('Assistant core must run as an Electron utility process');

const dataDirectory = process.env.JARVIS_DATA_DIR;
if (!dataDirectory) throw new Error('JARVIS_DATA_DIR is required');
const send = (message: unknown) => parentPort.postMessage(message);
const emit = (event: AssistantEvent) => send({ type: 'event', event });
const database = new JarvisDatabase(path.join(dataDirectory, 'jarvis.sqlite3'));
const native = new UtilityNativeActionClient(send);
const approvals = new ApprovalBroker(emit);
const registry = new DefaultToolRegistry();
for (const tool of createBuiltInTools(database, new NoteStore(path.join(dataDirectory, 'notes')), native)) registry.register(tool);
const executor = new ToolExecutor(registry, approvals, {
  create: (input) => database.createToolActivity(input),
  update: (id, status, values) => database.updateToolActivity(id, status, values),
}, (activity) => emit({ type: 'tool-activity', activity }));
const core = new AssistantCore(database, new OllamaProvider(), emit, { registry, executor, permissions: approvals, maxToolCalls: 6 });

parentPort.on('message', async ({ data }: { data: UtilityRequest | { type: 'native-response'; id: string; result: any } }) => {
  if ('type' in data && data.type === 'native-response') { native.handleResponse(data); return; }
  const request = data as UtilityRequest;
  try {
    const validated = validateCommand(request.command, request.payload);
    const result = await core.execute(validated.command, validated.payload);
    send({ type: 'response', id: request.id, result });
  } catch (error) {
    send({ type: 'response', id: request.id, error: error instanceof Error ? error.message : 'Assistant request failed' });
  }
});
process.on('exit', () => core.shutdown());
