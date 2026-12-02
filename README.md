# ClassPulse AI — Online Class Quality Assessor

A full-stack **Node.js + React** application that evaluates recorded online classes for children and classifies each session as **Poor**, **Average**, **Good**, or **Excellent**, backed by multimodal telemetry and timestamped observations.

## Assessment Rubric

Each assessment reports five evidence-backed dimensions: **Teaching Quality**, **Student Engagement**, **Communication**, **Audio Quality**, and **Class Structure**. The overall score is mapped to the proposed bands: **Poor 0–49**, **Average 50–74**, **Good 75–89**, and **Excellent 90–100**. The displayed classification is derived from the rounded overall score so the two cannot conflict.

Scores should reflect only observable evidence. Missing student audio limits engagement assessment; silence alone does not mean poor teaching, and facial expressions do not prove attention or understanding. Video observations are supporting evidence when video is available.

## Why This Architecture?

Assessing teaching quality requires looking beyond just a text transcript:

1. **What is said (Pedagogy):** Clarity of explanations, scaffolding, open-ended questions, and child-appropriate encouragement.
2. **How it sounds (Acoustic & Pacing Telemetry):** Pure-JS DSP over 16 kHz PCM audio extracted via FFmpeg measures speech density, vocal dynamic range (flat vs. expressive), **healthy pedagogical wait-time pauses (1.0–4.5 s)**, **extended dead-air gaps (>= 6 s)**, and conversational turn cadence.
3. **What happens on screen (Visual Activity):** Samples evenly spaced keyframes for multimodal vision inspection and computes frame-to-frame pixel differences to measure screen freeze ratio vs. purposeful slide/whiteboard transitions.
4. **Guardrails Against Misleading Signals:**
   - High speech ratio (> 85%) with zero wait-time is flagged as a *potential one-way monologue* rather than good fluency.
   - Short 1–4.5 s silences are treated as positive student thinking time, while >= 6 s gaps are flagged as dead air.
   - Rapid screen changes without pedagogical grounding are checked rather than blindly rewarded.

## Processing Time

To reduce local preprocessing and model payload, the default pipeline samples 6 keyframes and 8 low-resolution motion frames across the full recording. It extracts acoustic-analysis WAV and compact AI audio in one FFmpeg source pass instead of decoding the source twice. The AI provider's response time and long recording duration still affect total time; temporary Gemini 503 capacity errors must be retried later.

## Project Structure

```text
class-quality-assessor/
├── client/                  # React + Vite frontend dashboard
│   └── src/
│       ├── App.jsx
│       └── components/
│           ├── AssessmentReport.jsx
│           └── MultimodalTimeline.jsx
├── server/                  # Express.js backend + FFmpeg DSP pipeline
│   ├── scripts/
│   │   └── evaluate-dataset.js   # Batch CLI calibration script
│   ├── src/
│   │   ├── index.js
│   │   ├── routes/assess.js
│   │   └── services/
│   │       ├── aiEvaluator.js
│   │       ├── assessPipeline.js
│   │       ├── mediaProcessor.js
│   │       ├── signalAnalyzer.js
│   │       └── urlDownloader.js
│   └── test/
│       └── signalAnalyzer.test.js
├── Dockerfile
└── package.json
```

## REST API Endpoints

| Method | Endpoint | Purpose |
| --- | --- | --- |
| `POST` | `/api/classes/upload` | Upload recording (`MP4/MP3/WAV/MOV/WebM`) or URL + optional `.vtt` |
| `POST` | `/api/classes/:id/analyze` | Start asynchronous multimodal AI analysis |
| `GET` | `/api/classes/:id/status` | Poll real-time progress percentage & stage |
| `GET` | `/api/classes/:id/report` | Fetch completed assessment report |
| `GET` | `/api/classes/history` | List previous class assessments |
| `DELETE` | `/api/classes/:id` | Delete assessment record and clean up temp files |
| `POST` | `/api/assess` | Single-shot synchronous assessment endpoint |

## Quick Start (Local)

### 1. Install Dependencies
```bash
npm run install:all
```

### 2. Configure AI Provider
Copy `server/.env.example` to `server/.env` and set **one** permitted provider:

- **Google Gemini (Recommended — listens to audio + inspects keyframes):**
  ```env
  AI_PROVIDER=gemini
  GEMINI_API_KEY=your_key_here
  GEMINI_MODEL=gemini-3.8-flash
  ```
- **OpenAI (Whisper timestamped transcription + GPT-4o Vision):**
  ```env
  AI_PROVIDER=openai
  OPENAI_API_KEY=your_key_here
  OPENAI_MODEL=gpt-4o-mini
  ```
- **Local Ollama (100% offline/private — recordings never leave your machine):**
  ```env
  AI_PROVIDER=ollama
  OLLAMA_HOST=http://127.0.0.1:11434
  OLLAMA_MODEL=llava
  ```

### 3. Run in Development
```bash
npm run dev
```
- React UI: `http://localhost:5173`
- Express API: `http://localhost:4001`

### 4. Run Tests
```bash
npm test
```

### 5. Test Local Media Processing Without an AI Provider
No provider key or Ollama installation is needed for this test. Put authorized recordings in a local folder outside the repository, then run from the project root:
```bash
npm run eval -- --dir "C:\class-recordings" --telemetry-only
```
This processes supported audio/video files locally and prints telemetry such as speech ratio, wait-time pauses, dead-air segments, and visual freeze ratio. It makes no external AI calls and intentionally does **not** generate a Poor/Average/Good/Excellent classification. Paired `.vtt` / `.srt` transcripts are included in speaker-turn analysis.

The React app's **Assess Class Quality** action requires a configured AI provider. For full multimodal AI evaluation from the CLI, omit `--telemetry-only` and configure an organiser-approved provider first:
```bash
npm run eval -- --dir "C:\class-recordings"
```

## Production Build & Hosting

Build the React frontend and serve both UI and API from a single Node.js process:
```bash
npm run build
npm start
```
For Render, create a Blueprint from this repository and use the included `render.yaml`. Set the prompted `GEMINI_API_KEY` and a long random `APP_ACCESS_PASSWORD` in Render's private environment settings. The live site uses HTTP Basic Auth; share the password with evaluators through a private channel, not in this public repository.

The Render service uses the free plan and ephemeral storage. Assessment history may be lost when the service restarts or sleeps. Upgrade storage/compute only if needed and approved; never put API keys or passwords in `render.yaml`.

## Data Privacy & Confidentiality
- Uploaded recordings, URL downloads, and transcripts are staged in OS temp directories and cleaned up after processing. Confirm that the selected AI provider is specifically permitted by the recording owner before using it: audio and sampled frames are sent to that provider for analysis.
- The JSON assessment history persists on the server and contains class metadata, the submitted source name/URL, scores, observations, and model-generated text. It does not retain the raw media or frame image data.
- The production server requires `APP_ACCESS_PASSWORD`; `/api/health` is public for the hosting health check, and other routes require HTTP Basic Auth. This is a shared password, not per-user access isolation. Use a strong random password and share it only with authorized testers.
- `.gitignore` blocks `.env`, `uploads/`, `samples/`, `datasets/`, and common media file extensions so recordings are not accidentally pushed to GitHub.
