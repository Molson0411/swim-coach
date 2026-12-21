export function normalizeApiBaseUrl(value: string | undefined) {
  return (value || "").trim().replace(/\/$/, "");
}

export function resolveApiBaseUrl(options?: {
  localFallback?: string;
  requireConfiguredInProd?: boolean;
}): string {
  const configured = normalizeApiBaseUrl(import.meta.env.VITE_API_BASE_URL);
  const hostname = typeof window !== "undefined" ? window.location.hostname : "";
  const isVercelHost = /\.vercel\.app$/i.test(hostname);
  const isLocalHost =
    hostname === "localhost"
    || hostname === "127.0.0.1"
    || /^192\.168\.\d+\.\d+$/.test(hostname);

  if (isVercelHost) {
    if (!configured || isVercelUrl(configured)) {
      return "";
    }
    return configured;
  }

  if (isLocalHost) {
    return configured || normalizeApiBaseUrl(options?.localFallback);
  }

  if (configured && !isLocalApiUrl(configured)) {
    return configured;
  }

  if (options?.requireConfiguredInProd) {
    throw new Error("正式環境尚未設定 VITE_API_BASE_URL。");
  }

  return "";
}

function isVercelUrl(value: string) {
  return /^https?:\/\/[a-z0-9-]+\.vercel\.app$/i.test(value);
}

function isLocalApiUrl(value: string) {
  return /^https?:\/\/(localhost|127\.0\.0\.1|192\.168\.\d+\.\d+)(:\d+)?/i.test(value);
}
