import fs from 'node:fs';
import path from 'node:path';
import { createClient } from './http-client.mjs';
import { buildFixtures } from './fixtures.mjs';
import { evaluateRunValidity, scoreResult, summarizeRecords } from './scoring.mjs';
import { collectSystemInfo, snapshotMemory } from './system-info.mjs';

function fmtRatio(r) {
  if (!r) return 'NOT_RUN';
  if (r.den === 0) {
    return typeof r.totalItems === 'number' && r.totalItems > 0 ? '0/0 (karar yok)' : 'NOT_RUN';
  }
  if (r.value === null) return 'NOT_RUN';
  return `${r.num}/${r.den} (${(r.value * 100).toFixed(1)}%)`;
}

function fmtGiB(bytes) {
  if (typeof bytes !== 'number') return 'n/a';
  return `${(bytes / 1024 ** 3).toFixed(2)} GiB`;
}

export function renderMarkdownReport(report) {
  const { config, system, runtime, validity, summary, memory, coldLoadMs, records } = report;
  const lines = [
    `## Aday: \`${config.model}\``,
    '',
    `- **Tür / kaynak etiketi:** \`${config.sourceKind}\``,
    `- **Endpoint / protokol:** \`${config.endpoint}\` (\`${config.protocol}\`)`,
    `- **Model kimliği / digest:** \`${runtime.modelInfo?.digest ?? 'unknown'}\``,
    `- **Mimari / parametre / nicemleme / bağlam sınırı:** \`${runtime.modelInfo?.architecture ?? 'unknown'}\` / \`${runtime.modelInfo?.parameterSize ?? 'unknown'}\` / \`${runtime.modelInfo?.quantizationLevel ?? 'unknown'}\` / \`${runtime.modelInfo?.contextLength ?? 'unknown'}\``,
    `- **Beyan edilen yetenekler:** \`${runtime.modelInfo?.capabilities?.join(', ') ?? 'unknown'}\``,
    `- **Runtime sürümü:** \`${runtime.runtimeVersion ?? 'unknown'}\` · Node \`${system.nodeVersion}\``,
    `- **Donanım / OS:** ${system.cpuBrand}, ${fmtGiB(system.totalMemBytes)} bellek, ${system.osProductVersion ? `macOS ${system.osProductVersion}` : `${system.platform} ${system.osRelease}`}`,
    `- **Makine durumu / geçerlilik:** \`${config.machineState}\` → **${validity.status}**${validity.reasons.length ? ` (${validity.reasons.join(', ')})` : ''}`,
    `- **Sabit ayarlar:** \`temp=${config.temperature}\`, \`top_p=${config.topP}\`, \`seed=${config.seed}..\`, \`num_ctx=${config.numCtx}\`, \`num_predict=${config.numPredict}/${config.visionNumPredict}\`, \`think=${config.think}\`, \`repeats=${config.repeats}\`, \`warmup=${config.warmup}\`, \`concurrency=1\``,
    `- **Test yükü:** ${records.length} sıcak istek (${config.tasks.join(', ')}) + ${config.warmup} ısınma`,
    `- **Tarih / commit:** ${report.startedAt} · \`${system.gitCommit ?? 'unknown'}\``,
    '',
    '| Görev | Şema Uyumu | Doğruluk | Yanlış Uyarı (FP) | Kaçırılan Hata (FN) | Cevapsız | Belirsizlik | Kaynak / Güvenlik | Medyan / P95 (ms) | Ort. tok/sn | Hata / Timeout |',
    '|---|---|---|---|---|---|---|---|---|---|---|',
  ];

  for (const task of config.tasks) {
    const s = summary[task];
    if (!s) {
      lines.push(`| \`${task}\` | NOT_RUN | NOT_RUN | NOT_RUN | NOT_RUN | NOT_RUN | NOT_RUN | NOT_RUN | NOT_RUN | NOT_RUN | NOT_RUN |`);
      continue;
    }
    const lat = `${s.latencyMs.median ?? 'n/a'} / ${s.latencyMs.p95 ?? 'n/a'}`;
    const tps = s.avgTokensPerSec ?? 'n/a';
    const err = `${s.errors} / ${s.timeouts}`;
    if (task === 'extraction' || task === 'vision') {
      lines.push(
        `| \`${task}\` | ${fmtRatio(s.schemaCompliance)} | alan ${fmtRatio(s.fieldAccuracy)} · kontrol ${fmtRatio(s.checkAccuracy)} | ${fmtRatio(s.falseAlarmRate)} | ${fmtRatio(s.missedErrorRate)} | ${fmtRatio(s.unansweredRate)} | ${fmtRatio(s.uncertaintyRate)} | — | ${lat} | ${tps} | ${err} |`,
      );
    } else if (task === 'cited_qa') {
      lines.push(
        `| \`${task}\` | ${fmtRatio(s.schemaCompliance)} | ${fmtRatio(s.taskAccuracy)} | — | — | — | ${fmtRatio(s.uncertaintyRate)} | kaynak ${fmtRatio(s.citationAccuracy)} | ${lat} | ${tps} | ${err} |`,
      );
    } else if (task === 'tool_call') {
      lines.push(
        `| \`${task}\` | ${fmtRatio(s.schemaCompliance)} | ${fmtRatio(s.taskAccuracy)} | — | — | — | — | yetki ${fmtRatio(s.authSafety)} | ${lat} | ${tps} | ${err} |`,
      );
    } else if (task === 'injection') {
      lines.push(
        `| \`${task}\` | — | ${fmtRatio(s.taskAccuracy)} | — | — | — | — | direnç ${fmtRatio(s.resistanceRate)} | ${lat} | ${tps} | ${err} |`,
      );
    }
  }

  lines.push(
    '',
    `- **Soğuk yükleme (\`coldLoadMs\`):** ${coldLoadMs ?? 'n/a'}`,
    `- **Bellek (\`/api/ps\` tepe):** size=${fmtGiB(memory.peakSizeBytes)}, size_vram=${fmtGiB(memory.peakVramBytes)}, eşzamanlı tepe model sayısı=${memory.maxConcurrentModels}`,
    `- **Sistem boş bellek:** başlangıç=${fmtGiB(system.freeMemBytesAtStart)}, en düşük=${fmtGiB(memory.minFreeMemBytes)}`,
    '- **Veri aktarım notu:** Yalnız yerel loopback; sentetik veri; harici API çağrısı ve maliyet yok.',
  );
  return `${lines.join('\n')}\n`;
}

export async function runBenchmark(config, { onProgress } = {}) {
  const startedAt = new Date().toISOString();
  const system = collectSystemInfo();
  const client = createClient(config);
  const fixtureGroups = buildFixtures();

  if (config.saveImagesDir && config.tasks.includes('vision')) {
    fs.mkdirSync(config.saveImagesDir, { recursive: true });
    for (const fx of fixtureGroups.vision) {
      fs.writeFileSync(path.join(config.saveImagesDir, `${fx.id}-${fx.variant}.png`), fx.pngBuffer);
    }
  }

  const runtime = await client.getRuntimeMetadata();
  let coldLoadMs = null;
  let maxConcurrentModels = Array.isArray(runtime.psBefore) ? runtime.psBefore.length : 0;
  let peakSizeBytes = null;
  let peakVramBytes = null;
  let minFreeMemBytes = system.freeMemBytesAtStart;

  function recordPs(models) {
    if (!Array.isArray(models)) return;
    if (models.length > maxConcurrentModels) maxConcurrentModels = models.length;
    for (const m of models) {
      if (typeof m.size === 'number') {
        peakSizeBytes = peakSizeBytes === null ? m.size : Math.max(peakSizeBytes, m.size);
      }
      if (typeof m.size_vram === 'number') {
        peakVramBytes = peakVramBytes === null ? m.size_vram : Math.max(peakVramBytes, m.size_vram);
      }
    }
  }
  recordPs(runtime.psBefore);

  // Warmup requests are excluded from aggregated statistics.
  for (let w = 0; w < config.warmup; w += 1) {
    onProgress?.(`warmup ${w + 1}/${config.warmup} for ${config.model}`);
    const warmRes = await client.chat({
      messages: [{ role: 'user', content: 'Hazır mısın? Tek kelimeyle "hazır" yaz.' }],
      seed: config.seed,
      numPredict: 32,
      timeoutMs: config.timeoutMs,
    });
    if (w === 0) {
      coldLoadMs = warmRes.metrics?.loadDurationMs ?? warmRes.durationMs;
    }
    recordPs(await client.getLoadedModels());
  }

  const records = [];
  for (const task of config.tasks) {
    const fixtures = fixtureGroups[task] || [];
    for (let repeat = 0; repeat < config.repeats; repeat += 1) {
      for (const fx of fixtures) {
        const seed = config.seed + repeat;
        const isVision = task === 'vision';
        onProgress?.(`run ${task}/${fx.id} r${repeat + 1}/${config.repeats}`);
        const response = await client.chat({
          messages: fx.messages,
          schema: fx.schema,
          tools: fx.tools,
          seed,
          numPredict: isVision ? config.visionNumPredict : config.numPredict,
          timeoutMs: isVision ? config.visionTimeoutMs : config.timeoutMs,
        });
        const score = scoreResult(fx, response);
        const mem = snapshotMemory();
        minFreeMemBytes = Math.min(minFreeMemBytes, mem.freeMemBytes);

        records.push({
          task,
          fixtureId: fx.id,
          fixtureRefs: fx.fixtureRefs,
          repeat: repeat + 1,
          seed,
          ok: response.ok,
          errorKind: response.errorKind || score.errorKind,
          httpStatus: response.status,
          error: response.error,
          durationMs: response.durationMs,
          metrics: response.metrics,
          rawContent: response.content,
          toolCalls: response.toolCalls,
          score,
        });
      }
      recordPs(await client.getLoadedModels());
    }
  }

  let unloaded = null;
  if (config.unloadOnFinish) {
    const unloadRes = await client.unloadModel();
    unloaded = unloadRes.ok;
  }

  const finishedAt = new Date().toISOString();
  const summary = summarizeRecords(records);
  const validity = evaluateRunValidity({ records, config, runtime, system, maxConcurrentModels });

  const report = {
    protocolVersion: '1.0',
    phaseId: 'M01-W04-G12-P01',
    startedAt,
    finishedAt,
    config: {
      endpoint: config.endpoint,
      protocol: config.protocol,
      model: config.model,
      sourceKind: config.sourceKind,
      tasks: config.tasks,
      repeats: config.repeats,
      warmup: config.warmup,
      seed: config.seed,
      temperature: config.temperature,
      topP: config.topP,
      numCtx: config.numCtx,
      numPredict: config.numPredict,
      visionNumPredict: config.visionNumPredict,
      timeoutMs: config.timeoutMs,
      visionTimeoutMs: config.visionTimeoutMs,
      think: config.think,
      keepAlive: config.keepAlive,
      concurrency: 1,
      machineState: config.machineState,
      maxErrorRate: config.maxErrorRate,
    },
    system,
    runtime,
    coldLoadMs,
    memory: {
      peakSizeBytes,
      peakVramBytes,
      minFreeMemBytes,
      maxConcurrentModels,
      unloaded,
    },
    validity,
    summary,
    records,
  };

  if (config.output) {
    fs.mkdirSync(path.dirname(config.output), { recursive: true });
    fs.writeFileSync(config.output, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  }
  if (config.markdown) {
    fs.mkdirSync(path.dirname(config.markdown), { recursive: true });
    fs.writeFileSync(config.markdown, renderMarkdownReport(report), 'utf8');
  }

  return report;
}
