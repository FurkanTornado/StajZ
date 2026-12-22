#!/usr/bin/env node
import { parseArgs } from '../src/config.mjs';
import { renderMarkdownReport, runBenchmark } from '../src/runner.mjs';

const USAGE = `StajZ Model Benchmark (M01-W04-G12-P01) — zero-dependency Node.js CLI

Usage:
  node tools/model-bench/bin/bench.mjs --model <tag> [options]

Options:
  --endpoint <url>            Local loopback URL (default: http://127.0.0.1:11434)
  --protocol <ollama|openai>  API protocol (default: ollama)
  --model <tag>               Model name/tag (cloud tags rejected)
  --tasks <list>              Comma-separated: extraction,vision,cited_qa,tool_call,injection
  --repeats <n>               Measurement repeats per fixture (default: 3)
  --warmup <n>                Warmup calls excluded from stats (default: 1)
  --seed <n>                  Base seed (default: 42)
  --temperature <n>           Sampling temperature (default: 0)
  --top-p <n>                 top_p value (default: 1)
  --num-ctx <n>               Context window size (default: 8192)
  --num-predict <n>           Max output tokens for text tasks (default: 768)
  --vision-num-predict <n>    Max output tokens for vision task (default: 1024)
  --timeout-ms <n>            Text request timeout ms (default: 60000)
  --vision-timeout-ms <n>     Vision request timeout ms (default: 90000)
  --think <false|true|auto>   Ollama thinking toggle (default: false)
  --keep-alive <dur>          Ollama keep_alive during run (default: 10m)
  --unload <true|false>       Unload model with keep_alive:0 on finish (default: true)
  --machine-state <idle|busy> Flag background load (default: idle)
  --source-kind <label>       Override tag (e.g. fake_local_server)
  --output <path>             Write raw JSON report to path
  --markdown <path>           Write Markdown summary table to path
  --save-images <dir>         Save generated synthetic vision PNGs for inspection
  -h, --help                  Show this help
`;

async function main() {
  const config = parseArgs(process.argv.slice(2));
  if (config.help) {
    process.stdout.write(USAGE);
    return;
  }

  const report = await runBenchmark(config, {
    onProgress: (msg) => process.stderr.write(`[model-bench] ${msg}\n`),
  });

  if (!config.markdown) {
    process.stdout.write(renderMarkdownReport(report));
  } else {
    process.stdout.write(
      `Done: ${config.model} (${report.validity.status}) -> ${config.output ?? '(no json)'}, ${config.markdown}\n`,
    );
  }
}

main().catch((err) => {
  process.stderr.write(`Error: ${err?.message || err}\n`);
  process.exit(1);
});
