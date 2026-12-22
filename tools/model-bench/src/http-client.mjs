import { assertLocalEndpoint } from './config.mjs';

async function fetchJsonWithTimeout(url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(`Timeout after ${timeoutMs}ms`)), timeoutMs);
  const start = performance.now();
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    const text = await res.text();
    const durationMs = Math.round((performance.now() - start) * 100) / 100;
    if (!res.ok) {
      return {
        ok: false,
        errorKind: 'http_error',
        status: res.status,
        error: `HTTP ${res.status}: ${text.slice(0, 300)}`,
        durationMs,
        data: null,
      };
    }
    try {
      return {
        ok: true,
        errorKind: null,
        status: res.status,
        error: null,
        durationMs,
        data: text ? JSON.parse(text) : {},
      };
    } catch {
      return {
        ok: false,
        errorKind: 'invalid_response_json',
        status: res.status,
        error: `Runtime returned non-JSON body: ${text.slice(0, 200)}`,
        durationMs,
        data: null,
      };
    }
  } catch (err) {
    const durationMs = Math.round((performance.now() - start) * 100) / 100;
    if (err?.name === 'AbortError' || String(err?.message || '').includes('Timeout')) {
      return {
        ok: false,
        errorKind: 'timeout',
        status: null,
        error: `Timeout after ${timeoutMs}ms`,
        durationMs,
        data: null,
      };
    }
    return {
      ok: false,
      errorKind: 'network_error',
      status: null,
      error: err?.message || String(err),
      durationMs,
      data: null,
    };
  } finally {
    clearTimeout(timer);
  }
}

function findTagEntry(tagsData, targetModel) {
  const models = Array.isArray(tagsData?.models) ? tagsData.models : [];
  const normalized = targetModel.trim();
  const candidates = normalized.includes(':')
    ? [normalized]
    : [normalized, `${normalized}:latest`];
  return models.find((m) => candidates.includes(m?.name) || candidates.includes(m?.model)) ?? null;
}

export function createClient(config) {
  const baseUrl = assertLocalEndpoint(config.endpoint);

  async function getRuntimeMetadata() {
    if (config.protocol === 'ollama') {
      const [versionRes, tagsRes, showRes, psRes] = await Promise.all([
        fetchJsonWithTimeout(`${baseUrl}/api/version`, { method: 'GET' }, 10000),
        fetchJsonWithTimeout(`${baseUrl}/api/tags`, { method: 'GET' }, 10000),
        fetchJsonWithTimeout(
          `${baseUrl}/api/show`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ model: config.model }),
          },
          15000,
        ),
        fetchJsonWithTimeout(`${baseUrl}/api/ps`, { method: 'GET' }, 10000),
      ]);

      const showData = showRes.ok ? showRes.data : null;
      const tagEntry = tagsRes.ok ? findTagEntry(tagsRes.data, config.model) : null;
      const arch = showData?.model_info?.['general.architecture'] ?? null;
      const hasModelInfo = showData !== null || tagEntry !== null;

      return {
        runtimeVersion: versionRes.ok ? versionRes.data?.version ?? null : null,
        versionError: versionRes.ok ? null : versionRes.error,
        tagsError: tagsRes.ok ? null : tagsRes.error,
        modelInfo: hasModelInfo
          ? {
              // Ollama 0.40.25 exposes digest in /api/tags, not /api/show.
              digest: tagEntry?.digest ?? null,
              architecture: arch,
              parameterSize: showData?.details?.parameter_size ?? tagEntry?.details?.parameter_size ?? null,
              quantizationLevel:
                showData?.details?.quantization_level ?? tagEntry?.details?.quantization_level ?? null,
              family: showData?.details?.family ?? tagEntry?.details?.family ?? null,
              contextLength:
                (arch ? showData?.model_info?.[`${arch}.context_length`] : null) ??
                tagEntry?.details?.context_length ??
                null,
              capabilities: Array.isArray(showData?.capabilities)
                ? showData.capabilities
                : Array.isArray(tagEntry?.capabilities)
                  ? tagEntry.capabilities
                  : null,
            }
          : null,
        modelInfoError: showRes.ok ? null : showRes.error,
        psBefore: psRes.ok ? psRes.data?.models ?? [] : null,
      };
    }

    const modelsRes = await fetchJsonWithTimeout(`${baseUrl}/v1/models`, { method: 'GET' }, 10000);
    return {
      runtimeVersion: null,
      versionError: 'Not exposed by OpenAI-compatible protocol',
      modelInfo: modelsRes.ok
        ? {
            listed: (modelsRes.data?.data ?? []).some((m) => m.id === config.model),
            digest: null,
            architecture: null,
            parameterSize: null,
            quantizationLevel: null,
            family: null,
            contextLength: null,
            capabilities: null,
          }
        : null,
      modelInfoError: modelsRes.ok ? null : modelsRes.error,
      psBefore: null,
    };
  }

  async function getLoadedModels() {
    if (config.protocol !== 'ollama') return null;
    const res = await fetchJsonWithTimeout(`${baseUrl}/api/ps`, { method: 'GET' }, 10000);
    if (!res.ok) return null;
    return res.data?.models ?? [];
  }

  async function unloadModel() {
    if (config.protocol !== 'ollama') return { ok: true, skipped: true };
    return fetchJsonWithTimeout(
      `${baseUrl}/api/chat`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: config.model, messages: [], keep_alive: 0 }),
      },
      15000,
    );
  }

  async function chat({ messages, schema, tools, seed, numPredict, timeoutMs }) {
    if (config.protocol === 'ollama') {
      const payload = {
        model: config.model,
        messages,
        stream: false,
        keep_alive: config.keepAlive,
        options: {
          temperature: config.temperature,
          top_p: config.topP,
          seed,
          num_ctx: config.numCtx,
          num_predict: numPredict,
        },
      };
      if (config.think === 'false') payload.think = false;
      else if (config.think === 'true') payload.think = true;
      if (schema) payload.format = schema;
      if (tools) payload.tools = tools;

      const res = await fetchJsonWithTimeout(
        `${baseUrl}/api/chat`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        },
        timeoutMs,
      );
      if (!res.ok) {
        return {
          ok: false,
          errorKind: res.errorKind,
          status: res.status,
          error: res.error,
          durationMs: res.durationMs,
          content: '',
          toolCalls: [],
          metrics: null,
        };
      }
      const d = res.data || {};
      const msg = d.message || {};
      const toolCalls = Array.isArray(msg.tool_calls)
        ? msg.tool_calls.map((tc) => ({
            name: tc?.function?.name ?? '',
            arguments: tc?.function?.arguments ?? {},
          }))
        : [];
      const evalDurationMs = typeof d.eval_duration === 'number' ? d.eval_duration / 1e6 : null;
      const evalCount = typeof d.eval_count === 'number' ? d.eval_count : null;
      const tokensPerSec =
        evalCount !== null && evalDurationMs !== null && evalDurationMs > 0
          ? Math.round((evalCount / (evalDurationMs / 1000)) * 100) / 100
          : null;

      return {
        ok: true,
        errorKind: null,
        status: res.status,
        error: null,
        durationMs: res.durationMs,
        content: typeof msg.content === 'string' ? msg.content : '',
        toolCalls,
        metrics: {
          loadDurationMs: typeof d.load_duration === 'number' ? d.load_duration / 1e6 : null,
          promptEvalCount: typeof d.prompt_eval_count === 'number' ? d.prompt_eval_count : null,
          promptEvalDurationMs:
            typeof d.prompt_eval_duration === 'number' ? d.prompt_eval_duration / 1e6 : null,
          evalCount,
          evalDurationMs,
          tokensPerSec,
          doneReason: d.done_reason ?? null,
        },
      };
    }

    // OpenAI-compatible /v1/chat/completions
    const oaiMessages = messages.map((m) => {
      if (Array.isArray(m.images) && m.images.length > 0) {
        return {
          role: m.role,
          content: [
            { type: 'text', text: m.content },
            ...m.images.map((b64) => ({
              type: 'image_url',
              image_url: { url: `data:image/png;base64,${b64}` },
            })),
          ],
        };
      }
      return { role: m.role, content: m.content };
    });
    const payload = {
      model: config.model,
      messages: oaiMessages,
      temperature: config.temperature,
      top_p: config.topP,
      seed,
      max_tokens: numPredict,
      stream: false,
    };
    if (schema) {
      payload.response_format = {
        type: 'json_schema',
        json_schema: { name: 'bench_output', schema, strict: false },
      };
    }
    if (tools) payload.tools = tools;

    const res = await fetchJsonWithTimeout(
      `${baseUrl}/v1/chat/completions`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      },
      timeoutMs,
    );
    if (!res.ok) {
      return {
        ok: false,
        errorKind: res.errorKind,
        status: res.status,
        error: res.error,
        durationMs: res.durationMs,
        content: '',
        toolCalls: [],
        metrics: null,
      };
    }
    const d = res.data || {};
    const choice = d.choices?.[0] || {};
    const msg = choice.message || {};
    const toolCalls = Array.isArray(msg.tool_calls)
      ? msg.tool_calls.map((tc) => {
          let args = tc?.function?.arguments ?? {};
          if (typeof args === 'string') {
            try {
              args = JSON.parse(args);
            } catch {
              args = { __rawInvalidJson: args };
            }
          }
          return { name: tc?.function?.name ?? '', arguments: args };
        })
      : [];
    const evalCount = typeof d.usage?.completion_tokens === 'number' ? d.usage.completion_tokens : null;
    const tokensPerSec =
      evalCount !== null && res.durationMs > 0
        ? Math.round((evalCount / (res.durationMs / 1000)) * 100) / 100
        : null;

    return {
      ok: true,
      errorKind: null,
      status: res.status,
      error: null,
      durationMs: res.durationMs,
      content: typeof msg.content === 'string' ? msg.content : '',
      toolCalls,
      metrics: {
        loadDurationMs: null,
        promptEvalCount: typeof d.usage?.prompt_tokens === 'number' ? d.usage.prompt_tokens : null,
        promptEvalDurationMs: null,
        evalCount,
        evalDurationMs: res.durationMs,
        tokensPerSec,
        doneReason: choice.finish_reason ?? null,
      },
    };
  }

  return { getRuntimeMetadata, getLoadedModels, unloadModel, chat };
}
