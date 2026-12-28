import { createWriteStream } from 'node:fs';
import { mkdir, writeFile, appendFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { finished } from 'node:stream/promises';
import { command, withHTTPFixture } from './testing/process.mjs';
import { suites, validateSuite } from './testing/suites.mjs';

process.chdir(fileURLToPath(new URL('../', import.meta.url)));
const name = process.argv[2] ?? 'unit';
if (name === '--list') { console.log(Object.keys(suites).join('\n')); process.exit(0); }
const steps = validateSuite(name, process.argv.slice(3));
const directory = `.verification/tests/${name}`;
await mkdir(directory, { recursive: true });
const report = { suite: name, startedAt: new Date().toISOString(), platform: `${process.platform}-${process.arch}`, status: 'running', steps: steps.map(command => ({ command, status: 'not-run' })) };
const save = () => writeFile(`${directory}/results.json`, JSON.stringify(report, null, 2) + '\n');
const adapter = ['web','ios','android','macos','harmony'].includes(name) ? await import('./testing/contracts.mjs') : undefined;
if (adapter) report.contractSource = adapter.source(name);
await save();
async function run() {
  for (const [index, step] of report.steps.entries()) {
    step.status = 'running'; step.log = `${directory}/${String(index + 1).padStart(2, '0')}.log`; await save();
    const log = createWriteStream(step.log);
    const started = Date.now();
    console.log(`\n[${name} ${index + 1}/${steps.length}] ${step.command.join(' ')}`);
    try { await command(step.command[0], step.command.slice(1), { log, timeout: name === 'openharmony' ? 65 * 60_000 : undefined }); step.status = 'passed'; }
    catch (error) { step.status = 'failed'; step.error = String(error); throw error; }
    finally { step.durationMs = Date.now() - started; log.end(); await finished(log); await save(); }
  }
}
try {
  if (name === 'macos') await withHTTPFixture(run); else await run();
  report.status = 'passed';
} catch (error) {
  report.status = 'failed'; report.error = String(error); console.error(error); process.exitCode = 1;
} finally {
  if (adapter) {
    report.contracts=adapter.evidence(report);
    if(report.status==='passed'&&report.contracts.cases.some(c=>c.status!=='passed')){
      report.status='failed';report.error='Missing component contract evidence';console.error(report.error);process.exitCode=1;
    }
  }
  report.finishedAt = new Date().toISOString(); await save();
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `### ${name}: ${report.status}\n\n` + report.steps.map(step => `- ${step.status}: \`${step.command.join(' ')}\``).join('\n') + '\n');
}
