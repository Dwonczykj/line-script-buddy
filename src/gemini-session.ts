import { GoogleGenAI, Modality, type Session, type LiveServerMessage } from '@google/genai';
import type { ScriptLine } from './script-parser';

export interface GeminiCallbacks {
  onAudio: (b64: string, mimeType: string) => void;
  onText: (text: string) => void;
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

  constructor(
    private apiKey: string,
    private lines: ScriptLine[],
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
        const role = l.speaker === this.userRole ? '[USER]' : '[YOU]';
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
    const agentRoles = allSpeakers.filter((s) => s !== this.userRole);

    const systemText = `You are a script reading partner called "Coach". You read lines from a script with the user.

ROLES:
- The user is playing: "${this.userRole}"
- You are playing: ${agentRoles.map((r) => `"${r}"`).join(', ')}

FULL SCRIPT (${this.lines.length} lines):
${fullScript}

CRITICAL RULES:
1. You will receive context updates showing the current position in the script with ">>>" marking the current line.
2. Lines marked [YOU] are YOUR lines — speak them exactly as written. Lines marked [USER] are the user's — stay SILENT and wait.
3. When you see a [YOU] line at the cursor, say ONLY that exact line. Nothing else. No commentary.
4. After saying your line, go COMPLETELY SILENT. Do not speak again until you receive the next context update.
5. STOP IMMEDIATELY if the user speaks or interrupts. Cut off mid-word if needed.
6. NEVER ad-lib, encourage, comment, or say anything not in the script. Total silence between lines.
7. If the user says "Coach" followed by a question, answer briefly, then return to silence.
8. If the user says "line", read their current [USER] line to them once, then go silent.
9. If the user says "Coach, start over", acknowledge briefly.
${this.instructions ? `\nAdditional instructions: ${this.instructions}` : ''}

You will now receive the first context window. If the first line is [YOU], say it. If it's [USER], stay silent and wait.`;

    console.log('[Gemini] Connecting to models/gemini-3.1-flash-live-preview...');
    console.log('[Gemini] System instruction length:', systemText.length, 'chars');
    console.log('[Gemini] Script lines:', this.lines.length, '| User role:', this.userRole);

    this.session = await ai.live.connect({
      model: 'models/gemini-3.1-flash-live-preview',
      config: {
        responseModalities: [Modality.AUDIO],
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

    // Debug: intercept WebSocket sends to see what's actually going over the wire
    const origConn = (this.session as unknown as { conn: WebSocket }).conn;
    if (origConn) {
      const origSend = origConn.send.bind(origConn);
      origConn.send = (data: string | ArrayBuffer | Blob | ArrayBufferView) => {
        if (typeof data === 'string') {
          const preview = data.length > 300 ? data.slice(0, 300) + '...' : data;
          console.log('[Gemini] WS SEND frame:', preview);
        } else {
          console.log('[Gemini] WS SEND binary frame, size:', (data as ArrayBuffer).byteLength ?? '?');
        }
        return origSend(data);
      };
      console.log('[Gemini] Debug: WebSocket send intercepted');
    }

    console.log('[Gemini] connect() resolved — waiting for setupComplete before sending cursor...');
  }

  /** Called when setupComplete arrives — safe to start sending */
  private onSetupComplete(): void {
    this.setupComplete = true;
    console.log('[Gemini] ✓ Setup complete — session is ready');
    this.callbacks.onConnected();

    // Now safe to send initial cursor context
    console.log('[Gemini] Sending initial cursor update at line', this.cursor);
    this.sendCursorUpdate();
  }

  /** Check if we can safely send messages */
  private canSend(): boolean {
    if (!this.session || !this.connected || !this.setupComplete) {
      return false;
    }
    return true;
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

  private sendCursorUpdate(): void {
    if (!this.canSend()) {
      console.warn('[Gemini] Cannot send cursor update — not ready (connected:', this.connected, 'setup:', this.setupComplete, ')');
      return;
    }

    const window = this.buildContextWindow();
    const currentLine = this.lines[this.cursor];
    const whose = currentLine.speaker === this.userRole ? 'USER' : 'YOU';

    const msg = `CURSOR AT LINE ${this.cursor}. Current speaker: ${whose} (${currentLine.speaker})\n\n${window}`;
    console.log('[Gemini] Cursor update →', msg.split('\n')[0]);
    this.session!.sendClientContent({
      turns: [msg],
    });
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
    this.session!.sendClientContent({ turns: [text] });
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
