import { useState, useEffect, useCallback } from "react";
import { useAuth } from "../hooks/useAuth";
import { Link } from "react-router-dom";
import api from "../lib/api";
import {
  Disc3,
  LogOut,
  Download,
  Loader2,
  CheckCircle2,
  XCircle,
  Clock,
  Trash2,
  RefreshCw,
  Music,
  FlaskConical,
  Archive,
  PackageCheck,
  CheckSquare,
  Square,
} from "lucide-react";

const ENABLE_TEST_SUITE = import.meta.env.VITE_ENABLE_TEST_SUITE !== "false";

const STATUS_CONFIG = {
  pending: { icon: Clock, color: "var(--warning)", bg: "var(--warning-dim)", label: "Queued" },
  downloading: { icon: Loader2, color: "var(--info)", bg: "var(--info-dim)", label: "Downloading" },
  completed: { icon: CheckCircle2, color: "var(--success)", bg: "var(--success-dim)", label: "Ready" },
  failed: { icon: XCircle, color: "var(--error)", bg: "var(--error-dim)", label: "Failed" },
};

function formatSize(bytes) {
  if (!bytes) return "";
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatTime(iso) {
  if (!iso) return "";
  return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

/** Inline transfer progress bar. received/total in bytes. */
function ProgressBar({ received, total, style }) {
  const known = total > 0;
  const pct = known ? Math.min(100, (received / total) * 100) : null;

  return (
    <div style={{ ...styles.progressWrap, ...style }}>
      <div style={styles.progressTrack}>
        {known ? (
          <div style={{ ...styles.progressFill, width: `${pct}%` }} />
        ) : (
          <div style={styles.progressIndeterminate} />
        )}
      </div>
      <span style={styles.progressLabel}>
        {known
          ? `${formatSize(received)} / ${formatSize(total)}`
          : formatSize(received)}
      </span>
    </div>
  );
}

export default function DashboardPage() {
  const { user, logout } = useAuth();
  const [url, setUrl] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [jobs, setJobs] = useState([]);
  const [total, setTotal] = useState(0);

  // "simple" | "archive"
  const [mode, setMode] = useState("simple");

  // Simple mode: Map<jobId, { received, total }> while transferring to browser
  const [transferProgress, setTransferProgress] = useState({});
  // Set of job IDs fully saved to the client machine this session
  const [downloadedIds, setDownloadedIds] = useState(new Set());

  // Archive mode
  const [selectedIds, setSelectedIds] = useState(new Set());
  const [archiving, setArchiving] = useState(false);
  const [archiveProgress, setArchiveProgress] = useState(null);
  const [archiveError, setArchiveError] = useState("");

  const fetchJobs = useCallback(async () => {
    try {
      const { data } = await api.get("/downloads?limit=100");
      setJobs(data.jobs);
      setTotal(data.total);
    } catch {
      // silent
    }
  }, []);

  useEffect(() => {
    fetchJobs();
    const interval = setInterval(fetchJobs, 3000);
    return () => clearInterval(interval);
  }, [fetchJobs]);

  const handleModeSwitch = (newMode) => {
    setMode(newMode);
    setSelectedIds(new Set());
    setArchiveError("");
    setArchiveProgress(null);
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!url.trim()) return;
    setSubmitError("");
    setSubmitting(true);
    try {
      await api.post("/downloads", { url: url.trim() });
      setUrl("");
      fetchJobs();
    } catch (err) {
      setSubmitError(err.response?.data?.detail || "Failed to submit");
    } finally {
      setSubmitting(false);
    }
  };

  const clearProgress = (jobId) =>
    setTransferProgress((prev) => { const n = { ...prev }; delete n[jobId]; return n; });

  const handleDownload = async (job) => {
    setTransferProgress((prev) => ({ ...prev, [job.id]: { received: 0, total: 0 } }));
    try {
      const response = await api.get(`/downloads/${job.id}/file`, {
        responseType: "blob",
        onProgress: (received, total) =>
          setTransferProgress((prev) => ({ ...prev, [job.id]: { received, total } })),
      });

      const blobUrl = window.URL.createObjectURL(response.data);
      const a = document.createElement("a");
      a.href = blobUrl;
      a.download = job.filename || "download";
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(blobUrl);

      setDownloadedIds((prev) => new Set(prev).add(job.id));
      clearProgress(job.id);
    } catch {
      clearProgress(job.id);
      fetchJobs();
    }
  };

  const handleDelete = async (jobId) => {
    try {
      await api.delete(`/downloads/${jobId}`);
      setDownloadedIds((prev) => { const n = new Set(prev); n.delete(jobId); return n; });
      setSelectedIds((prev) => { const n = new Set(prev); n.delete(jobId); return n; });
      clearProgress(jobId);
      fetchJobs();
    } catch {
      // silent
    }
  };

  const toggleSelect = (jobId) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      next.has(jobId) ? next.delete(jobId) : next.add(jobId);
      return next;
    });
  };

  const completedJobs = jobs.filter((j) => j.status === "completed");
  const allSelected = completedJobs.length > 0 && selectedIds.size === completedJobs.length;

  const handleSelectAll = () =>
    setSelectedIds(allSelected ? new Set() : new Set(completedJobs.map((j) => j.id)));

  const handleArchiveDownload = async () => {
    if (!selectedIds.size) return;
    setArchiving(true);
    setArchiveError("");
    setArchiveProgress({ received: 0, total: 0 });

    try {
      const response = await api.post(
        "/downloads/archive",
        { job_ids: Array.from(selectedIds) },
        {
          responseType: "blob",
          onProgress: (received, total) => setArchiveProgress({ received, total }),
        }
      );

      const blobUrl = window.URL.createObjectURL(response.data);
      const a = document.createElement("a");
      a.href = blobUrl;
      a.download = "x2dl-archive.zip";
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(blobUrl);
      setSelectedIds(new Set());
    } catch (err) {
      let detail = "Failed to build archive";
      if (err.response?.data instanceof Blob) {
        try { detail = JSON.parse(await err.response.data.text()).detail || detail; } catch {}
      } else {
        detail = err.response?.data?.detail || detail;
      }
      setArchiveError(detail);
    } finally {
      setArchiving(false);
      setArchiveProgress(null);
    }
  };

  return (
    <div style={styles.container}>
      {/* Header */}
      <header style={styles.header}>
        <div style={styles.logoRow}>
          <Disc3 size={22} color="var(--accent)" />
          <span style={styles.logoText}>x2dl</span>
        </div>
        <div style={styles.headerRight}>
          {ENABLE_TEST_SUITE && (
            <Link to="/tests" style={styles.testLink} title="Test Suite">
              <FlaskConical size={15} />
            </Link>
          )}
          <span style={styles.username}>{user?.username}</span>
          <button onClick={logout} style={styles.logoutBtn} title="Sign out">
            <LogOut size={16} />
          </button>
        </div>
      </header>

      {/* URL Input */}
      <section style={styles.inputSection}>
        <form onSubmit={handleSubmit} style={styles.inputForm}>
          <div style={styles.inputWrapper}>
            <Music size={18} color="var(--text-muted)" style={{ flexShrink: 0 }} />
            <input
              style={styles.urlInput}
              type="text"
              placeholder="Paste a SoundCloud track or playlist URL..."
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              disabled={submitting}
            />
          </div>
          <button style={styles.submitBtn} type="submit" disabled={submitting || !url.trim()}>
            {submitting
              ? <Loader2 size={18} style={{ animation: "spin 1s linear infinite" }} />
              : <Download size={18} />
            }
            <span>{submitting ? "Submitting" : "Grab"}</span>
          </button>
        </form>
        {submitError && <div style={styles.submitError}>{submitError}</div>}
      </section>

      {/* Queue */}
      <section style={styles.queueSection}>
        <div style={styles.queueHeader}>
          <div style={styles.queueHeaderLeft}>
            <h2 style={styles.queueTitle}>Downloads</h2>
            <span style={styles.queueCount}>{total} track{total !== 1 ? "s" : ""}</span>
            <button onClick={fetchJobs} style={styles.refreshBtn} title="Refresh">
              <RefreshCw size={14} />
            </button>
          </div>

          <div style={styles.modePill}>
            <button
              style={{ ...styles.modeBtn, ...(mode === "simple" ? styles.modeBtnActive : {}) }}
              onClick={() => handleModeSwitch("simple")}
            >
              <Download size={13} /><span>Simple</span>
            </button>
            <button
              style={{ ...styles.modeBtn, ...(mode === "archive" ? styles.modeBtnActive : {}) }}
              onClick={() => handleModeSwitch("archive")}
            >
              <Archive size={13} /><span>Archive</span>
            </button>
          </div>
        </div>

        {/* Archive toolbar */}
        {mode === "archive" && (
          <div style={styles.archiveToolbar}>
            <button
              style={styles.selectAllBtn}
              onClick={handleSelectAll}
              disabled={completedJobs.length === 0}
            >
              {allSelected
                ? <CheckSquare size={15} color="var(--accent)" />
                : <Square size={15} color="var(--text-muted)" />
              }
              <span>{allSelected ? "Deselect all" : "Select all"}</span>
              {completedJobs.length > 0 && (
                <span style={styles.selectCount}>({completedJobs.length} ready)</span>
              )}
            </button>

            <div style={styles.archiveToolbarRight}>
              {archiveError && <span style={styles.archiveError}>{archiveError}</span>}

              {archiveProgress && (
                <ProgressBar
                  received={archiveProgress.received}
                  total={archiveProgress.total}
                  style={{ width: 160 }}
                />
              )}

              <button
                style={{
                  ...styles.archiveBtn,
                  ...((!selectedIds.size || archiving) ? styles.archiveBtnDisabled : {}),
                }}
                onClick={handleArchiveDownload}
                disabled={!selectedIds.size || archiving}
              >
                {archiving
                  ? <Loader2 size={15} style={{ animation: "spin 1s linear infinite" }} />
                  : <PackageCheck size={15} />
                }
                <span>
                  {archiving
                    ? "Transferring…"
                    : selectedIds.size
                    ? `Download ${selectedIds.size} track${selectedIds.size !== 1 ? "s" : ""}`
                    : "Select tracks"}
                </span>
              </button>
            </div>
          </div>
        )}

        {/* Job list */}
        {jobs.length === 0 ? (
          <div style={styles.empty}>
            <Music size={32} color="var(--text-muted)" />
            <p style={styles.emptyText}>No downloads yet. Paste a link above to get started.</p>
          </div>
        ) : (
          <div style={styles.jobList}>
            {jobs.map((job) => {
              const cfg = STATUS_CONFIG[job.status];
              const StatusIcon = cfg.icon;
              const isCompleted = job.status === "completed";
              const isSelected = selectedIds.has(job.id);
              const wasDownloaded = downloadedIds.has(job.id);
              const progress = transferProgress[job.id];

              return (
                <div
                  key={job.id}
                  style={{
                    ...styles.jobCard,
                    ...(mode === "archive" && isCompleted ? styles.jobCardSelectable : {}),
                    ...(mode === "archive" && isSelected ? styles.jobCardSelected : {}),
                  }}
                  onClick={mode === "archive" && isCompleted ? () => toggleSelect(job.id) : undefined}
                >
                  {mode === "archive" && (
                    <div style={styles.checkboxCol}>
                      {isCompleted
                        ? isSelected
                          ? <CheckSquare size={17} color="var(--accent)" />
                          : <Square size={17} color="var(--border)" />
                        : <Square size={17} color="var(--border)" style={{ opacity: 0.3 }} />
                      }
                    </div>
                  )}

                  <div style={{ ...styles.statusBadge, background: cfg.bg, color: cfg.color }}>
                    <StatusIcon
                      size={14}
                      style={job.status === "downloading" ? { animation: "spin 1s linear infinite" } : {}}
                    />
                    <span>{cfg.label}</span>
                  </div>

                  <div style={styles.jobInfo}>
                    <div style={styles.jobTitle}>{job.title || job.url}</div>
                    <div style={styles.jobMeta}>
                      {job.artist && <span>{job.artist}</span>}
                      {job.file_size ? <span>{formatSize(job.file_size)}</span> : null}
                      <span>{formatTime(job.created_at)}</span>
                    </div>
                    {job.error_message && (
                      <div style={styles.errorMsg}>{job.error_message}</div>
                    )}
                    {/* Transfer progress bar — shown during browser download */}
                    {mode === "simple" && progress && (
                      <ProgressBar
                        received={progress.received}
                        total={progress.total}
                        style={{ marginTop: "0.45rem" }}
                      />
                    )}
                  </div>

                  <div style={styles.jobActions} onClick={(e) => e.stopPropagation()}>
                    {mode === "simple" && isCompleted && (
                      wasDownloaded ? (
                        <div style={styles.downloadedBadge} title="Saved to your machine">
                          <CheckCircle2 size={16} />
                        </div>
                      ) : (
                        <button
                          onClick={() => handleDownload(job)}
                          style={styles.downloadBtn}
                          disabled={!!progress}
                          title="Download file"
                        >
                          {progress
                            ? <Loader2 size={16} style={{ animation: "spin 1s linear infinite" }} />
                            : <Download size={16} />
                          }
                        </button>
                      )
                    )}
                    <button
                      onClick={() => handleDelete(job.id)}
                      style={styles.deleteBtn}
                      disabled={!!progress}
                      title="Remove"
                    >
                      <Trash2 size={15} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      <style>{`
        @keyframes spin {
          from { transform: rotate(0deg); }
          to   { transform: rotate(360deg); }
        }
        @keyframes indeterminate {
          0%   { transform: translateX(-100%); }
          100% { transform: translateX(400%); }
        }
        input:focus { border-color: var(--border-focus) !important; }
        button:hover:not(:disabled) { opacity: 0.85; }
      `}</style>
    </div>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const styles = {
  container: { maxWidth: 720, margin: "0 auto", padding: "0 1.25rem 3rem", width: "100%" },
  header: {
    display: "flex", alignItems: "center", justifyContent: "space-between",
    padding: "1.25rem 0", borderBottom: "1px solid var(--border)", marginBottom: "2rem",
  },
  logoRow: { display: "flex", alignItems: "center", gap: "0.5rem" },
  logoText: { fontFamily: "var(--font-mono)", fontSize: "1.1rem", fontWeight: 700, color: "var(--text-primary)" },
  headerRight: { display: "flex", alignItems: "center", gap: "0.75rem" },
  testLink: { color: "var(--text-muted)", display: "flex", alignItems: "center", padding: "0.3rem", borderRadius: "var(--radius)" },
  username: { fontSize: "0.85rem", color: "var(--text-secondary)", fontFamily: "var(--font-mono)" },
  logoutBtn: { background: "none", border: "none", color: "var(--text-muted)", cursor: "pointer", padding: "0.3rem", display: "flex", alignItems: "center" },
  inputSection: { marginBottom: "2rem" },
  inputForm: { display: "flex", gap: "0.6rem" },
  inputWrapper: {
    flex: 1, display: "flex", alignItems: "center", gap: "0.6rem",
    background: "var(--bg-secondary)", border: "1px solid var(--border)",
    borderRadius: "var(--radius)", padding: "0 0.85rem",
  },
  urlInput: {
    flex: 1, background: "transparent", border: "none", outline: "none",
    color: "var(--text-primary)", fontFamily: "var(--font-mono)", fontSize: "0.85rem", padding: "0.75rem 0",
  },
  submitBtn: {
    display: "flex", alignItems: "center", gap: "0.45rem",
    background: "var(--accent)", color: "#fff", border: "none", borderRadius: "var(--radius)",
    padding: "0.75rem 1.2rem", fontWeight: 600, fontSize: "0.9rem", cursor: "pointer", whiteSpace: "nowrap", flexShrink: 0,
  },
  submitError: {
    marginTop: "0.5rem", background: "var(--error-dim)", color: "var(--error)",
    padding: "0.5rem 0.75rem", borderRadius: "var(--radius)", fontSize: "0.83rem",
  },
  queueSection: {},
  queueHeader: { display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "0.75rem", gap: "0.75rem" },
  queueHeaderLeft: { display: "flex", alignItems: "center", gap: "0.6rem" },
  queueTitle: { fontSize: "1rem", fontWeight: 600, color: "var(--text-primary)" },
  queueCount: { fontSize: "0.8rem", color: "var(--text-muted)", fontFamily: "var(--font-mono)" },
  refreshBtn: { background: "none", border: "none", color: "var(--text-muted)", cursor: "pointer", padding: "0.25rem", display: "flex", alignItems: "center" },
  modePill: {
    display: "flex", background: "var(--bg-secondary)", border: "1px solid var(--border)",
    borderRadius: "var(--radius)", padding: "3px", gap: "2px",
  },
  modeBtn: {
    display: "flex", alignItems: "center", gap: "0.35rem", background: "transparent", border: "none",
    borderRadius: "calc(var(--radius) - 2px)", padding: "0.35rem 0.65rem", fontSize: "0.78rem",
    fontWeight: 500, color: "var(--text-muted)", cursor: "pointer", transition: "background 0.15s, color 0.15s",
  },
  modeBtnActive: { background: "var(--bg-elevated)", color: "var(--text-primary)" },
  archiveToolbar: {
    display: "flex", alignItems: "center", justifyContent: "space-between",
    padding: "0.6rem 0.85rem", background: "var(--bg-secondary)", border: "1px solid var(--border)",
    borderRadius: "var(--radius)", marginBottom: "0.75rem", gap: "0.75rem", flexWrap: "wrap",
  },
  selectAllBtn: {
    display: "flex", alignItems: "center", gap: "0.4rem", background: "none", border: "none",
    cursor: "pointer", fontSize: "0.82rem", color: "var(--text-secondary)", padding: "0.2rem 0",
  },
  selectCount: { color: "var(--text-muted)", fontFamily: "var(--font-mono)", fontSize: "0.75rem" },
  archiveToolbarRight: { display: "flex", alignItems: "center", gap: "0.6rem", flexWrap: "wrap", justifyContent: "flex-end" },
  archiveBtn: {
    display: "flex", alignItems: "center", gap: "0.4rem", background: "var(--accent)", color: "#fff",
    border: "none", borderRadius: "var(--radius)", padding: "0.45rem 0.9rem", fontWeight: 600, fontSize: "0.82rem", cursor: "pointer",
  },
  archiveBtnDisabled: { opacity: 0.45, cursor: "not-allowed" },
  archiveError: { fontSize: "0.78rem", color: "var(--error)", maxWidth: 200, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  empty: {
    display: "flex", flexDirection: "column", alignItems: "center", gap: "0.75rem",
    padding: "3rem 1rem", border: "1px dashed var(--border)", borderRadius: "var(--radius-lg)",
  },
  emptyText: { color: "var(--text-muted)", fontSize: "0.9rem" },
  jobList: { display: "flex", flexDirection: "column", gap: "0.5rem" },
  jobCard: {
    display: "flex", alignItems: "center", gap: "0.85rem",
    background: "var(--bg-secondary)", border: "1px solid var(--border)",
    borderRadius: "var(--radius)", padding: "0.85rem 1rem",
    transition: "border-color 0.15s, background 0.15s",
  },
  jobCardSelectable: { cursor: "pointer" },
  jobCardSelected: { borderColor: "var(--accent)", background: "var(--accent-dim)" },
  checkboxCol: { flexShrink: 0, display: "flex", alignItems: "center" },
  statusBadge: {
    display: "flex", alignItems: "center", gap: "0.35rem", padding: "0.3rem 0.6rem",
    borderRadius: "20px", fontSize: "0.72rem", fontWeight: 600, textTransform: "uppercase",
    letterSpacing: "0.04em", flexShrink: 0, fontFamily: "var(--font-mono)",
  },
  jobInfo: { flex: 1, minWidth: 0 },
  jobTitle: { fontSize: "0.9rem", fontWeight: 500, color: "var(--text-primary)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  jobMeta: { display: "flex", gap: "0.75rem", fontSize: "0.78rem", color: "var(--text-muted)", marginTop: "0.2rem", fontFamily: "var(--font-mono)" },
  errorMsg: { fontSize: "0.78rem", color: "var(--error)", marginTop: "0.25rem", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  jobActions: { display: "flex", alignItems: "center", gap: "0.4rem", flexShrink: 0 },
  downloadBtn: { background: "var(--success-dim)", color: "var(--success)", border: "none", borderRadius: "var(--radius)", padding: "0.45rem", cursor: "pointer", display: "flex", alignItems: "center" },
  downloadedBadge: { display: "flex", alignItems: "center", padding: "0.45rem", color: "var(--success)", opacity: 0.7 },
  deleteBtn: { background: "transparent", color: "var(--text-muted)", border: "none", padding: "0.45rem", cursor: "pointer", display: "flex", alignItems: "center" },

  // Progress bar
  progressWrap: { display: "flex", alignItems: "center", gap: "0.5rem" },
  progressTrack: { flex: 1, height: 3, background: "var(--border)", borderRadius: 99, overflow: "hidden", minWidth: 0 },
  progressFill: { height: "100%", background: "var(--accent)", borderRadius: 99, transition: "width 0.15s ease-out" },
  progressIndeterminate: { height: "100%", width: "25%", background: "var(--accent)", borderRadius: 99, animation: "indeterminate 1.4s ease-in-out infinite" },
  progressLabel: { fontSize: "0.7rem", color: "var(--text-muted)", fontFamily: "var(--font-mono)", whiteSpace: "nowrap", flexShrink: 0 },
};