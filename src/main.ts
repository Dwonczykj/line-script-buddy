import { AudioManager } from './audio-manager';
import { DebugGeminiSession } from './debug-gemini-session';
import { GeminiSession } from './gemini-session';
import { Visualizer } from './visualizer';
import { parseScript, type ParsedScript, type ScriptLine } from './script-parser';

// --- DOM refs ---
const setupEl = document.getElementById('setup')!;
const roleSelectEl = document.getElementById('role-select')!;
const sessionEl = document.getElementById('session')!;

// Setup
const fileInput = document.getElementById('file-upload') as HTMLInputElement;
const uploadLabel = document.getElementById('upload-label')!;
const uploadText = uploadLabel.querySelector('.upload-text')!;
const instructionsInput = document.getElementById('instructions') as HTMLTextAreaElement;
const startBtn = document.getElementById('start-btn') as HTMLButtonElement;
const debugStartBtn = document.getElementById('debug-start-btn') as HTMLButtonElement;
const envWarning = document.getElementById('env-warning') as HTMLParagraphElement;

// Role select
const parseStatus = document.getElementById('parse-status')!;
const roleList = document.getElementById('role-list')!;
const roleConfirmBtn = document.getElementById('role-confirm-btn') as HTMLButtonElement;

// Session
const callBtn = document.getElementById('call-btn') as HTMLButtonElement;
const muteBtn = document.getElementById('mute-btn') as HTMLButtonElement;
const micOn = document.getElementById('mic-on')!;
const micOff = document.getElementById('mic-off')!;
const statusEl = document.getElementById('status')!;
const canvas = document.getElementById('visualizer') as HTMLCanvasElement;
const chatInput = document.getElementById('chat-input') as HTMLInputElement;
const sendBtn = document.getElementById('send-btn') as HTMLButtonElement;
const stopBtn = document.getElementById('stop-btn') as HTMLButtonElement;
const lineIndicator = document.getElementById('line-indicator')!;
const sessionBadge = document.getElementById('session-status-badge')!;
const badgeLabel = document.getElementById('badge-label')!;
const micMeter = document.getElementById('mic-meter')!;
const micMeterFill = document.getElementById('mic-meter-fill')!;
const micMeterLabel = document.getElementById('mic-meter-label')!;

const geminiKey = import.meta.env.VITE_GEMINI_API_KEY ?? '';
const openaiKey = import.meta.env.VITE_OPENAI_API_KEY ?? '';
console.log('[LSB] Gemini key:', geminiKey ? `${geminiKey.slice(0, 8)}...` : 'MISSING');
console.log('[LSB] OpenAI key:', openaiKey ? `${openaiKey.slice(0, 8)}...` : 'MISSING');

if (!geminiKey || !openaiKey) {
  envWarning.hidden = false;
  envWarning.textContent = !geminiKey
    ? 'Missing VITE_GEMINI_API_KEY in .env — all voice sessions need it'
    : 'Missing VITE_OPENAI_API_KEY in .env — script sessions need it, but debug voice still works';
}

// --- State ---
let scriptText = '';
let parsedScript: ParsedScript | null = null;
let selectedRole = '';
let audio: AudioManager | null = null;
let gemini: GeminiSession | DebugGeminiSession | null = null;
let viz: Visualizer | null = null;
let outputSampleRate = 24000;
let isMuted = false;
let micMeterAnimId = 0;
let isParsing = false;
let isDebugSession = false;

// --- Step 1: Setup — parse starts immediately on file upload ---

function updateStartBtn(): void {
  startBtn.disabled = !(geminiKey && openaiKey && parsedScript && selectedRole);
  debugStartBtn.disabled = !geminiKey;
}

fileInput.addEventListener('change', () => {
  const file = fileInput.files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    scriptText = reader.result as string;
    console.log('[LSB] Script loaded:', file.name, `(${scriptText.length} chars)`);
    uploadText.textContent = file.name;
    uploadLabel.classList.add('has-file');
    // Immediately start parsing
    if (openaiKey) {
      beginParsing();
    }
  };
  reader.readAsText(file);
});

const uploadHint = uploadLabel.querySelector('.upload-hint')!;
const parseProgress = document.getElementById('parse-progress')!;
const roleSection = document.getElementById('inline-roles')!;
const inlineRoleList = document.getElementById('inline-role-list')!;

async function beginParsing(): Promise<void> {
  if (isParsing) return;
  isParsing = true;
  parsedScript = null;
  selectedRole = '';

  // Show progress in the setup card
  parseProgress.hidden = false;
  parseProgress.textContent = 'Parsing script...';
  parseProgress.className = 'parse-progress parsing';
  roleSection.hidden = true;
  updateStartBtn();

  try {
    console.log('[LSB] Parsing script...');
    parsedScript = await parseScript(openaiKey, scriptText);
    console.log('[LSB] Parse complete:', parsedScript.speakers.length, 'speakers,', parsedScript.lines.length, 'lines');
    console.log('[LSB] Speakers:', parsedScript.speakers);

    parseProgress.textContent = `Found ${parsedScript.speakers.length} roles and ${parsedScript.lines.length} lines — choose your role:`;
    parseProgress.className = 'parse-progress done';

    // Show inline role buttons
    inlineRoleList.innerHTML = '';
    for (const speaker of parsedScript.speakers) {
      const btn = document.createElement('button');
      btn.className = 'role-btn';
      btn.textContent = speaker;
      btn.addEventListener('click', () => {
        inlineRoleList.querySelectorAll('.role-btn').forEach((b) => b.classList.remove('selected'));
        btn.classList.add('selected');
        selectedRole = speaker;
        updateStartBtn();
      });
      inlineRoleList.appendChild(btn);
    }
    roleSection.hidden = false;
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    parseProgress.textContent = `Error: ${msg}`;
    parseProgress.className = 'parse-progress error';
    console.error('[LSB] Parse error:', err);
  } finally {
    isParsing = false;
  }
}

startBtn.addEventListener('click', startSession);
debugStartBtn.addEventListener('click', startDebugSession);

// --- Step 3: Voice session ---

async function startSession(): Promise<void> {
  if (!parsedScript || !selectedRole) return;
  isDebugSession = false;

  roleSelectEl.hidden = true;
  sessionEl.hidden = false;
  setStatus('Requesting microphone...', 'connecting');
  setBadge('Requesting mic...', 'connecting');
  updateLineIndicator(parsedScript.lines[0]);

  try {
    console.log('[LSB] Starting mic...');
    audio = new AudioManager();
    await audio.startMic();
    console.log('[LSB] Mic started OK');
    setStatus('Connecting to Gemini...', 'connecting');
    setBadge('Connecting...', 'connecting');

    gemini = new GeminiSession(
      geminiKey,
      parsedScript.lines,
      selectedRole,
      instructionsInput.value.trim(),
      {
        onConnected: () => {
          console.log('[LSB] Gemini connected!');
          const session = getScriptSession();
          if (!session) return;
          const line = session.getCurrentLine();
          console.log('[LSB] First line:', line.speaker, '-', line.text.slice(0, 50));
          console.log('[LSB] Is user turn:', session.isUserTurn());
          setStatus(session.isUserTurn() ? 'Connected — Your turn' : 'Connected — Coach is speaking', 'connected');
          setBadge(session.isUserTurn() ? 'Listening' : 'Speaking', session.isUserTurn() ? 'listening' : 'speaking');
          micMeter.hidden = false;
          startMicMeter();
          updateLineIndicator(line);
        },
        onAudio: (b64: string, mimeType: string) => {
          const rateMatch = mimeType.match(/rate=(\d+)/);
          const rate = rateMatch ? parseInt(rateMatch[1]) : 24000;
          if (rate !== outputSampleRate) {
            outputSampleRate = rate;
            audio?.initPlayback(rate);
          }
          audio?.playChunk(b64);
          setAgentListening(false);
          setStatus('Coach is speaking...', 'connected');
          setBadge('Speaking', 'speaking');
        },
        onText: (text: string) => {
          console.log('[Gemini]', text);
        },
        onTurnComplete: () => {
          const session = getScriptSession();
          console.log('[LSB] Turn complete. User turn:', session?.isUserTurn(), '| Cursor:', session?.getCursor());
          // Agent finished speaking — advance cursor
          if (session && !session.isUserTurn()) {
            session.advanceCursor();
          }
          setAgentListening(!!session?.isUserTurn());
          setStatus(session?.isUserTurn() ? 'Listening — Your turn' : 'Coach is speaking...', 'connected');
          setBadge(session?.isUserTurn() ? 'Listening' : 'Speaking', session?.isUserTurn() ? 'listening' : 'speaking');
        },
        onInterrupted: () => {
          console.log('[LSB] Interrupted — flushing playback');
          audio?.flushPlayback();
          setAgentListening(true);
        },
        onError: (msg: string) => {
          console.error('[LSB] ERROR:', msg);
          setStatus(`Error: ${msg}`, 'error');
          setBadge('Error', 'error');
        },
        onCursorChange: (_index: number, line: ScriptLine) => {
          updateLineIndicator(line);
        },
      },
    );

    console.log('[LSB] Connecting to Gemini live API...');
    await gemini.connect();
    console.log('[LSB] Gemini connect() resolved — WebSocket open, waiting for setupComplete...');
    setStatus('Connected — waiting for setup...', 'connecting');
    audio.initPlayback(outputSampleRate);
    console.log('[LSB] Playback initialized at', outputSampleRate, 'Hz');

    let audioChunkCount = 0;
    audio.onAudioChunk = (b64: string) => {
      if (!isMuted) {
        audioChunkCount++;
        if (audioChunkCount <= 3 || audioChunkCount % 100 === 0) {
          console.log('[LSB] Sending mic audio chunk #' + audioChunkCount, `(${b64.length} bytes b64)`);
        }
        gemini?.sendAudio(b64);
      }
    };

    viz = new Visualizer(canvas, () => ({
      input: isMuted ? 0 : (audio?.getInputLevel() ?? 0),
      output: audio?.getOutputLevel() ?? 0,
    }));
    viz.start();
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    statusEl.textContent = `Error: ${msg}`;
    console.error(err);
  }
}

async function startDebugSession(): Promise<void> {
  if (!geminiKey) return;
  isDebugSession = true;
  setAgentListening(false);

  roleSelectEl.hidden = true;
  sessionEl.hidden = false;
  setStatus('Requesting microphone...', 'connecting');
  showDebugIndicator('Connecting to debug voice session...');

  try {
    console.log('[LSB] Starting debug mic...');
    audio = new AudioManager();
    await audio.startMic();
    console.log('[LSB] Debug mic started OK');
    setStatus('Connecting to Gemini...', 'connecting');

    gemini = new DebugGeminiSession(geminiKey, instructionsInput.value.trim(), {
      onConnected: () => {
        console.log('[LSB] Debug Gemini connected!');
        setStatus('Connected — Debug agent ready', 'connected');
        setBadge('Listening', 'listening');
        micMeter.hidden = false;
        startMicMeter();
        showDebugIndicator('Live voice only. No script context is being sent.');
      },
      onAudio: (b64: string, mimeType: string) => {
        const rateMatch = mimeType.match(/rate=(\d+)/);
        const rate = rateMatch ? parseInt(rateMatch[1]) : 24000;
        if (rate !== outputSampleRate) {
          outputSampleRate = rate;
          audio?.initPlayback(rate);
        }
        audio?.playChunk(b64);
        setStatus('Debug agent is speaking...', 'connected');
        setBadge('Speaking', 'speaking');
      },
      onText: (text: string) => {
        console.log('[DebugGemini]', text);
      },
      onTurnComplete: () => {
        setStatus('Listening — Debug agent ready', 'connected');
        setBadge('Listening', 'listening');
      },
      onInterrupted: () => {
        console.log('[LSB] Debug interrupted — flushing playback');
        audio?.flushPlayback();
        setBadge('Listening', 'listening');
      },
      onError: (msg: string) => {
        console.error('[LSB] DEBUG ERROR:', msg);
        setStatus(`Error: ${msg}`, 'error');
        setBadge('Error', 'error');
      },
    });

    console.log('[LSB] Connecting to Gemini debug live API...');
    await gemini.connect();
    setStatus('Connected — waiting for setup...', 'connecting');
    audio.initPlayback(outputSampleRate);
    console.log('[LSB] Debug playback initialized at', outputSampleRate, 'Hz');

    let audioChunkCount = 0;
    audio.onAudioChunk = (b64: string) => {
      if (!isMuted) {
        audioChunkCount++;
        if (audioChunkCount <= 3 || audioChunkCount % 100 === 0) {
          console.log('[LSB] Sending debug mic audio chunk #' + audioChunkCount, `(${b64.length} bytes b64)`);
        }
        gemini?.sendAudio(b64);
      }
    };

    viz = new Visualizer(canvas, () => ({
      input: isMuted ? 0 : (audio?.getInputLevel() ?? 0),
      output: audio?.getOutputLevel() ?? 0,
    }));
    viz.start();
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    statusEl.textContent = `Error: ${msg}`;
    console.error(err);
  }
}

function setStatus(text: string, state: 'connecting' | 'connected' | 'error'): void {
  statusEl.textContent = text;
  statusEl.className = state;
}

type BadgeState = 'connecting' | 'listening' | 'speaking' | 'error';
function setBadge(label: string, state: BadgeState): void {
  badgeLabel.textContent = label;
  sessionBadge.className = 'session-status-badge ' + state;
}

function setAgentListening(isListening: boolean): void {
  sessionBadge.dataset.agentListening = String(isListening);
}


function getScriptSession(): GeminiSession | null {
  return gemini instanceof GeminiSession ? gemini : null;
}

function startMicMeter(): void {
  stopMicMeter();
  const tick = () => {
    micMeterAnimId = requestAnimationFrame(tick);
    const level = isMuted ? 0 : (audio?.getInputLevel() ?? 0);
    // Convert RMS (0-1) to a rough dB scale for display (-60 to 0)
    const db = level > 0.001 ? Math.max(-60, 20 * Math.log10(level)) : -60;
    const pct = Math.min(100, Math.max(0, ((db + 60) / 60) * 100));

    micMeterFill.style.width = `${pct}%`;
    micMeterFill.classList.toggle('hot', db > -6);
    micMeterLabel.textContent = `${Math.round(db)} dB`;
  };
  tick();
}

function stopMicMeter(): void {
  cancelAnimationFrame(micMeterAnimId);
  micMeterAnimId = 0;
}

function updateLineIndicator(line: ScriptLine): void {
  const isUser = line.speaker === selectedRole;
  const session = getScriptSession();
  const cursor = session?.getCursor() ?? 0;
  const total = session?.getTotalLines() ?? parsedScript?.lines.length ?? 0;

  lineIndicator.innerHTML = `
    <div class="line-speaker">${isUser ? 'You' : line.speaker} ${isUser ? '(your line)' : ''}</div>
    <div class="line-text">"${line.text}"</div>
    <div class="line-counter">Line ${cursor + 1} of ${total}</div>
  `;
}

function showDebugIndicator(message: string): void {
  lineIndicator.innerHTML = `
    <div class="line-speaker">Debug Voice Session</div>
    <div class="line-text">${message}</div>
  `;
}

// --- Chat input ---

function sendMessage(): void {
  const text = chatInput.value.trim();
  if (!text || !gemini) return;
  const session = getScriptSession();

  // "next" / "skip" advances cursor manually
  if (!isDebugSession && (text.toLowerCase() === 'next' || text.toLowerCase() === 'skip')) {
    session?.advanceCursor();
    chatInput.value = '';
    return;
  }

  // "start over" resets
  if (!isDebugSession && text.toLowerCase().includes('start over')) {
    session?.resetCursor();
    chatInput.value = '';
    return;
  }

  setAgentListening(false);
  gemini.sendText(text);
  chatInput.value = '';
}

sendBtn.addEventListener('click', sendMessage);
chatInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    sendMessage();
  }
});

// --- Controls ---

callBtn.addEventListener('click', endSession);
stopBtn.addEventListener('click', endSession);

muteBtn.addEventListener('click', () => {
  isMuted = !isMuted;
  muteBtn.classList.toggle('muted', isMuted);
  micOn.hidden = isMuted;
  micOff.hidden = !isMuted;
  muteBtn.querySelector('.tool-label')!.textContent = isMuted ? 'Unmute' : 'Mute';
});

function endSession(): void {
  stopMicMeter();
  viz?.stop();
  gemini?.disconnect();
  audio?.stop();
  viz = null;
  gemini = null;
  audio = null;
  parsedScript = null;
  selectedRole = '';
  isMuted = false;
  isParsing = false;
  isDebugSession = false;

  muteBtn.classList.remove('muted');
  micOn.hidden = false;
  micOff.hidden = true;
  muteBtn.querySelector('.tool-label')!.textContent = 'Mute';
  micMeter.hidden = true;

  // Reset setup card
  parseProgress.hidden = true;
  roleSection.hidden = true;
  inlineRoleList.innerHTML = '';
  uploadLabel.classList.remove('has-file');
  uploadText.textContent = 'Upload .txt script';
  fileInput.value = '';
  scriptText = '';

  sessionEl.hidden = true;
  roleSelectEl.hidden = true;
  setupEl.hidden = false;
  updateStartBtn();
}
