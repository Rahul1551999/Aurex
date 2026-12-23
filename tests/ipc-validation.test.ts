import { describe, expect, it } from 'vitest';
import { validateCommand, validateRendererCommand } from '../src/shared/contracts';

describe('IPC input validation', () => {
  it('rejects commands outside the narrow bridge', () => {
    expect(() => validateCommand('runShell', { command: 'whoami' })).toThrow('Unknown IPC command');
    expect(() => validateRendererCommand('addRegisteredApp', { name: 'Bad', executablePath: 'C:\\bad.exe', displayPath: 'C:\\bad.exe' })).toThrow('Unknown IPC command');
  });

  it('rejects malformed identifiers and excess message sizes', () => {
    expect(() => validateCommand('getConversation', { conversationId: '../secrets' })).toThrow();
    expect(() => validateCommand('sendMessage', { conversationId: crypto.randomUUID(), content: 'x'.repeat(100_001) })).toThrow();
  });

  it('allows only HTTP(S) provider endpoints', () => {
    expect(() => validateCommand('saveSettings', { endpoint: 'file:///C:/secret', model: 'test', approvedDomains: [], autoApproveTools: [] })).toThrow();
    expect(validateCommand('saveSettings', { endpoint: 'http://localhost:11434', model: 'test', approvedDomains: [], autoApproveTools: [] }).command).toBe('saveSettings');
  });
});
