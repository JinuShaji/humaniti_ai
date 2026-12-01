import React from 'react';
import { Clock, Eye, History, Trash2 } from 'lucide-react';

export default function HistoryPanel({ items, loading, onSelect, onDelete }) {
  if (loading) {
    return (
      <div className="card">
        <p style={{ margin: 0, color: 'var(--muted)' }}>Loading assessment history...</p>
      </div>
    );
  }

  if (!items.length) {
    return (
      <div className="card" style={{ textAlign: 'center', padding: '36px 20px' }}>
        <History size={32} color="#64748b" />
        <h3 style={{ margin: '10px 0 4px', fontSize: '1rem' }}>No saved assessments yet</h3>
        <p style={{ margin: 0, color: 'var(--muted)', fontSize: '0.88rem' }}>
          Assess a class recording to save its structured rubric report here (raw media is always
          deleted after evaluation).
        </p>
      </div>
    );
  }

  return (
    <div className="card">
      <div className="card-title">
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          <History size={18} color="#a5b4fc" />
          Previous Class Assessments ({items.length})
        </span>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {items.map((item) => (
          <div
            key={item.id}
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 12,
              flexWrap: 'wrap',
              padding: '12px 14px',
              borderRadius: 10,
              background: 'var(--bg)',
              border: '1px solid var(--border)'
            }}
          >
            <div style={{ minWidth: 220, flex: 1 }}>
              <div style={{ fontWeight: 600, fontSize: '0.94rem', wordBreak: 'break-word' }}>
                {item.sourceName}
              </div>
              <div
                style={{
                  display: 'flex',
                  gap: 10,
                  flexWrap: 'wrap',
                  fontSize: '0.78rem',
                  color: 'var(--muted)',
                  marginTop: 4
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  <Clock size={12} />
                  {new Date(item.createdAt).toLocaleString()}
                </span>
                <span>Duration: {Math.round(item.durationSec)}s</span>
                <span>
                  {item.provider} / {item.model}
                </span>
              </div>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <div
                className={`tier-badge tier-${item.classification}`}
                style={{ minWidth: 110, padding: '6px 12px' }}
              >
                <div style={{ fontWeight: 700, fontSize: '0.9rem' }}>{item.classification}</div>
                <div style={{ fontSize: '0.75rem' }}>{item.overallScore} / 100</div>
              </div>

              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => onSelect(item.id)}
              >
                <Eye size={15} />
                View Report
              </button>

              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => onDelete(item.id)}
                title="Delete assessment"
                style={{ color: '#fca5a5' }}
              >
                <Trash2 size={15} />
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
