# Line Script Buddy

Lightweight browser app for rehearsing a script with an AI scene partner.

## What It Does

1. Upload a plain-text script.
2. Parse the script into ordered dialogue lines and speaker roles.
3. Choose the role the user will perform.
4. Start a live voice session.
5. Listen to the user's line, track where they are in the script, and speak the other characters' lines back in sequence.

It is built for fast rehearsal, not for script editing or storage.

## Core Behaviour

- The user speaks one role.
- The app speaks every non-user role.
- The current line and next cue are shown on screen.
- Live transcripts help the app decide when to advance the script cursor.
- Typed commands can control the session:
  - `next` / `skip`
  - `start over`
- If the user interrupts while the app is speaking, playback is stopped and the app returns to listening.

## How It Works

### 1. Parse

`src/script-parser.ts` uses OpenAI to turn raw script text into:

- `lines`: ordered dialogue lines
- `speakers`: distinct character names
- `speakerPersonas`: short voice prompts for each speaker

### 2. Start Session

`src/main.ts` is the app orchestrator. It:

- reads the uploaded script
- starts parsing
- lets the user choose a role
- opens the microphone
- starts the live Gemini session
- updates UI state, status text, and the current cue card

### 3. Track The Script

`src/gemini-session.ts` keeps a cursor over the parsed lines.

It sends Gemini a small context window around the current line and uses live transcript matching to decide when the user has likely completed their line. When that happens, it advances to the next line.

### 4. Speak Partner Lines

Non-user lines are not spoken by the live Gemini coach session.

Instead, `src/speaker-tts.ts` generates TTS audio for the current partner line using the parsed speaker persona, and `src/audio-manager.ts` plays that audio in order.

### 5. Audio + Visuals

- `src/audio-manager.ts` captures mic audio as 16 kHz PCM and queues playback audio.
- `src/visualizer.ts` renders the animated orb based on mic and output levels.
- `index.html` and `src/style.css` provide the single-screen UI.

## File Map

- `src/main.ts`: app flow and UI orchestration
- `src/script-parser.ts`: script parsing
- `src/gemini-session.ts`: live coaching session and cursor logic
- `src/speaker-tts.ts`: TTS for non-user lines
- `src/audio-manager.ts`: mic capture and audio playback
- `src/visualizer.ts`: audio-reactive orb
- `src/debug-gemini-session.ts`: simpler voice-only debug path

## Local Run

```bash
npm install
npm run dev
```

Required environment variables:

```bash
VITE_GEMINI_API_KEY=...
VITE_OPENAI_API_KEY=...
```

Then open the Vite app in the browser, upload a `.txt` script, choose a role, and start rehearsing.

## Important Notes

- This is a client-side app. API keys are exposed to the browser at runtime.
- It works best with clean plain-text dialogue scripts.
- Script parsing depends on model output, so imperfect formatting in the source script can affect role and line extraction.
