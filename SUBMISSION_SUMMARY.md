# Brief Explanation

## Chosen Approach & Why
ClassPulse AI reviews teaching, audio, and video. FFmpeg extracts 16 kHz audio telemetry and samples frames; a configured multimodal model combines this evidence with an optional transcript to produce a tier, five scores, timestamped observations, limitations, and recommendations.

The five dimensions are Teaching Quality, Student Engagement, Communication, Audio Quality, and Class Structure. Scores map to Poor (0–49), Average (50–74), Good (75–89), or Excellent (90–100).

Supplied human notes were used only as qualitative rubric anchors, not recording evidence or training data. Ungraded known-issue notes were treated as risks, not labeled examples.

## What Worked & What Failed
The app and API are implemented; 12 backend tests and the production build pass. A 157 MB upload showed why visible transfer progress matters, so the interface now reports upload progress. AI setup hit a Gemini 404 for the initially configured model; it was changed to gemini-3.8-flash. Gemini then repeatedly returned 503 capacity errors, preventing a confirmed end-to-end assessment. The challenge dataset link remains a placeholder, so the rubric has not been validated against sample recordings.

## Main Limitations
Assessments depend on the provider being available and permitted; long uploads and AI responses can take time or fail. Sampled frames may miss events, and acoustic activity cannot establish who is speaking or whether children understand. Scores are coaching support, not definitive judgments. The hosted app uses a shared password, not per-user access; restrict it to authorized testers.
