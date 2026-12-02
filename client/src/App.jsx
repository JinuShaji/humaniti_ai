import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  FileVideo,
  History,
  Link as LinkIcon,
  Loader2,
  Settings,
  ShieldCheck,
  Sparkles,
  UploadCloud
} from 'lucide-react';
import AssessmentReport from './components/AssessmentReport.jsx';
import HistoryPanel from './components/HistoryPanel.jsx';

const ALLOWED_MEDIA_EXT = /\.(mp4|mov|mkv|webm|avi|mp3|wav|m4a|ogg)$/i;

function uploadRecording(formData, onProgress) {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open('POST', '/api/classes/upload');
    request.upload.addEventListener('progress', (event) => {
      if (event.lengthComputable) {
        onProgress(Math.min(9, Math.round((event.loaded / event.total) * 9)));
      }
    });
    request.addEventListener('load', () => {
      let data;
      try {
        data = JSON.parse(request.responseText);
      } catch {
        reject(new Error(`Upload failed (${request.status}). The server returned an invalid response.`));
        return;
      }
      if (request.status < 200 || request.status >= 300) {
        reject(new Error(data.error || `Upload failed (${request.status})`));
        return;
      }
      resolve(data);
    });
    request.addEventListener('error', () => {
      reject(new Error('Upload failed due to a network error. Check your connection and try again.'));
    });
    request.addEventListener('timeout', () => {
      reject(new Error('Upload timed out. Try a smaller recording or a faster connection.'));
    });
    request.addEventListener('abort', () => {
      reject(new Error('Upload was cancelled.'));
    });
    request.send(formData);
  });
}

export default function App() {
  const [activeView, setActiveView] = useState('assess'); // 'assess' | 'history'
  const [inputMode, setInputMode] = useState('upload'); // 'upload' | 'url'
  const [selectedFile, setSelectedFile] = useState(null);
  const [selectedVtt, setSelectedVtt] = useState(null);
  const [videoUrl, setVideoUrl] = useState('');
  const [isDragging, setIsDragging] = useState(false);

  const [showSettings, setShowSettings] = useState(false);
  const [providerInfo, setProviderInfo] = useState(null);
  const [overrideProvider, setOverrideProvider] = useState('auto');
  const [overrideKey, setOverrideKey] = useState('');
  const [overrideModel, setOverrideModel] = useState('');

  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [progressStep, setProgressStep] = useState('');
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);

  const [historyItems, setHistoryItems] = useState([]);
  const [historyLoading, setHistoryLoading] = useState(false);

  const fileInputRef = useRef(null);
  const videoPlayerRef = useRef(null);
  const pollTimerRef = useRef(null);

  const localPreviewUrl = useMemo(() => {
    if (!selectedFile) return null;
    return URL.createObjectURL(selectedFile);
  }, [selectedFile]);

  useEffect(() => {
    return () => {
      if (localPreviewUrl) URL.revokeObjectURL(localPreviewUrl);
    };
  }, [localPreviewUrl]);

  useEffect(() => {
    return () => {
      if (pollTimerRef.current) clearInterval(pollTimerRef.current);
    };
  }, []);

  async function refreshHistory() {
    setHistoryLoading(true);
    try {
      const res = await fetch('/api/classes/history');
      if (res.ok) {
        const data = await res.json();
        setHistoryItems(data.items || []);
      }
    } catch {
      // ignore initial network hiccup
    } finally {
      setHistoryLoading(false);
    }
  }

  useEffect(() => {
    fetch('/api/providers')
      .then((r) => r.json())
      .then((data) => setProviderInfo(data))
      .catch(() => {});
    refreshHistory();
  }, []);

  const hasConfiguredServerProvider = Boolean(
    providerInfo?.configured?.gemini ||
      providerInfo?.configured?.openai ||
      providerInfo?.configured?.ollama
  );

  function handleSeek(seconds) {
    if (videoPlayerRef.current && Number.isFinite(seconds)) {
      videoPlayerRef.current.currentTime = seconds;
      videoPlayerRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }

  function onFileSelected(file) {
    if (!file) return;
    const maxMb = providerInfo?.maxUploadMb || 600;
    if (!ALLOWED_MEDIA_EXT.test(file.name) && !file.type.startsWith('video/') && !file.type.startsWith('audio/')) {
      setError('Unsupported file format. Please choose MP4, MOV, WebM, MKV, MP3, WAV, or M4A.');
      return;
    }
    if (file.size > maxMb * 1024 * 1024) {
      setError(`File exceeds the ${maxMb} MB maximum upload limit.`);
      return;
    }
    setSelectedFile(file);
    setError('');
  }

  function buildAuthHeaders() {
    const headers = {};
    if (overrideProvider !== 'auto') headers['x-ai-provider'] = overrideProvider;
    if (overrideKey.trim()) headers['x-ai-key'] = overrideKey.trim();
    if (overrideModel.trim()) headers['x-ai-model'] = overrideModel.trim();
    return headers;
  }

  async function pollJobUntilDone(id) {
    return new Promise((resolve, reject) => {
      const check = async () => {
        try {
          const statusRes = await fetch(`/api/classes/${id}/status`);
          const statusData = await statusRes.json();
          if (!statusRes.ok) {
            clearInterval(pollTimerRef.current);
            reject(new Error(statusData.error || 'Failed to check processing status.'));
            return;
          }
          setProgress(statusData.progress ?? 0);
          setProgressStep(statusData.step || 'Processing...');

          if (statusData.status === 'failed') {
            clearInterval(pollTimerRef.current);
            reject(new Error(statusData.error || 'Analysis failed.'));
            return;
          }
          if (statusData.status === 'completed') {
            clearInterval(pollTimerRef.current);
            const reportRes = await fetch(`/api/classes/${id}/report`);
            const reportData = await reportRes.json();
            if (!reportRes.ok) {
              reject(new Error(reportData.error || 'Unable to load assessment report.'));
              return;
            }
            resolve(reportData);
          }
        } catch (err) {
          clearInterval(pollTimerRef.current);
          reject(err);
        }
      };

      pollTimerRef.current = setInterval(check, 1200);
      check();
    });
  }

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');
    setResult(null);

    if (inputMode === 'upload' && !selectedFile) {
      setError('Please select a class recording file first.');
      return;
    }
    if (inputMode === 'url' && !videoUrl.trim()) {
      setError('Please paste a direct recording URL (or Google Drive / Dropbox link).');
      return;
    }

    setLoading(true);
    setProgress(0);
    setProgressStep(inputMode === 'upload' ? 'Uploading recording' : 'Staging recording link');

    try {
      const headers = buildAuthHeaders();
      const formData = new FormData();
      if (inputMode === 'upload') {
        formData.append('recording', selectedFile);
      } else {
        formData.append('videoUrl', videoUrl.trim());
      }
      if (selectedVtt) {
        formData.append('transcript', selectedVtt);
      }

      const uploadData = await uploadRecording(formData, (uploadProgress) => {
        setProgress(uploadProgress);
      });

      setProgress(10);
      setProgressStep('Starting multimodal AI pipeline');

      const analyzeRes = await fetch(`/api/classes/${uploadData.id}/analyze`, {
        method: 'POST',
        headers
      });
      const analyzeData = await analyzeRes.json();
      if (!analyzeRes.ok) {
        throw new Error(analyzeData.error || `Analysis start failed (${analyzeRes.status})`);
      }

      const report = await pollJobUntilDone(uploadData.id);
      setResult(report);
      refreshHistory();
    } catch (err) {
      setError(err.message || 'Unable to assess recording.');
    } finally {
      setLoading(false);
    }
  }

  async function handleViewHistoryReport(id) {
    setError('');
    try {
      const res = await fetch(`/api/classes/${id}/report`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not load report.');
      setResult(data);
      setActiveView('assess');
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleDeleteHistoryItem(id) {
    try {
      const res = await fetch(`/api/classes/${id}`, { method: 'DELETE' });
      if (res.ok) {
        setHistoryItems((prev) => prev.filter((item) => item.id !== id));
        if (result?.id === id) setResult(null);
      }
    } catch {
      // ignore delete error
    }
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-icon">
            <Sparkles size={22} />
          </div>
          <div>
            <h1>ClassPulse AI</h1>
            <p>Multimodal Online Class Quality Assessor (Poor &rarr; Excellent)</p>
          </div>
        </div>

        <div className="topbar-actions">
          <div className="tabs" style={{ marginBottom: 0 }}>
            <button
              type="button"
              className={`tab-btn ${activeView === 'assess' ? 'active' : ''}`}
              onClick={() => setActiveView('assess')}
            >
              <Sparkles size={15} />
              Assessor
            </button>
            <button
              type="button"
              className={`tab-btn ${activeView === 'history' ? 'active' : ''}`}
              onClick={() => setActiveView('history')}
            >
              <History size={15} />
              History ({historyItems.length})
            </button>
          </div>

          <span className="status-pill">
            <span
              className={`status-dot ${hasConfiguredServerProvider || overrideKey ? '' : 'warn'}`}
            />
            {hasConfiguredServerProvider
              ? `Server AI Ready (${
                  providerInfo.configured.gemini
                    ? 'Gemini'
                    : providerInfo.configured.openai
                      ? 'OpenAI'
                      : 'Ollama'
                })`
              : overrideKey
                ? 'Session Key Set'
                : 'Configure AI Key'}
          </span>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => setShowSettings((v) => !v)}
          >
            <Settings size={16} />
            AI Settings
          </button>
        </div>
      </header>

      <div className="privacy-banner">
        <ShieldCheck size={18} style={{ flexShrink: 0 }} />
        <span>
          <strong>Confidential Handling:</strong> Raw recordings and sampled video frames are
          deleted immediately after evaluation. History stores only non-media scores and written
          observations.
        </span>
      </div>

      {showSettings && (
        <div className="card">
          <div className="card-title">Optional Session AI Override (Memory-Only)</div>
          <div className="settings-grid">
            <div className="field">
              <label>Provider</label>
              <select
                className="select"
                value={overrideProvider}
                onChange={(e) => setOverrideProvider(e.target.value)}
              >
                <option value="auto">Server Default (.env)</option>
                <option value="gemini">Google Gemini (Audio + Frames)</option>
                <option value="openai">OpenAI (Whisper + GPT-4o Vision)</option>
                <option value="ollama">Local Ollama (Private)</option>
              </select>
            </div>
            <div className="field">
              <label>API Key (leave blank to use server .env)</label>
              <input
                type="password"
                className="input"
                placeholder="AIza... or sk-..."
                value={overrideKey}
                onChange={(e) => setOverrideKey(e.target.value)}
              />
            </div>
            <div className="field">
              <label>Model Override (optional)</label>
              <input
                type="text"
                className="input"
                placeholder="e.g. gemini-3.8-flash or gpt-4o-mini"
                value={overrideModel}
                onChange={(e) => setOverrideModel(e.target.value)}
              />
            </div>
          </div>
        </div>
      )}

      {activeView === 'history' ? (
        <HistoryPanel
          items={historyItems}
          loading={historyLoading}
          onSelect={handleViewHistoryReport}
          onDelete={handleDeleteHistoryItem}
        />
      ) : (
        <>
          <form className="card" onSubmit={handleSubmit}>
            <div className="tabs">
              <button
                type="button"
                className={`tab-btn ${inputMode === 'upload' ? 'active' : ''}`}
                onClick={() => setInputMode('upload')}
              >
                <UploadCloud size={16} />
                Upload Recording
              </button>
              <button
                type="button"
                className={`tab-btn ${inputMode === 'url' ? 'active' : ''}`}
                onClick={() => setInputMode('url')}
              >
                <LinkIcon size={16} />
                Paste Recording Link
              </button>
            </div>

            {inputMode === 'upload' ? (
              <div>
                <div
                  className={`dropzone ${isDragging ? 'dragging' : ''}`}
                  onClick={() => fileInputRef.current?.click()}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setIsDragging(true);
                  }}
                  onDragLeave={() => setIsDragging(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setIsDragging(false);
                    onFileSelected(e.dataTransfer.files?.[0]);
                  }}
                >
                  <FileVideo size={32} color="#818cf8" />
                  <p>
                    {selectedFile
                      ? `${selectedFile.name} (${(selectedFile.size / (1024 * 1024)).toFixed(1)} MB)`
                      : 'Drop a class recording here, or click to browse'}
                  </p>
                  <span>
                    Supports MP4, MOV, WebM, MKV, MP3, WAV (up to {providerInfo?.maxUploadMb || 600}{' '}
                    MB)
                  </span>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="video/*,audio/*,.mp4,.mov,.mkv,.webm,.mp3,.wav,.m4a"
                    hidden
                    onChange={(e) => onFileSelected(e.target.files?.[0])}
                  />
                </div>

                {localPreviewUrl && selectedFile?.type?.startsWith('video') && (
                  <video
                    ref={videoPlayerRef}
                    className="preview-video"
                    src={localPreviewUrl}
                    controls
                  />
                )}
              </div>
            ) : (
              <div className="field">
                <label>Direct Media URL (MP4 / WebM / Google Drive / Dropbox share link)</label>
                <input
                  type="url"
                  className="input"
                  placeholder="https://drive.google.com/file/d/... or https://.../class.mp4"
                  value={videoUrl}
                  onChange={(e) => setVideoUrl(e.target.value)}
                />
              </div>
            )}

            <div className="field" style={{ marginTop: 14 }}>
              <label>
                Optional Speaker Transcript (.vtt / .srt — leave blank for audio-only inference)
              </label>
              <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                <input
                  type="file"
                  accept=".vtt,.srt,text/vtt"
                  className="input"
                  style={{ flex: 1, minWidth: 220 }}
                  onChange={(e) => setSelectedVtt(e.target.files?.[0] || null)}
                />
                {selectedVtt && (
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => setSelectedVtt(null)}
                  >
                    Clear VTT
                  </button>
                )}
              </div>
            </div>

            <div className="actions-row">
              <span style={{ fontSize: '0.82rem', color: 'var(--muted)' }}>
                Analyzes vocal delivery &amp; wait-time, camera/screen activity, and pedagogical
                dialogue
              </span>
              <button type="submit" className="btn btn-primary" disabled={loading}>
                {loading ? <Loader2 size={17} className="spin" /> : <Sparkles size={17} />}
                {loading ? 'Analyzing Class...' : 'Assess Class Quality'}
              </button>
            </div>

            {loading && (
              <div style={{ marginTop: 14 }}>
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    fontSize: '0.82rem',
                    color: '#c7d2fe',
                    marginBottom: 6
                  }}
                >
                  <span>{progressStep}</span>
                  <span>{progress}%</span>
                </div>
                <div className="bar-track" style={{ height: 9 }}>
                  <div
                    className="bar-fill"
                    style={{ width: `${progress}%`, transition: 'width 0.35s ease' }}
                  />
                </div>
              </div>
            )}

            {error && <div className="error-box">{error}</div>}
          </form>

          {result && <AssessmentReport result={result} onSeek={handleSeek} />}
        </>
      )}
    </div>
  );
}
