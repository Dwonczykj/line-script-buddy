import { AudioManager } from './audio-manager';
import { DebugGeminiSession } from './debug-gemini-session';
import { GeminiSession } from './gemini-session';
import {
  SPEAKER_VOICE_OPTIONS,
  SpeakerTts,
  type SpeakerVoiceName,
} from './speaker-tts';
import { Visualizer } from './visualizer';
import { parseScript, type ParsedScript, type ScriptLine } from './script-parser';

// --- DOM refs ---
const setupEl = document.getElementById('setup')!;
const sessionEl = document.getElementById('session')!;

// Setup
const fileInput = document.getElementById('file-upload') as HTMLInputElement;
const uploadLabel = document.getElementById('upload-label')!;
const uploadText = uploadLabel.querySelector('.upload-text')!;
const debugStartBtn = document.getElementById('debug-start-btn') as HTMLButtonElement;
const envWarning = document.getElementById('env-warning') as HTMLParagraphElement;
const voiceConfigSection = document.getElementById('voice-config')!;
const voiceConfigList = document.getElementById('voice-config-list')!;

// Session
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
const preStartPlaceholder = 'e.g. British accent or scene 2, or send to start';
const inSessionPlaceholder = 'Type a message to Coach...';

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
let speakerVoiceMap: Partial<Record<string, SpeakerVoiceName>> = {};
let audio: AudioManager | null = null;
let gemini: GeminiSession | DebugGeminiSession | null = null;
let speakerTts: SpeakerTts | null = null;
let viz: Visualizer | null = null;
let outputSampleRate = 24000;
let isMuted = false;
let micMeterAnimId = 0;
let isParsing = false;
let isDebugSession = false;
let modelOutputThisTurn = false;
let scriptedPlaybackTimer = 0;
let scriptedPlaybackToken = 0;
let isScriptedPlaybackActive = false;
let interruptedScriptLine = false;
let hasUserSpokenThisTurn = false;
let isSessionStarting = false;
let liveUserTranscript = '';
let finalUserTranscript = '';
let transcriptMatchedLine: ScriptLine | null = null;

// --- Step 1: Setup — parse starts immediately on file upload ---

function getNonUserSpeakers(): string[] {
  return parsedScript?.speakers.filter((speaker) => speaker !== selectedRole) ?? [];
}

function getActiveRole(): string {
  return getScriptSession()?.getUserRole() ?? selectedRole;
}

function getDefaultVoiceName(index: number): SpeakerVoiceName {
  return SPEAKER_VOICE_OPTIONS[index % SPEAKER_VOICE_OPTIONS.length].name;
}

function syncSpeakerVoiceMap(): void {
  const nextMap: Partial<Record<string, SpeakerVoiceName>> = {};
  const usedVoices = new Set<SpeakerVoiceName>();

  getNonUserSpeakers().forEach((speaker, index) => {
    const existingVoice = speakerVoiceMap[speaker];
    if (existingVoice) {
      nextMap[speaker] = existingVoice;
      usedVoices.add(existingVoice);
      return;
    }

    const fallbackVoice =
      SPEAKER_VOICE_OPTIONS.find((voice) => !usedVoices.has(voice.name))?.name ?? getDefaultVoiceName(index);
    nextMap[speaker] = fallbackVoice;
    usedVoices.add(fallbackVoice);
  });

  speakerVoiceMap = nextMap;
}

function hasCompleteVoiceSelections(): boolean {
  const nonUserSpeakers = getNonUserSpeakers();
  return nonUserSpeakers.every((speaker) => !!speakerVoiceMap[speaker]);
}

function canStartScriptSession(): boolean {
  return !!(geminiKey && openaiKey && parsedScript && selectedRole && hasCompleteVoiceSelections());
}

function updateControls(): void {
  const isSessionVisible = !sessionEl.hidden;
  sendBtn.disabled = !gemini && (isSessionStarting || !canStartScriptSession());
  debugStartBtn.disabled = !!gemini || isSessionStarting || !geminiKey;
  stopBtn.disabled = !isSessionVisible;
  muteBtn.disabled = !isSessionVisible;
}

function updateChatPlaceholder(): void {
  chatInput.placeholder = gemini || isSessionStarting ? inSessionPlaceholder : preStartPlaceholder;
}

function renderVoiceConfig(): void {
  voiceConfigList.innerHTML = '';

  if (!parsedScript || !selectedRole) {
    voiceConfigSection.hidden = true;
    updateControls();
    return;
  }

  const nonUserSpeakers = getNonUserSpeakers();
  if (!nonUserSpeakers.length) {
    voiceConfigSection.hidden = true;
    updateControls();
    return;
  }

  syncSpeakerVoiceMap();
  voiceConfigSection.hidden = false;

  nonUserSpeakers.forEach((speaker) => {
    const row = document.createElement('div');
    row.className = 'voice-config-row';

    const speakerMeta = document.createElement('div');
    speakerMeta.className = 'voice-config-speaker';

    const name = document.createElement('div');
    name.className = 'voice-config-name';
    name.textContent = speaker;

    const note = document.createElement('div');
    note.className = 'voice-config-note';
    note.textContent = 'Played by the AI scene partner';

    const select = document.createElement('select');
    select.className = 'voice-select';
    select.ariaLabel = `${speaker} voice`;

    SPEAKER_VOICE_OPTIONS.forEach((voice) => {
      const option = document.createElement('option');
      option.value = voice.name;
      option.textContent = voice.label;
      option.selected = speakerVoiceMap[speaker] === voice.name;
      select.appendChild(option);
    });

    select.addEventListener('change', () => {
      speakerVoiceMap = {
        ...speakerVoiceMap,
        [speaker]: select.value as SpeakerVoiceName,
      };
      updateControls();
    });

    speakerMeta.append(name, note);
    row.append(speakerMeta, select);
    voiceConfigList.appendChild(row);
  });

  updateControls();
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
  speakerVoiceMap = {};
  voiceConfigList.innerHTML = '';

  // Show progress in the setup card
  parseProgress.hidden = false;
  parseProgress.textContent = 'Parsing script...';
  parseProgress.className = 'parse-progress parsing';
  roleSection.hidden = true;
  voiceConfigSection.hidden = true;
  updateControls();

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
        renderVoiceConfig();
      });
      inlineRoleList.appendChild(btn);
    }
    roleSection.hidden = false;
    renderVoiceConfig();
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    parseProgress.textContent = `Error: ${msg}`;
    parseProgress.className = 'parse-progress error';
    console.error('[LSB] Parse error:', err);
  } finally {
    isParsing = false;
  }
}

debugStartBtn.addEventListener('click', startDebugSession);

// --- Step 3: Voice session ---

async function startSession(): Promise<void> {
  if (!canStartScriptSession() || gemini || isSessionStarting) return;
  const activeParsedScript = parsedScript;
  if (!activeParsedScript) return;
  const sessionInstructions = chatInput.value.trim();
  isSessionStarting = true;
  isDebugSession = false;
  speakerTts = new SpeakerTts(geminiKey);
  modelOutputThisTurn = false;
  hasUserSpokenThisTurn = false;
  clearUserSpeechTracking();
  clearScriptedPlaybackTimer();
  scriptedPlaybackToken = 0;
  isScriptedPlaybackActive = false;
  interruptedScriptLine = false;

  sessionEl.hidden = false;
  setupEl.classList.add('session-active');
  updateControls();
  updateChatPlaceholder();
  setStatus('Requesting microphone...', 'connecting');
  setBadge('Requesting mic...', 'connecting');
  updateLineIndicator(activeParsedScript.lines[0]);

  try {
    console.log('[LSB] Starting mic...');
    audio = new AudioManager();
    await audio.startMic();
    console.log('[LSB] Mic started OK');
    setStatus('Connecting to Gemini...', 'connecting');
    setBadge('Connecting...', 'connecting');

    gemini = new GeminiSession(
      geminiKey,
      activeParsedScript.lines,
      selectedRole,
      sessionInstructions,
      {
        onConnected: () => {
          isSessionStarting = false;
          updateControls();
          updateChatPlaceholder();
          console.log('[LSB] Gemini connected!');
          const session = getScriptSession();
          if (!session) return;
          const line = session.getCurrentLine();
          console.log('[LSB] First line:', line.speaker, '-', line.text.slice(0, 50));
          console.log('[LSB] Is user turn:', session.isUserTurn());
          setStatus(session.isUserTurn() ? 'Connected — Your turn' : `${line.speaker} is speaking...`, 'connected');
          setBadge(session.isUserTurn() ? 'Listening' : 'Speaking', session.isUserTurn() ? 'listening' : 'speaking');
          micMeter.hidden = false;
          startMicMeter();
          updateLineIndicator(line);
          if (!session.isUserTurn()) {
            void playCurrentAgentLine();
          }
        },
        onAudio: (b64: string, mimeType: string) => {
          modelOutputThisTurn = true;
          if (isScriptedPlaybackActive) {
            console.log('[LSB] Ignoring live audio while scripted TTS is active');
            return;
          }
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
          modelOutputThisTurn = true;
          console.log('[Gemini]', text);
        },
        onInputTranscription: (text: string, finished: boolean) => {
          const session = getScriptSession();
          if (!session || !session.isUserTurn()) return;

          const transcript = text.trim();
          if (!transcript) return;

          hasUserSpokenThisTurn = true;
          liveUserTranscript = transcript;
          if (finished) {
            finalUserTranscript = transcript;
          }

          transcriptMatchedLine = session.findBestUserLineMatch(
            transcript,
            finished ? 0.52 : 0.35,
          )?.line ?? null;

          updateLineIndicator(session.getCurrentLine());
        },
        onTurnComplete: () => {
          const session = getScriptSession();
          console.log('[LSB] Turn complete. User turn:', session?.isUserTurn(), '| Cursor:', session?.getCursor());
          if (!session) return;

          const completedTranscript = finalUserTranscript;
          const shouldAdvanceUserTurn =
            session.isUserTurn() &&
            (hasUserSpokenThisTurn || !!completedTranscript) &&
            !modelOutputThisTurn;
          modelOutputThisTurn = false;
          hasUserSpokenThisTurn = false;

          if (shouldAdvanceUserTurn) {
            clearUserSpeechTracking();
            const advancedFromTranscript = completedTranscript
              ? session.syncCursorWithTranscript(completedTranscript)
              : false;
            if (!advancedFromTranscript) {
              session.advanceCursor();
            }
            void playCurrentAgentLine();
            return;
          }

          if (!session.isUserTurn()) {
            clearUserSpeechTracking();
          }

          setAgentListening(session.isUserTurn());
          setStatus(session.isUserTurn() ? 'Listening — Your turn' : 'Scene partner is speaking...', 'connected');
          setBadge(session.isUserTurn() ? 'Listening' : 'Speaking', session.isUserTurn() ? 'listening' : 'speaking');
          updateLineIndicator(session.getCurrentLine());
        },
        onInterrupted: () => {
          console.log('[LSB] Interrupted — flushing playback');
          stopScriptedPlayback(true);
          audio?.flushPlayback();
          setAgentListening(true);
          setStatus('Listening — Interrupted', 'connected');
          setBadge('Listening', 'listening');
        },
        onError: (msg: string) => {
          console.error('[LSB] ERROR:', msg);
          setStatus(`Error: ${msg}`, 'error');
          setBadge('Error', 'error');
        },
        onCursorChange: (_index: number, line: ScriptLine) => {
          clearUserSpeechTracking();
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
        if (isScriptedPlaybackActive && (audio?.getInputLevel() ?? 0) > 0.035) {
          console.log('[LSB] User interrupted scripted playback');
          stopScriptedPlayback(true);
          setAgentListening(true);
          setStatus('Listening — Interrupted', 'connected');
          setBadge('Listening', 'listening');
        }
        if (getScriptSession()?.isUserTurn() && (audio?.getInputLevel() ?? 0) > 0.02) {
          hasUserSpokenThisTurn = true;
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
    isSessionStarting = false;
    const msg = err instanceof Error ? err.message : String(err);
    statusEl.textContent = `Error: ${msg}`;
    console.error(err);
    endSession();
  }
}

async function startDebugSession(): Promise<void> {
  if (!geminiKey || gemini || isSessionStarting) return;
  const sessionInstructions = chatInput.value.trim();
  isSessionStarting = true;
  isDebugSession = true;
  setAgentListening(false);

  sessionEl.hidden = false;
  setupEl.classList.add('session-active');
  updateControls();
  updateChatPlaceholder();
  setStatus('Requesting microphone...', 'connecting');
  showDebugIndicator('Connecting to debug voice session...');

  try {
    console.log('[LSB] Starting debug mic...');
    audio = new AudioManager();
    await audio.startMic();
    console.log('[LSB] Debug mic started OK');
    setStatus('Connecting to Gemini...', 'connecting');

    gemini = new DebugGeminiSession(geminiKey, sessionInstructions, {
      onConnected: () => {
        isSessionStarting = false;
        updateControls();
        updateChatPlaceholder();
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
    isSessionStarting = false;
    const msg = err instanceof Error ? err.message : String(err);
    statusEl.textContent = `Error: ${msg}`;
    console.error(err);
    endSession();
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

function clearUserSpeechTracking(): void {
  liveUserTranscript = '';
  finalUserTranscript = '';
  transcriptMatchedLine = null;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}


function getScriptSession(): GeminiSession | null {
  return gemini instanceof GeminiSession ? gemini : null;
}

function clearScriptedPlaybackTimer(): void {
  window.clearTimeout(scriptedPlaybackTimer);
  scriptedPlaybackTimer = 0;
}

function stopScriptedPlayback(interrupted = false): void {
  clearScriptedPlaybackTimer();

  if (isScriptedPlaybackActive) {
    scriptedPlaybackToken++;
    audio?.flushPlayback();
  }

  interruptedScriptLine = interrupted;
  isScriptedPlaybackActive = false;
  hasUserSpokenThisTurn = false;
}

async function playCurrentAgentLine(): Promise<void> {
  const session = getScriptSession();
  const currentAudio = audio;
  if (!session || !speakerTts || !currentAudio) return;

  const line = session.getCurrentLine();
  if (line.speaker === session.getUserRole()) {
    interruptedScriptLine = false;
    hasUserSpokenThisTurn = false;
    clearUserSpeechTracking();
    setAgentListening(true);
    setStatus('Listening — Your turn', 'connected');
    setBadge('Listening', 'listening');
    updateLineIndicator(line);
    return;
  }

  const voiceName = speakerVoiceMap[line.speaker];
  if (!voiceName) {
    setStatus(`Error: Missing voice for ${line.speaker}`, 'error');
    setBadge('Error', 'error');
    return;
  }

  stopScriptedPlayback();
  interruptedScriptLine = false;
  isScriptedPlaybackActive = true;
  const token = ++scriptedPlaybackToken;
  clearUserSpeechTracking();

  setAgentListening(false);
  setStatus(`${line.speaker} is speaking...`, 'connected');
  setBadge('Speaking', 'speaking');
  updateLineIndicator(line);

  try {
    const { audioB64, mimeType } = await speakerTts.synthesiseLine({
      speaker: line.speaker,
      text: line.text,
      voiceName,
    });

    if (token !== scriptedPlaybackToken) return;

    const rateMatch = mimeType.match(/rate=(\d+)/);
    const rate = rateMatch ? parseInt(rateMatch[1]) : 24000;
    if (rate !== outputSampleRate) {
      outputSampleRate = rate;
      currentAudio.initPlayback(rate);
    }

    const durationMs = currentAudio.playChunk(audioB64) * 1000;
    scriptedPlaybackTimer = window.setTimeout(() => {
      if (token !== scriptedPlaybackToken || interruptedScriptLine) return;

      isScriptedPlaybackActive = false;
      session.advanceCursor();
      void playCurrentAgentLine();
    }, Math.max(120, durationMs + 120));
  } catch (err: unknown) {
    if (token !== scriptedPlaybackToken) return;

    isScriptedPlaybackActive = false;
    const msg = err instanceof Error ? err.message : String(err);
    setStatus(`Error: ${msg}`, 'error');
    setBadge('Error', 'error');
    console.error('[LSB] TTS error:', err);
  }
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
  const session = getScriptSession();
  const displayLine = transcriptMatchedLine ?? line;
  const isUser = displayLine.speaker === getActiveRole();
  const total = session?.getTotalLines() ?? parsedScript?.lines.length ?? 0;
  const nextLine = parsedScript?.lines[displayLine.index + 1] ?? null;
  const speakerLabel = isUser ? 'You' : displayLine.speaker;
  const transcriptLabel = finalUserTranscript ? 'Heard' : 'Hearing';

  lineIndicator.innerHTML = `
    <div class="line-card ${isUser ? 'is-user' : 'is-partner'}">
      <div class="line-card-top">
        <div>
          <div class="line-kicker">${isUser ? 'Current line' : 'Current cue'}</div>
          <div class="line-speaker">${escapeHtml(speakerLabel)}</div>
        </div>
        <div class="line-counter">Line ${displayLine.index + 1} of ${total}</div>
      </div>
      <div class="line-text">${escapeHtml(displayLine.text)}</div>
      ${
        isUser && liveUserTranscript
          ? `<div class="line-transcript">
              <span class="line-transcript-label">${transcriptLabel}</span>
              <span class="line-transcript-text">${escapeHtml(liveUserTranscript)}</span>
            </div>`
          : ''
      }
      ${
        nextLine
          ? `<div class="line-next">
              <div class="line-next-label">Next up</div>
              <div class="line-next-text">${escapeHtml(nextLine.speaker === getActiveRole() ? 'You' : nextLine.speaker)}: ${escapeHtml(nextLine.text)}</div>
            </div>`
          : ''
      }
    </div>
  `;
}

function showDebugIndicator(message: string): void {
  lineIndicator.innerHTML = `
    <div class="line-card">
      <div class="line-kicker">Debug voice session</div>
      <div class="line-text">${escapeHtml(message)}</div>
    </div>
  `;
}

// --- Chat input ---

function sendMessage(): void {
  const text = chatInput.value.trim();

  if (!gemini) {
    void startSession();
    return;
  }

  if (!text) return;
  const session = getScriptSession();

  // "next" / "skip" advances cursor manually
  if (!isDebugSession && (text.toLowerCase() === 'next' || text.toLowerCase() === 'skip')) {
    stopScriptedPlayback();
    clearUserSpeechTracking();
    session?.advanceCursor();
    void playCurrentAgentLine();
    chatInput.value = '';
    return;
  }

  // "start over" resets
  if (!isDebugSession && text.toLowerCase().includes('start over')) {
    stopScriptedPlayback();
    clearUserSpeechTracking();
    session?.resetCursor();
    void playCurrentAgentLine();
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

stopBtn.addEventListener('click', endSession);

muteBtn.addEventListener('click', () => {
  isMuted = !isMuted;
  muteBtn.classList.toggle('muted', isMuted);
  micOn.hidden = isMuted;
  micOff.hidden = !isMuted;
  muteBtn.querySelector('.tool-label')!.textContent = isMuted ? 'Unmute' : 'Mute';
});

function endSession(): void {
  isSessionStarting = false;
  stopMicMeter();
  stopScriptedPlayback();
  viz?.stop();
  gemini?.disconnect();
  audio?.stop();
  viz = null;
  gemini = null;
  audio = null;
  speakerTts = null;
  isMuted = false;
  isDebugSession = false;
  modelOutputThisTurn = false;
  hasUserSpokenThisTurn = false;
  clearUserSpeechTracking();

  muteBtn.classList.remove('muted');
  micOn.hidden = false;
  micOff.hidden = true;
  muteBtn.querySelector('.tool-label')!.textContent = 'Mute';
  micMeter.hidden = true;
  sessionEl.hidden = true;
  setupEl.classList.remove('session-active');
  lineIndicator.innerHTML = '';
  setStatus('Connecting...', 'connecting');
  setBadge('Connecting', 'connecting');
  chatInput.value = '';
  updateControls();
  updateChatPlaceholder();
}

updateControls();
updateChatPlaceholder();
