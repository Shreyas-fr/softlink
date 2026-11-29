import { ZodError } from 'zod';
import { DocQaExtractResponse, validateDocQaExtractResponse } from './logisticsSchema.js';

export type DocQaErrorCode =
  | 'DOCQA_TIMEOUT'
  | 'DOCQA_UNREACHABLE'
  | 'DOCQA_HTTP_ERROR'
  | 'DOCQA_CLIENT_ERROR'
  | 'DOCQA_INVALID_JSON'
  | 'DOCQA_SCHEMA_VALIDATION_FAILED';

export class DocQaError extends Error {
  public readonly code: DocQaErrorCode;
  public readonly retryable: boolean;
  public readonly statusCode?: number;

  constructor(code: DocQaErrorCode, message: string, retryable: boolean, statusCode?: number) {
    super(message);
    this.name = 'DocQaError';
    this.code = code;
    this.retryable = retryable;
    this.statusCode = statusCode;
  }
}

export interface DocQaClientConfig {
  baseUrl?: string;
  apiKey?: string;
  timeoutMs?: number;
  fetchFn?: typeof fetch;
}

export interface DocQaExtractInput {
  contentBase64: string;
  shipmentId: string;
  documentId: string;
  documentVersion: number;
  documentTypeHint: string;
  correlationId: string;
  idempotencyKey: string;
  schemaVersion: string;
  fileName: string;
  mimeType?: string;
}

export interface DocQaHealthResult {
  ok: boolean;
  status: number;
  body?: unknown;
}

export class DocQaClient {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly timeoutMs: number;
  private readonly fetchFn: typeof fetch;

  constructor(config: DocQaClientConfig = {}) {
    const rawBaseUrl = config.baseUrl ?? process.env.DOCQA_BASE_URL ?? 'http://127.0.0.1:5237';
    this.baseUrl = rawBaseUrl.replace(/\/+$/, '');
    this.apiKey = config.apiKey ?? process.env.DOCQA_INTERNAL_API_KEY ?? '';
    this.timeoutMs = config.timeoutMs ?? (Number(process.env.DOCQA_TIMEOUT_MS) || 120000);
    this.fetchFn = config.fetchFn ?? fetch;
  }

  private buildHeaders(extra?: Record<string, string>): Record<string, string> {
    const headers: Record<string, string> = { ...extra };
    if (this.apiKey) {
      headers['X-Internal-Api-Key'] = this.apiKey;
    }
    return headers;
  }

  async checkHealth(): Promise<DocQaHealthResult> {
    const healthTimeout = Math.min(this.timeoutMs, 10000);
    try {
      const response = await this.fetchFn(`${this.baseUrl}/api/health`, {
        method: 'GET',
        headers: this.buildHeaders({ Accept: 'application/json' }),
        signal: AbortSignal.timeout(healthTimeout),
      });

      let body: unknown;
      try {
        body = await response.json();
      } catch {
        body = undefined;
      }

      return { ok: response.ok, status: response.status, body };
    } catch {
      return { ok: false, status: 0 };
    }
  }

  async extractDocument(input: DocQaExtractInput): Promise<DocQaExtractResponse> {
    let response: Response;
    try {
      response = await this.fetchFn(`${this.baseUrl}/api/documents/extract`, {
        method: 'POST',
        headers: this.buildHeaders({
          'Content-Type': 'application/json',
          Accept: 'application/json',
        }),
        body: JSON.stringify(input),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err: any) {
      if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
        throw new DocQaError(
          'DOCQA_TIMEOUT',
          `DocQA extraction timed out after ${this.timeoutMs}ms`,
          true,
        );
      }
      throw new DocQaError(
        'DOCQA_UNREACHABLE',
        `DocQA service unreachable: ${err?.message || 'network error'}`,
        true,
      );
    }

    if (!response.ok) {
      const isRetryable = response.status >= 500 || response.status === 429 || response.status === 408;
      const code: DocQaErrorCode = isRetryable ? 'DOCQA_HTTP_ERROR' : 'DOCQA_CLIENT_ERROR';
      let errorDetail = `DocQA responded with HTTP ${response.status}`;
      try {
        const text = await response.text();
        if (text) {
          errorDetail = `${errorDetail}: ${text.slice(0, 300)}`;
        }
      } catch {
        // Ignore body read error
      }
      throw new DocQaError(code, errorDetail, isRetryable, response.status);
    }

    let rawJson: unknown;
    try {
      rawJson = await response.json();
    } catch (err: any) {
      throw new DocQaError(
        'DOCQA_INVALID_JSON',
        `DocQA returned malformed JSON: ${err?.message || 'parse error'}`,
        true,
        response.status,
      );
    }

    try {
      return validateDocQaExtractResponse(rawJson);
    } catch (err) {
      const detail = err instanceof ZodError
        ? err.issues.map((i) => `${i.path.join('.') || '<root>'}: ${i.message}`).join('; ')
        : (err as Error).message;
      throw new DocQaError(
        'DOCQA_SCHEMA_VALIDATION_FAILED',
        `DocQA response failed logistics-v1 schema validation: ${detail}`,
        false,
        response.status,
      );
    }
  }
}
