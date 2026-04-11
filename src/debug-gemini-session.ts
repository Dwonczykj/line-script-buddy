import { GoogleGenAI, Modality, type LiveServerMessage, type Session } from '@google/genai';

export interface DebugGeminiCallbacks {
  onAudio: (b64: string, mimeType: string) => void;
  onText: (text: string) => void;
  onTurnComplete: () => void;
  onInterrupted: () => void;
  onError: (msg: string) => void;
  onConnected: () => void;
}

export class DebugGeminiSession {
  private session: Session | null = null;
  private connected = false;
  private setupComplete = false;

  constructor(
    private apiKey: string,
    private instructions: string,
    private callbacks: DebugGeminiCallbacks,
  ) {}

  async connect(): Promise<void> {
    const ai = new GoogleGenAI({ apiKey: this.apiKey });
    const systemText = `You are a simple voice chat partner helping debug a real-time audio app.

Keep responses short, natural, and conversational.
The goal is to help the user confirm that microphone input, speech output, interruption handling, and turn-taking are working.
Do not mention scripts, files, or any hidden context.
If the user asks you to count, repeat a phrase, pause, or test interruption, cooperate briefly.
${this.instructions ? `\nAdditional instructions: ${this.instructions}` : ''}`;

    console.log('[DebugGemini] Connecting to models/gemini-3.1-flash-live-preview...');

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
          console.log('[DebugGemini] WebSocket opened');
          this.connected = true;
        },
        onmessage: (msg: LiveServerMessage) => {
          this.handleMessage(msg);
        },
        onerror: (e: ErrorEvent) => {
          console.error('[DebugGemini] WebSocket error:', e.message || e);
          this.callbacks.onError(e.message || 'Connection error');
        },
        onclose: (e: CloseEvent) => {
          console.error(
            '[DebugGemini] WebSocket CLOSED. Code:',
            e.code,
            '| Reason:',
            e.reason || '(none)',
            '| wasClean:',
            e.wasClean,
          );
          this.connected = false;
          this.setupComplete = false;
        },
      },
    });
  }

  private onSetupComplete(): void {
    this.setupComplete = true;
    console.log('[DebugGemini] Setup complete');
    this.callbacks.onConnected();
  }

  private canSend(): boolean {
    return !!(this.session && this.connected && this.setupComplete);
  }

  sendAudio(b64: string): void {
    if (!this.canSend()) return;
    this.session!.sendRealtimeInput({
      audio: { data: b64, mimeType: 'audio/pcm;rate=16000' },
    });
  }

  sendText(text: string): void {
    if (!this.canSend()) {
      console.warn('[DebugGemini] Cannot send text — not ready');
      return;
    }

    this.session!.sendClientContent({
      turns: [text],
      turnComplete: true,
    });
  }

  disconnect(): void {
    console.log('[DebugGemini] disconnect() called');
    this.connected = false;
    this.setupComplete = false;
    this.session?.close();
    this.session = null;
  }

  private handleMessage(msg: LiveServerMessage): void {
    if (!msg.serverContent && JSON.stringify(msg).includes('setupComplete')) {
      this.onSetupComplete();
      return;
    }

    if (msg.serverContent?.interrupted) {
      console.log('[DebugGemini] Server interrupted');
      this.callbacks.onInterrupted();
    }

    const parts = msg.serverContent?.modelTurn?.parts;
    if (parts) {
      for (const part of parts) {
        if (part.inlineData?.data) {
          this.callbacks.onAudio(part.inlineData.data, part.inlineData.mimeType ?? 'audio/pcm;rate=24000');
        }
        if (part.text) {
          this.callbacks.onText(part.text);
        }
      }
    }

    if (msg.serverContent?.turnComplete) {
      this.callbacks.onTurnComplete();
    }
  }
}
