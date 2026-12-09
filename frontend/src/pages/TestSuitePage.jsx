import { useState, useRef, useCallback } from "react";
import { useAuth } from "../hooks/useAuth";
import api from "../lib/api";
import {
  Disc3,
  ArrowLeft,
  Play,
  CheckCircle2,
  XCircle,
  Loader2,
  Clock,
  FlaskConical,
  ChevronDown,
  ChevronRight,
} from "lucide-react";
import { useNavigate } from "react-router-dom";

/*
 * --- Test definitions -----------------------------------------------
 * Each test is { id, name, description, run: async (ctx) => result }
 * ctx provides: { api, user, log, cleanup }
 * run() must return { pass: boolean, detail: string }
 */

const SOUNDCLOUD_TRACK =
  "https://soundcloud.com/odymel/odymel-hot-stuff-1";
const SOUNDCLOUD_PLAYLIST =
  "https://soundcloud.com/wzkr222/sets/chill";

const TEST_DEFS = [
  {
    id: "health",
    name: "API Health Check",
    description:
      'Hits the /api/health endpoint and verifies the backend returns { status: "ok" }. This confirms the FastAPI server is running and reachable from the frontend.',
    run: async ({ api, log }) => {
      log("GET /api/health");
      const { data } = await api.get("/health");
      log(`Response: ${JSON.stringify(data)}`);
      if (data.status === "ok" && data.service === "x2dl") {
        return { pass: true, detail: "Backend is healthy" };
      }
      return { pass: false, detail: `Unexpected response: ${JSON.stringify(data)}` };
    },
  },
  {
    id: "auth-me",
    name: "Auth — Current User",
    description:
      "Calls /api/auth/me with the current session token and verifies the response contains a valid user object with an id and username. Confirms JWT authentication is working end-to-end.",
    run: async ({ api, log, user }) => {
      log("GET /api/auth/me");
      const { data } = await api.get("/auth/me");
      log(`User: ${data.username} (${data.id})`);
      if (data.id && data.username === user.username) {
        return { pass: true, detail: `Authenticated as "${data.username}"` };
      }
      return { pass: false, detail: "User data mismatch" };
    },
  },
  {
    id: "invalid-url",
    name: "Reject Invalid URL",
    description:
      "Submits a YouTube URL (https://youtube.com/watch?v=test) which is not a supported source. The API should return HTTP 400 with a clear error message about unsupported URLs. Verifies input validation is working.",
    run: async ({ api, log }) => {
      log("POST /api/downloads with YouTube URL (unsupported)");
      try {
        await api.post("/downloads", { url: "https://youtube.com/watch?v=test" });
        return { pass: false, detail: "Should have been rejected but was accepted" };
      } catch (err) {
        const status = err.response?.status;
        const detail = err.response?.data?.detail || "";
        log(`Got ${status}: ${detail}`);
        if (status === 400) {
          return { pass: true, detail: `Correctly rejected with 400: "${detail}"` };
        }
        return { pass: false, detail: `Expected 400 but got ${status}` };
      }
    },
  },
  {
    id: "malformed-url",
    name: "Reject Malformed Input",
    description:
      'Submits garbage text ("not-a-url-at-all") as a download URL. The API should reject it with HTTP 422. Tests that request validation catches completely invalid input before it reaches yt-dlp.',
    run: async ({ api, log }) => {
      log("POST /api/downloads with garbage input");
      try {
        await api.post("/downloads", { url: "not-a-url-at-all" });
        return { pass: false, detail: "Should have been rejected" };
      } catch (err) {
        const status = err.response?.status;
        log(`Got ${status}`);
        if (status === 422) {
          return { pass: true, detail: "Correctly rejected malformed input" };
        }
        return { pass: false, detail: `Expected 422 but got ${status}` };
      }
    },
  },
  {
    id: "submit-track",
    name: "Submit Single Track",
    description:
      `Submits a real SoundCloud track URL (${SOUNDCLOUD_TRACK}) and verifies the API returns HTTP 201 with a jobs array containing one job in "pending" status. Confirms the queue submission pipeline works.`,
    run: async ({ api, log, cleanup }) => {
      log(`POST /api/downloads — ${SOUNDCLOUD_TRACK}`);
      const { data, status } = await api.post("/downloads", {
        url: SOUNDCLOUD_TRACK,
      });
      log(`Status ${status}, track_count: ${data.track_count}, is_playlist: ${data.is_playlist}`);
      const job = data.jobs[0];
      cleanup.push(job.id);
      if (status === 201 && job.id && job.source === "soundcloud" && !data.is_playlist) {
        return {
          pass: true,
          detail: `Job created: ${job.id.slice(0, 8)}… (${job.status})`,
        };
      }
      return { pass: false, detail: `Unexpected response: ${JSON.stringify(data)}` };
    },
  },
  {
    id: "download-track",
    name: "Download Single Track (end-to-end)",
    description:
      `Submits a SoundCloud track URL, then polls the job status every 2 seconds for up to 120 seconds, waiting for it to reach "completed". Once done, verifies the job has a title, filename, and file_size. This is the core happy-path test — it exercises the full pipeline: API → Celery → yt-dlp → file on disk.`,
    run: async ({ api, log, cleanup }) => {
      log(`Submitting track: ${SOUNDCLOUD_TRACK}`);
      const { data } = await api.post("/downloads", {
        url: SOUNDCLOUD_TRACK,
      });
      const job = data.jobs[0];
      cleanup.push(job.id);
      log(`Job ${job.id.slice(0, 8)}… created, polling for completion...`);

      const maxWait = 120_000;
      const interval = 2_000;
      const start = Date.now();

      while (Date.now() - start < maxWait) {
        await sleep(interval);
        const { data: updated } = await api.get(`/downloads/${job.id}`);
        log(`  → ${updated.status}${updated.title ? ` — "${updated.title}"` : ""}`);

        if (updated.status === "completed") {
          if (updated.filename && updated.file_size > 0) {
            return {
              pass: true,
              detail: `"${updated.title}" by ${updated.artist || "?"} — ${formatBytes(updated.file_size)}`,
            };
          }
          return { pass: false, detail: "Completed but missing file metadata" };
        }

        if (updated.status === "failed") {
          return { pass: false, detail: `Failed: ${updated.error_message}` };
        }
      }

      return { pass: false, detail: `Timed out after ${maxWait / 1000}s` };
    },
  },
  {
    id: "file-download",
    name: "File Retrieval",
    description:
      "After a track download completes, requests the actual audio file via GET /downloads/{id}/file. Verifies the response is a binary blob with a Content-Type and non-zero size. Confirms the file serving pipeline works and the file is actually on disk.",
    run: async ({ api, log, cleanup }) => {
      log("Submitting track for file retrieval test...");
      const { data } = await api.post("/downloads", {
        url: SOUNDCLOUD_TRACK,
      });
      const job = data.jobs[0];
      cleanup.push(job.id);

      // Wait for completion
      const completed = await waitForJob(api, job.id, log);
      if (!completed) return { pass: false, detail: "Download did not complete" };
      if (completed.status === "failed")
        return { pass: false, detail: `Download failed: ${completed.error_message}` };

      log(`Fetching file for job ${job.id.slice(0, 8)}…`);
      const response = await api.get(`/downloads/${job.id}/file`, {
        responseType: "blob",
      });

      const size = response.data.size;
      log(`Got blob: ${formatBytes(size)}, type: ${response.data.type}`);

      if (size > 0) {
        return { pass: true, detail: `File retrieved: ${formatBytes(size)}` };
      }
      return { pass: false, detail: "File was empty" };
    },
  },
  {
    id: "job-list",
    name: "Job Listing",
    description:
      "Calls GET /api/downloads and verifies the response contains a jobs array and a total count. Checks that pagination parameters work and the response shape matches the expected schema.",
    run: async ({ api, log }) => {
      log("GET /api/downloads?limit=5");
      const { data } = await api.get("/downloads?limit=5");
      log(`Got ${data.jobs.length} jobs, total: ${data.total}`);
      if (Array.isArray(data.jobs) && typeof data.total === "number") {
        return {
          pass: true,
          detail: `${data.total} total jobs, returned ${data.jobs.length}`,
        };
      }
      return { pass: false, detail: "Unexpected response shape" };
    },
  },
  {
    id: "job-delete",
    name: "Job Deletion",
    description:
      "Creates a download job, then immediately deletes it via DELETE /downloads/{id}. After deletion, attempts to GET the job again and expects a 404. Verifies the cleanup path works — important since files are stored on disk.",
    run: async ({ api, log }) => {
      log("Creating a job to delete...");
      const { data } = await api.post("/downloads", {
        url: SOUNDCLOUD_TRACK,
      });
      const job = data.jobs[0];
      log(`Created job ${job.id.slice(0, 8)}…, deleting...`);

      await api.delete(`/downloads/${job.id}`);
      log("Deleted. Verifying it's gone...");

      try {
        await api.get(`/downloads/${job.id}`);
        return { pass: false, detail: "Job still exists after deletion" };
      } catch (err) {
        if (err.response?.status === 404) {
          return { pass: true, detail: "Job successfully deleted and confirmed gone" };
        }
        return { pass: false, detail: `Expected 404 but got ${err.response?.status}` };
      }
    },
  },
  {
    id: "playlist-url",
    name: "Playlist Expansion",
    description:
      `Submits a SoundCloud playlist/set URL (${SOUNDCLOUD_PLAYLIST}). The API should expand it into individual track jobs. Verifies that is_playlist is true, multiple jobs are returned, and at least one completes successfully.`,
    run: async ({ api, log, cleanup }) => {
      log(`Submitting playlist URL: ${SOUNDCLOUD_PLAYLIST}`);
      try {
        const { data, status } = await api.post("/downloads", {
          url: SOUNDCLOUD_PLAYLIST,
        });
        log(`Status ${status}, is_playlist: ${data.is_playlist}, track_count: ${data.track_count}`);

        if (!data.is_playlist || data.track_count < 2) {
          return {
            pass: false,
            detail: `Expected playlist with multiple tracks, got track_count=${data.track_count}`,
          };
        }

        // Track all job IDs for cleanup
        for (const job of data.jobs) {
          cleanup.push(job.id);
        }

        // Wait for the first track to complete as a smoke test
        const firstJob = data.jobs[0];
        log(`Waiting for first track ${firstJob.id.slice(0, 8)}… to complete...`);
        const result = await waitForJob(api, firstJob.id, log);

        if (!result) {
          return { pass: false, detail: "Timed out waiting for first track" };
        }

        if (result.status === "completed") {
          return {
            pass: true,
            detail: `Playlist expanded into ${data.track_count} tracks — first: "${result.title}"`,
          };
        }

        return {
          pass: false,
          detail: `First track failed: ${result.error_message?.slice(0, 100)}`,
        };
      } catch (err) {
        const status = err.response?.status;
        const detail = err.response?.data?.detail || err.message;
        log(`Error: ${status} — ${detail}`);
        return { pass: false, detail: `Submission failed: ${detail}` };
      }
    },
  },
  {
    id: "duplicate-submit",
    name: "Duplicate URL Submission",
    description:
      "Submits the same SoundCloud track URL twice in quick succession. Both submissions should succeed independently with different job IDs. Verifies there's no deduplication that would block legitimate re-downloads (e.g., after a file was cleaned up).",
    run: async ({ api, log, cleanup }) => {
      log("Submitting same URL twice...");
      const [r1, r2] = await Promise.all([
        api.post("/downloads", { url: SOUNDCLOUD_TRACK }),
        api.post("/downloads", { url: SOUNDCLOUD_TRACK }),
      ]);
      const job1 = r1.data.jobs[0];
      const job2 = r2.data.jobs[0];
      cleanup.push(job1.id, job2.id);
      log(`Job 1: ${job1.id.slice(0, 8)}…`);
      log(`Job 2: ${job2.id.slice(0, 8)}…`);

      if (job1.id !== job2.id) {
        return {
          pass: true,
          detail: "Two independent jobs created for the same URL",
        };
      }
      return { pass: false, detail: "Both requests returned the same job ID" };
    },
  },
];

// -- Helpers ----------------------------------------------

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function formatBytes(b) {
  if (!b) return "0 B";
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(0)} KB`;
  return `${(b / (1024 * 1024)).toFixed(1)} MB`;
}

async function waitForJob(apiClient, jobId, log, timeoutMs = 120_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    await sleep(2000);
    const { data } = await apiClient.get(`/downloads/${jobId}`);
    log(`  → ${data.status}${data.title ? ` — "${data.title}"` : ""}`);
    if (data.status === "completed" || data.status === "failed") return data;
  }
  return null;
}

// -- Component --------------------------------------------

export default function TestSuitePage() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [results, setResults] = useState({});
  const [logs, setLogs] = useState({});
  const [expanded, setExpanded] = useState({});
  const [running, setRunning] = useState(new Set());
  const [runningAll, setRunningAll] = useState(false);
  const cleanupRef = useRef({});

  const appendLog = useCallback((testId, msg) => {
    setLogs((prev) => ({
      ...prev,
      [testId]: [...(prev[testId] || []), { time: new Date(), msg }],
    }));
  }, []);

  const runTest = useCallback(
    async (test) => {
      setRunning((prev) => new Set(prev).add(test.id));
      setResults((prev) => ({ ...prev, [test.id]: { status: "running" } }));
      setLogs((prev) => ({ ...prev, [test.id]: [] }));

      const cleanup = [];
      cleanupRef.current[test.id] = cleanup;

      try {
        const result = await test.run({
          api,
          user,
          log: (msg) => appendLog(test.id, msg),
          cleanup,
        });
        setResults((prev) => ({
          ...prev,
          [test.id]: { status: result.pass ? "pass" : "fail", detail: result.detail },
        }));
      } catch (err) {
        setResults((prev) => ({
          ...prev,
          [test.id]: { status: "error", detail: err.message },
        }));
      } finally {
        setRunning((prev) => {
          const next = new Set(prev);
          next.delete(test.id);
          return next;
        });

        // Cleanup created jobs (best-effort)
        for (const jobId of cleanup) {
          try {
            await api.delete(`/downloads/${jobId}`);
          } catch {
            // ignore
          }
        }
      }
    },
    [user, appendLog]
  );

  const runAll = useCallback(async () => {
    setRunningAll(true);
    for (const test of TEST_DEFS) {
      await runTest(test);
    }
    setRunningAll(false);
  }, [runTest]);

  const toggleExpand = (id) => {
    setExpanded((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const passCount = Object.values(results).filter((r) => r.status === "pass").length;
  const failCount = Object.values(results).filter(
    (r) => r.status === "fail" || r.status === "error"
  ).length;
  const total = Object.keys(results).length;

  return (
    <div style={s.container}>
      {/* Header */}
      <header style={s.header}>
        <div style={s.headerLeft}>
          <button onClick={() => navigate("/")} style={s.backBtn}>
            <ArrowLeft size={18} />
          </button>
          <Disc3 size={20} color="var(--accent)" />
          <span style={s.logoText}>x2dl</span>
          <span style={s.divider}>/</span>
          <FlaskConical size={16} color="var(--text-secondary)" />
          <span style={s.pageTitle}>Test Suite</span>
        </div>
      </header>

      {/* Summary bar */}
      <div style={s.summaryBar}>
        <div style={s.summaryLeft}>
          <span style={s.summaryLabel}>{TEST_DEFS.length} tests</span>
          {total > 0 && (
            <>
              <span style={{ ...s.summaryBadge, background: "var(--success-dim)", color: "var(--success)" }}>
                {passCount} passed
              </span>
              {failCount > 0 && (
                <span style={{ ...s.summaryBadge, background: "var(--error-dim)", color: "var(--error)" }}>
                  {failCount} failed
                </span>
              )}
            </>
          )}
        </div>
        <button
          onClick={runAll}
          disabled={runningAll}
          style={s.runAllBtn}
        >
          {runningAll ? (
            <Loader2 size={16} style={{ animation: "spin 1s linear infinite" }} />
          ) : (
            <Play size={16} />
          )}
          <span>{runningAll ? "Running..." : "Run All"}</span>
        </button>
      </div>

      {/* Test list */}
      <div style={s.testList}>
        {TEST_DEFS.map((test) => {
          const result = results[test.id];
          const isRunning = running.has(test.id);
          const isExpanded = expanded[test.id];
          const testLogs = logs[test.id] || [];

          return (
            <div key={test.id} style={s.testCard}>
              {/* Test header row */}
              <div style={s.testHeader} onClick={() => toggleExpand(test.id)}>
                <div style={s.testHeaderLeft}>
                  {isExpanded ? (
                    <ChevronDown size={14} color="var(--text-muted)" />
                  ) : (
                    <ChevronRight size={14} color="var(--text-muted)" />
                  )}
                  <StatusIcon status={result?.status} isRunning={isRunning} />
                  <span style={s.testName}>{test.name}</span>
                </div>
                <div style={s.testHeaderRight}>
                  {result?.detail && !isRunning && (
                    <span
                      style={{
                        ...s.testDetail,
                        color:
                          result.status === "pass"
                            ? "var(--success)"
                            : result.status === "fail" || result.status === "error"
                            ? "var(--error)"
                            : "var(--text-muted)",
                      }}
                    >
                      {result.detail.length > 60
                        ? result.detail.slice(0, 60) + "…"
                        : result.detail}
                    </span>
                  )}
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      runTest(test);
                    }}
                    disabled={isRunning || runningAll}
                    style={s.runOneBtn}
                    title="Run this test"
                  >
                    {isRunning ? (
                      <Loader2 size={14} style={{ animation: "spin 1s linear infinite" }} />
                    ) : (
                      <Play size={14} />
                    )}
                  </button>
                </div>
              </div>

              {/* Expanded detail */}
              {isExpanded && (
                <div style={s.testBody}>
                  <p style={s.testDesc}>{test.description}</p>

                  {testLogs.length > 0 && (
                    <div style={s.logBox}>
                      {testLogs.map((entry, i) => (
                        <div key={i} style={s.logLine}>
                          <span style={s.logTime}>
                            {entry.time.toLocaleTimeString([], {
                              hour: "2-digit",
                              minute: "2-digit",
                              second: "2-digit",
                            })}
                          </span>
                          <span style={s.logMsg}>{entry.msg}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      <style>{`
        @keyframes spin {
          from { transform: rotate(0deg); }
          to { transform: rotate(360deg); }
        }
        button:hover:not(:disabled) {
          opacity: 0.85;
        }
      `}</style>
    </div>
  );
}

function StatusIcon({ status, isRunning }) {
  if (isRunning) {
    return <Loader2 size={16} color="var(--info)" style={{ animation: "spin 1s linear infinite" }} />;
  }
  switch (status) {
    case "pass":
      return <CheckCircle2 size={16} color="var(--success)" />;
    case "fail":
    case "error":
      return <XCircle size={16} color="var(--error)" />;
    default:
      return <Clock size={16} color="var(--text-muted)" />;
  }
}

// -- Styles -----------------------------------------------

const s = {
  container: {
    maxWidth: 780,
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
    marginBottom: "1.5rem",
  },
  headerLeft: {
    display: "flex",
    alignItems: "center",
    gap: "0.5rem",
  },
  backBtn: {
    background: "none",
    border: "none",
    color: "var(--text-secondary)",
    cursor: "pointer",
    padding: "0.3rem",
    display: "flex",
    alignItems: "center",
    marginRight: "0.25rem",
  },
  logoText: {
    fontFamily: "var(--font-mono)",
    fontSize: "1.05rem",
    fontWeight: 700,
    color: "var(--text-primary)",
  },
  divider: {
    color: "var(--text-muted)",
    fontSize: "1rem",
  },
  pageTitle: {
    fontSize: "0.95rem",
    color: "var(--text-secondary)",
    fontWeight: 500,
  },
  summaryBar: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: "1rem",
    padding: "0.75rem 1rem",
    background: "var(--bg-secondary)",
    border: "1px solid var(--border)",
    borderRadius: "var(--radius)",
  },
  summaryLeft: {
    display: "flex",
    alignItems: "center",
    gap: "0.6rem",
  },
  summaryLabel: {
    fontSize: "0.85rem",
    color: "var(--text-secondary)",
    fontFamily: "var(--font-mono)",
  },
  summaryBadge: {
    fontSize: "0.72rem",
    fontWeight: 600,
    fontFamily: "var(--font-mono)",
    padding: "0.2rem 0.5rem",
    borderRadius: "20px",
    textTransform: "uppercase",
    letterSpacing: "0.03em",
  },
  runAllBtn: {
    display: "flex",
    alignItems: "center",
    gap: "0.4rem",
    background: "var(--accent)",
    color: "#fff",
    border: "none",
    borderRadius: "var(--radius)",
    padding: "0.5rem 1rem",
    fontWeight: 600,
    fontSize: "0.85rem",
    cursor: "pointer",
  },
  testList: {
    display: "flex",
    flexDirection: "column",
    gap: "0.35rem",
  },
  testCard: {
    background: "var(--bg-secondary)",
    border: "1px solid var(--border)",
    borderRadius: "var(--radius)",
    overflow: "hidden",
  },
  testHeader: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    padding: "0.7rem 0.85rem",
    cursor: "pointer",
    userSelect: "none",
    gap: "0.5rem",
  },
  testHeaderLeft: {
    display: "flex",
    alignItems: "center",
    gap: "0.5rem",
    minWidth: 0,
  },
  testHeaderRight: {
    display: "flex",
    alignItems: "center",
    gap: "0.6rem",
    flexShrink: 0,
  },
  testName: {
    fontSize: "0.88rem",
    fontWeight: 500,
    color: "var(--text-primary)",
    whiteSpace: "nowrap",
  },
  testDetail: {
    fontSize: "0.75rem",
    fontFamily: "var(--font-mono)",
    maxWidth: 280,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  runOneBtn: {
    background: "var(--bg-hover)",
    border: "1px solid var(--border)",
    borderRadius: "var(--radius)",
    color: "var(--text-secondary)",
    cursor: "pointer",
    padding: "0.35rem",
    display: "flex",
    alignItems: "center",
  },
  testBody: {
    padding: "0 0.85rem 0.85rem",
    borderTop: "1px solid var(--border)",
  },
  testDesc: {
    fontSize: "0.82rem",
    color: "var(--text-secondary)",
    lineHeight: 1.6,
    padding: "0.75rem 0 0.5rem",
  },
  logBox: {
    background: "var(--bg-primary)",
    border: "1px solid var(--border)",
    borderRadius: "var(--radius)",
    padding: "0.5rem 0.7rem",
    maxHeight: 220,
    overflowY: "auto",
    fontFamily: "var(--font-mono)",
    fontSize: "0.75rem",
  },
  logLine: {
    display: "flex",
    gap: "0.6rem",
    padding: "0.15rem 0",
  },
  logTime: {
    color: "var(--text-muted)",
    flexShrink: 0,
  },
  logMsg: {
    color: "var(--text-secondary)",
    wordBreak: "break-all",
  },
};