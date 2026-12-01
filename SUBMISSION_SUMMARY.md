# Written Explanation (Draft — recording evaluation pending)

## Chosen Approach & Why
ClassPulse AI reviews teaching, audio, and visuals. FFmpeg extracts 16 kHz audio telemetry and samples video frames. A configured multimodal model combines this evidence with an optional transcript to produce a tier, five scores, timestamped observations, limitations, and recommendations.

The five dimensions are Teaching Quality, Student Engagement, Communication, Audio Quality, and Class Structure. Rounded overall scores map to Poor (0–49), Average (50–74), Good (75–89), or Excellent (90–100).

I used the supplied human notes as qualitative anchors: Excellent notes emphasize rapport and inclusion; Good notes show solid introductions and interaction despite occasional gaps; Average notes pair strengths with delivery or setup issues; Weak notes describe problems with rapport, flow, energy, or camera presence. Two known-issue notes lack a tier, so they are risks, not labeled examples. The notes are not recordings or statistical training data.

## What Worked & What Failed
The app and API are implemented; tests and production build pass. The prompt distinguishes tiers and avoids treating a single missing homework, background, or camera moment as decisive. The challenge still has a placeholder dataset link, no recordings or permitted provider configured, and no validation against recordings.

## Main Limitations
Assessments depend on the configured model and available media; sampled frames may miss events. Acoustic activity cannot establish who is speaking or whether children understand. Scores are coaching support, not definitive judgments. The hosted app uses a shared password rather than per-user access; confirm provider approval and restrict credentials to authorized testers.
