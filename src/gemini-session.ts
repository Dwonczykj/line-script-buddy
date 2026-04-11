import { GoogleGenAI, Modality, type Session, type LiveServerMessage } from '@google/genai';
import type { ScriptLine, SpeakerPersonas } from './script-parser';

export interface GeminiCallbacks {
  onAudio: (b64: string, mimeType: string) => void;
  onText: (text: string) => void;
  onInputTranscription: (text: string, finished: boolean) => void;
  onTurnComplete: () => void;
  onInterrupted: () => void;
  onError: (msg: string) => void;
  onConnected: () => void;
  onCursorChange: (index: number, line: ScriptLine) => void;
}

export class GeminiSession {
  private session: Session | null = null;
  private cursor = 0;
  private connected = false;
  private setupComplete = false;

  private normaliseText(text: string): string {
    return text
      .toLowerCase()
      .replace(/[’']/g, '')
      .replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  private countSharedStartWords(transcriptWords: string[], lineWords: string[]): number {
    let shared = 0;
    while (
      shared < transcriptWords.length &&
      shared < lineWords.length &&
      transcriptWords[shared] === lineWords[shared]
    ) {
      shared++;
    }
    return shared;
  }

  private scoreTranscriptMatch(transcript: string, line: ScriptLine): number {
    const normalisedTranscript = this.normaliseText(transcript);
    const normalisedLine = this.normaliseText(line.text);
    if (!normalisedTranscript || !normalisedLine) return 0;

    if (normalisedTranscript === normalisedLine) return 1;
    if (normalisedTranscript.includes(normalisedLine)) return 0.98;
    if (normalisedLine.startsWith(normalisedTranscript)) {
      return 0.7 + Math.min(0.25, normalisedTranscript.length / normalisedLine.length / 4);
    }

    const transcriptWords = normalisedTranscript.split(' ');
    const lineWords = normalisedLine.split(' ');
    const lineWordSet = new Set(lineWords);
    const sharedWords = transcriptWords.filter((word) => lineWordSet.has(word)).length;
    const sharedStartWords = this.countSharedStartWords(transcriptWords, lineWords);
    const overlapScore = sharedWords / Math.max(transcriptWords.length, lineWords.length);
    const prefixScore = sharedStartWords / lineWords.length;
    const lengthScore =
      Math.min(normalisedTranscript.length, normalisedLine.length) /
      Math.max(normalisedTranscript.length, normalisedLine.length);

    return prefixScore * 0.55 + overlapScore * 0.35 + lengthScore * 0.1;
  }

  constructor(
    private apiKey: string,
    private lines: ScriptLine[],
    private speakerPersonas: SpeakerPersonas,
    private userRole: string,
    private instructions: string,
    private callbacks: GeminiCallbacks,
  ) {}

  /** Build a context window: a few lines behind and ahead of the cursor */
  private buildContextWindow(): string {
    const start = Math.max(0, this.cursor - 2);
    const end = Math.min(this.lines.length, this.cursor + 6);
    const window = this.lines.slice(start, end);

    return window
      .map((l) => {
        const marker = l.index === this.cursor ? '>>>' : '   ';
        const role = l.speaker === this.userRole ? '[USER]' : '[PARTNER]';
        return `${marker} ${l.index}. ${role} ${l.speaker}: "${l.text}"`;
      })
      .join('\n');
  }

  async connect(): Promise<void> {
    const ai = new GoogleGenAI({ apiKey: this.apiKey });

    // Build the full script reference (compact)
    const fullScript = this.lines
      .map((l) => `${l.index}. ${l.speaker}: "${l.text}"`)
      .join('\n');

    const allSpeakers = [...new Set(this.lines.map((l) => l.speaker))];
    const partnerRoles = allSpeakers.filter((s) => s !== this.userRole);
    const partnerPersonas = partnerRoles
      .map(
        (role) =>
          `- "${role}": ${this.speakerPersonas[role] ?? 'Clear natural accent, conversational delivery, and distinct character energy.'}`,
      )
      .join('\n');

    const systemText = `You are a silent script coach called "Coach". You help track the script while the app handles non-user spoken lines separately.

ROLES:
- The user is playing: "${this.userRole}"
- Other script speakers ${partnerRoles.map((r) => `"${r}"`).join(', ')}

NON-USER SPEAKER PERSONAS:
${partnerPersonas || '- None'}

FULL SCRIPT (${this.lines.length} lines):
${fullScript}

CRITICAL RULES:
1. You will receive context updates showing the current position in the script with ">>>" marking the current line.
2. Lines marked [PARTNER] are spoken by the app, not by you. NEVER perform or recite a [PARTNER] line.
3. Lines marked [USER] belong to the user. Listen silently while they speak.
4. When you receive a state update or cursor update, stay completely silent unless the user directly asked you something.
5. STOP IMMEDIATELY if the user speaks or interrupts. Cut off mid-word if needed.
6. NEVER ad-lib, encourage, comment, or say anything not in the script unless the user explicitly addresses "Coach".
7. If the user says "Coach" followed by a question, answer briefly, then return to silence.
8. If the user says "line", read their current [USER] line to them once, then go silent.
9. If the user says "Coach, start over", acknowledge briefly.
${this.instructions ? `\nAdditional instructions: ${this.instructions}` : ''}

You will now receive the first context window. Stay silent until the user directly addresses you.`;

    console.log('[Gemini] Connecting to models/gemini-3.1-flash-live-preview...');
    console.log('[Gemini] System instruction length:', systemText.length, 'chars');
    console.log('[Gemini] Script lines:', this.lines.length, '| User role:', this.userRole);

    this.session = await ai.live.connect({
      model: 'models/gemini-3.1-flash-live-preview',
      config: {
        responseModalities: [Modality.AUDIO],
        inputAudioTranscription: {},
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: { voiceName: 'Charon' },
          },
        },
        systemInstruction: {
          parts: [{ text: systemText }],
        },
      },
      callbacks: {
        onopen: () => {
          console.log('[Gemini] WebSocket opened');
          this.connected = true;
        },
        onmessage: (msg: LiveServerMessage) => {
          this.handleMessage(msg);
        },
        onerror: (e: ErrorEvent) => {
          console.error('[Gemini] WebSocket error:', e.message || e);
          this.callbacks.onError(e.message || 'Connection error');
        },
        onclose: (e: CloseEvent) => {
          console.error('[Gemini] WebSocket CLOSED. Code:', e.code, '| Reason:', e.reason || '(none)', '| wasClean:', e.wasClean);
          this.connected = false;
          this.setupComplete = false;
        },
      },
    });

    console.log('[Gemini] connect() resolved — waiting for setupComplete...');
  }

  /** Called when setupComplete arrives — safe to start sending */
  private onSetupComplete(): void {
    this.setupComplete = true;
    console.log('[Gemini] ✓ Setup complete — session is ready');
    this.sendCursorUpdate();
    this.callbacks.onConnected();
  }

  /** Check if we can safely send messages */
  private canSend(): boolean {
    return !!(this.session && this.connected && this.setupComplete);
  }

  /** Advance cursor to the next line and send context update */
  advanceCursor(): void {
    if (this.cursor < this.lines.length - 1) {
      this.cursor++;
      this.callbacks.onCursorChange(this.cursor, this.lines[this.cursor]);
      this.sendCursorUpdate();
    }
  }

  /** Reset cursor to beginning */
  resetCursor(): void {
    this.cursor = 0;
    this.callbacks.onCursorChange(this.cursor, this.lines[this.cursor]);
    this.sendCursorUpdate();
  }

  /** Get the current line */
  getCurrentLine(): ScriptLine {
    return this.lines[this.cursor];
  }

  /** Check if current line is the user's */
  isUserTurn(): boolean {
    return this.lines[this.cursor]?.speaker === this.userRole;
  }

  getCursor(): number {
    return this.cursor;
  }

  getTotalLines(): number {
    return this.lines.length;
  }

  getUserRole(): string {
    return this.userRole;
  }

  findBestUserLineMatch(
    transcript: string,
    minimumScore = 0.35,
  ): { index: number; line: ScriptLine; score: number } | null {
    const normalisedTranscript = this.normaliseText(transcript);
    if (!normalisedTranscript) return null;

    const start = Math.max(0, this.cursor - 1);
    const end = Math.min(this.lines.length - 1, this.cursor + 6);
    let bestMatch: { index: number; line: ScriptLine; score: number } | null = null;

    for (let index = start; index <= end; index++) {
      const line = this.lines[index];
      if (line.speaker !== this.userRole) continue;

      const score = this.scoreTranscriptMatch(normalisedTranscript, line);
      if (!bestMatch || score > bestMatch.score) {
        bestMatch = { index, line, score };
      }
    }

    if (!bestMatch || bestMatch.score < minimumScore) {
      return null;
    }

    return bestMatch;
  }

  syncCursorWithTranscript(transcript: string): boolean {
    const match = this.findBestUserLineMatch(transcript, 0.52);
    if (!match) return false;

    const nextCursor = Math.min(match.index + 1, this.lines.length - 1);
    if (nextCursor === this.cursor && this.cursor >= this.lines.length - 1) {
      return false;
    }

    this.cursor = nextCursor;
    this.callbacks.onCursorChange(this.cursor, this.lines[this.cursor]);
    this.sendCursorUpdate();
    return true;
  }

  private sendCursorUpdate(): void {
    if (!this.canSend()) {
      console.warn('[Gemini] Cannot send cursor update — not ready (connected:', this.connected, 'setup:', this.setupComplete, ')');
      return;
    }

    const window = this.buildContextWindow();
    const currentLine = this.lines[this.cursor];
    const whose = currentLine.speaker === this.userRole ? 'USER' : 'PARTNER';

    const msg = `State update only. Do not respond.\nCURSOR AT LINE ${this.cursor}. Current speaker: ${whose} (${currentLine.speaker})\n\n${window}`;
    // Live API sessions have been closing with 1007 invalid argument when this
    // state update is sent as client content, so keep it local for now.
    console.log('[Gemini] Cursor update skipped to avoid Live API clientContent errors →', msg.substring(0, 80) + '...');
  }

  sendAudio(b64: string): void {
    if (!this.canSend()) return;
    this.session!.sendRealtimeInput({
      audio: { data: b64, mimeType: 'audio/pcm;rate=16000' },
    });
  }

  sendText(text: string): void {
    if (!this.canSend()) {
      console.warn('[Gemini] Cannot send text — not ready');
      return;
    }
    this.session!.sendClientContent({ turns: [text], turnComplete: true });
  }

  disconnect(): void {
    console.log('[Gemini] disconnect() called');
    this.connected = false;
    this.setupComplete = false;
    this.session?.close();
    this.session = null;
  }

  private handleMessage(msg: LiveServerMessage): void {
    // Handle setupComplete — must come before we send anything
    if (!msg.serverContent && JSON.stringify(msg).includes('setupComplete')) {
      this.onSetupComplete();
      return;
    }

    if (msg.serverContent?.interrupted) {
      console.log('[Gemini] Server interrupted');
      this.callbacks.onInterrupted();
    }

    const parts = msg.serverContent?.modelTurn?.parts;
    if (parts) {
      for (const part of parts) {
        if (part.inlineData?.data) {
          console.log('[Gemini] Audio chunk received:', part.inlineData.mimeType, `(${part.inlineData.data.length} bytes b64)`);
          this.callbacks.onAudio(part.inlineData.data, part.inlineData.mimeType ?? 'audio/pcm;rate=24000');
        }
        if (part.text) {
          console.log('[Gemini] Text:', part.text);
          this.callbacks.onText(part.text);
        }
      }
    }

    const inputTranscription = msg.serverContent?.inputTranscription;
    if (inputTranscription?.text) {
      this.callbacks.onInputTranscription(inputTranscription.text, !!inputTranscription.finished);
    }

    if (msg.serverContent?.turnComplete) {
      console.log('[Gemini] Turn complete');
      this.callbacks.onTurnComplete();
    }

    // Log any other non-content messages
    if (!msg.serverContent) {
      console.log('[Gemini] Non-content message:', JSON.stringify(msg).slice(0, 200));
    }
  }
}
