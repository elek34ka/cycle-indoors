// Bundles each tests/*.test.ts with esbuild (so bare "./foo" imports resolve
// the way Vite resolves them) and runs every file in a Node process of its
// own, several at a time: most of the suite's time is spent waiting on real
// timers, and no file can see another's globals.
//
//   npm test                    everything; prints a line per file
//   npm test -- ride-log ble    only files whose name contains one of these
//   npm test -- --verbose       every check, not just the failures
import { build } from 'esbuild';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/** A file still running after this is stuck, not slow. */
const FILE_TIMEOUT_MS = 60_000;

const args = process.argv.slice(2);
const verbose = args.includes('--verbose');
const wanted = args.filter((a) => !a.startsWith('--'));
const tests = readdirSync('tests').filter((f) => f.endsWith('.test.ts'))
  .filter((f) => wanted.length === 0 || wanted.some((w) => f.includes(w)));
if (tests.length === 0) {
  console.log(wanted.length ? `no test file matches ${wanted.join(', ')}` : 'no tests found');
  process.exit(wanted.length ? 1 : 0);
}

/** CSS imports are a Vite concern; in Node they resolve to nothing. */
const cssStub = {
  name: 'css-stub',
  setup(b) {
    b.onResolve({ filter: /\.css$/ }, (args) => ({ path: args.path, namespace: 'css-stub' }));
    b.onLoad({ filter: /.*/, namespace: 'css-stub' }, () => ({ contents: '', loader: 'js' }));
  },
};

const started = performance.now();
// Inside node_modules, so the bundles find their packages; a folder per run,
// so two runs at once do not delete each other's.
mkdirSync('node_modules/.test-build', { recursive: true });
const outDir = mkdtempSync(resolve('node_modules/.test-build/run-'));
process.on('exit', () => rmSync(outDir, { recursive: true, force: true }));
const running = new Set();
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => { for (const child of running) child.kill('SIGKILL'); process.exit(1); });
}

await build({
  plugins: [cssStub],
  entryPoints: tests.map((f) => `tests/${f}`),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  outdir: outDir,
  packages: 'external',
  logLevel: 'error',
});

// The slowest files last time start first, so none is left running alone at the end.
const TIMES = resolve('node_modules/.test-build/times.json');
let times = {};
try { times = JSON.parse(readFileSync(TIMES, 'utf8')); } catch { /* first run */ }
const queue = [...tests].sort((a, b) => (times[b] ?? Infinity) - (times[a] ?? Infinity) || a.localeCompare(b));

/** Runs one file; its timers and jsdom window end with its process. */
function run(file) {
  const url = pathToFileURL(join(outDir, file.replace(/\.ts$/, '.js'))).href;
  const code = `try { await import(${JSON.stringify(url)}); process.exit(process.exitCode ?? 0); }
    catch (err) { console.log(err?.stack ?? err); process.exit(1); }`;
  return new Promise((done) => {
    const from = performance.now();
    const child = spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: ['ignore', 'pipe', 'pipe'] });
    running.add(child);
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', (text) => { output += text; });
    const timer = setTimeout(() => { output += `\nstill running after ${FILE_TIMEOUT_MS / 1000} s, stopped\n`; child.kill('SIGKILL'); }, FILE_TIMEOUT_MS);
    child.on('close', (exit) => {
      clearTimeout(timer);
      running.delete(child);
      // A file that ends without its report() did not finish its checks.
      const reported = /^(\d+)\/(\d+) checks passed$/m.exec(output);
      done({ file, output, ms: performance.now() - from, ok: exit === 0 && reported !== null, passed: Number(reported?.[1] ?? 0), checks: Number(reported?.[2] ?? 0) });
    });
  });
}

const results = [];
async function worker() {
  for (let file = queue.shift(); file; file = queue.shift()) {
    const result = await run(file);
    results.push(result);
    times[file] = Math.round(result.ms);
    const { ok, output, passed, checks, ms } = result;
    console.log(`${ok ? '✓' : '✗'} ${file.replace('.test.ts', '')}  ${passed}/${checks}  ${(ms / 1000).toFixed(1)} s`);
    if (!ok || verbose) console.log(output.trimEnd().replace(/^/gm, '    '));
  }
}
// One core is left for the rest of the machine; more than 10 gains nothing.
const workers = Math.min(10, Math.max(2, availableParallelism() - 1));
await Promise.all(Array.from({ length: workers }, worker));
writeFileSync(TIMES, JSON.stringify(times));

const failed = results.filter((r) => !r.ok);
const sum = (key) => results.reduce((total, r) => total + r[key], 0);
console.log(`\n${sum('passed')}/${sum('checks')} checks passed in ${results.length} files, ${((performance.now() - started) / 1000).toFixed(1)} s`);
if (failed.length > 0) {
  console.log(`failed: ${failed.map((r) => r.file).join(', ')}`);
  process.exitCode = 1;
}
