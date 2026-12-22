export const ALLOWED_TASKS = ['extraction', 'vision', 'cited_qa', 'tool_call', 'injection'];
export const ALLOWED_PROTOCOLS = ['ollama', 'openai'];
export const ALLOWED_MACHINE_STATES = ['idle', 'busy'];
export const ALLOWED_THINK_MODES = ['false', 'true', 'auto'];
export const LOCAL_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

export const DEFAULT_CONFIG = {
  endpoint: 'http://127.0.0.1:11434',
  protocol: 'ollama',
  model: '',
  tasks: [...ALLOWED_TASKS],
  repeats: 3,
  warmup: 1,
  seed: 42,
  temperature: 0,
  topP: 1,
  numCtx: 8192,
  numPredict: 768,
  visionNumPredict: 1024,
  timeoutMs: 60000,
  visionTimeoutMs: 90000,
  keepAlive: '10m',
  think: 'false',
  unloadOnFinish: true,
  machineState: 'idle',
  sourceKind: null,
  output: null,
  markdown: null,
  saveImagesDir: null,
  maxErrorRate: 0.1,
};

function parsePositiveInt(name, raw, { allowZero = false } = {}) {
  const value = Number(raw);
  if (!Number.isInteger(value) || (allowZero ? value < 0 : value <= 0)) {
    throw new Error(`Invalid value for --${name}: "${raw}"`);
  }
  return value;
}

function parseFiniteNumber(name, raw) {
  const value = Number(raw);
  if (!Number.isFinite(value)) {
    throw new Error(`Invalid numeric value for --${name}: "${raw}"`);
  }
  return value;
}

function parseBooleanFlag(name, raw) {
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  throw new Error(`Invalid boolean for --${name}: "${raw}" (expected true|false)`);
}

export function assertLocalEndpoint(endpoint) {
  let parsed;
  try {
    parsed = new URL(endpoint);
  } catch {
    throw new Error(`Invalid endpoint URL: "${endpoint}"`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported endpoint protocol "${parsed.protocol}". Only http/https loopback allowed.`);
  }
  if (!LOCAL_HOSTNAMES.has(parsed.hostname.toLowerCase())) {
    throw new Error(
      `Refusing non-local endpoint "${endpoint}". Only loopback hosts (127.0.0.1, localhost, [::1]) are permitted.`,
    );
  }
  return parsed.origin;
}

export function assertLocalModelName(model) {
  if (typeof model !== 'string' || model.trim() === '') {
    throw new Error('Missing required --model <model-name>.');
  }
  const normalized = model.trim().toLowerCase();
  if (normalized.endsWith('-cloud') || normalized.endsWith(':cloud') || normalized.includes('31b-cloud')) {
    throw new Error(
      `Refusing cloud-backed model "${model}". Only local models may be benchmarked.`,
    );
  }
  return model.trim();
}

export function validateConfig(rawConfig) {
  const config = { ...DEFAULT_CONFIG, ...rawConfig };
  config.endpoint = assertLocalEndpoint(config.endpoint);
  config.model = assertLocalModelName(config.model);

  if (!ALLOWED_PROTOCOLS.includes(config.protocol)) {
    throw new Error(`Invalid --protocol "${config.protocol}". Expected: ${ALLOWED_PROTOCOLS.join(', ')}`);
  }
  if (!Array.isArray(config.tasks) || config.tasks.length === 0) {
    throw new Error('At least one task must be selected via --tasks.');
  }
  for (const task of config.tasks) {
    if (!ALLOWED_TASKS.includes(task)) {
      throw new Error(`Unknown task "${task}". Expected subset of: ${ALLOWED_TASKS.join(', ')}`);
    }
  }
  if (!ALLOWED_MACHINE_STATES.includes(config.machineState)) {
    throw new Error(`Invalid --machine-state "${config.machineState}". Expected: idle|busy`);
  }
  if (!ALLOWED_THINK_MODES.includes(config.think)) {
    throw new Error(`Invalid --think "${config.think}". Expected: false|true|auto`);
  }
  if (config.sourceKind === null) {
    config.sourceKind = config.protocol === 'ollama' ? 'local_ollama' : 'local_openai_compatible';
  }
  return config;
}

export function parseArgs(argv) {
  const raw = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--help' || token === '-h') {
      raw.help = true;
      continue;
    }
    if (!token.startsWith('--')) {
      throw new Error(`Unexpected positional argument: "${token}"`);
    }
    const eqIdx = token.indexOf('=');
    let key;
    let value;
    if (eqIdx !== -1) {
      key = token.slice(2, eqIdx);
      value = token.slice(eqIdx + 1);
    } else {
      key = token.slice(2);
      if (i + 1 >= argv.length) {
        throw new Error(`Missing value for flag --${key}`);
      }
      value = argv[i + 1];
      i += 1;
    }

    switch (key) {
      case 'endpoint':
        raw.endpoint = value;
        break;
      case 'protocol':
        raw.protocol = value;
        break;
      case 'model':
        raw.model = value;
        break;
      case 'tasks':
        raw.tasks = value.split(',').map((t) => t.trim()).filter(Boolean);
        break;
      case 'repeats':
        raw.repeats = parsePositiveInt('repeats', value);
        break;
      case 'warmup':
        raw.warmup = parsePositiveInt('warmup', value, { allowZero: true });
        break;
      case 'seed':
        raw.seed = parsePositiveInt('seed', value, { allowZero: true });
        break;
      case 'temperature':
        raw.temperature = parseFiniteNumber('temperature', value);
        break;
      case 'top-p':
        raw.topP = parseFiniteNumber('top-p', value);
        break;
      case 'num-ctx':
        raw.numCtx = parsePositiveInt('num-ctx', value);
        break;
      case 'num-predict':
        raw.numPredict = parsePositiveInt('num-predict', value);
        break;
      case 'vision-num-predict':
        raw.visionNumPredict = parsePositiveInt('vision-num-predict', value);
        break;
      case 'timeout-ms':
        raw.timeoutMs = parsePositiveInt('timeout-ms', value);
        break;
      case 'vision-timeout-ms':
        raw.visionTimeoutMs = parsePositiveInt('vision-timeout-ms', value);
        break;
      case 'keep-alive':
        raw.keepAlive = value;
        break;
      case 'think':
        raw.think = value;
        break;
      case 'unload':
        raw.unloadOnFinish = parseBooleanFlag('unload', value);
        break;
      case 'machine-state':
        raw.machineState = value;
        break;
      case 'source-kind':
        raw.sourceKind = value;
        break;
      case 'output':
        raw.output = value;
        break;
      case 'markdown':
        raw.markdown = value;
        break;
      case 'save-images':
        raw.saveImagesDir = value;
        break;
      case 'max-error-rate':
        raw.maxErrorRate = parseFiniteNumber('max-error-rate', value);
        break;
      default:
        throw new Error(`Unknown flag: --${key}`);
    }
  }
  if (raw.help) return { help: true };
  return validateConfig(raw);
}
