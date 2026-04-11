import { GoogleGenAI } from '@google/genai';

export interface SynthesiseLineParams {
  speaker: string;
  text: string;
  persona: string;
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

  async synthesiseLine({ speaker, text, persona }: SynthesiseLineParams): Promise<SynthesisedLine> {
    const prompt = [
      `Character: ${speaker}`,
      `Voice persona: ${persona}`,
      'Perform the line using that accent and delivery.',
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
            prebuiltVoiceConfig: { voiceName: 'Charon' },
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
