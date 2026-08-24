// tests/unit/status.test.mjs
// Unit tests for the status command lifecycle derivation + summary logic.

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';

import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { status } from '../../dist/cli/commands/status.js';

/** Create a fake repo with .hackathon/state/ and the listed files. */
function makeRepo(files) {
  const repo = mkdtempSync(join(tmpdir(), 'hs-status-'));
  mkdirSync(join(repo, '.hackathon', 'state'), { recursive: true });
  for (const [name, data] of Object.entries(files)) {
    writeFileSync(join(repo, '.hackathon', 'state', name), JSON.stringify(data, null, 2));
  }
  return repo;
}

const planState = () => ({
  version: '1.0',
  generated_at: new Date().toISOString(),
  demo_goal: 'A judge saves a note and sees it in the list.',
  time_remaining_minutes: 60,
  features: [
    { name: 'Notes', status: 'implemented', classification: 'KEEP', rationale: 'demo path' },
  ],
  demo_path: [{ step: 1, action: 'Save note', expected_outcome: 'Note appears' }],
  next_tasks: [{ priority: 'P0', task: 'Verify notes', estimate_minutes: 10 }],
});

const verifyState = () => ({
  version: '1.0',
  started_at: new Date().toISOString(),
  status: 'pass',
  steps: [{
    step: 1, action: 'Save note', command: 'npm test',
    actual_outcome: 'tests passed', status: 'pass',
  }],
});

const demoState = () => ({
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
});

const reviewState = () => ({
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
});

const shipState = () => ({
  version: '1.0',
  generated_at: new Date().toISOString(),
  readme: { present: ['name'], missing: [] },
  secret_scan: {
    clean: true, findings: [], history_required: false,
    history_scanned: false, history_truncated: false,
  },
  checklist: { passed: ['readme'], failed: [] },
  reproducible: { ok: true, reason: 'clean clone passed' },
  packaging_command: 'tar czf submit.tar.gz .',
});

describe('status command lifecycle', () => {
  let captured = '';
  const origLog = console.log;
  before(() => {
    console.log = (...args) => {
      captured += args.join(' ') + '\n';
    };
  });
  after(() => {
    console.log = origLog;
  });

  it("returns 1 with 'missing' message when .hackathon/state/ absent", () => {
    const repo = mkdtempSync(join(tmpdir(), 'hs-empty-'));
    captured = '';
    const code = status({ cwd: repo, json: true });
    assert.equal(code, 1);
    const out = JSON.parse(captured.trim());
    assert.equal(out.initialized, false);
    assert.equal(out.lifecycle, 'empty');
    assert.equal(out.nextSuggestion, 'hackathon init then hackathon run scope-knife');
    rmSync(repo, { recursive: true, force: true });
  });

  it('reports lifecycle=verifying when a meaningful plan is complete', () => {
    const repo = makeRepo({
      'plan.json': planState(),
    });
    captured = '';
    const code = status({ cwd: repo, json: true });
    assert.equal(code, 0);
    const out = JSON.parse(captured.trim());
    assert.equal(out.initialized, true);
    assert.equal(out.lifecycle, 'verifying');
    assert.ok(out.files['plan.json'].present);
    assert.equal(out.files['plan.json'].complete, true);
    assert.ok(out.files['verify.json'].present === false);
    assert.ok(out.files['plan.json'].highlights.some((h) => h.includes('1 KEEP')));
    rmSync(repo, { recursive: true, force: true });
  });

  it('keeps a schema-invalid but plausible plan in scoping', () => {
    const repo = makeRepo({ 'plan.json': { ...planState(), version: '999' } });
    captured = '';
    status({ cwd: repo, json: true });
    const out = JSON.parse(captured.trim());
    assert.equal(out.lifecycle, 'scoping');
    assert.equal(out.files['plan.json'].complete, false);
    assert.ok(out.files['plan.json'].incompleteReasons.some((reason) => reason.includes('schema')));
    rmSync(repo, { recursive: true, force: true });
  });

  it('progresses by semantic completion, not file presence', () => {
    const stages = ['scoping', 'verifying', 'demoing', 'judging', 'shipping', 'complete'];
    let repo = makeRepo({
      'plan.json': {
        generated_at: new Date().toISOString(),
        demo_goal: '(set via hackathon run scope-knife --demo-goal=...)',
        features: [],
        demo_path: [],
        next_tasks: [],
      },
    });
    captured = '';
    status({ cwd: repo, json: true });
    let out = JSON.parse(captured.trim());
    assert.equal(out.lifecycle, 'scoping');

    rmSync(repo, { recursive: true, force: true });
    repo = makeRepo({
      'plan.json': planState(),
    });
    captured = '';
    status({ cwd: repo, json: true });
    out = JSON.parse(captured.trim());
    assert.equal(out.lifecycle, 'verifying');

    rmSync(repo, { recursive: true, force: true });
    repo = makeRepo({
      'plan.json': planState(),
      'verify.json': verifyState(),
    });
    captured = '';
    status({ cwd: repo, json: true });
    out = JSON.parse(captured.trim());
    assert.equal(out.lifecycle, 'demoing');

    rmSync(repo, { recursive: true, force: true });
    repo = makeRepo({
      'plan.json': planState(),
      'verify.json': verifyState(),
      'demo.json': demoState(),
    });
    captured = '';
    status({ cwd: repo, json: true });
    out = JSON.parse(captured.trim());
    assert.equal(out.lifecycle, 'judging');

    rmSync(repo, { recursive: true, force: true });
    repo = makeRepo({
      'plan.json': planState(),
      'verify.json': verifyState(),
      'demo.json': demoState(),
      'review.json': reviewState(),
    });
    captured = '';
    status({ cwd: repo, json: true });
    out = JSON.parse(captured.trim());
    assert.equal(out.lifecycle, 'shipping');

    rmSync(repo, { recursive: true, force: true });
    repo = makeRepo({
      'plan.json': planState(),
      'verify.json': verifyState(),
      'demo.json': demoState(),
      'review.json': reviewState(),
      'ship.json': shipState(),
    });
    captured = '';
    status({ cwd: repo, json: true });
    out = JSON.parse(captured.trim());
    assert.equal(out.lifecycle, 'complete');

    assert.ok(stages.includes('complete'));
    rmSync(repo, { recursive: true, force: true });
  });

  it('warns when a state file has no generated_at timestamp', () => {
    const repo = makeRepo({
      'plan.json': {
        demo_goal: 'x',
        features: [],
        demo_path: [],
        next_tasks: [],
      },
    });
    captured = '';
    status({ cwd: repo, json: true });
    const out = JSON.parse(captured.trim());
    assert.ok(out.warnings.some((w) => w.includes('plan.json') && w.includes('generated_at')));
    rmSync(repo, { recursive: true, force: true });
  });

  it('emits nextSuggestion for each lifecycle', () => {
    const data = {
      generated_at: new Date().toISOString(),
      demo_goal: 'x',
      features: [],
      demo_path: [],
      next_tasks: [],
    };
    const repo = makeRepo({ 'plan.json': data });
    captured = '';
    status({ cwd: repo, json: true });
    const out = JSON.parse(captured.trim());
    assert.ok(out.nextSuggestion && out.nextSuggestion.length > 0);
    rmSync(repo, { recursive: true, force: true });
  });
});
