import { describe, expect, it, vi } from 'vitest';
import { OllamaProvider } from '../src/assistant/providers/ollama';
import { ProviderError } from '../src/assistant/providers/errors';

const settings = { endpoint: 'http://127.0.0.1:11434', model: 'missing:model', approvedDomains: [], autoApproveTools: [] };

describe('Ollama provider errors', () => {
  it('turns connection failures into an actionable unavailable error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed')));
    await expect(new OllamaProvider().listModels(settings)).rejects.toMatchObject<Partial<ProviderError>>({ code: 'unavailable' });
  });

  it('reports a missing selected model distinctly', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('', { status: 404, statusText: 'Not Found' })));
    await expect(new OllamaProvider().chat(settings, { model: settings.model, messages: [], signal: new AbortController().signal, onChunk: () => undefined }))
      .rejects.toMatchObject<Partial<ProviderError>>({ code: 'model-not-found' });
  });

  it('rejects malformed streaming data instead of silently accepting it', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('not-json\n', { status: 200 })));
    await expect(new OllamaProvider().chat(settings, { model: settings.model, messages: [], signal: new AbortController().signal, onChunk: () => undefined }))
      .rejects.toMatchObject<Partial<ProviderError>>({ code: 'invalid-response' });
  });

  it('reports models that explicitly reject tool calling', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: 'this model does not support tools' }), { status: 400, statusText: 'Bad Request' })));
    await expect(new OllamaProvider().chat(settings, {
      model: settings.model, messages: [{ role: 'user', content: 'open calculator' }], signal: new AbortController().signal,
      tools: [{ type: 'function', function: { name: 'open_app', description: 'Open app', parameters: { type: 'object' } } }], onChunk: () => undefined,
    })).rejects.toMatchObject<Partial<ProviderError>>({ code: 'tools-unsupported' });
  });
});
