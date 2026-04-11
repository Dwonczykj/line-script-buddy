import OpenAI from 'openai';

export interface ScriptLine {
  index: number;
  speaker: string;
  text: string;
}

export type SpeakerPersonas = Record<string, string>;

export interface ParsedScript {
  lines: ScriptLine[];
  speakers: string[];
  speakerPersonas: SpeakerPersonas;
}

const PARSER_MODEL = 'gpt-5.4-mini';
const DEFAULT_PERSONA = 'Clear natural accent, conversational delivery, and distinct character energy.';

type RawScriptLine = {
  speaker: string;
  text: string;
};

function stripCodeFences(text: string): string {
  return text.replace(/^```(?:json)?\n?/i, '').replace(/\n?```$/i, '').trim();
}

async function requestJson<T>(
  client: OpenAI,
  label: string,
  input: string,
  fallback: string,
): Promise<T> {
  const response = await client.responses.create({
    model: PARSER_MODEL,
    reasoning: { effort: 'medium' },
    input,
  });

  const jsonText = response.output_text?.trim() ?? fallback;
  console.log(`[Parser] ${label} response length:`, jsonText.length, '| First 100 chars:', jsonText.slice(0, 100));
  return JSON.parse(stripCodeFences(jsonText)) as T;
}

async function parseScriptLines(client: OpenAI, rawText: string): Promise<RawScriptLine[]> {
  return requestJson<RawScriptLine[]>(
    client,
    'Lines',
    `You are a script parser. Convert the following script into a JSON array of dialogue lines.

Each array item must have:
- "speaker": the character name (exactly as written in the script, normalized to Title Case)
- "text": what they say (the dialogue only, no stage directions)

Rules:
- Preserve the exact order of lines
- If there are stage directions or action descriptions between dialogue, skip them
- If a character has multiple consecutive sentences in one block, keep them as ONE entry
- Return ONLY valid JSON, no markdown fences, no explanation

Example output:
[{"speaker":"Romeo","text":"But soft, what light through yonder window breaks?"},{"speaker":"Juliet","text":"O Romeo, Romeo, wherefore art thou Romeo?"}]

Here is the script:
---
${rawText}
---

Return the JSON array:`,
    '[]',
  );
}

async function parseSpeakerPersonas(client: OpenAI, rawText: string): Promise<SpeakerPersonas> {
  return requestJson<SpeakerPersonas>(
    client,
    'Personas',
    `You are a voice casting assistant. Read the following script and return a JSON object keyed by speaker name.

Each value must be one short persona line describing a distinct accent, cadence, and delivery for that speaker.

Rules:
- Use the character names exactly as written in the script, normalized to Title Case
- Include every speaker you can confidently identify from the script
- Make the accents distinct across speakers where sensible, but keep them natural and non-caricatured
- Keep persona strings brief and practical for a voice model prompt
- Return ONLY valid JSON, no markdown fences, no explanation

Example output:
{"Romeo":"Soft Italian accent, earnest and romantic, measured pace.","Juliet":"Light Veronese accent, warm and youthful, quietly intense."}

Here is the script:
---
${rawText}
---

Return the JSON object:`,
    '{}',
  );
}

export async function parseScript(apiKey: string, rawText: string): Promise<ParsedScript> {
  console.log('[Parser] Starting parse. Text length:', rawText.length, '| Model:', PARSER_MODEL);
  const client = new OpenAI({ apiKey, dangerouslyAllowBrowser: true });

  const [rawLines, rawSpeakerPersonas] = await Promise.all([
    parseScriptLines(client, rawText),
    parseSpeakerPersonas(client, rawText),
  ]);
  console.log('[Parser] Parsed', rawLines.length, 'lines');

  const lines: ScriptLine[] = rawLines.map((l, i) => ({
    index: i,
    speaker: l.speaker,
    text: l.text,
  }));

  const speakers = [...new Set(lines.map((l) => l.speaker))];
  const speakerPersonas = Object.fromEntries(
    speakers.map((speaker) => [
      speaker,
      rawSpeakerPersonas[speaker]?.trim() || DEFAULT_PERSONA,
    ]),
  );

  return { lines, speakers, speakerPersonas };
}
