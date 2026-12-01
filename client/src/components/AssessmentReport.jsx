import React, { useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  Eye,
  Lightbulb,
  MessageSquareQuote,
  Scale,
  ShieldAlert,
  ThumbsDown,
  ThumbsUp
} from 'lucide-react';
import MultimodalTimeline from './MultimodalTimeline.jsx';

function parseTimestampToSeconds(ts = '00:00') {
  const parts = ts.split(':').map(Number);
  if (parts.length === 2 && !parts.some(Number.isNaN)) {
    return parts[0] * 60 + parts[1];
  }
  return 0;
}

function buildMarkdownReport(result) {
  const { assessment, metadata, telemetry, sourceName, provider, model } = result;
  const lines = [
    `# Class Quality Assessment: ${sourceName}`,
    `- **Classification:** ${assessment.classification} (${assessment.overallScore}/100, Confidence: ${assessment.confidence})`,
    `- **Duration:** ${metadata.durationSec}s | **Engine:** ${provider} (${model})`,
    '',
    `## Executive Summary`,
    assessment.executiveSummary,
    '',
    `## Rubric Breakdown`,
    ...assessment.rubric.map((r) => `- **${r.dimension}: ${r.score}/100** — ${r.evidence}`),
    '',
    `## Strengths`,
    ...(assessment.strengths || []).map((s) => `- ${s}`),
    '',
    `## Weaknesses & Areas for Improvement`,
    ...(assessment.weaknesses || []).map((w) => `- ${w}`),
    '',
    `## Timestamped Observations`,
    ...assessment.observations.map(
      (o) => `- **[${o.timestamp}] (${o.modality} / ${o.sentiment})** ${o.observation}`
    ),
    '',
    `## Signal Diagnostics`,
    `- Speech ratio: ${Math.round(telemetry.audio.speechRatio * 100)}% | Wait-time pauses: ${telemetry.audio.waitTimePauses} | Dead air gaps: ${telemetry.audio.deadAirSegments.length}`,
    `- Screen freeze ratio: ${Math.round(telemetry.visual.screenFreezeRatio * 100)}% | Scene transitions/min: ${telemetry.visual.sceneTransitionsPerMin}`,
    '',
    `## Actionable Improvements`,
    ...assessment.actionableImprovements.map((a) => `- ${a}`),
    '',
    `## Assessment Limitations`,
    ...(assessment.limitations || []).map((l) => `- ${l}`)
  ];
  return lines.join('\n');
}

export default function AssessmentReport({ result, onSeek }) {
  const [modalityFilter, setModalityFilter] = useState('All');
  const { assessment, metadata, telemetry, keyframes = [] } = result;

  const visualKeyframes = keyframes.filter((k) => Boolean(k.dataUrl));

  const filteredObservations =
    modalityFilter === 'All'
      ? assessment.observations
      : assessment.observations.filter((o) => o.modality === modalityFilter);

  function handleExportMarkdown() {
    const md = buildMarkdownReport(result);
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `assessment-${assessment.classification.toLowerCase()}.md`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div>
      {/* Verdict Hero */}
      <div className="card">
        <div className="verdict-hero">
          <div className={`tier-badge tier-${assessment.classification}`}>
            <div className="tier-label">{assessment.classification}</div>
            <div className="tier-score">
              {assessment.overallScore} / 100 &middot; {assessment.confidence} conf.
            </div>
          </div>

          <div>
            <h2 style={{ margin: '0 0 8px', fontSize: '1.1rem' }}>
              Assessment Summary — <span style={{ color: '#a5b4fc' }}>{result.sourceName}</span>
            </h2>
            <p style={{ margin: 0, color: '#cbd5e1', fontSize: '0.94rem' }}>
              {assessment.executiveSummary}
            </p>
            <div className="meta-chips">
              <span className="chip">Duration: {Math.round(metadata.durationSec)}s</span>
              {metadata.video && (
                <span className="chip">
                  Video: {metadata.video.width}x{metadata.video.height}
                </span>
              )}
              <span className="chip">
                Model: {result.provider} / {result.model}
              </span>
            </div>
          </div>

          <button type="button" className="btn btn-secondary" onClick={handleExportMarkdown}>
            <Download size={16} />
            Export Report
          </button>
        </div>
      </div>

      {/* Rubric + Signal Telemetry */}
      <div className="grid-2">
        <div className="card">
          <div className="card-title">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <Scale size={18} color="#a5b4fc" />
              Assessment Breakdown (0–100)
            </span>
          </div>
          {assessment.rubric.map((item, idx) => (
            <div className="rubric-item" key={idx}>
              <div className="rubric-head">
                <span>{item.dimension}</span>
                <span>{item.score} / 100</span>
              </div>
              <div className="bar-track">
                <div className="bar-fill" style={{ width: `${Math.min(100, item.score)}%` }} />
              </div>
              <p className="rubric-evidence">{item.evidence}</p>
            </div>
          ))}
        </div>

        <MultimodalTimeline telemetry={telemetry} onSeek={onSeek} />
      </div>

      {/* Strengths & Weaknesses */}
      {(assessment.strengths?.length > 0 || assessment.weaknesses?.length > 0) && (
        <div className="grid-2">
          <div className="card">
            <div className="card-title">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                <ThumbsUp size={18} color="#6ee7b7" />
                Observed Strengths
              </span>
            </div>
            <ul className="list-clean">
              {(assessment.strengths || []).map((s, idx) => (
                <li key={idx}>{s}</li>
              ))}
            </ul>
          </div>

          <div className="card">
            <div className="card-title">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                <ThumbsDown size={18} color="#fca5a5" />
                Weaknesses &amp; Gaps
              </span>
            </div>
            <ul className="list-clean">
              {(assessment.weaknesses || []).map((w, idx) => (
                <li key={idx}>{w}</li>
              ))}
            </ul>
          </div>
        </div>
      )}

      {/* Keyframe Filmstrip (shown for live uploads; stripped from saved history for privacy) */}
      {visualKeyframes.length > 0 && (
        <div className="card">
          <div className="card-title">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <Eye size={18} color="#d8b4fe" />
              Sampled Visual Frames
            </span>
            <span style={{ fontSize: '0.78rem', color: 'var(--muted)', fontWeight: 400 }}>
              Click any frame to jump video
            </span>
          </div>
          <div className="filmstrip">
            {visualKeyframes.map((kf) => (
              <button
                key={kf.index}
                type="button"
                className="keyframe-card"
                onClick={() => onSeek?.(kf.timestampSec)}
              >
                <img src={kf.dataUrl} alt={`Frame at ${kf.timestampLabel}`} />
                <span>{kf.timestampLabel}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Timestamped Observations */}
      <div className="card">
        <div className="card-title">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <CheckCircle2 size={18} color="#6ee7b7" />
            Evidence &amp; Timestamped Observations
          </span>
          <div className="obs-filters">
            {['All', 'Pedagogy', 'Audio', 'Visual'].map((mod) => (
              <button
                key={mod}
                type="button"
                className={`filter-pill ${modalityFilter === mod ? 'active' : ''}`}
                onClick={() => setModalityFilter(mod)}
              >
                {mod}
              </button>
            ))}
          </div>
        </div>

        {filteredObservations.map((obs, idx) => (
          <div className="obs-item" key={idx}>
            <button
              type="button"
              className="ts-btn"
              onClick={() => onSeek?.(parseTimestampToSeconds(obs.timestamp))}
              title="Jump to timestamp"
            >
              {obs.timestamp}
            </button>
            <div style={{ flex: 1 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                <span className={`modality-tag mod-${obs.modality}`}>{obs.modality}</span>
                <span style={{ fontSize: '0.78rem', color: 'var(--muted)' }}>
                  {obs.sentiment === 'positive'
                    ? 'Strength'
                    : obs.sentiment === 'concern'
                      ? 'Needs Attention'
                      : 'Neutral Note'}
                </span>
              </div>
              <div style={{ fontSize: '0.9rem' }}>{obs.observation}</div>
            </div>
          </div>
        ))}
      </div>

      {/* Misleading Signals & Coaching Improvements */}
      <div className="grid-2">
        <div className="card">
          <div className="card-title">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <ShieldAlert size={18} color="#fcd34d" />
              Misleading vs. Meaningful Signals Checked
            </span>
          </div>
          {assessment.misleadingSignalsChecked?.length ? (
            <ul className="list-clean">
              {assessment.misleadingSignalsChecked.map((item, idx) => (
                <li key={idx}>
                  <strong>{item.signal}:</strong> {item.interpretation}
                </li>
              ))}
            </ul>
          ) : (
            <p style={{ color: 'var(--muted)', fontSize: '0.88rem', margin: 0 }}>
              No misleading signal conflicts flagged.
            </p>
          )}
        </div>

        <div className="card">
          <div className="card-title">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <Lightbulb size={18} color="#93c5fd" />
              Actionable Coaching Recommendations
            </span>
          </div>
          <ul className="list-clean">
            {assessment.actionableImprovements.map((tip, idx) => (
              <li key={idx}>{tip}</li>
            ))}
          </ul>
        </div>
      </div>

      {/* Limitations & Dialogue Highlights */}
      <div className="grid-2">
        <div className="card">
          <div className="card-title">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <AlertCircle size={18} color="#cbd5e1" />
              Assessment Limitations &amp; Caveats
            </span>
          </div>
          {assessment.limitations?.length ? (
            <ul className="list-clean">
              {assessment.limitations.map((lim, idx) => (
                <li key={idx}>{lim}</li>
              ))}
            </ul>
          ) : (
            <p style={{ color: 'var(--muted)', fontSize: '0.88rem', margin: 0 }}>
              Automated AI evaluation relies on sampled frames and extracted audio; treat results as
              evidence-backed decision support.
            </p>
          )}
        </div>

        {assessment.transcriptHighlights && (
          <div className="card">
            <div className="card-title">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                <MessageSquareQuote size={18} color="#a5b4fc" />
                Observed Dialogue Highlights
              </span>
            </div>
            <p style={{ margin: 0, whiteSpace: 'pre-line', color: '#cbd5e1', fontSize: '0.9rem' }}>
              {assessment.transcriptHighlights}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
