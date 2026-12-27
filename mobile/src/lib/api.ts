import type { ZodType } from "zod";

export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly details?: unknown;

  constructor(
    message: string,
    status: number,
    options?: { code?: string; details?: unknown }
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = options?.code;
    this.details = options?.details;
  }
}

export interface ApiRequestOptions<T> {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
  accessToken?: string;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  schema?: ZodType<T>;
}

function getApiBaseUrl(): string {
  const baseUrl = process.env.EXPO_PUBLIC_API_BASE_URL;
  if (!baseUrl) {
    throw new Error(
      "Missing EXPO_PUBLIC_API_BASE_URL environment variable. Copy mobile/.env.example to mobile/.env."
    );
  }
  return baseUrl.replace(/\/+$/, "");
}

function buildUrl(path: string): string {
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  return `${getApiBaseUrl()}${normalizedPath}`;
}

let currentAccessToken: string | null = null;
let tokenProvider:
  | ((forceRefresh?: boolean) => Promise<string | null>)
  | null = null;

export function setApiAccessToken(token: string | null): void {
  currentAccessToken = token;
}

export function getApiAccessToken(): string | null {
  return currentAccessToken;
}

export function setApiTokenProvider(
  provider: ((forceRefresh?: boolean) => Promise<string | null>) | null
): void {
  tokenProvider = provider;
}

export async function apiRequest<T>(
  path: string,
  options: ApiRequestOptions<T> = {},
  hasRetriedAuth = false
): Promise<T> {
  const { method = "GET", body, accessToken, headers, signal, schema } = options;

  const requestHeaders: Record<string, string> = {
    Accept: "application/json",
    ...headers,
  };

  if (body !== undefined) {
    requestHeaders["Content-Type"] = "application/json";
  }

  let effectiveToken = accessToken ?? currentAccessToken;
  if (!effectiveToken && tokenProvider) {
    effectiveToken = await tokenProvider(false);
    if (effectiveToken) {
      currentAccessToken = effectiveToken;
    }
  }
  if (effectiveToken) {
    requestHeaders.Authorization = `Bearer ${effectiveToken}`;
  }

  const response = await fetch(buildUrl(path), {
    method,
    headers: requestHeaders,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal,
  });

  if (
    response.status === 401 &&
    !hasRetriedAuth &&
    !accessToken &&
    tokenProvider
  ) {
    const refreshedToken = await tokenProvider(true);
    if (refreshedToken && refreshedToken !== effectiveToken) {
      currentAccessToken = refreshedToken;
      return apiRequest<T>(path, options, true);
    }
  }

  const text = await response.text();
  let parsed: unknown = undefined;

  if (text.length > 0) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
  }

  if (!response.ok) {
    const errorRecord =
      parsed && typeof parsed === "object"
        ? (parsed as Record<string, unknown>)
        : undefined;
    const message =
      typeof errorRecord?.error === "string"
        ? errorRecord.error
        : typeof errorRecord?.message === "string"
          ? errorRecord.message
          : `Request failed with status ${response.status}`;
    const code =
      typeof errorRecord?.code === "string" ? errorRecord.code : undefined;

    throw new ApiError(message, response.status, {
      code,
      details: parsed,
    });
  }

  if (schema) {
    return schema.parse(parsed);
  }

  return parsed as T;
}

export function apiGet<T>(
  path: string,
  options?: Omit<ApiRequestOptions<T>, "method" | "body">
): Promise<T> {
  return apiRequest<T>(path, { ...options, method: "GET" });
}

export function apiPost<T>(
  path: string,
  body?: unknown,
  options?: Omit<ApiRequestOptions<T>, "method" | "body">
): Promise<T> {
  return apiRequest<T>(path, { ...options, method: "POST", body });
}

export function apiPatch<T>(
  path: string,
  body?: unknown,
  options?: Omit<ApiRequestOptions<T>, "method" | "body">
): Promise<T> {
  return apiRequest<T>(path, { ...options, method: "PATCH", body });
}

export function apiDelete<T>(
  path: string,
  options?: Omit<ApiRequestOptions<T>, "method" | "body">
): Promise<T> {
  return apiRequest<T>(path, { ...options, method: "DELETE" });
}
