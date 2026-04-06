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
} from "lucide-react";

const ENABLE_TEST_SUITE = import.meta.env.VITE_ENABLE_TEST_SUITE !== "false";

const STATUS_CONFIG = {
  pending: { icon: Clock, color: "var(--warning)", bg: "var(--warning-dim)", label: "Queued" },
  downloading: { icon: Loader2, color: "var(--info)", bg: "var(--info-dim)", label: "Downloading" },
  completed: { icon: CheckCircle2, color: "var(--success)", bg: "var(--success-dim)", label: "Ready" },
  failed: { icon: XCircle, color: "var(--error)", bg: "var(--error-dim)", label: "Failed" },
};

export default function DashboardPage() {
  const { user, logout } = useAuth();
  const [url, setUrl] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [jobs, setJobs] = useState([]);
  const [total, setTotal] = useState(0);

  const fetchJobs = useCallback(async () => {
    try {
      const { data } = await api.get("/downloads?limit=100");
      setJobs(data.jobs);
      setTotal(data.total);
    } catch {
      // silent
    }
  }, []);

  // Poll for updates every 3 seconds
  useEffect(() => {
    fetchJobs();
    const interval = setInterval(fetchJobs, 3000);
    return () => clearInterval(interval);
  }, [fetchJobs]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!url.trim()) return;
    setSubmitError("");
    setSubmitting(true);
    try {
      const { data } = await api.post("/downloads", { url: url.trim() });
      if (data.is_playlist) {
        setSubmitError("");  // Clear any previous error
      }
      setUrl("");
      fetchJobs();
    } catch (err) {
      setSubmitError(err.response?.data?.detail || "Failed to submit");
    } finally {
      setSubmitting(false);
    }
  };

  const handleDownload = async (job) => {
    try {
      const response = await api.get(`/downloads/${job.id}/file`, {
        responseType: "blob",
      });
      const blobUrl = window.URL.createObjectURL(response.data);
      const a = document.createElement("a");
      a.href = blobUrl;
      a.download = job.filename || "download";
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(blobUrl);
    } catch {
      // File might have been cleaned up
      fetchJobs();
    }
  };

  const handleDelete = async (jobId) => {
    try {
      await api.delete(`/downloads/${jobId}`);
      fetchJobs();
    } catch {
      // silent
    }
  };

  const formatSize = (bytes) => {
    if (!bytes) return "";
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  };

  const formatTime = (iso) => {
    if (!iso) return "";
    const d = new Date(iso);
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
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
            {submitting ? (
              <Loader2 size={18} style={{ animation: "spin 1s linear infinite" }} />
            ) : (
              <Download size={18} />
            )}
            <span>{submitting ? "Submitting" : "Grab"}</span>
          </button>
        </form>
        {submitError && <div style={styles.submitError}>{submitError}</div>}
      </section>

      {/* Queue */}
      <section style={styles.queueSection}>
        <div style={styles.queueHeader}>
          <h2 style={styles.queueTitle}>Downloads</h2>
          <div style={styles.queueMeta}>
            <span style={styles.queueCount}>{total} track{total !== 1 ? "s" : ""}</span>
            <button onClick={fetchJobs} style={styles.refreshBtn} title="Refresh">
              <RefreshCw size={14} />
            </button>
          </div>
        </div>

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
              const isSpinning = job.status === "downloading";
              return (
                <div key={job.id} style={styles.jobCard}>
                  <div style={{ ...styles.statusBadge, background: cfg.bg, color: cfg.color }}>
                    <StatusIcon
                      size={14}
                      style={isSpinning ? { animation: "spin 1s linear infinite" } : {}}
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
                  </div>

                  <div style={styles.jobActions}>
                    {job.status === "completed" && (
                      <button
                        onClick={() => handleDownload(job)}
                        style={styles.downloadBtn}
                        title="Download file"
                      >
                        <Download size={16} />
                      </button>
                    )}
                    <button
                      onClick={() => handleDelete(job.id)}
                      style={styles.deleteBtn}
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
          to { transform: rotate(360deg); }
        }
        input:focus {
          border-color: var(--border-focus) !important;
        }
        button:hover:not(:disabled) {
          opacity: 0.85;
        }
      `}</style>
    </div>
  );
}

const styles = {
  container: {
    maxWidth: 720,
    margin: "0 auto",
    padding: "0 1.25rem 3rem",
    width: "100%",
  },
  header: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    padding: "1.25rem 0",
    borderBottom: "1px solid var(--border)",
    marginBottom: "2rem",
  },
  logoRow: {
    display: "flex",
    alignItems: "center",
    gap: "0.5rem",
  },
  logoText: {
    fontFamily: "var(--font-mono)",
    fontSize: "1.1rem",
    fontWeight: 700,
    color: "var(--text-primary)",
  },
  headerRight: {
    display: "flex",
    alignItems: "center",
    gap: "0.75rem",
  },
  testLink: {
    color: "var(--text-muted)",
    display: "flex",
    alignItems: "center",
    padding: "0.3rem",
    borderRadius: "var(--radius)",
    transition: "color 0.15s",
  },
  username: {
    fontSize: "0.85rem",
    color: "var(--text-secondary)",
    fontFamily: "var(--font-mono)",
  },
  logoutBtn: {
    background: "none",
    border: "none",
    color: "var(--text-muted)",
    cursor: "pointer",
    padding: "0.3rem",
    display: "flex",
    alignItems: "center",
  },
  inputSection: {
    marginBottom: "2rem",
  },
  inputForm: {
    display: "flex",
    gap: "0.6rem",
  },
  inputWrapper: {
    flex: 1,
    display: "flex",
    alignItems: "center",
    gap: "0.6rem",
    background: "var(--bg-secondary)",
    border: "1px solid var(--border)",
    borderRadius: "var(--radius)",
    padding: "0 0.85rem",
  },
  urlInput: {
    flex: 1,
    background: "transparent",
    border: "none",
    outline: "none",
    color: "var(--text-primary)",
    fontSize: "0.95rem",
    padding: "0.75rem 0",
    fontFamily: "var(--font-mono)",
    fontSize: "0.85rem",
  },
  submitBtn: {
    display: "flex",
    alignItems: "center",
    gap: "0.45rem",
    background: "var(--accent)",
    color: "#fff",
    border: "none",
    borderRadius: "var(--radius)",
    padding: "0.75rem 1.2rem",
    fontWeight: 600,
    fontSize: "0.9rem",
    cursor: "pointer",
    whiteSpace: "nowrap",
    flexShrink: 0,
  },
  submitError: {
    marginTop: "0.5rem",
    background: "var(--error-dim)",
    color: "var(--error)",
    padding: "0.5rem 0.75rem",
    borderRadius: "var(--radius)",
    fontSize: "0.83rem",
  },
  queueSection: {},
  queueHeader: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: "1rem",
  },
  queueTitle: {
    fontSize: "1rem",
    fontWeight: 600,
    color: "var(--text-primary)",
  },
  queueMeta: {
    display: "flex",
    alignItems: "center",
    gap: "0.6rem",
  },
  queueCount: {
    fontSize: "0.8rem",
    color: "var(--text-muted)",
    fontFamily: "var(--font-mono)",
  },
  refreshBtn: {
    background: "none",
    border: "none",
    color: "var(--text-muted)",
    cursor: "pointer",
    padding: "0.25rem",
    display: "flex",
    alignItems: "center",
  },
  empty: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: "0.75rem",
    padding: "3rem 1rem",
    border: "1px dashed var(--border)",
    borderRadius: "var(--radius-lg)",
  },
  emptyText: {
    color: "var(--text-muted)",
    fontSize: "0.9rem",
  },
  jobList: {
    display: "flex",
    flexDirection: "column",
    gap: "0.5rem",
  },
  jobCard: {
    display: "flex",
    alignItems: "center",
    gap: "0.85rem",
    background: "var(--bg-secondary)",
    border: "1px solid var(--border)",
    borderRadius: "var(--radius)",
    padding: "0.85rem 1rem",
  },
  statusBadge: {
    display: "flex",
    alignItems: "center",
    gap: "0.35rem",
    padding: "0.3rem 0.6rem",
    borderRadius: "20px",
    fontSize: "0.72rem",
    fontWeight: 600,
    textTransform: "uppercase",
    letterSpacing: "0.04em",
    flexShrink: 0,
    fontFamily: "var(--font-mono)",
  },
  jobInfo: {
    flex: 1,
    minWidth: 0,
  },
  jobTitle: {
    fontSize: "0.9rem",
    fontWeight: 500,
    color: "var(--text-primary)",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  jobMeta: {
    display: "flex",
    gap: "0.75rem",
    fontSize: "0.78rem",
    color: "var(--text-muted)",
    marginTop: "0.2rem",
    fontFamily: "var(--font-mono)",
  },
  errorMsg: {
    fontSize: "0.78rem",
    color: "var(--error)",
    marginTop: "0.25rem",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  jobActions: {
    display: "flex",
    alignItems: "center",
    gap: "0.4rem",
    flexShrink: 0,
  },
  downloadBtn: {
    background: "var(--success-dim)",
    color: "var(--success)",
    border: "none",
    borderRadius: "var(--radius)",
    padding: "0.45rem",
    cursor: "pointer",
    display: "flex",
    alignItems: "center",
  },
  deleteBtn: {
    background: "transparent",
    color: "var(--text-muted)",
    border: "none",
    padding: "0.45rem",
    cursor: "pointer",
    display: "flex",
    alignItems: "center",
  },
};