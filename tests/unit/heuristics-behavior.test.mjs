import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..');
const PYTHON = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
const CLI = join(ROOT, 'dist', 'cli', 'index.js');

function run(script, args, cwd) {
  const result = spawnSync(PYTHON, [join(ROOT, script), ...args], {
    cwd,
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
}

function tempOut(prefix) {
  const root = mkdtempSync(join(tmpdir(), prefix));
  const out = join(root, '.hackathon');
  mkdirSync(out, { recursive: true });
  return { root, out };
}

function assertStateValid(out) {
  const result = spawnSync(process.execPath, [CLI, 'validate', join(out, 'state')], {
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
}

describe('heuristic inputs affect decisions', () => {
  it('prize-strategy excludes previously won prizes from the target', () => {
    const { root, out } = tempOut('hs-prize-prev-');
    const prizes = [
      { name: 'Prize A', criteria: ['save note'], weight: 10 },
      { name: 'Prize B', criteria: ['save note'], weight: 1 },
    ];
    writeFileSync(join(root, 'prizes.json'), JSON.stringify(prizes));
    writeFileSync(join(root, 'plan.json'), JSON.stringify({ demo_goal: 'save note', features: [] }));
    run(
      'skills/prize-strategy/scripts/target.py',
      [
        '--prizes', 'prizes.json', '--project', 'plan.json', '--previous-prizes', 'Prize A',
        '--out-dir', out,
      ],
      root,
    );
    const state = JSON.parse(readFileSync(join(out, 'state', 'prize.json'), 'utf8'));
    assert.equal(state.target_prize.name, 'Prize B');
    assertStateValid(out);
    rmSync(root, { recursive: true, force: true });
  });

  it('prize-strategy prefers a feasible implementation and demo under time pressure', () => {
    const { root, out } = tempOut('hs-prize-time-');
    const prizes = [
      { name: 'Slow Prize', criteria: ['save note'], weight: 10, estimated_minutes: 300, demo_minutes: 5 },
      { name: 'Fast Prize', criteria: ['save note'], weight: 1, estimated_minutes: 60, demo_minutes: 2 },
    ];
    writeFileSync(join(root, 'prizes.json'), JSON.stringify(prizes));
    writeFileSync(join(root, 'plan.json'), JSON.stringify({ demo_goal: 'save note', features: [] }));
    run(
      'skills/prize-strategy/scripts/target.py',
      [
        '--prizes', 'prizes.json', '--project', 'plan.json', '--time-remaining', '90',
        '--target-demo-minutes', '3', '--out-dir', out,
      ],
      root,
    );
    const state = JSON.parse(readFileSync(join(out, 'state', 'prize.json'), 'utf8'));
    assert.equal(state.target_prize.name, 'Fast Prize');
    assert.ok(state.target_prize.selection_score > 0);
    assertStateValid(out);
    rmSync(root, { recursive: true, force: true });
  });

  it('stack-picker uses must-integrate in the winning decision', () => {
    const { root, out } = tempOut('hs-stack-int-');
    run(
      'skills/stack-picker/scripts/pick.py',
      [
        '--team-skills', 'javascript,typescript', '--time-remaining', '120', '--demo-format', 'web',
        '--must-integrate', 'firebase', '--team-size', '2', '--out-dir', out,
      ],
      root,
    );
    const state = JSON.parse(readFileSync(join(out, 'state', 'stack.json'), 'utf8'));
    assert.equal(state.recommendation.stack, 'vite-react');
    assert.equal(state.recommendation.scoring.integration_fit, 1);
    assertStateValid(out);
    rmSync(root, { recursive: true, force: true });
  });

  it('stack-picker score changes with time remaining and team size', () => {
    const scores = [];
    for (const [minutes, teamSize] of [[10, 1], [480, 4]]) {
      const { root, out } = tempOut('hs-stack-capacity-');
      run(
        'skills/stack-picker/scripts/pick.py',
        [
          '--team-skills', 'javascript,typescript', '--time-remaining', String(minutes),
          '--demo-format', 'web', '--team-size', String(teamSize), '--out-dir', out,
        ],
        root,
      );
      const state = JSON.parse(readFileSync(join(out, 'state', 'stack.json'), 'utf8'));
      scores.push(state.recommendation.score);
      assertStateValid(out);
      rmSync(root, { recursive: true, force: true });
    }
    assert.ok(scores[1] > scores[0], `${scores[1]} should exceed ${scores[0]}`);
  });

  it('stack-picker refuses when no candidate satisfies must-integrate', () => {
    const { root, out } = tempOut('hs-stack-required-');
    const result = spawnSync(PYTHON, [
      join(ROOT, 'skills/stack-picker/scripts/pick.py'), '--team-skills', 'javascript,typescript',
      '--time-remaining', '120', '--demo-format', 'web', '--must-integrate', 'twilio',
      '--out-dir', out,
    ], { cwd: root, encoding: 'utf8' });
    assert.equal(result.status, 2);
    assert.match(result.stderr, /must-integrate|integration/i);
    rmSync(root, { recursive: true, force: true });
  });

  it('time-box includes the current stage when computing its burn rate', () => {
    const { root, out } = tempOut('hs-timebox-');
    run(
      'skills/time-box/scripts/compute.py',
      [
        '--time-remaining', '300', '--team-size', '1', '--current-stage', 'build',
        '--elapsed', '60', '--buffer', '0', '--demo-target-minutes', '30', '--out-dir', out,
      ],
      root,
    );
    const state = JSON.parse(readFileSync(join(out, 'state', 'time-box.json'), 'utf8'));
    assert.equal(state.schedule[0].stage, 'build');
    assert.equal(state.burn_rate, 0.33);
    assertStateValid(out);
    rmSync(root, { recursive: true, force: true });
  });

  it('time-box uses stage progress, burn threshold, and the actual demo allocation', () => {
    const outputs = [];
    for (const [threshold, progress] of [[0.1, 0], [0.9, 1]]) {
      const { root, out } = tempOut('hs-timebox-threshold-');
      run('skills/time-box/scripts/compute.py', [
        '--time-remaining', '300', '--team-size', '1', '--current-stage', 'build',
        '--elapsed', '60', '--stage-progress', String(progress), '--burn-rate-threshold', String(threshold),
        '--buffer', '0', '--demo-target-minutes', '100', '--out-dir', out,
      ], root);
      const state = JSON.parse(readFileSync(join(out, 'state', 'time-box.json'), 'utf8'));
      outputs.push(state);
      assert.equal(state.minimum_viable_demo_feasible, false);
      assertStateValid(out);
      rmSync(root, { recursive: true, force: true });
    }
    assert.equal(outputs[0].slipping, true);
    assert.equal(outputs[1].slipping, false);
  });

  it('judge-sim derives originality, technical depth, and business value from repo evidence', () => {
    const scores = [];
    for (const rich of [false, true]) {
      const { root, out } = tempOut('hs-judge-signals-');
      mkdirSync(join(out, 'state'), { recursive: true });
      mkdirSync(join(root, 'src'), { recursive: true });
      writeFileSync(
        join(root, 'README.md'),
        rich
          ? '# App\nUnlike generic notes, our novel workflow saves students 30 minutes.\nTarget users pay for focus.\n## Architecture\nWe chose event sourcing as a tradeoff.'
          : '# App\nA small app.',
      );
      const count = rich ? 6 : 1;
      for (let i = 0; i < count; i++) writeFileSync(join(root, 'src', `module${i}.ts`), 'export {}\n');
      if (rich) writeFileSync(join(root, 'src', 'module.test.ts'), 'test("works", () => {})\n');
      run('skills/judge-sim/scripts/score.py', ['--repo-root', root, '--out-dir', out], root);
      const review = JSON.parse(readFileSync(join(out, 'state', 'review.json'), 'utf8'));
      const byName = Object.fromEntries(review.dimensions.map((d) => [d.name, d]));
      scores.push({
        originality: byName.originality.score,
        technical: byName.technical_depth.score,
        business: byName.business_value.score,
      });
      assert.ok(review.dimensions.every((d) => Array.isArray(d.evidence) && d.evidence.length > 0));
      assertStateValid(out);
      rmSync(root, { recursive: true, force: true });
    }
    assert.ok(scores[1].originality > scores[0].originality);
    assert.ok(scores[1].technical > scores[0].technical);
    assert.ok(scores[1].business > scores[0].business);
  });

  it('ship-pack detects secrets that were removed from the working tree but remain in Git history', () => {
    const { root, out } = tempOut('hs-ship-history-');
    writeFileSync(join(root, 'README.md'), '# App\n## Install\n## Run\n');
    writeFileSync(join(root, 'package.json'), '{"name":"probe"}');
    writeFileSync(join(root, 'leaked.txt'), 'OPENAI_API_KEY="sk-abcdefghijklmnopqrstuv"\n');
    for (const args of [
      ['init'], ['config', 'user.email', 'probe@example.test'], ['config', 'user.name', 'Probe'],
      ['add', '.'], ['commit', '-m', 'seed'],
    ]) {
      const git = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
      assert.equal(git.status, 0, git.stderr);
    }
    unlinkSync(join(root, 'leaked.txt'));
    const audited = spawnSync(
      PYTHON,
      [join(ROOT, 'skills/ship-pack/scripts/audit.py'), '--repo-root', root, '--out-dir', out],
      { cwd: root, encoding: 'utf8' },
    );
    assert.equal(audited.status, 2, `${audited.stdout}\n${audited.stderr}`);
    const ship = JSON.parse(readFileSync(join(out, 'state', 'ship.json'), 'utf8'));
    assert.equal(ship.secret_scan.history_scanned, true);
    assert.ok(ship.secret_scan.findings.some((finding) => finding.source === 'git-history'));
    assertStateValid(out);
    rmSync(root, { recursive: true, force: true });
  });
});
