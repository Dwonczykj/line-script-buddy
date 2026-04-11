const WORKLET_CODE = `
class PcmProcessor extends AudioWorkletProcessor {
  process(inputs) {
    const ch = inputs[0]?.[0];
    if (ch) {
      const buf = new Int16Array(ch.length);
      for (let i = 0; i < ch.length; i++) {
        buf[i] = Math.max(-32768, Math.min(32767, ch[i] * 32767));
      }
      this.port.postMessage(buf.buffer, [buf.buffer]);
    }
    return true;
  }
}
registerProcessor('pcm-processor', PcmProcessor);
`;

export class AudioManager {
  private inputCtx: AudioContext | null = null;
  private outputCtx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private analyserIn: AnalyserNode | null = null;
  private analyserOut: AnalyserNode | null = null;
  private nextPlayTime = 0;
  private activeSources = new Set<AudioBufferSourceNode>();

  onAudioChunk: ((b64: string) => void) | null = null;

  async startMic(): Promise<void> {
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        sampleRate: 16000,
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: false,
      },
    });

    this.inputCtx = new AudioContext({ sampleRate: 16000 });
    const source = this.inputCtx.createMediaStreamSource(this.stream);

    // Analyser for input level
    this.analyserIn = this.inputCtx.createAnalyser();
    this.analyserIn.fftSize = 256;
    source.connect(this.analyserIn);

    // AudioWorklet for PCM capture
    const blob = new Blob([WORKLET_CODE], { type: 'application/javascript' });
    const url = URL.createObjectURL(blob);
    await this.inputCtx.audioWorklet.addModule(url);
    URL.revokeObjectURL(url);

    this.workletNode = new AudioWorkletNode(this.inputCtx, 'pcm-processor');
    this.workletNode.port.onmessage = (e: MessageEvent) => {
      const buf = e.data as ArrayBuffer;
      const b64 = this.arrayBufferToBase64(buf);
      this.onAudioChunk?.(b64);
    };

    source.connect(this.workletNode);
  }

  initPlayback(sampleRate: number): void {
    this.outputCtx = new AudioContext({ sampleRate });
    this.analyserOut = this.outputCtx.createAnalyser();
    this.analyserOut.fftSize = 256;
    this.analyserOut.connect(this.outputCtx.destination);
    this.nextPlayTime = 0;
  }

  playChunk(b64: string): number {
    if (!this.outputCtx || !this.analyserOut) return 0;

    const raw = atob(b64);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);

    const int16 = new Int16Array(bytes.buffer);
    const float32 = new Float32Array(int16.length);
    for (let i = 0; i < int16.length; i++) float32[i] = int16[i] / 32768;

    const buffer = this.outputCtx.createBuffer(1, float32.length, this.outputCtx.sampleRate);
    buffer.getChannelData(0).set(float32);

    const src = this.outputCtx.createBufferSource();
    src.buffer = buffer;
    src.connect(this.analyserOut);
    this.activeSources.add(src);
    src.onended = () => {
      this.activeSources.delete(src);
    };

    const now = this.outputCtx.currentTime;
    if (this.nextPlayTime < now) this.nextPlayTime = now + 0.01;
    src.start(this.nextPlayTime);
    this.nextPlayTime += buffer.duration;
    return buffer.duration;
  }

  flushPlayback(): void {
    this.activeSources.forEach((source) => source.stop());
    this.activeSources.clear();
    // Reset playback schedule so next chunk plays immediately
    this.nextPlayTime = 0;
  }

  getInputLevel(): number {
    return this.getLevel(this.analyserIn);
  }

  getOutputLevel(): number {
    return this.getLevel(this.analyserOut);
  }

  private getLevel(analyser: AnalyserNode | null): number {
    if (!analyser) return 0;
    const data = new Uint8Array(analyser.frequencyBinCount);
    analyser.getByteTimeDomainData(data);
    let sum = 0;
    for (let i = 0; i < data.length; i++) {
      const v = (data[i] - 128) / 128;
      sum += v * v;
    }
    return Math.sqrt(sum / data.length);
  }

  stop(): void {
    this.flushPlayback();
    this.workletNode?.disconnect();
    this.stream?.getTracks().forEach((t) => t.stop());
    this.inputCtx?.close();
    this.outputCtx?.close();
    this.inputCtx = null;
    this.outputCtx = null;
    this.stream = null;
    this.workletNode = null;
    this.analyserIn = null;
    this.analyserOut = null;
  }

  private arrayBufferToBase64(buf: ArrayBuffer): string {
    const bytes = new Uint8Array(buf);
    let binary = '';
    for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
    return btoa(binary);
  }
}
