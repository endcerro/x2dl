/**
 * Lightweight fetch wrapper replacing axios.
 * Exposes: api.get(url, opts), api.post(url, body, opts), api.delete(url, opts)
 * opts.responseType = "blob" returns raw blob instead of JSON.
 * opts.onProgress = (received, total) => void  — called during blob transfers.
 *   `total` is 0 if the server does not send Content-Length.
 * Handles token injection and 401 refresh transparently.
 */

const BASE = "/api";

let isRefreshing = false;
let failedQueue = [];

function processQueue(error, token = null) {
  failedQueue.forEach((p) => (error ? p.reject(error) : p.resolve(token)));
  failedQueue = [];
}

class ApiError extends Error {
  constructor(status, data) {
    super(data?.detail || `Request failed with status ${status}`);
    this.response = { status, data };
  }
}

/**
 * Stream a Response body, firing onProgress as chunks arrive.
 * Returns a Blob when complete.
 */
async function streamToBlob(res, onProgress) {
  const contentLength = Number(res.headers.get("Content-Length")) || 0;
  const reader = res.body.getReader();
  const chunks = [];
  let received = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    received += value.byteLength;
    onProgress(received, contentLength);
  }

  // Reconstruct into a single Blob
  const contentType = res.headers.get("Content-Type") || "application/octet-stream";
  return new Blob(chunks, { type: contentType });
}

async function request(method, url, { body, responseType, onProgress, _retry } = {}) {
  const headers = { "Content-Type": "application/json" };
  const token = localStorage.getItem("access_token");
  if (token) headers["Authorization"] = `Bearer ${token}`;

  const res = await fetch(`${BASE}${url}`, {
    method,
    headers,
    body: body != null ? JSON.stringify(body) : undefined,
  });

  // Handle 401 with token refresh
  if (res.status === 401 && !_retry) {
    if (isRefreshing) {
      return new Promise((resolve, reject) => {
        failedQueue.push({ resolve, reject });
      }).then(() => request(method, url, { body, responseType, onProgress, _retry: true }));
    }

    isRefreshing = true;
    try {
      const refreshToken = localStorage.getItem("refresh_token");
      if (!refreshToken) throw new Error("No refresh token");

      const refreshRes = await fetch(`${BASE}/auth/refresh`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refresh_token: refreshToken }),
      });

      if (!refreshRes.ok) throw new Error("Refresh failed");

      const tokens = await refreshRes.json();
      localStorage.setItem("access_token", tokens.access_token);
      localStorage.setItem("refresh_token", tokens.refresh_token);
      processQueue(null, tokens.access_token);

      return request(method, url, { body, responseType, onProgress, _retry: true });
    } catch (err) {
      processQueue(err, null);
      localStorage.removeItem("access_token");
      localStorage.removeItem("refresh_token");
      window.location.href = "/login";
      throw err;
    } finally {
      isRefreshing = false;
    }
  }

  if (!res.ok) {
    // For blob requests that errored, we still need to read as JSON for the error detail
    let errData;
    try {
      errData = await res.json();
    } catch {
      errData = { detail: res.statusText };
    }
    throw new ApiError(res.status, errData);
  }

  // 204 No Content
  if (res.status === 204) return { data: null, status: 204 };

  if (responseType === "blob") {
    const blob = onProgress
      ? await streamToBlob(res, onProgress)
      : await res.blob();
    return { data: blob, status: res.status };
  }

  const data = await res.json();
  return { data, status: res.status };
}

const api = {
  get: (url, opts) => request("GET", url, opts),
  post: (url, body, opts) => request("POST", url, { ...opts, body }),
  put: (url, body, opts) => request("PUT", url, { ...opts, body }),
  delete: (url, opts) => request("DELETE", url, opts),
};

export default api;