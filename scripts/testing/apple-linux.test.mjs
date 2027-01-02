import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { suites } from './suites.mjs';

test('Linux probes compile each production renderer and execute Swift and Canvas assertions', () => {
  for (const [name, file] of [['ios-linux', 'AnseronUIRenderIOS/Renderer.swift'], ['macos-linux', 'AnseronUIRenderMacOS/Protocol.swift']]) {
    const [swift, protocol, cc, canvas] = suites[name];
    assert.equal(swift[0], 'swiftc');
    assert.ok(swift.some(arg => arg.endsWith(file)));
    assert.deepEqual(protocol, [swift.at(-1)]);
    assert.ok(cc.includes('-lcairo'));
    assert.deepEqual(canvas, [cc.at(-1), `.verification/tests/${name}/canvas.png`]);
  }
});

const workflow = file => parse(readFileSync('.github/workflows/' + file, 'utf8'));

test('all workflows schedule Linux runners, including optional device jobs', () => {
  for (const file of readdirSync('.github/workflows').filter(f => /\.ya?ml$/.test(f))) {
    for (const [id, job] of Object.entries(workflow(file).jobs)) {
      if (job.uses) {
        assert.match(job.uses, /^\.\/\.github\/workflows\//);
      } else if (id === 'desktop-windows') {
        assert.equal(job['runs-on'], 'windows-2022', file + ' ' + id);
      } else if (Array.isArray(job['runs-on'])) {
        assert.deepEqual(job['runs-on'], ['self-hosted', 'Linux', 'X64', 'anseronui-harmony']);
        assert.ok(job.if.includes("github.event_name != 'pull_request'"));
      } else {
        assert.match(job['runs-on'], /^ubuntu-(latest|24\.04(-arm)?)$/, file + ' ' + id);
      }
    }
  }
});

test('every Tests entry requires Linux probes and both native guest renders', () => {
  const { on, jobs } = workflow('tests.yml');
  assert.deepEqual(on.push.branches, ['**']);
  assert.deepEqual(on.push['tags-ignore'], ['v*']);
  for (const event of ['pull_request', 'workflow_dispatch', 'workflow_call']) assert.ok(event in on);
  assert.equal(jobs.runtime.strategy['fail-fast'], false);
  assert.deepEqual(jobs.runtime.strategy.matrix.suite, ['layout','native','desktop-core','desktop-linux-app','wasm','web','ios-linux','macos-linux']);
  assert.ok(jobs.runtime.steps.some(step => step.if === "matrix.suite == 'desktop-linux-app'" && step.run.includes('libgtk-4-dev')));
  assert.equal(jobs['desktop-windows']['runs-on'], 'windows-2022');
  assert.ok(jobs['desktop-windows'].steps.some(step => step.run === 'npm run test:ci -- desktop-core'));
  assert.ok(jobs['desktop-windows'].steps.some(step => step.run === 'npm run test:ci -- desktop-windows-app'));
  assert.ok(jobs['desktop-windows'].steps.some(step => step.uses === 'actions/setup-dotnet@v4'));
  assert.ok(jobs.complete.needs.includes('desktop-windows'));
  assert.ok(jobs.complete.needs.includes('runtime'));
  const benchmark = workflow('platform-benchmarks.yml').jobs;
  for (const [platform, file] of [['ios', 'idroid.yml'], ['macos', 'embercore.yml']]) {
    assert.deepEqual(jobs[platform], { uses: './.github/workflows/' + file });
    assert.ok(jobs.complete.needs.includes(platform));
    assert.deepEqual(benchmark[platform], { ...jobs[platform], with: { benchmark:true } });
    assert.deepEqual(workflow(file).jobs.build, { uses:'./.github/workflows/apple-build.yml', with: { platform } });
  }
  const release = workflow('publish.yml').jobs;
  assert.equal(release.tests.uses, './.github/workflows/tests.yml');
  assert.ok(release.publish.needs.includes('tests'));
});

test('only the app built from this checkout is transferred to each guest', () => {
  const { steps } = workflow('apple-build.yml').jobs.build;
  const setup = steps.find(s => s.uses?.includes('apple-cross-action/actions/setup@'));
  assert.match(setup.uses, /@[0-9a-f]{40}$/);
  assert.equal(setup.with['install-swift'], 'true');
  assert.ok(steps.some(s => s.run?.includes('idroid/build.sh')));
  assert.deepEqual(steps.filter(s => s.uses?.includes('upload-artifact')).map(s => s.with.path), ['probe.tgz']);
  for (const [file, job, platform] of [['idroid.yml', 'renderer', 'ios'], ['embercore.yml','appkit','macos']]) {
    const guest = workflow(file).jobs[job];
    assert.equal(guest.needs, 'build');
    assert.equal(guest.if, undefined);
    assert.equal(guest.steps.find(s => s.uses?.includes('download-artifact')).with.name, 'probe-' + platform);
  }
});
