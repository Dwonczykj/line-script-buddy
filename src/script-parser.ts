import OpenAI from 'openai';

export interface ScriptLine {
  index: number;
  speaker: string;
  text: string;
}

export interface ParsedScript {
  lines: ScriptLine[];
  speakers: string[];
}

export async function parseScript(apiKey: string, rawText: string): Promise<ParsedScript> {
  console.log('[Parser] Starting parse. Text length:', rawText.length, '| Model: gpt-5.4-mini');
  const client = new OpenAI({ apiKey, dangerouslyAllowBrowser: true });

  const response = await client.responses.create({
    model: 'gpt-5.4-mini',
    reasoning: { effort: 'medium' },
    input: `You are a script parser. Convert the following script into a JSON array of lines.

Each line must have:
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
  });

  const jsonText = response.output_text?.trim() ?? '[]';
  console.log('[Parser] Raw response length:', jsonText.length, '| First 100 chars:', jsonText.slice(0, 100));

  // Strip markdown code fences if present
  const cleaned = jsonText.replace(/^```(?:json)?\n?/i, '').replace(/\n?```$/i, '').trim();

  const rawLines: { speaker: string; text: string }[] = JSON.parse(cleaned);
  console.log('[Parser] Parsed', rawLines.length, 'lines');

  const lines: ScriptLine[] = rawLines.map((l, i) => ({
    index: i,
    speaker: l.speaker,
    text: l.text,
  }));

  const speakers = [...new Set(lines.map((l) => l.speaker))];

  return { lines, speakers };
}
