import React from 'react';
import { AlertTriangle, Activity } from 'lucide-react';

export default function MultimodalTimeline({ telemetry, onSeek }) {
  const { audio, visual, transcript, timeline = [], signalFlags = [] } = telemetry;

  return (
    <div className="card">
      <div className="card-title">
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          <Activity size={18} color="#67e8f9" />
          Objective Audio &amp; Screen Activity Telemetry
        </span>
        <span style={{ fontSize: '0.78rem', color: 'var(--muted)', fontWeight: 400 }}>
          Click any bar to seek video
        </span>
      </div>

      <div className="kpi-grid">
        <div className="kpi">
          <div className="kpi-label">Speech Density</div>
          <div className="kpi-value">{Math.round((audio.speechRatio || 0) * 100)}%</div>
        </div>
        <div className="kpi">
          <div className="kpi-label">Wait-Time Pauses</div>
          <div className="kpi-value">{audio.waitTimePauses ?? 0}</div>
        </div>
        <div className="kpi">
          <div className="kpi-label">Dead-Air Gaps (&ge;6s)</div>
          <div className="kpi-value">{audio.deadAirSegments?.length ?? 0}</div>
        </div>
        <div className="kpi">
          <div className="kpi-label">Vocal Dynamics</div>
          <div className="kpi-value">{audio.energyDynamicRangeDb ?? 0} dB</div>
        </div>
        <div className="kpi">
          <div className="kpi-label">Turn Cadence</div>
          <div className="kpi-value">{audio.turnsPerMinute ?? 0}/min</div>
        </div>
        <div className="kpi">
          <div className="kpi-label">Screen Static Ratio</div>
          <div className="kpi-value">{Math.round((visual.screenFreezeRatio ?? 1) * 100)}%</div>
        </div>
        {transcript && (
          <>
            <div className="kpi">
              <div className="kpi-label">First Speech</div>
              <div className="kpi-value">{transcript.firstSpeechSec}s</div>
            </div>
            <div className="kpi">
              <div className="kpi-label">Tutor Talk Share</div>
              <div className="kpi-value">{transcript.teacherSharePct}%</div>
            </div>
            <div className="kpi">
              <div className="kpi-label">Active Students</div>
              <div className="kpi-value">{transcript.distinctStudents}</div>
            </div>
          </>
        )}
      </div>

      {timeline.length > 0 && (
        <div
          style={{
            background: 'var(--bg)',
            border: '1px solid var(--border)',
            borderRadius: 10,
            padding: '12px 12px 8px'
          }}
        >
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              fontSize: '0.75rem',
              color: 'var(--muted)',
              marginBottom: 8
            }}
          >
            <span>Bars: Vocal Energy (cyan = speech, slate = pause)</span>
            <span>Purple ticks: Screen/Slide Change</span>
          </div>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: `repeat(${timeline.length}, minmax(0, 1fr))`,
              gap: 4,
              alignItems: 'end',
              height: 92
            }}
          >
            {timeline.map((bucket, idx) => (
              <button
                key={idx}
                type="button"
                title={`${bucket.label} | Vocal energy: ${bucket.energyNorm}% | Screen change: ${bucket.visualChange}%`}
                onClick={() => onSeek?.(bucket.timeSec)}
                style={{
                  position: 'relative',
                  height: '100%',
                  background: 'transparent',
                  border: 'none',
                  padding: 0,
                  cursor: 'pointer',
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'flex-end',
                  alignItems: 'center'
                }}
              >
                {bucket.visualChange > 15 && (
                  <div
                    style={{
                      position: 'absolute',
                      top: 0,
                      width: '70%',
                      height: 4,
                      borderRadius: 2,
                      background: '#c084fc'
                    }}
                  />
                )}
                <div
                  style={{
                    width: '100%',
                    height: `${Math.max(8, bucket.energyNorm * 0.85)}%`,
                    borderRadius: 4,
                    background: bucket.isSpeech ? '#22d3ee' : 'rgba(148, 163, 184, 0.35)'
                  }}
                />
              </button>
            ))}
          </div>
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              fontSize: '0.72rem',
              color: 'var(--muted)',
              marginTop: 6,
              fontFamily: 'ui-monospace, monospace'
            }}
          >
            <span>00:00</span>
            <span>{timeline[Math.floor(timeline.length / 2)]?.label}</span>
            <span>{timeline[timeline.length - 1]?.label}</span>
          </div>
        </div>
      )}

      {signalFlags.length > 0 && (
        <div style={{ marginTop: 12 }}>
          {signalFlags.map((flag, idx) => (
            <div className="flag-box" key={idx}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 2 }}>
                <AlertTriangle size={14} color="#fcd34d" />
                <strong>{flag.signal}</strong>
              </div>
              <div style={{ color: '#e2e8f0' }}>{flag.detail}</div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
