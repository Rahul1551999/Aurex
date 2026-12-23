import { contextBridge, ipcRenderer } from 'electron';
import type { AssistantEvent, JarvisApi, Settings, UtilityCommand } from '../shared/contracts';

const invoke = <T>(command: UtilityCommand, payload?: unknown): Promise<T> => ipcRenderer.invoke('jarvis:invoke', { command, payload });
const eventListeners = new Map<string, (_event: Electron.IpcRendererEvent, data: AssistantEvent) => void>();
const wakeListeners = new Map<string, () => void>();
let nextListenerId = 0;

const api: JarvisApi = {
  listen: () => ipcRenderer.invoke('jarvis:listen'),
  startWakeWord: () => ipcRenderer.invoke('jarvis:start-wake-word'),
  setInterfaceMode: (input) => ipcRenderer.invoke('jarvis:set-interface-mode', input),
  onWakeWord: (callback) => {
    const subscriptionId = `wake-${++nextListenerId}`;
    const listener = () => callback();
    ipcRenderer.on('jarvis:wake-word', listener);
    wakeListeners.set(subscriptionId, listener);
    return subscriptionId;
  },
  removeWakeWordListener: (subscriptionId) => {
    const listener = wakeListeners.get(subscriptionId);
    if (!listener) return;
    ipcRenderer.removeListener('jarvis:wake-word', listener);
    wakeListeners.delete(subscriptionId);
  },
  listConversations: () => invoke('listConversations'),
  createConversation: () => invoke('createConversation'),
  getConversation: (input) => invoke('getConversation', input),
  renameConversation: (input) => invoke('renameConversation', input),
  deleteConversation: (input) => invoke('deleteConversation', input),
  getSettings: () => invoke('getSettings'),
  saveSettings: (input: Settings) => invoke('saveSettings', input),
  listModels: (input: Settings) => invoke('listModels', input),
  sendMessage: (input) => invoke('sendMessage', input),
  cancelGeneration: (input) => invoke('cancelGeneration', input),
  resolveApproval: (input) => invoke('resolveApproval', input),
  listRegisteredApps: () => invoke('listRegisteredApps'),
  pickExecutable: () => ipcRenderer.invoke('jarvis:pick-executable'),
  registerApp: (input) => ipcRenderer.invoke('jarvis:register-app', input),
  removeRegisteredApp: (input) => invoke('removeRegisteredApp', input),
  listToolActivities: (input) => invoke('listToolActivities', input),
  onAssistantEvent: (callback) => {
    const subscriptionId = `assistant-${++nextListenerId}`;
    const listener = (_event: Electron.IpcRendererEvent, data: AssistantEvent) => callback(data);
    ipcRenderer.on('jarvis:event', listener);
    eventListeners.set(subscriptionId, listener);
    return subscriptionId;
  },
  removeAssistantEventListener: (subscriptionId) => {
    const listener = eventListeners.get(subscriptionId);
    if (!listener) return;
    ipcRenderer.removeListener('jarvis:event', listener);
    eventListeners.delete(subscriptionId);
  },
};

contextBridge.exposeInMainWorld('jarvis', Object.freeze(api));
