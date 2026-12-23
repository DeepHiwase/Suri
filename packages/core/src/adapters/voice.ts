import { createHmac, timingSafeEqual } from "node:crypto";
import { providerHealthLogs, type SuriDatabase } from "@suri/db";
import type { CallType, VoiceProviderName } from "@suri/shared";

export interface NormalizedCallEvent {
  provider: VoiceProviderName;
  providerCallId: string;
  locationApiKey?: string;
  locationId?: string;
  customerPhone: string;
  customerName?: string;
  callType: CallType;
  durationSeconds: number;
  rawTranscript: string;
  endedAt: Date;
  metadata: Record<string, unknown>;
}

export interface OutboundCallRequest {
  locationId: string;
  agentId: string;
  toPhone: string;
  fromPhone?: string;
  customerName?: string;
  reason: string;
  contextVariables: Record<string, string>;
}

export interface OutboundCallResult {
  provider: VoiceProviderName;
  providerCallId: string;
  accepted: boolean;
  latencyMs: number;
}

export interface SyncAgentConfigRequest {
  agentId: string;
  systemPrompt: string;
  locationName: string;
  webhookUrl?: string;
}

export interface SyncAgentResult {
  provider: VoiceProviderName;
  synced: boolean;
  errorMessage?: string;
}

export interface VoiceProviderAdapter {
  readonly name: VoiceProviderName;
  verifyWebhookSignature(headers: Headers, rawBody: string): boolean;
  normalizeCallEndEvent(payload: unknown): NormalizedCallEvent;
  placeOutboundCall(request: OutboundCallRequest): Promise<OutboundCallResult>;
  syncAgentConfig(request: SyncAgentConfigRequest): Promise<SyncAgentResult>;
  healthCheck(): Promise<{ healthy: boolean; latencyMs: number; errorMessage?: string }>;
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

function verifyHmacSha256(
  secret: string,
  rawBody: string,
  signatureHeader: string | null,
): boolean {
  if (!signatureHeader) return false;
  const expected = createHmac("sha256", secret).update(rawBody).digest("hex");
  const normalized = signatureHeader.replace(/^sha256=/i, "").trim();
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(normalized, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export class SarvamVoiceAdapter implements VoiceProviderAdapter {
  readonly name: VoiceProviderName = "sarvam";

  constructor(
    private readonly config: {
      apiKey?: string;
      webhookSecret?: string;
      baseUrl?: string;
      fetchFn?: FetchLike;
      timeoutMs?: number;
    } = {},
  ) {}

  verifyWebhookSignature(headers: Headers, rawBody: string): boolean {
    const secret = this.config.webhookSecret ?? process.env.SARVAM_WEBHOOK_SECRET;
    if (!secret) return true;
    const sig = headers.get("x-sarvam-signature") ?? headers.get("x-webhook-signature");
    return verifyHmacSha256(secret, rawBody, sig);
  }

  normalizeCallEndEvent(payload: unknown): NormalizedCallEvent {
    const p = (payload ?? {}) as Record<string, unknown>;
    const meta = (p.metadata ?? {}) as Record<string, unknown>;
    const providerCallId = String(p.call_id ?? p.provider_call_id ?? p.id ?? "");
    if (!providerCallId) {
      throw new Error("Sarvam payload missing call_id");
    }
    const customerPhone = String(p.customer_phone ?? p.from ?? p.to ?? "");
    if (!customerPhone) {
      throw new Error("Sarvam payload missing customer phone");
    }

    return {
      provider: "sarvam",
      providerCallId,
      locationId: typeof meta.location_id === "string" ? meta.location_id : undefined,
      locationApiKey: typeof meta.location_api_key === "string" ? meta.location_api_key : undefined,
      customerPhone,
      customerName: typeof p.customer_name === "string" ? p.customer_name : undefined,
      callType: (typeof p.call_type === "string" ? p.call_type : "INBOUND") as CallType,
      durationSeconds: Math.max(0, Number(p.duration_seconds ?? p.duration ?? 0)),
      rawTranscript: String(p.transcript ?? p.raw_transcript ?? ""),
      endedAt: p.ended_at ? new Date(String(p.ended_at)) : new Date(),
      metadata: meta,
    };
  }

  async placeOutboundCall(request: OutboundCallRequest): Promise<OutboundCallResult> {
    const started = Date.now();
    const apiKey = this.config.apiKey ?? process.env.SARVAM_API_KEY;
    const fetchFn = this.config.fetchFn ?? fetch;

    if (!apiKey && !this.config.fetchFn) {
      // Safe local simulation mode when API key is not configured
      return {
        provider: "sarvam",
        providerCallId: `sarvam_sim_${crypto.randomUUID()}`,
        accepted: true,
        latencyMs: Date.now() - started,
      };
    }

    const baseUrl = this.config.baseUrl ?? "https://api.sarvam.ai/v1";
    const response = await fetchFn(`${baseUrl}/voice/calls`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "api-subscription-key": apiKey ?? "",
      },
      body: JSON.stringify({
        agent_id: request.agentId,
        to: request.toPhone,
        from: request.fromPhone,
        variables: request.contextVariables,
      }),
      signal: AbortSignal.timeout(this.config.timeoutMs ?? 8000),
    });

    if (!response.ok) {
      throw new Error(`Sarvam outbound failed (${response.status})`);
    }

    const json = (await response.json()) as { call_id?: string; id?: string };
    return {
      provider: "sarvam",
      providerCallId: json.call_id ?? json.id ?? `sarvam_${crypto.randomUUID()}`,
      accepted: true,
      latencyMs: Date.now() - started,
    };
  }

  async syncAgentConfig(request: SyncAgentConfigRequest): Promise<SyncAgentResult> {
    const apiKey = this.config.apiKey ?? process.env.SARVAM_API_KEY;
    const fetchFn = this.config.fetchFn ?? fetch;

    if (!apiKey && !this.config.fetchFn) {
      return { provider: "sarvam", synced: true };
    }

    try {
      const baseUrl = this.config.baseUrl ?? "https://api.sarvam.ai/v1";
      const res = await fetchFn(`${baseUrl}/voice/agents/${request.agentId}`, {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          "api-subscription-key": apiKey ?? "",
        },
        body: JSON.stringify({
          system_prompt: request.systemPrompt,
          webhook_url: request.webhookUrl,
        }),
        signal: AbortSignal.timeout(this.config.timeoutMs ?? 8000),
      });
      if (!res.ok) {
        return {
          provider: "sarvam",
          synced: false,
          errorMessage: `Sarvam sync HTTP ${res.status}`,
        };
      }
      return { provider: "sarvam", synced: true };
    } catch (err) {
      return {
        provider: "sarvam",
        synced: false,
        errorMessage: err instanceof Error ? err.message : "Unknown error",
      };
    }
  }

  async healthCheck(): Promise<{ healthy: boolean; latencyMs: number; errorMessage?: string }> {
    const started = Date.now();
    const apiKey = this.config.apiKey ?? process.env.SARVAM_API_KEY;
    if (!apiKey && !this.config.fetchFn) {
      return { healthy: true, latencyMs: 1 };
    }
    try {
      const fetchFn = this.config.fetchFn ?? fetch;
      const baseUrl = this.config.baseUrl ?? "https://api.sarvam.ai/v1";
      const res = await fetchFn(`${baseUrl}/health`, {
        method: "GET",
        signal: AbortSignal.timeout(this.config.timeoutMs ?? 4000),
      });
      return {
        healthy: res.ok,
        latencyMs: Date.now() - started,
        errorMessage: res.ok ? undefined : `HTTP ${res.status}`,
      };
    } catch (err) {
      return {
        healthy: false,
        latencyMs: Date.now() - started,
        errorMessage: err instanceof Error ? err.message : "Health check failed",
      };
    }
  }
}

export class ElevenLabsVoiceAdapter implements VoiceProviderAdapter {
  readonly name: VoiceProviderName = "elevenlabs";

  constructor(
    private readonly config: {
      apiKey?: string;
      webhookSecret?: string;
      baseUrl?: string;
      fetchFn?: FetchLike;
      timeoutMs?: number;
    } = {},
  ) {}

  verifyWebhookSignature(headers: Headers, rawBody: string): boolean {
    const secret = this.config.webhookSecret ?? process.env.ELEVENLABS_WEBHOOK_SECRET;
    if (!secret) return true;
    const sig = headers.get("elevenlabs-signature") ?? headers.get("x-webhook-signature");
    return verifyHmacSha256(secret, rawBody, sig);
  }

  normalizeCallEndEvent(payload: unknown): NormalizedCallEvent {
    const p = (payload ?? {}) as Record<string, unknown>;
    const data = (p.data ?? p) as Record<string, unknown>;
    const meta = (data.metadata ?? p.metadata ?? {}) as Record<string, unknown>;

    const providerCallId = String(
      data.conversation_id ?? data.call_id ?? p.conversation_id ?? p.id ?? "",
    );
    if (!providerCallId) {
      throw new Error("ElevenLabs payload missing conversation_id");
    }

    const customerPhone = String(
      data.customer_phone ?? meta.customer_phone ?? data.caller_id ?? "",
    );
    if (!customerPhone) {
      throw new Error("ElevenLabs payload missing customer phone");
    }

    let rawTranscript = "";
    if (typeof data.transcript === "string") {
      rawTranscript = data.transcript;
    } else if (Array.isArray(data.transcript)) {
      rawTranscript = data.transcript
        .map((turn) => {
          const t = turn as Record<string, unknown>;
          return `${String(t.role ?? "speaker")}: ${String(t.message ?? t.text ?? "")}`;
        })
        .join("\n");
    }

    return {
      provider: "elevenlabs",
      providerCallId,
      locationId: typeof meta.location_id === "string" ? meta.location_id : undefined,
      locationApiKey: typeof meta.location_api_key === "string" ? meta.location_api_key : undefined,
      customerPhone,
      customerName: typeof meta.customer_name === "string" ? meta.customer_name : undefined,
      callType: (typeof meta.call_type === "string" ? meta.call_type : "INBOUND") as CallType,
      durationSeconds: Math.max(0, Number(data.call_duration_secs ?? data.duration_seconds ?? 0)),
      rawTranscript,
      endedAt: data.ended_at ? new Date(String(data.ended_at)) : new Date(),
      metadata: meta,
    };
  }

  async placeOutboundCall(request: OutboundCallRequest): Promise<OutboundCallResult> {
    const started = Date.now();
    const apiKey = this.config.apiKey ?? process.env.ELEVENLABS_API_KEY;
    const fetchFn = this.config.fetchFn ?? fetch;

    if (!apiKey && !this.config.fetchFn) {
      return {
        provider: "elevenlabs",
        providerCallId: `el_sim_${crypto.randomUUID()}`,
        accepted: true,
        latencyMs: Date.now() - started,
      };
    }

    const baseUrl = this.config.baseUrl ?? "https://api.elevenlabs.io/v1";
    const response = await fetchFn(`${baseUrl}/convai/twilio/outbound-call`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "xi-api-key": apiKey ?? "",
      },
      body: JSON.stringify({
        agent_id: request.agentId,
        to_number: request.toPhone,
        conversation_initiation_client_data: {
          dynamic_variables: request.contextVariables,
        },
      }),
      signal: AbortSignal.timeout(this.config.timeoutMs ?? 8000),
    });

    if (!response.ok) {
      throw new Error(`ElevenLabs outbound failed (${response.status})`);
    }

    const json = (await response.json()) as { conversation_id?: string; callSid?: string };
    return {
      provider: "elevenlabs",
      providerCallId: json.conversation_id ?? json.callSid ?? `el_${crypto.randomUUID()}`,
      accepted: true,
      latencyMs: Date.now() - started,
    };
  }

  async syncAgentConfig(request: SyncAgentConfigRequest): Promise<SyncAgentResult> {
    const apiKey = this.config.apiKey ?? process.env.ELEVENLABS_API_KEY;
    const fetchFn = this.config.fetchFn ?? fetch;

    if (!apiKey && !this.config.fetchFn) {
      return { provider: "elevenlabs", synced: true };
    }

    try {
      const baseUrl = this.config.baseUrl ?? "https://api.elevenlabs.io/v1";
      const res = await fetchFn(`${baseUrl}/convai/agents/${request.agentId}`, {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          "xi-api-key": apiKey ?? "",
        },
        body: JSON.stringify({
          conversation_config: {
            agent: {
              prompt: { prompt: request.systemPrompt },
            },
          },
        }),
        signal: AbortSignal.timeout(this.config.timeoutMs ?? 8000),
      });
      if (!res.ok) {
        return {
          provider: "elevenlabs",
          synced: false,
          errorMessage: `ElevenLabs sync HTTP ${res.status}`,
        };
      }
      return { provider: "elevenlabs", synced: true };
    } catch (err) {
      return {
        provider: "elevenlabs",
        synced: false,
        errorMessage: err instanceof Error ? err.message : "Unknown error",
      };
    }
  }

  async healthCheck(): Promise<{ healthy: boolean; latencyMs: number; errorMessage?: string }> {
    const started = Date.now();
    const apiKey = this.config.apiKey ?? process.env.ELEVENLABS_API_KEY;
    if (!apiKey && !this.config.fetchFn) {
      return { healthy: true, latencyMs: 1 };
    }
    try {
      const fetchFn = this.config.fetchFn ?? fetch;
      const baseUrl = this.config.baseUrl ?? "https://api.elevenlabs.io/v1";
      const res = await fetchFn(`${baseUrl}/user`, {
        method: "GET",
        headers: { "xi-api-key": apiKey ?? "" },
        signal: AbortSignal.timeout(this.config.timeoutMs ?? 4000),
      });
      return {
        healthy: res.ok,
        latencyMs: Date.now() - started,
        errorMessage: res.ok ? undefined : `HTTP ${res.status}`,
      };
    } catch (err) {
      return {
        healthy: false,
        latencyMs: Date.now() - started,
        errorMessage: err instanceof Error ? err.message : "Health check failed",
      };
    }
  }
}

interface CircuitState {
  consecutiveFailures: number;
  openUntilMs: number;
}

export class VoiceFailoverRouter {
  private readonly circuits = new Map<VoiceProviderName, CircuitState>();

  constructor(
    private readonly adapters: Record<VoiceProviderName, VoiceProviderAdapter>,
    private readonly options: { failureThreshold?: number; cooldownMs?: number } = {},
  ) {}

  getAdapter(provider: VoiceProviderName): VoiceProviderAdapter {
    return this.adapters[provider];
  }

  isCircuitOpen(provider: VoiceProviderName, nowMs = Date.now()): boolean {
    const state = this.circuits.get(provider);
    if (!state) return false;
    return state.openUntilMs > nowMs;
  }

  private recordSuccess(provider: VoiceProviderName): void {
    this.circuits.set(provider, { consecutiveFailures: 0, openUntilMs: 0 });
  }

  private recordFailure(provider: VoiceProviderName, nowMs = Date.now()): void {
    const prev = this.circuits.get(provider) ?? { consecutiveFailures: 0, openUntilMs: 0 };
    const nextFailures = prev.consecutiveFailures + 1;
    const threshold = this.options.failureThreshold ?? 2;
    const cooldown = this.options.cooldownMs ?? 60_000;
    this.circuits.set(provider, {
      consecutiveFailures: nextFailures,
      openUntilMs: nextFailures >= threshold ? nowMs + cooldown : 0,
    });
  }

  async placeOutboundWithFailover(params: {
    db: SuriDatabase;
    primaryProvider: VoiceProviderName;
    fallbackProvider: VoiceProviderName;
    primaryAgentId: string;
    fallbackAgentId?: string | null;
    request: Omit<OutboundCallRequest, "agentId">;
  }): Promise<OutboundCallResult & { usedFallback: boolean }> {
    const { db, primaryProvider, fallbackProvider, primaryAgentId, fallbackAgentId, request } =
      params;

    if (!this.isCircuitOpen(primaryProvider)) {
      const started = Date.now();
      try {
        const result = await this.adapters[primaryProvider].placeOutboundCall({
          ...request,
          agentId: primaryAgentId,
        });
        this.recordSuccess(primaryProvider);
        await db.insert(providerHealthLogs).values({
          providerType: "VOICE",
          providerName: primaryProvider,
          status: "HEALTHY",
          latencyMs: result.latencyMs,
          metadata: { locationId: request.locationId, action: "outbound_call" },
        });
        return { ...result, usedFallback: false };
      } catch (err) {
        this.recordFailure(primaryProvider);
        const msg = err instanceof Error ? err.message : "Primary voice provider error";
        await db.insert(providerHealthLogs).values({
          providerType: "VOICE",
          providerName: primaryProvider,
          status: this.isCircuitOpen(primaryProvider) ? "DOWN" : "DEGRADED",
          latencyMs: Date.now() - started,
          errorMessage: msg,
          metadata: { locationId: request.locationId, failoverTo: fallbackProvider },
        });
      }
    }

    const fbAgentId = fallbackAgentId ?? primaryAgentId;
    const fbStarted = Date.now();
    try {
      const result = await this.adapters[fallbackProvider].placeOutboundCall({
        ...request,
        agentId: fbAgentId,
      });
      this.recordSuccess(fallbackProvider);
      await db.insert(providerHealthLogs).values({
        providerType: "VOICE",
        providerName: fallbackProvider,
        status: "HEALTHY",
        latencyMs: result.latencyMs,
        metadata: { locationId: request.locationId, failoverFrom: primaryProvider },
      });
      return { ...result, usedFallback: true };
    } catch (err) {
      this.recordFailure(fallbackProvider);
      const msg = err instanceof Error ? err.message : "Fallback voice provider error";
      await db.insert(providerHealthLogs).values({
        providerType: "VOICE",
        providerName: fallbackProvider,
        status: "DOWN",
        latencyMs: Date.now() - fbStarted,
        errorMessage: msg,
        metadata: { locationId: request.locationId, failoverFrom: primaryProvider },
      });
      throw new Error(
        `All voice providers failed (${primaryProvider} -> ${fallbackProvider}): ${msg}`,
      );
    }
  }
}

export function createDefaultVoiceRouter(): VoiceFailoverRouter {
  return new VoiceFailoverRouter({
    sarvam: new SarvamVoiceAdapter(),
    elevenlabs: new ElevenLabsVoiceAdapter(),
  });
}
