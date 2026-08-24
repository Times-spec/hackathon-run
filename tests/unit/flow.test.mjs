// tests/unit/flow.test.mjs
// Unit tests for the `hackathon flow` planning command.

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';

import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { buildPlan, flow } from '../../dist/cli/commands/flow.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..');
const CLI = join(ROOT, 'dist', 'cli', 'index.js');

// Strip ANSI escape codes for substring assertions.
const stripAnsi = (s) => s.replace(/\x1b\[[0-9;]*m/g, '');

let captured = '';
const origLog = console.log;
const origWarn = console.warn;
before(() => {
  console.log = (...args) => {
    captured += args.join(' ') + '\n';
  };
  console.warn = (...args) => {
    captured += args.join(' ') + '\n';
  };
});
after(() => {
  console.log = origLog;
  console.warn = origWarn;
});

function makeRepo(files) {
  const repo = mkdtempSync(join(tmpdir(), 'hs-flow-'));
  mkdirSync(join(repo, '.hackathon', 'state'), { recursive: true });
  for (const [name, data] of Object.entries(files)) {
    writeFileSync(join(repo, '.hackathon', 'state', name), JSON.stringify(data, null, 2));
  }
  return repo;
}

const emptyPlan = () => ({
  version: '1.0',
  generated_at: new Date().toISOString(),
  demo_goal: 'x',
  time_remaining_minutes: 60,
  features: [],
  demo_path: [],
  next_tasks: [],
});

describe('buildPlan', () => {
  it('flags uninitialized repo', () => {
    const repo = mkdtempSync(join(tmpdir(), 'hs-flow-empty-'));
    const plan = buildPlan({ cwd: repo });
    assert.equal(plan.initialized, false);
    assert.equal(plan.cursor, 0);
    assert.equal(plan.stages.length, 5);
    rmSync(repo, { recursive: true, force: true });
  });

  it('does not mark an empty plan skeleton complete merely because plan.json exists', () => {
    const repo = makeRepo({ 'plan.json': emptyPlan() });
    const plan = buildPlan({ cwd: repo });
    assert.equal(plan.stages[0].done, false);
    assert.equal(plan.cursor, 0);
    rmSync(repo, { recursive: true, force: true });
  });

  it('does not mark initialized skeleton files complete merely because all 5 exist', () => {
    const repo = makeRepo({
      'plan.json': emptyPlan(),
      'verify.json': {
        version: '1.0',
        started_at: new Date().toISOString(),
        status: 'pass',
        steps: [],
      },
      'demo.json': { version: '1.0', duration_seconds: 60, one_liner: 'x', steps: [] },
      'review.json': {
        version: '1.0',
        generated_at: new Date().toISOString(),
        overall: 4,
        dimensions: [],
        fix_priorities: { fix_now: [], fix_last_10min: [], do_not_touch: [] },
      },
      'ship.json': {
        version: '1.0',
        generated_at: new Date().toISOString(),
        readme: { present: [], missing: [] },
        secret_scan: {
          clean: true,
          findings: [],
          history_required: false,
          history_scanned: false,
          history_truncated: false,
        },
        checklist: { passed: [], failed: [] },
        reproducible: { ok: false, reason: 'not checked' },
        packaging_command: '',
      },
    });
    const plan = buildPlan({ cwd: repo });
    assert.equal(plan.cursor, 0);
    assert.notEqual(plan.nextCommand, null);
    rmSync(repo, { recursive: true, force: true });
  });

  it('resolves {repoRoot} placeholder in commands', () => {
    const repo = mkdtempSync(join(tmpdir(), 'hs-flow-cmds-'));
    const plan = buildPlan({ cwd: repo });
    for (const stage of plan.stages) {
      for (const cmd of stage.commands) {
        assert.ok(!cmd.includes('{repoRoot}'), 'unresolved placeholder in ' + cmd);
      }
    }
    rmSync(repo, { recursive: true, force: true });
  });
});

describe('flow', () => {
  it('executes the five stages with bound inputs and produces semantically complete state', () => {
    const repo = mkdtempSync(join(tmpdir(), 'hs-flow-execute-'));
    mkdirSync(join(repo, 'src'), { recursive: true });
    mkdirSync(join(repo, 'screenshots'), { recursive: true });
    writeFileSync(
      join(repo, 'README.md'),
      [
        '# Note Sprint',
        '> **Save notes in seconds.**',
        '## Install',
        'Run npm install.',
        '## Run',
        'Run npm start.',
        '## Environment Variables',
        'Copy .env.example.',
        '## Demo',
        'Live URL: https://example.test',
        '## Tech Stack',
        'Built with Node.js.',
        '## Save Note',
        '## Search',
        '## Dark Mode',
      ].join('\n'),
    );
    writeFileSync(join(repo, 'package.json'), JSON.stringify({ name: 'probe', version: '1.0.0' }));
    writeFileSync(join(repo, 'src', 'index.js'), 'export function saveNote() { return true; }\n');
    writeFileSync(join(repo, '.env.example'), 'API_URL=https://example.test\n');
    writeFileSync(join(repo, 'demo.gif'), 'demo');

    let r = spawnSync(process.execPath, [CLI, 'init', '--yes'], { cwd: repo, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    const freshStatus = spawnSync(process.execPath, [CLI, 'status', '--json'], {
      cwd: repo,
      encoding: 'utf8',
    });
    assert.equal(freshStatus.status, 0, freshStatus.stderr);
    const fresh = JSON.parse(freshStatus.stdout);
    assert.equal(fresh.lifecycle, 'scoping');
    assert.ok(Object.values(fresh.files).every((file) => file.complete === false));
    r = spawnSync(
      process.execPath,
      [
        CLI,
        'flow',
        '--execute',
        '--demo-goal',
        'save note',
        '--time-remaining',
        '240',
        '--verify-command',
        'node -e "console.log(\'verified\')"',
        '--duration',
        '30',
      ],
      { cwd: repo, encoding: 'utf8', timeout: 30_000 },
    );
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);

    const statusRun = spawnSync(process.execPath, [CLI, 'status', '--json'], {
      cwd: repo,
      encoding: 'utf8',
    });
    assert.equal(statusRun.status, 0, statusRun.stderr);
    const state = JSON.parse(statusRun.stdout);
    assert.equal(state.lifecycle, 'complete');
    assert.ok(Object.values(state.files).every((file) => file.complete === true));
    rmSync(repo, { recursive: true, force: true });
  });

  it('does not mark a schema-invalid but semantically plausible state complete', () => {
    const repo = makeRepo({
      'plan.json': {
        ...emptyPlan(),
        version: '999',
        demo_goal: 'Save a note.',
        features: [{ name: 'Notes', status: 'implemented', classification: 'KEEP' }],
        demo_path: [{ step: 1, action: 'Save note', expected_outcome: 'Note appears' }],
        next_tasks: [{ priority: 'P0', task: 'Verify', estimate_minutes: 10 }],
      },
    });
    const plan = buildPlan({ cwd: repo });
    assert.equal(plan.stages[0].done, false);
    assert.equal(plan.cursor, 0);
    rmSync(repo, { recursive: true, force: true });
  });

  it('returns 1 and prints warning on uninitialized repo', () => {
    const repo = mkdtempSync(join(tmpdir(), 'hs-flow-noinit-'));
    captured = '';
    const code = flow({ cwd: repo, json: false });
    assert.equal(code, 1);
    const clean = stripAnsi(captured);
    assert.ok(clean.includes('not found'), 'expected warning in: ' + clean);
    rmSync(repo, { recursive: true, force: true });
  });

  it("returns 0 and prints 'Ready to ship' when fully done", () => {
    const repo = makeRepo({
      'plan.json': {
        ...emptyPlan(),
        demo_goal: 'A judge saves a note and sees it in the list.',
        features: [{ name: 'Notes', status: 'implemented', classification: 'KEEP' }],
        demo_path: [{ step: 1, action: 'Save a note', expected_outcome: 'Note appears' }],
        next_tasks: [{ priority: 'P0', task: 'Verify notes', estimate_minutes: 10 }],
      },
      'verify.json': {
        version: '1.0',
        started_at: new Date().toISOString(),
        status: 'pass',
        steps: [{
          step: 1, action: 'Save a note', command: 'npm test',
          actual_outcome: 'tests passed', status: 'pass',
        }],
      },
      'demo.json': {
        version: '1.0',
        duration_seconds: 60,
        one_liner: 'Save notes without losing focus.',
        steps: ['opening', 'pain', 'product', 'core_action', 'result', 'close'].map((name) => ({
          name,
          max_seconds: 10,
          say: `Narration for ${name}.`,
          click: 'Perform the next action.',
          show: 'Show the result.',
          not: 'Do not digress.',
          risks: [],
        })),
      },
      'review.json': {
        version: '1.0',
        generated_at: new Date().toISOString(),
        overall: 4,
        dimensions: [
          'problem_clarity', 'originality', 'completeness', 'technical_depth',
          'demo_quality', 'business_value', 'submission_readiness',
        ].map((name) => ({
          name,
          score: 4,
          deduction_reason: 'Observable evidence supports this score.',
          judge_questions: ['What changed?', 'How was this verified?'],
          improvements: [],
          evidence: ['observable project signal'],
        })),
        fix_priorities: { fix_now: [], fix_last_10min: [], do_not_touch: [] },
      },
      'ship.json': {
        version: '1.0',
        generated_at: new Date().toISOString(),
        readme: { present: ['name'], missing: [] },
        secret_scan: {
          clean: true,
          findings: [],
          history_required: false,
          history_scanned: false,
          history_truncated: false,
        },
        checklist: { passed: ['readme'], failed: [] },
        reproducible: { ok: true, reason: 'clean clone passed' },
        packaging_command: 'tar czf submit.tar.gz .',
      },
    });
    captured = '';
    const code = flow({ cwd: repo, json: false });
    assert.equal(code, 0);
    const clean = stripAnsi(captured);
    assert.ok(clean.includes('Ready to ship'));
    rmSync(repo, { recursive: true, force: true });
  });

  it('emits JSON plan with --json flag', () => {
    const repo = mkdtempSync(join(tmpdir(), 'hs-flow-json-'));
    captured = '';
    flow({ cwd: repo, json: true });
    const out = JSON.parse(captured);
    assert.equal(typeof out.cursor, 'number');
    assert.equal(out.stages.length, 5);
    assert.equal(out.stages[0].skill, 'scope-knife');
    rmSync(repo, { recursive: true, force: true });
  });
});
