import { useCallback, useEffect, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react';
import type { ApprovalRequest, AssistantEvent, ConnectionStatus, Conversation, ConversationDetail, ExecutableSelection, Message, ModelInfo, RegisteredApp, Settings, ToolActivity, ToolName } from '../shared/contracts';

const emptySettings: Settings = {
  endpoint: 'http://127.0.0.1:11434', model: '', approvedDomains: [],
  autoApproveTools: ['get_system_info', 'get_battery_status', 'list_notes', 'read_note'],
};

function Icon({ children, size = 18 }: { children: ReactNode; size?: number }) {
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">{children}</svg>;
}
const Plus = () => <Icon><path d="M12 5v14M5 12h14" /></Icon>;
const Gear = () => <Icon><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.88l.06.06-2.83 2.83-.06-.06A1.7 1.7 0 0 0 15 19.4a1.7 1.7 0 0 0-1 .6 1.7 1.7 0 0 0-.4 1.1V21H9.6v-.09A1.7 1.7 0 0 0 8.5 19.4a1.7 1.7 0 0 0-1.88.34l-.06.06-2.83-2.83.06-.06A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-.6-1 1.7 1.7 0 0 0-1.1-.4H3V9.6h.09A1.7 1.7 0 0 0 4.6 8.5a1.7 1.7 0 0 0-.34-1.88l-.06-.06 2.83-2.83.06.06A1.7 1.7 0 0 0 9 4.6a1.7 1.7 0 0 0 1-.6 1.7 1.7 0 0 0 .4-1.1V3h4v.09A1.7 1.7 0 0 0 15.5 4.6a1.7 1.7 0 0 0 1.88-.34l.06-.06 2.83 2.83-.06.06A1.7 1.7 0 0 0 19.4 9c.08.38.3.73.6 1 .3.27.7.4 1.1.4h.09v4h-.09A1.7 1.7 0 0 0 19.4 15Z" /></Icon>;
const Send = () => <Icon><path d="m22 2-7 20-4-9-9-4Z" /><path d="M22 2 11 13" /></Icon>;
const Stop = () => <Icon size={16}><rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" stroke="none" /></Icon>;
const Spark = () => <Icon size={20}><path d="m12 3 1.5 4.5L18 9l-4.5 1.5L12 15l-1.5-4.5L6 9l4.5-1.5Z" /><path d="m19 15 .7 2.3L22 18l-2.3.7L19 21l-.7-2.3L16 18l2.3-.7Z" /></Icon>;
const Close = () => <Icon><path d="m6 6 12 12M18 6 6 18" /></Icon>;
const Mic = () => <Icon size={20}><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" /><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3M8 22h8" /></Icon>;
const Volume = ({ off = false }: { off?: boolean }) => <Icon size={17}><path d="M11 5 6 9H3v6h3l5 4Z" />{off ? <path d="m17 9 4 6m0-6-4 6" /> : <><path d="M15.5 8.5a5 5 0 0 1 0 7" /><path d="M18 6a8.5 8.5 0 0 1 0 12" /></>}</Icon>;

interface SpeechRecognitionResultLike { isFinal: boolean; 0: { transcript: string } }
interface SpeechRecognitionEventLike { resultIndex: number; results: ArrayLike<SpeechRecognitionResultLike> }
interface SpeechRecognitionLike {
  continuous: boolean; interimResults: boolean; lang: string;
  start(): void; stop(): void; abort(): void;
  onstart: (() => void) | null; onend: (() => void) | null;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
}
type SpeechRecognitionConstructor = new () => SpeechRecognitionLike;
let startupGreetingPlayed = false;

export function App() {
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [active, setActive] = useState<ConversationDetail | null>(null);
  const [settings, setSettings] = useState<Settings>(emptySettings);
  const [status, setStatus] = useState<ConnectionStatus>({ state: 'checking', label: 'Checking Ollama' });
  const [input, setInput] = useState('');
  const [generation, setGeneration] = useState<{ requestId: string; messageId: string } | null>(null);
  const [error, setError] = useState('');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [activities, setActivities] = useState<ToolActivity[]>([]);
  const [approvals, setApprovals] = useState<ApprovalRequest[]>([]);
  const [chatOpen, setChatOpen] = useState(true);
  const [listening, setListening] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [voiceOutput, setVoiceOutput] = useState(true);
  const [voiceHint, setVoiceHint] = useState('VOICE SYSTEM READY');
  const endRef = useRef<HTMLDivElement>(null);
  const activeId = useRef<string | null>(null);
  const eventSubscribed = useRef(false);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const voiceOutputRef = useRef(true);
  const startListeningRef = useRef<() => void>(() => undefined);
  const armWakeWordRef = useRef<() => void>(() => undefined);
  useEffect(() => { activeId.current = active?.id ?? null; }, [active?.id]);
  useEffect(() => { voiceOutputRef.current = voiceOutput; }, [voiceOutput]);

  const refreshConversations = useCallback(async () => setConversations(await window.jarvis.listConversations()), []);
  const checkConnection = useCallback(async (value: Settings) => {
    setStatus({ state: 'checking', label: 'Checking Ollama' });
    try {
      const models = await window.jarvis.listModels(value);
      setStatus({ state: 'connected', label: models.length ? `Ollama · ${models.length} model${models.length === 1 ? '' : 's'}` : 'Ollama · no models' });
      return models;
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : String(cause);
      setStatus({ state: 'disconnected', label: 'Ollama unavailable', detail });
      return [];
    }
  }, []);

  const selectConversation = useCallback(async (id: string) => {
    setError('');
    try {
      const [conversation, toolActivities] = await Promise.all([
        window.jarvis.getConversation({ conversationId: id }), window.jarvis.listToolActivities({ conversationId: id }),
      ]);
      setActive(conversation); setActivities(toolActivities);
    }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not load conversation.'); }
  }, []);

  const newConversation = useCallback(async () => {
    const created = await window.jarvis.createConversation();
    setActive(created);
    setActivities([]);
    await refreshConversations();
  }, [refreshConversations]);

  useEffect(() => {
    void (async () => {
      try {
        const [storedSettings, storedConversations] = await Promise.all([window.jarvis.getSettings(), window.jarvis.listConversations()]);
        setSettings(storedSettings); setConversations(storedConversations); void checkConnection(storedSettings);
        if (storedConversations[0]) await selectConversation(storedConversations[0].id); else await newConversation();
      } catch (cause) { setError(cause instanceof Error ? cause.message : 'Aurex could not start.'); }
    })();
  }, [checkConnection, newConversation, selectConversation]);

  useEffect(() => {
    if (eventSubscribed.current) return;
    eventSubscribed.current = true;
    window.jarvis.onAssistantEvent((event: AssistantEvent) => {
    if (event.type === 'assistant-unavailable') {
      window.speechSynthesis?.cancel();
      setSpeaking(false); setGeneration(null); setApprovals([]);
      setStatus({ state: 'disconnected', label: 'Assistant core unavailable', detail: event.message });
      setError(event.message);
      return;
    }
    if (event.type === 'generation-started') {
      setGeneration({ requestId: event.requestId, messageId: event.messageId });
      if (activeId.current === event.conversationId) setActive((current) => current ? { ...current, messages: [...current.messages, { id: event.messageId, conversationId: event.conversationId, role: 'assistant', content: '', createdAt: new Date().toISOString() }] } : current);
    }
    if (event.type === 'generation-chunk' && activeId.current === event.conversationId) {
      setActive((current) => current ? { ...current, messages: current.messages.map((message) => message.id === event.messageId ? { ...message, content: message.content + event.chunk } : message) } : current);
    }
    if (event.type === 'generation-complete') {
      setGeneration(null); void refreshConversations();
      if (activeId.current === event.conversationId) setActive((current) => current ? { ...current, messages: current.messages.map((message) => message.id === event.message.id ? event.message : message) } : current);
      if (voiceOutputRef.current && 'speechSynthesis' in window && event.message.content.trim()) {
        window.speechSynthesis.cancel();
        const utterance = new SpeechSynthesisUtterance(event.message.content.replace(/[*_`#]/g, ''));
        utterance.rate = .98; utterance.pitch = .86;
        utterance.onstart = () => setSpeaking(true);
        utterance.onend = () => { setSpeaking(false); window.setTimeout(() => armWakeWordRef.current(), 350); };
        utterance.onerror = () => { setSpeaking(false); armWakeWordRef.current(); };
        window.speechSynthesis.speak(utterance);
      } else armWakeWordRef.current();
    }
    if (event.type === 'generation-cancelled') { setGeneration(null); setApprovals((current) => current.filter((approval) => approval.requestId !== event.requestId)); void refreshConversations(); }
    if (event.type === 'generation-error') { setGeneration(null); setError(event.message); speakLocal(event.message); void refreshConversations(); }
    if (event.type === 'tool-activity') setActivities((current) => {
      if (activeId.current !== event.activity.conversationId) return current;
      const exists = current.some((activity) => activity.id === event.activity.id);
      return exists ? current.map((activity) => activity.id === event.activity.id ? event.activity : activity) : [...current, event.activity];
    });
    if (event.type === 'approval-requested') setApprovals((current) => [...current, event.approval]);
    if (event.type === 'approval-resolved') setApprovals((current) => current.filter((approval) => approval.approvalId !== event.approvalId));
    });
  }, [refreshConversations]);

  useEffect(() => { endRef.current?.scrollIntoView({ behavior: 'smooth' }); }, [active?.messages]);

  async function sendContent(content: string) {
    if (!content || !active || generation) return;
    setInput(''); setError('');
    try {
      const result = await window.jarvis.sendMessage({ conversationId: active.id, content });
      setGeneration((current) => current ?? { requestId: result.requestId, messageId: '' });
      setActive((current) => current && !current.messages.some((message) => message.id === result.userMessage.id) ? { ...current, messages: [...current.messages, result.userMessage] } : current);
      void refreshConversations();
    } catch (cause) { const message = cause instanceof Error ? cause.message : 'Could not send message.'; setError(message); setInput(content); speakLocal(message); }
  }

  async function submit(event: FormEvent) { event.preventDefault(); await sendContent(input.trim()); }

  function armWakeWord() {
    setListening(false); setVoiceHint('SAY “AUREX”');
    void window.jarvis.startWakeWord().catch((cause) => {
      const message = cause instanceof Error ? cause.message : 'Wake-word listener could not start.';
      setError(message); setVoiceHint('WAKE WORD UNAVAILABLE');
    });
  }
  armWakeWordRef.current = armWakeWord;

  function speakLocal(text: string, returnToWakeWord = true) {
    if (!('speechSynthesis' in window)) { if (returnToWakeWord) armWakeWordRef.current(); return; }
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.rate = .94; utterance.pitch = .82;
    utterance.onstart = () => setSpeaking(true);
    utterance.onend = () => { setSpeaking(false); if (returnToWakeWord) window.setTimeout(() => armWakeWordRef.current(), 300); };
    utterance.onerror = () => { setSpeaking(false); if (returnToWakeWord) armWakeWordRef.current(); };
    window.speechSynthesis.speak(utterance);
  }

  function acknowledgeWakeWord() {
    window.speechSynthesis?.cancel(); setError(''); setVoiceHint('WAKE WORD DETECTED');
    if (!('speechSynthesis' in window)) { startListeningRef.current(); return; }
    const acknowledgement = new SpeechSynthesisUtterance('Yes, sir?');
    acknowledgement.rate = .96; acknowledgement.pitch = .82;
    acknowledgement.onstart = () => setSpeaking(true);
    acknowledgement.onend = () => { setSpeaking(false); window.setTimeout(() => startListeningRef.current(), 180); };
    acknowledgement.onerror = () => { setSpeaking(false); startListeningRef.current(); };
    window.speechSynthesis.speak(acknowledgement);
  }

  useEffect(() => {
    const subscriptionId = window.jarvis.onWakeWord(() => acknowledgeWakeWord());
    return () => window.jarvis.removeWakeWordListener(subscriptionId);
  }, []);

  function handleVoiceTranscript(transcript: string) {
    const command = transcript.trim();
    const normalized = command.toLowerCase().replace(/[.,!?]/g, '');
    setInput('');
    if (/\b(open|show) (the )?chat\b/.test(normalized)) {
      void window.jarvis.setInterfaceMode({ mode: 'chat' }); setChatOpen(true); speakLocal('Opening chat, Rahul sir.'); return;
    }
    if (/\b(close|hide) (the )?chat\b/.test(normalized)) {
      setChatOpen(false); void window.jarvis.setInterfaceMode({ mode: 'orb' }); speakLocal('Closing chat. Voice interface active.'); return;
    }
    if (/\b(open|show) settings\b/.test(normalized)) {
      void window.jarvis.setInterfaceMode({ mode: 'settings' }); setSettingsOpen(true); speakLocal('Opening settings.', false); return;
    }
    if (/\b(new|start) conversation\b/.test(normalized)) {
      void newConversation().then(() => speakLocal('New conversation ready.')); return;
    }
    void sendContent(command);
  }

  function toggleListening() {
    if (listening) return;
    if (speaking) return;
    if (generation) { setVoiceHint('AUREX IS THINKING'); return; }
    window.speechSynthesis?.cancel(); setSpeaking(false); setError('');
    setListening(true); setVoiceHint('LISTENING · SPEAK NOW');
    void window.jarvis.listen().then((transcript) => {
      setListening(false);
      setVoiceHint('VOICE SYSTEM READY');
      if (transcript) handleVoiceTranscript(transcript);
      else window.setTimeout(() => armWakeWordRef.current(), 400);
    }).catch((cause) => {
      setListening(false); setVoiceHint('MICROPHONE UNAVAILABLE');
      const message = cause instanceof Error ? cause.message : 'Windows speech recognition could not start.';
      setError(message); speakLocal(message);
    });
  }
  startListeningRef.current = toggleListening;

  useEffect(() => {
    if (!active || startupGreetingPlayed) return;
    let wakeFallback = 0;
    const timer = window.setTimeout(() => {
      if (startupGreetingPlayed) return;
      startupGreetingPlayed = true;
      speakLocal('Welcome, Rahul sir. The Aurex interface is ready.');
      wakeFallback = window.setTimeout(() => armWakeWordRef.current(), 4_000);
    }, 700);
    return () => { window.clearTimeout(timer); window.clearTimeout(wakeFallback); };
  }, [active?.id]);

  async function cancel() { if (generation) await window.jarvis.cancelGeneration({ requestId: generation.requestId }); }

  const visualState = listening ? 'listening' : speaking ? 'speaking' : generation ? 'thinking' : 'idle';
  const stateLabel = listening ? 'VOICE LINK ACTIVE' : speaking ? 'RESPONDING' : generation ? 'PROCESSING REQUEST' : status.state === 'disconnected' ? 'LOCAL CORE OFFLINE' : 'SYSTEM ONLINE';
  const latestPrompt = [...(active?.messages ?? [])].reverse().find((message) => message.role === 'user')?.content;
  const connectionLabel = status.state === 'connected' ? 'CONNECTED' : status.state === 'checking' ? 'CHECKING' : 'OFFLINE';

  return <div className={`command-shell ${chatOpen ? '' : 'focus-mode'}`}>
    <header className="command-header">
      <div className="brand-lockup"><span className="brand-mark">A</span><div><strong>AUREX</strong><small>LOCAL INTELLIGENCE</small></div></div>
      <div className="mission-title"><h1>AUREX</h1><p>PRIVATE DESKTOP INTELLIGENCE // SECURE CONTROL LAYER</p></div>
      <div className="header-status"><span className={`connection-pill ${status.state}`}>{connectionLabel}</span><strong>{new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</strong><small>LOCAL SYSTEM</small></div>
    </header>
    <div className="command-grid">
      <aside className="system-rail">
        <section>
          <div className="rail-heading"><span>01</span> SYSTEM STATUS</div>
          <StatusCard label="AI CORE" value={connectionLabel} tone={status.state === 'connected' ? 'good' : status.state === 'checking' ? 'warn' : 'bad'} detail={status.label} />
          <StatusCard label="VOICE LINK" value={listening ? 'LISTENING' : speaking ? 'SPEAKING' : 'READY'} tone={listening || speaking ? 'active' : 'good'} detail={voiceHint} />
          <StatusCard label="MODEL" value={settings.model || 'NOT SET'} tone={settings.model ? 'good' : 'warn'} detail="LOCAL OLLAMA" />
          <StatusCard label="SAFE TOOLS" value="7 REGISTERED" tone="active" detail="VALIDATED ACTIONS" />
        </section>
        <section className="session-section">
          <div className="rail-heading"><span>02</span> SESSIONS</div>
          <button className="new-session" onClick={() => void newConversation()}><Plus /> NEW SESSION</button>
          <div className="session-list">{conversations.slice(0, 5).map((conversation) => <button className={conversation.id === active?.id ? 'selected' : ''} key={conversation.id} onClick={() => void selectConversation(conversation.id)}><i /><span>{conversation.title}</span></button>)}</div>
        </section>
        <div className="rail-controls">
          <button onClick={() => { void window.jarvis.setInterfaceMode({ mode: 'settings' }); setSettingsOpen(true); }}><Gear /> SETTINGS</button>
          <button className={voiceOutput ? 'enabled' : ''} onClick={() => setVoiceOutput((value) => !value)}><Volume off={!voiceOutput} /> VOICE {voiceOutput ? 'ON' : 'OFF'}</button>
        </div>
      </aside>
      <main className="core-deck">
        <div className="deck-corners" aria-hidden="true" />
        <div className="deck-heading"><span>NEURAL INTERFACE</span><strong>{stateLabel}</strong><span>ENCRYPTED // LOCAL</span></div>
        <div className="core-layout">
          <div className="core-annotation left"><small>CORE STATE</small><strong>{visualState.toUpperCase()}</strong><i /></div>
          <div className="reactor-wrap"><div className="reactor-orbit orbit-a" /><div className="reactor-orbit orbit-b" /><div className="reactor-orbit orbit-c" /><button className="globe-trigger" onClick={toggleListening} aria-label={listening ? 'Listening' : 'Speak to Aurex'}><JarvisGlobe state={visualState} /></button></div>
          <div className="core-annotation right"><small>VOICE CHANNEL</small><strong>{listening ? 'OPEN' : 'STANDBY'}</strong><i /></div>
        </div>
        <div className={`state-banner ${visualState}`}><i /> {stateLabel} <i /></div>
        <div className={`signal-wave ${visualState}`} aria-hidden="true">{Array.from({ length: 31 }, (_, index) => <i key={index} style={{ '--i': index } as CSSProperties} />)}</div>
        <button className={`voice-command ${listening ? 'active' : ''}`} onClick={toggleListening}><Mic /> {listening ? 'LISTENING - SPEAK NOW' : 'ACTIVATE VOICE LINK'}</button>
        <div className="current-directive"><span>CURRENT DIRECTIVE</span><p>{latestPrompt || 'Awaiting your command.'}</p></div>
      </main>

    {chatOpen && <aside className="command-rail">
      <header><div><span>03 // COMMAND STREAM</span><h2>{active?.title ?? 'New session'}</h2></div><div className="drawer-actions"><button onClick={() => void newConversation()} aria-label="New conversation"><Plus /></button><button onClick={() => { void window.jarvis.setInterfaceMode({ mode: 'settings' }); setSettingsOpen(true); }} aria-label="Settings"><Gear /></button></div></header>
      <section className="command-messages">
        {error && <div className="error-banner"><span>{error}</span><button onClick={() => setError('')} aria-label="Dismiss"><Close /></button></div>}
        {active?.messages.map((message) => <MessageBubble key={message.id} message={message} streaming={generation?.messageId === message.id} />)}
        {!!activities.length && <ToolActivityPanel activities={activities} />}
        <div ref={endRef} />
      </section>
      <form className="command-composer" onSubmit={submit}>
        <textarea autoFocus value={input} onChange={(event) => setInput(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); } }} placeholder="Type a command…" rows={1} />
        {generation ? <button type="button" onClick={() => void cancel()} aria-label="Cancel generation"><Stop /></button> : <button disabled={!input.trim()} aria-label="Send message"><Send /></button>}
      </form>
    </aside>}
    </div>

    <div className="approval-layer">{approvals.filter((approval) => approval.conversationId === active?.id).map((approval) => <ApprovalCard key={approval.approvalId} approval={approval} onDecision={async (approved) => { await window.jarvis.resolveApproval({ approvalId: approval.approvalId, approved }); }} />)}</div>
    {settingsOpen && <SettingsDialog initial={settings} status={status} onClose={() => { setSettingsOpen(false); void window.jarvis.setInterfaceMode({ mode: chatOpen ? 'chat' : 'orb' }); }} onSave={async (value) => { const saved = await window.jarvis.saveSettings(value); setSettings(saved); await checkConnection(saved); setSettingsOpen(false); await window.jarvis.setInterfaceMode({ mode: chatOpen ? 'chat' : 'orb' }); }} />}
  </div>;
}

function StatusCard({ label, value, detail, tone }: { label: string; value: string; detail: string; tone: 'good' | 'warn' | 'bad' | 'active' }) {
  return <div className={`status-card ${tone}`}><div><span>{label}</span><strong>{value}</strong></div><small>{detail}</small><i /></div>;
}

function MessageBubble({ message, streaming }: { message: Message; streaming: boolean }) {
  return <article className={`message ${message.role}`}><div className="avatar">{message.role === 'user' ? 'YOU' : 'AX'}</div><div className="message-body"><div className="message-meta">{message.role === 'user' ? 'OPERATOR' : 'AUREX'}</div><div className="message-content">{message.content || (streaming ? <span className="thinking"><i /><i /><i /></span> : '')}{streaming && message.content && <span className="cursor" />}</div></div></article>;
}

function JarvisGlobe({ state }: { state: 'idle' | 'listening' | 'thinking' | 'speaking' }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = canvasRef.current; if (!canvas) return;
    const context = canvas.getContext('2d'); if (!context) return;
    let frameId = 0;
    const render = (now: number) => {
      const size = canvas.clientWidth; const ratio = Math.min(window.devicePixelRatio || 1, 2);
      if (canvas.width !== Math.round(size * ratio)) { canvas.width = Math.round(size * ratio); canvas.height = Math.round(size * ratio); }
      context.setTransform(ratio, 0, 0, ratio, 0, 0); context.clearRect(0, 0, size, size);
      const center = size / 2; const time = now * .001;
      const energy = state === 'idle' ? .22 : state === 'listening' ? .78 : state === 'thinking' ? 1 : .68;
      context.save(); context.translate(center, center); context.globalCompositeOperation = 'source-over';

      const base = size * .34;
      const path = new Path2D();
      for (let point = 0; point <= 180; point += 1) {
        const angle = point / 180 * Math.PI * 2;
        const noise = Math.sin(angle * 3 + time * 1.15) * .45 + Math.sin(angle * 7 - time * 1.8) * .28 + Math.sin(angle * 13 + time * .72) * .15;
        const radius = base * (1 + noise * (.018 + energy * .042));
        const x = Math.cos(angle) * radius; const y = Math.sin(angle) * radius;
        if (point === 0) path.moveTo(x, y); else path.lineTo(x, y);
      }
      path.closePath();
      const glow = context.createRadialGradient(-base * .28, -base * .32, base * .03, 0, 0, base * 1.18);
      glow.addColorStop(0, 'rgba(196,255,230,.88)'); glow.addColorStop(.2, 'rgba(101,239,189,.78)'); glow.addColorStop(.52, 'rgba(22,159,118,.62)'); glow.addColorStop(.8, 'rgba(4,70,54,.48)'); glow.addColorStop(1, 'rgba(0,16,13,.16)');
      context.shadowColor = '#38dfa0'; context.shadowBlur = 20 + energy * 24; context.fillStyle = glow; context.fill(path);
      context.shadowBlur = 10; context.strokeStyle = 'rgba(172,255,218,.74)'; context.lineWidth = 1.25; context.stroke(path);

      context.save(); context.clip(path); context.shadowBlur = 0;
      context.globalAlpha = .44; context.globalCompositeOperation = 'screen'; context.lineCap = 'round'; context.shadowBlur = 6;
      const ribbonColors = ['#8f94ff','#e28bcb','#789cff','#b987e3','#6ccdbb'];
      for (let ribbon = 0; ribbon < 5; ribbon += 1) {
        context.beginPath();
        for (let step = 0; step <= 80; step += 1) {
          const x = -base * 1.18 + step / 80 * base * 2.36;
          const y = Math.sin(step * .075 + time * (.55 + ribbon * .06) + ribbon * 1.17) * base * (.18 + ribbon * .012) + (ribbon - 2) * base * .13;
          if (step === 0) context.moveTo(x, y); else context.lineTo(x, y);
        }
        context.strokeStyle = ribbonColors[ribbon % ribbonColors.length] ?? '#a7b6ff';
        context.lineWidth = base * (.075 + (ribbon % 3) * .018); context.shadowColor = ribbonColors[ribbon % ribbonColors.length] ?? '#a7b6ff'; context.stroke();
      }
      context.globalAlpha = 1; context.globalCompositeOperation = 'source-over'; context.shadowBlur = 0;
      for (let latitude = -3; latitude <= 3; latitude += 1) {
        context.beginPath(); context.strokeStyle = `rgba(218,255,238,${.06 + Math.abs(latitude) * .01})`; context.lineWidth = .5;
        context.ellipse(0, latitude * base * .23, base * .95, base * (.17 + Math.abs(latitude) * .015), 0, 0, Math.PI * 2); context.stroke();
      }
      for (let longitude = 0; longitude < 5; longitude += 1) {
        context.beginPath(); context.strokeStyle = 'rgba(218,255,238,.07)'; context.lineWidth = .45;
        context.ellipse(0, 0, base * (.15 + longitude * .15), base, time * .05, 0, Math.PI * 2); context.stroke();
      }
      context.restore();

      const core = context.createRadialGradient(-base * .12, -base * .15, 0, 0, 0, base * .42);
      core.addColorStop(0, 'rgba(235,255,247,.58)'); core.addColorStop(.2, 'rgba(164,245,210,.42)'); core.addColorStop(.58, 'rgba(63,211,154,.17)'); core.addColorStop(1, 'rgba(0,115,78,0)');
      context.fillStyle = core; context.beginPath(); context.arc(0, 0, base * (.5 + Math.sin(time * 2.4) * .025), 0, Math.PI * 2); context.fill();
      context.restore(); frameId = requestAnimationFrame(render);
    };
    frameId = requestAnimationFrame(render); return () => cancelAnimationFrame(frameId);
  }, [state]);
  return <canvas ref={canvasRef} className={`jarvis-globe ${state}`} aria-hidden="true" />;
}

function ToolActivityPanel({ activities }: { activities: ToolActivity[] }) {
  return <section className="tool-activity-panel"><div className="tool-panel-title">ACTIVITY</div>{activities.map((activity) => <div className={`tool-activity ${activity.status}`} key={activity.id}>
    <i /><div><strong>{activity.toolName.replaceAll('_', ' ')}</strong><span>{activity.summary}</span>{activity.sanitizedResult && <small>{activity.sanitizedResult}</small>}</div>
    <em>{activity.status.replace('_', ' ')}{activity.durationMs !== undefined ? ` · ${activity.durationMs} ms` : ''}</em>
  </div>)}</section>;
}

function ApprovalCard({ approval, onDecision }: { approval: ApprovalRequest; onDecision: (approved: boolean) => Promise<void> }) {
  const destination = approval.exactArguments.destination;
  return <div className="approval-card"><div><strong>Permission required</strong><p>{approval.summary}</p>{typeof destination === 'string' && <code>{destination}</code>}<details><summary>Exact validated arguments</summary><pre>{JSON.stringify(approval.exactArguments, null, 2)}</pre></details></div><div className="approval-actions"><button className="secondary" onClick={() => void onDecision(false)}>Deny</button><button className="primary" onClick={() => void onDecision(true)}>Allow once</button></div></div>;
}

function SettingsDialog({ initial, status, onClose, onSave }: { initial: Settings; status: ConnectionStatus; onClose: () => void; onSave: (settings: Settings) => Promise<void> }) {
  const [draft, setDraft] = useState(initial);
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [apps, setApps] = useState<RegisteredApp[]>([]);
  const [selection, setSelection] = useState<ExecutableSelection | null>(null);
  const [appName, setAppName] = useState('');
  const [domain, setDomain] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  async function loadModels() {
    setLoading(true); setError('');
    try { setModels(await window.jarvis.listModels(draft)); }
    catch (cause) { setModels([]); setError(cause instanceof Error ? cause.message : 'Could not connect to Ollama.'); }
    finally { setLoading(false); }
  }
  async function chooseExecutable() {
    const chosen = await window.jarvis.pickExecutable();
    if (!chosen) return;
    setSelection(chosen); setAppName(chosen.fileName.replace(/\.exe$/i, ''));
  }
  async function addApp() {
    if (!selection || !appName.trim()) return;
    const registered = await window.jarvis.registerApp({ name: appName.trim(), selectionToken: selection.selectionToken });
    setApps((current) => [...current, registered].sort((a, b) => a.name.localeCompare(b.name)));
    setSelection(null); setAppName('');
  }
  function addDomain() {
    const value = domain.trim().toLowerCase();
    if (!value || draft.approvedDomains.includes(value)) return;
    if (!/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(value)) { setError('Enter a hostname such as example.com, without a scheme or path.'); return; }
    setDraft({ ...draft, approvedDomains: [...draft.approvedDomains, value] }); setDomain(''); setError('');
  }
  useEffect(() => { void loadModels(); void window.jarvis.listRegisteredApps().then(setApps); }, []);
  const toolOptions: Array<{ id: ToolName; label: string }> = [
    { id: 'open_app', label: 'Open registered apps' }, { id: 'get_system_info', label: 'Read system information' },
    { id: 'get_battery_status', label: 'Read battery status' }, { id: 'create_note', label: 'Create notes' },
    { id: 'list_notes', label: 'List notes' }, { id: 'read_note', label: 'Read notes' },
  ];
  return <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section className="modal settings-modal" role="dialog" aria-modal="true" aria-labelledby="settings-title">
      <header><div><h2 id="settings-title">Settings</h2><p>Configure Ollama and explicit laptop-control permissions.</p></div><button className="icon-button" onClick={onClose}><Close /></button></header>
      <div className="settings-scroll">
        <div className="settings-section"><h3>Ollama</h3>
          <label>Ollama endpoint<input value={draft.endpoint} onChange={(event) => setDraft({ ...draft, endpoint: event.target.value })} placeholder="http://127.0.0.1:11434" /></label>
          <div className="field-row"><label>Tool-capable model<select value={draft.model} onChange={(event) => setDraft({ ...draft, model: event.target.value })}><option value="">Select an installed model</option>{models.map((model) => <option key={model.name} value={model.name}>{model.name}</option>)}</select></label><button className="refresh" onClick={() => void loadModels()} disabled={loading}>{loading ? 'Checking…' : 'Refresh'}</button></div>
          {!error && models.length === 0 && !loading && <p className="field-hint">No models found. Pull a tool-capable model, then refresh.</p>}
          <div className={`modal-status ${status.state}`}><i /> Current status: {status.label}</div>
        </div>
        <div className="settings-section"><h3>Application allowlist</h3><p className="section-help">Only executables selected here can be opened. Aurex never supplies paths or arguments.</p>
          <div className="registered-list">{apps.map((registered) => <div key={registered.id}><span><strong>{registered.name}</strong><small title={registered.displayPath}>{registered.displayPath}</small></span><button onClick={() => void window.jarvis.removeRegisteredApp({ appId: registered.id }).then(() => setApps((current) => current.filter((app) => app.id !== registered.id)))}>Remove</button></div>)}</div>
          {selection ? <div className="app-registration"><input aria-label="Friendly app name" value={appName} onChange={(event) => setAppName(event.target.value)} /><span title={selection.displayPath}>{selection.fileName}</span><button className="refresh" onClick={() => void addApp()}>Add</button></div> : <button className="secondary inline-action" onClick={() => void chooseExecutable()}>Choose .exe…</button>}
        </div>
        <div className="settings-section"><h3>Approved website domains</h3><p className="section-help">Exact approved hostnames open directly. Every other destination asks first.</p>
          <div className="chip-list">{draft.approvedDomains.map((item) => <span key={item}>{item}<button aria-label={`Remove ${item}`} onClick={() => setDraft({ ...draft, approvedDomains: draft.approvedDomains.filter((value) => value !== item) })}>×</button></span>)}</div>
          <div className="domain-row"><input value={domain} onChange={(event) => setDomain(event.target.value)} placeholder="example.com" /><button className="refresh" onClick={addDomain}>Add domain</button></div>
        </div>
        <div className="settings-section"><h3>Routine authorization</h3><p className="section-help">Selected tools may run without asking. Unapproved website domains always ask.</p>
          <div className="permission-grid">{toolOptions.map((tool) => <label key={tool.id}><input type="checkbox" checked={draft.autoApproveTools.includes(tool.id)} onChange={(event) => setDraft({ ...draft, autoApproveTools: event.target.checked ? [...draft.autoApproveTools, tool.id] : draft.autoApproveTools.filter((item) => item !== tool.id) })} />{tool.label}</label>)}</div>
        </div>
        {error && <p className="field-error">{error}</p>}
      </div>
      <footer><button className="secondary" onClick={onClose}>Cancel</button><button className="primary" disabled={!draft.endpoint || !draft.model} onClick={() => void onSave(draft)}>Save changes</button></footer>
    </section>
  </div>;
}
