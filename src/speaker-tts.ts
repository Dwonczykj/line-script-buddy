import { GoogleGenAI } from '@google/genai';

export const SPEAKER_VOICE_OPTIONS = [
  { name: 'Charon', label: 'Charon - Informative' },
  { name: 'Kore', label: 'Kore - Firm' },
  { name: 'Puck', label: 'Puck - Upbeat' },
  { name: 'Leda', label: 'Leda - Youthful' },
  { name: 'Aoede', label: 'Aoede - Breezy' },
  { name: 'Achernar', label: 'Achernar - Soft' },
  { name: 'Schedar', label: 'Schedar - Even' },
  { name: 'Achird', label: 'Achird - Friendly' },
  { name: 'Sulafat', label: 'Sulafat - Warm' },
  { name: 'Zephyr', label: 'Zephyr - Bright' },
] as const;

export type SpeakerVoiceName = (typeof SPEAKER_VOICE_OPTIONS)[number]['name'];

export interface SynthesiseLineParams {
  speaker: string;
  text: string;
  voiceName: SpeakerVoiceName;
}

export interface SynthesisedLine {
  audioB64: string;
  mimeType: string;
}

export class SpeakerTts {
  private ai: GoogleGenAI;

  constructor(apiKey: string) {
    this.ai = new GoogleGenAI({ apiKey });
  }

  async synthesiseLine({ speaker, text, voiceName }: SynthesiseLineParams): Promise<SynthesisedLine> {
    const prompt = [
      `Character: ${speaker}`,
      'Speak exactly the dialogue line below.',
      'Do not say the character name.',
      'Do not add or remove any words.',
      `Dialogue: ${text}`,
    ].join('\n');

    const response = await this.ai.models.generateContent({
      model: 'gemini-2.5-flash-preview-tts',
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      config: {
        responseModalities: ['AUDIO'],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: { voiceName },
          },
        },
      },
    });

    const audioPart = response.candidates
      ?.flatMap((candidate) => candidate.content?.parts ?? [])
      .find((part) => part.inlineData?.data);

    if (!audioPart?.inlineData?.data) {
      throw new Error('TTS response did not contain audio data');
    }

    return {
      audioB64: audioPart.inlineData.data,
      mimeType: audioPart.inlineData.mimeType ?? 'audio/L16;rate=24000',
    };
  }
}
