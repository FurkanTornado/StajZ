import os from 'node:os';
import { execFileSync } from 'node:child_process';

function tryExec(cmd, args) {
  try {
    return execFileSync(cmd, args, { encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
}

export function collectSystemInfo() {
  const cpuBrand =
    (process.platform === 'darwin' ? tryExec('sysctl', ['-n', 'machdep.cpu.brand_string']) : null) ||
    os.cpus()[0]?.model ||
    'unknown';
  const osProduct =
    process.platform === 'darwin' ? tryExec('sw_vers', ['-productVersion']) : null;
  const osBuild =
    process.platform === 'darwin' ? tryExec('sw_vers', ['-buildVersion']) : null;
  const gitCommit = tryExec('git', ['rev-parse', '--short', 'HEAD']);

  return {
    platform: os.platform(),
    arch: os.arch(),
    osRelease: os.release(),
    osProductVersion: osProduct,
    osBuildVersion: osBuild,
    cpuBrand,
    logicalCores: os.cpus().length,
    totalMemBytes: os.totalmem(),
    freeMemBytesAtStart: os.freemem(),
    loadAvgAtStart: os.loadavg(),
    nodeVersion: process.version,
    gitCommit,
  };
}

export function snapshotMemory() {
  return {
    timestamp: new Date().toISOString(),
    freeMemBytes: os.freemem(),
    totalMemBytes: os.totalmem(),
    loadAvg: os.loadavg(),
  };
}
