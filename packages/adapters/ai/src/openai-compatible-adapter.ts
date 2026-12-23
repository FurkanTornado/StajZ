import {
  AiPortError,
  assertDataTransferAllowed,
  assertTaskCapability,
  type AiCallOptions,
  type CapabilityDeclaration,
  type ChatCompletionPort,
  type ChatRequest,
  type ChatResult,
  type TaskProfile,
} from "@stajz/ai-core";
import { isAiExecution, type AiExecution } from "@stajz/contracts";
import { executeWithBoundedRetry, isAbortError } from "./retry.js";

export type OpenAiCompatibleAdapterOptions = {
  readonly baseUrl: string;
  readonly locality: "local" | "hosted";
  readonly providerId: string;
  readonly modelId: string;
  readonly modelVersion?: string;
  readonly apiKey?: string;
  readonly capabilities?: CapabilityDeclaration;
  readonly maxRetries?: number;
  readonly baseBackoffMs?: number;
  readonly allowNonLoopbackLocalUrl?: boolean;
  readonly fetchFn?: typeof fetch;
};

export const DEFAULT_OPENAI_COMPATIBLE_CAPABILITIES: CapabilityDeclaration = {
  taskTypes: ["chat"],
  structuredOutput: true,
  toolCalls: true,
  visionInput: false,
  streaming: false,
  contextWindowTokens: 8_192,
  maxInputTokens: 6_144,
};

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

function validateEndpointUrl(
  rawUrl: string,
  locality: "local" | "hosted",
  allowNonLoopbackLocalUrl: boolean,
): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new AiPortError({
      code: "invalid_input",
      message: "Sağlayıcı endpoint adresi geçersiz.",
      retryable: false,
    });
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new AiPortError({
      code: "invalid_input",
      message: "Sağlayıcı endpoint adresi yalnızca HTTP veya HTTPS olabilir.",
      retryable: false,
    });
  }

  // Prevent silent local-to-cloud fallback by refusing non-loopback endpoints in local mode unless explicitly permitted.
  if (locality === "local" && !allowNonLoopbackLocalUrl && !LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw new AiPortError({
      code: "forbidden",
      message: "Yerel sağlayıcı yapılandırması harici bir adrese yönlendirilemez.",
      retryable: false,
    });
  }

  return parsed.toString().replace(/\/+$/, "");
}

function buildExecution(
  profile: TaskProfile,
  locality: "local" | "hosted",
  providerId: string,
  modelId: string,
  modelVersion: string | null,
): AiExecution {
  const execution: AiExecution = {
    mode: locality,
    isMock: false,
    providerId,
    modelId,
    modelVersion,
    taskProfileId: profile.id,
    taskProfileVersion: profile.version,
  };
  if (!isAiExecution(execution)) {
    throw new AiPortError({
      code: "invalid_input",
      message: "Sağlayıcı yürütme bilgisi geçersiz.",
      retryable: false,
    });
  }
  return execution;
}

type OpenAiChoiceMessage = {
  readonly content?: unknown;
  readonly tool_calls?: unknown;
};

type OpenAiChatCompletionResponse = {
  readonly model?: unknown;
  readonly choices?: unknown;
};

function parseStructuredContent(rawContent: string, execution: AiExecution): ChatResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawContent);
  } catch {
    throw new AiPortError(
      {
        code: "invalid_input",
        message: "Sağlayıcı geçerli JSON yanıtı döndürmedi.",
        retryable: false,
      },
      execution,
    );
  }

  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new AiPortError(
      {
        code: "invalid_input",
        message: "Sağlayıcı yanıt gövdesi beklenen nesne biçiminde değil.",
        retryable: false,
      },
      execution,
    );
  }

  const record = parsed as Record<string, unknown>;
  const status = record.status;
  if (status !== "pass" && status !== "uncertain") {
    throw new AiPortError(
      {
        code: "invalid_input",
        message: "Sağlayıcı yanıt durumu geçersiz.",
        retryable: false,
      },
      execution,
    );
  }

  if (record.sourceIds !== undefined && !Array.isArray(record.sourceIds)) {
    throw new AiPortError(
      {
        code: "invalid_input",
        message: "Sağlayıcı kaynak listesi geçersiz.",
        retryable: false,
      },
      execution,
    );
  }

  const sourceIds: string[] = [];
  for (const item of (record.sourceIds as unknown[] | undefined) ?? []) {
    if (typeof item !== "string" || item.trim().length === 0) {
      throw new AiPortError(
        {
          code: "invalid_input",
          message: "Sağlayıcı kaynak kimliği geçersiz.",
          retryable: false,
        },
        execution,
      );
    }
    sourceIds.push(item);
  }

  if (record.text !== undefined && typeof record.text !== "string") {
    throw new AiPortError(
      {
        code: "invalid_input",
        message: "Sağlayıcı yanıt metni geçersiz.",
        retryable: false,
      },
      execution,
    );
  }

  return {
    status,
    execution,
    ...(typeof record.text === "string" ? { text: record.text } : {}),
    sourceIds,
  };
}

function parseOpenAiPayload(payload: unknown, execution: AiExecution): ChatResult {
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
    throw new AiPortError(
      {
        code: "invalid_input",
        message: "Sağlayıcı yanıtı bozuk.",
        retryable: false,
      },
      execution,
    );
  }

  const response = payload as OpenAiChatCompletionResponse;
  const resolvedExecution: AiExecution =
    typeof response.model === "string" && response.model.trim().length > 0 && execution.modelVersion === null
      ? { ...execution, modelVersion: response.model.trim() }
      : execution;

  if (!Array.isArray(response.choices) || response.choices.length === 0) {
    throw new AiPortError(
      {
        code: "invalid_input",
        message: "Sağlayıcı yanıtında geçerli seçim bulunamadı.",
        retryable: false,
      },
      resolvedExecution,
    );
  }

  const firstChoice = response.choices[0];
  if (firstChoice === null || typeof firstChoice !== "object") {
    throw new AiPortError(
      {
        code: "invalid_input",
        message: "Sağlayıcı seçim nesnesi geçersiz.",
        retryable: false,
      },
      resolvedExecution,
    );
  }

  const message = (firstChoice as { message?: OpenAiChoiceMessage }).message;
  if (message === null || message === undefined || typeof message !== "object") {
    throw new AiPortError(
      {
        code: "invalid_input",
        message: "Sağlayıcı mesaj gövdesi eksik.",
        retryable: false,
      },
      resolvedExecution,
    );
  }

  if (Array.isArray(message.tool_calls) && message.tool_calls.length > 0) {
    const firstTool = message.tool_calls[0];
    if (firstTool === null || typeof firstTool !== "object") {
      throw new AiPortError(
        {
          code: "invalid_input",
          message: "Sağlayıcı araç çağrısı biçimi geçersiz.",
          retryable: false,
        },
        resolvedExecution,
      );
    }

    const fn = (firstTool as { function?: { name?: unknown; arguments?: unknown } }).function;
    if (fn === undefined || typeof fn.name !== "string" || fn.name.trim().length === 0) {
      throw new AiPortError(
        {
          code: "invalid_input",
          message: "Sağlayıcı araç çağrısı adı eksik.",
          retryable: false,
        },
        resolvedExecution,
      );
    }

    let parsedArgs: unknown = {};
    if (typeof fn.arguments === "string") {
      try {
        parsedArgs = fn.arguments.trim().length === 0 ? {} : JSON.parse(fn.arguments);
      } catch {
        throw new AiPortError(
          {
            code: "invalid_input",
            message: "Sağlayıcı araç çağrısı parametreleri geçerli JSON değil.",
            retryable: false,
          },
          resolvedExecution,
        );
      }
    } else if (fn.arguments !== undefined) {
      parsedArgs = fn.arguments;
    }

    return {
      status: "pass",
      execution: resolvedExecution,
      sourceIds: [],
      toolCallCandidate: {
        name: fn.name.trim(),
        arguments: parsedArgs,
      },
    };
  }

  if (typeof message.content !== "string" || message.content.trim().length === 0) {
    throw new AiPortError(
      {
        code: "invalid_input",
        message: "Sağlayıcı boş yanıt döndürdü.",
        retryable: false,
      },
      resolvedExecution,
    );
  }

  return parseStructuredContent(message.content, resolvedExecution);
}

/**
 * OpenAI-compatible HTTP adapter for local or explicitly authorized endpoints.
 * Never silently falls back from local to cloud and never follows cross-origin redirects.
 */
export class OpenAiCompatibleChatAdapter implements ChatCompletionPort {
  readonly capabilities: CapabilityDeclaration;
  private readonly endpointUrl: string;
  private readonly locality: "local" | "hosted";
  private readonly providerId: string;
  private readonly modelId: string;
  private readonly modelVersion: string | null;
  private readonly apiKey: string | undefined;
  private readonly maxRetries: number;
  private readonly baseBackoffMs: number;
  private readonly fetchFn: typeof fetch;

  constructor(options: OpenAiCompatibleAdapterOptions) {
    this.locality = options.locality;
    this.endpointUrl = validateEndpointUrl(
      options.baseUrl,
      options.locality,
      options.allowNonLoopbackLocalUrl === true,
    );
    this.providerId = options.providerId;
    this.modelId = options.modelId;
    this.modelVersion = options.modelVersion ?? null;
    this.apiKey = options.apiKey;
    this.capabilities = options.capabilities ?? DEFAULT_OPENAI_COMPATIBLE_CAPABILITIES;
    this.maxRetries = options.maxRetries ?? 2;
    this.baseBackoffMs = options.baseBackoffMs ?? 25;
    this.fetchFn = options.fetchFn ?? fetch;
  }

  async complete(
    request: ChatRequest,
    profile: TaskProfile,
    options?: AiCallOptions,
  ): Promise<ChatResult> {
    assertDataTransferAllowed(profile, this.locality);
    assertTaskCapability(profile, this.capabilities, {
      ...(request.allowedTools !== undefined && request.allowedTools.length > 0 ? { toolCalls: true } : {}),
    });

    const execution = buildExecution(
      profile,
      this.locality,
      this.providerId,
      this.modelId,
      this.modelVersion,
    );

    const messages: Array<{ role: string; content: string }> = [
      { role: "user", content: request.prompt },
    ];
    if (request.toolResults !== undefined && request.toolResults.length > 0) {
      messages.push({
        role: "user",
        content: `Sunucu tarafından doğrulanmış araç sonuçları:\n${JSON.stringify(request.toolResults)}`,
      });
    }

    const requestBody: Record<string, unknown> = {
      model: this.modelId,
      temperature: 0,
      messages,
      ...(profile.maxOutputTokens === undefined ? {} : { max_tokens: profile.maxOutputTokens }),
      ...(request.allowedTools !== undefined && request.allowedTools.length > 0
        ? {
            tools: request.allowedTools.map((tool) => ({
              type: "function",
              function: {
                name: tool.name,
                description: tool.description,
                parameters: tool.parametersSchema,
              },
            })),
          }
        : { response_format: { type: "json_object" } }),
    };

    const headers: Record<string, string> = {
      "content-type": "application/json",
      accept: "application/json",
    };
    if (this.apiKey !== undefined && this.apiKey.length > 0) {
      headers.authorization = `Bearer ${this.apiKey}`;
    }

    return await executeWithBoundedRetry(
      async (attemptSignal) => {
        let response: Response;
        try {
          response = await this.fetchFn(`${this.endpointUrl}/v1/chat/completions`, {
            method: "POST",
            headers,
            body: JSON.stringify(requestBody),
            redirect: "error",
            signal: attemptSignal,
          });
        } catch (error) {
          if (isAbortError(error) || attemptSignal.aborted) {
            throw error;
          }
          throw new AiPortError(
            {
              code: "unavailable",
              message: "Yanıt servisine bağlanılamadı.",
              retryable: true,
            },
            execution,
          );
        }

        if (response.status === 429) {
          throw new AiPortError(
            {
              code: "rate_limited",
              message: "Yanıt servisi hız sınırına ulaştı.",
              retryable: true,
            },
            execution,
          );
        }

        if (response.status === 408 || response.status === 504) {
          throw new AiPortError(
            {
              code: "timeout",
              message: "Yanıt servisi zaman aşımına uğradı.",
              retryable: true,
            },
            execution,
          );
        }

        if (response.status >= 500) {
          throw new AiPortError(
            {
              code: "unavailable",
              message: "Yanıt servisi geçici olarak kullanılamıyor.",
              retryable: true,
            },
            execution,
          );
        }

        if (!response.ok) {
          throw new AiPortError(
            {
              code: response.status === 401 || response.status === 403 ? "forbidden" : "invalid_input",
              message: "Yanıt servisi isteği reddetti.",
              retryable: false,
            },
            execution,
          );
        }

        let payload: unknown;
        try {
          payload = await response.json();
        } catch {
          throw new AiPortError(
            {
              code: "invalid_input",
              message: "Yanıt servisi bozuk JSON döndürdü.",
              retryable: false,
            },
            execution,
          );
        }

        return parseOpenAiPayload(payload, execution);
      },
      {
        maxRetries: this.maxRetries,
        baseBackoffMs: this.baseBackoffMs,
        timeoutMs: profile.timeoutMs,
        ...(options?.signal === undefined ? {} : { signal: options.signal }),
        execution,
      },
    );
  }
}
