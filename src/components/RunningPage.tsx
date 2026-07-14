import { useEffect, useRef, useState } from "react";
import {
  Check,
  Copy,
  Cpu,
  Download,
  FileAudio,
  HardDrive,
  LoaderCircle,
  Menu,
  Mic,
  Plus,
  RefreshCw,
  ShieldCheck,
  Square,
  Trash2,
  TriangleAlert,
  X,
} from "lucide-react";
import { useVoxtral, type AppStatus } from "./VoxtralContext";

const STATUS_LABELS: Record<AppStatus, string> = {
  checking: "Checking runtime",
  idle: "Bundle verified",
  loading: "Loading model",
  ready: "Ready",
  recording: "Listening",
  stopping: "Finalizing",
  error: "Needs attention",
};

const STORAGE_LABELS = {
  idle: "Not recorded",
  saving: "Saving locally",
  saved: "Saved locally",
  error: "Save failed",
} as const;

function formatBytes(bytes: number) {
  return `${(bytes / 1024 ** 3).toFixed(2)} GiB`;
}

function formatDuration(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return `${String(minutes).padStart(2, "0")}:${String(remainder).padStart(2, "0")}`;
}

function formatHistoryDate(value: string) {
  const date = new Date(value);
  const today = new Date();
  if (date.toDateString() === today.toDateString()) {
    return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }
  return date.toLocaleDateString([], { month: "short", day: "numeric" });
}

export const RunningPage = () => {
  const {
    status,
    loadingProgress,
    loadingMessage,
    transcript,
    error,
    runtimeInfo,
    audioLevel,
    savedTranscripts,
    activeTranscriptId,
    storageStatus,
    loadModel,
    retryRuntimeCheck,
    newSession,
    selectTranscript,
    deleteTranscript,
    startRecording,
    stopRecording,
  } = useVoxtral();
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [copied, setCopied] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const transcriptEndRef = useRef<HTMLDivElement | null>(null);
  const trimmedTranscript = transcript.trimStart();
  const isRecording = status === "recording";
  const isStopping = status === "stopping";
  const sessionBusy = isRecording || isStopping;
  const canRecord = status === "ready";
  const initializeFromHistory = status === "idle" && Boolean(trimmedTranscript);
  const activeTranscript = savedTranscripts.find(
    ({ id }) => id === activeTranscriptId,
  );

  useEffect(() => {
    if (!isRecording) return;
    const startedAt = Date.now();
    const initialFrame = window.requestAnimationFrame(() => {
      setElapsedSeconds(0);
    });
    const timer = window.setInterval(() => {
      setElapsedSeconds(Math.floor((Date.now() - startedAt) / 1000));
    }, 1000);
    return () => {
      window.cancelAnimationFrame(initialFrame);
      window.clearInterval(timer);
    };
  }, [isRecording]);

  useEffect(() => {
    transcriptEndRef.current?.scrollIntoView({ block: "nearest" });
  }, [transcript]);

  const copyTranscript = async () => {
    await navigator.clipboard.writeText(trimmedTranscript);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  };

  const downloadTranscript = () => {
    const blob = new Blob([trimmedTranscript], {
      type: "text/plain;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${activeTranscriptId ?? "voxtral-transcript"}.txt`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const openTranscript = (id: string) => {
    void selectTranscript(id);
    setHistoryOpen(false);
  };

  const removeTranscript = (id: string, title: string) => {
    if (window.confirm(`Delete "${title}" from local storage?`)) {
      void deleteTranscript(id);
    }
  };

  const beginNewSession = () => {
    newSession();
    setHistoryOpen(false);
  };

  const retry = runtimeInfo ? loadModel : retryRuntimeCheck;

  return (
    <div className="app-frame" data-app-status={status}>
      <header className="topbar">
        <div className="brand-lockup">
          <button
            className="history-toggle"
            type="button"
            title="Open transcripts"
            aria-label="Open transcripts"
            aria-expanded={historyOpen}
            onClick={() => setHistoryOpen(true)}
          >
            <Menu size={20} />
          </button>
          <span className="brand-mark" aria-hidden="true">
            <Mic size={20} strokeWidth={2.2} />
          </span>
          <div>
            <h1>Voxtral Local</h1>
            <p>Realtime transcription</p>
          </div>
        </div>

        <div className="topbar-badges" aria-label="Runtime mode">
          <span className="mode-badge">
            <ShieldCheck size={14} />
            Air-gapped
          </span>
          <span className={`status-badge status-${status}`}>
            <span className="status-dot" />
            {STATUS_LABELS[status]}
          </span>
        </div>
      </header>

      <button
        className={`history-scrim${historyOpen ? " is-visible" : ""}`}
        type="button"
        aria-label="Close transcripts"
        onClick={() => setHistoryOpen(false)}
      />

      <main className="workspace">
        <aside
          className={`history-rail${historyOpen ? " is-open" : ""}`}
          aria-label="Saved transcripts"
        >
          <header className="history-header">
            <div>
              <p className="rail-label">Library</p>
              <h2>Transcripts</h2>
            </div>
            <button
              className="history-close"
              type="button"
              title="Close transcripts"
              aria-label="Close transcripts"
              onClick={() => setHistoryOpen(false)}
            >
              <X size={19} />
            </button>
          </header>

          <button
            className="new-session-button"
            type="button"
            disabled={sessionBusy}
            onClick={beginNewSession}
          >
            <Plus size={17} />
            New recording
          </button>

          <nav className="history-list" aria-label="Transcript history">
            {savedTranscripts.length === 0 ? (
              <p className="history-empty">No transcripts yet</p>
            ) : (
              savedTranscripts.map((savedTranscript) => (
                <div
                  className={`history-row${
                    savedTranscript.id === activeTranscriptId ? " is-active" : ""
                  }`}
                  key={savedTranscript.id}
                  data-transcript-id={savedTranscript.id}
                >
                  <button
                    className="history-item"
                    type="button"
                    disabled={sessionBusy}
                    onClick={() => openTranscript(savedTranscript.id)}
                  >
                    <FileAudio size={16} />
                    <span>
                      <strong>{savedTranscript.title}</strong>
                      <small>{formatHistoryDate(savedTranscript.createdAt)}</small>
                    </span>
                  </button>
                  <button
                    className="history-delete"
                    type="button"
                    title="Delete transcript"
                    aria-label={`Delete ${savedTranscript.title}`}
                    disabled={sessionBusy}
                    onClick={() =>
                      removeTranscript(savedTranscript.id, savedTranscript.title)
                    }
                  >
                    <Trash2 size={15} />
                  </button>
                </div>
              ))
            )}
          </nav>

          <div className="local-seal">
            <HardDrive size={17} />
            <div>
              <strong>transcripts/</strong>
              <span>{savedTranscripts.length} local files</span>
            </div>
          </div>
        </aside>

        <section className="transcript-pane" aria-label="Transcription workspace">
          <header className="transcript-toolbar">
            <div className="transcript-heading">
              <p className={`eyebrow storage-${storageStatus}`}>
                <HardDrive size={12} />
                {STORAGE_LABELS[storageStatus]}
              </p>
              <div className="session-line">
                <h2>{activeTranscript?.title ?? "New transcript"}</h2>
                {(isRecording || isStopping) && (
                  <span className="session-timer">
                    {formatDuration(elapsedSeconds)}
                  </span>
                )}
              </div>
            </div>

            <div className="toolbar-actions">
              <button
                className="icon-button"
                type="button"
                title="Copy transcript"
                aria-label="Copy transcript"
                disabled={!trimmedTranscript}
                onClick={() => void copyTranscript()}
              >
                {copied ? <Check size={18} /> : <Copy size={18} />}
              </button>
              <button
                className="icon-button"
                type="button"
                title="Download transcript"
                aria-label="Download transcript"
                disabled={!trimmedTranscript}
                onClick={downloadTranscript}
              >
                <Download size={18} />
              </button>
              <button
                className="icon-button"
                type="button"
                title="Delete local transcript"
                aria-label="Delete local transcript"
                disabled={!activeTranscriptId || sessionBusy}
                onClick={() => {
                  if (activeTranscriptId) {
                    removeTranscript(
                      activeTranscriptId,
                      activeTranscript?.title ?? "Transcript",
                    );
                  }
                }}
              >
                <Trash2 size={18} />
              </button>
            </div>
          </header>

          <div className="transcript-surface" aria-live="polite">
            {status === "checking" && (
              <StatePanel
                icon={<LoaderCircle className="spin" size={28} />}
                title="Checking local runtime"
                detail="Verifying the bundled model and WebGPU adapter"
              />
            )}

            {status === "idle" && !trimmedTranscript && (
              <StatePanel
                icon={<Cpu size={28} />}
                title="Local model is ready"
                detail={`${runtimeInfo ? formatBytes(runtimeInfo.modelBytes) : "2.65 GiB"} verified on disk`}
                action={
                  <button className="primary-button" type="button" onClick={loadModel}>
                    <Cpu size={18} />
                    Initialize model
                  </button>
                }
              />
            )}

            {status === "loading" && (
              <StatePanel
                icon={<LoaderCircle className="spin" size={28} />}
                title="Loading to WebGPU"
                detail={loadingMessage}
                action={
                  <div className="load-progress" aria-label="Model loading progress">
                    <div className="progress-track">
                      <span style={{ width: `${loadingProgress}%` }} />
                    </div>
                    <strong>{Math.round(loadingProgress)}%</strong>
                  </div>
                }
              />
            )}

            {status === "error" && (
              <StatePanel
                tone="error"
                icon={<TriangleAlert size={28} />}
                title="Runtime unavailable"
                detail={error ?? "The local runtime could not be initialized"}
                action={
                  <button className="secondary-button" type="button" onClick={retry}>
                    <RefreshCw size={17} />
                    Retry
                  </button>
                }
              />
            )}

            {(status === "idle" || status === "ready" || isRecording || isStopping) &&
              (trimmedTranscript ? (
                <div className="transcript-copy">
                  <p>{trimmedTranscript}</p>
                  {isRecording && <span className="text-caret" />}
                  <div ref={transcriptEndRef} />
                </div>
              ) : (
                <StatePanel
                  icon={
                    isStopping ? (
                      <LoaderCircle className="spin" size={28} />
                    ) : (
                      <Mic size={30} />
                    )
                  }
                  title={
                    isRecording
                      ? "Listening for speech"
                      : isStopping
                        ? "Finalizing transcript"
                        : "Ready for speech"
                  }
                  detail={
                    isRecording
                      ? "Audio is being processed on this device"
                      : isStopping
                        ? "Processing the final audio frames"
                        : "The local model is loaded"
                  }
                />
              ))}
          </div>

          {error && status !== "error" && (
            <div className="inline-error" role="alert">
              <TriangleAlert size={16} />
              <span>{error}</span>
            </div>
          )}

          <footer className="capture-bar">
            <div className="level-group" aria-label="Microphone level">
              <span className="level-label">
                {isRecording ? "Mic level" : isStopping ? "Processing" : "Standby"}
              </span>
              <span className="level-track">
                <span
                  className="level-value"
                  style={{ width: `${isRecording ? Math.max(3, audioLevel * 100) : 0}%` }}
                />
              </span>
            </div>

            <button
              className={`capture-button${isRecording ? " is-recording" : ""}`}
              type="button"
              title={
                isRecording
                  ? "Stop recording"
                  : initializeFromHistory
                    ? "Initialize model"
                    : "Start new recording"
              }
              aria-label={
                isRecording
                  ? "Stop recording"
                  : initializeFromHistory
                    ? "Initialize model"
                    : "Start new recording"
              }
              disabled={!canRecord && !isRecording && !initializeFromHistory}
              onClick={
                isRecording
                  ? stopRecording
                  : initializeFromHistory
                    ? loadModel
                    : startRecording
              }
            >
              {isRecording ? (
                <Square size={22} fill="currentColor" />
              ) : initializeFromHistory ? (
                <Cpu size={23} />
              ) : (
                <Mic size={24} />
              )}
            </button>

            <div className="capture-state">
              <strong>{STATUS_LABELS[status]}</strong>
              <span>{isRecording ? formatDuration(elapsedSeconds) : "16 kHz"}</span>
            </div>
          </footer>
        </section>
      </main>
    </div>
  );
};

const StatePanel = ({
  icon,
  title,
  detail,
  action,
  tone = "default",
}: {
  icon: React.ReactNode;
  title: string;
  detail: string;
  action?: React.ReactNode;
  tone?: "default" | "error";
}) => (
  <div className={`state-panel tone-${tone}`}>
    <span className="state-icon">{icon}</span>
    <h3>{title}</h3>
    <p>{detail}</p>
    {action && <div className="state-action">{action}</div>}
  </div>
);
