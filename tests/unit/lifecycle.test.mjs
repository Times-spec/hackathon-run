import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { stageCompletion } from '../../dist/harness/lifecycle.js';

describe('semantic lifecycle completion', () => {
  it('rejects embedded angle-bracket placeholders in demo narration', () => {
    const result = stageCompletion('demo.json', {
      version: '1.0',
      duration_seconds: 60,
      one_liner: 'Save notes in seconds.',
      steps: [{ name: 'opening', say: "Hi, I'm with <team>." }],
    });
    assert.equal(result.complete, false);
    assert.ok(result.reasons.some((reason) => reason.includes('placeholder')));
  });

  it('rejects placeholders in every demo instruction channel', () => {
    const steps = ['opening', 'pain', 'product', 'core_action', 'result', 'close'].map((name) => ({
      name,
      max_seconds: 10,
      say: 'Explain the observable product behavior.',
      click: 'Open the working application.',
      show: 'Display the successful result.',
      not: 'Do not switch to unrelated screens.',
      risks: [],
    }));
    steps[0].click = '<click>';
    steps[1].show = '{screen}';
    steps[2].not = 'TODO';
    const result = stageCompletion('demo.json', {
      version: '1.0', duration_seconds: 60, one_liner: 'Save notes in seconds.', steps,
    });
    assert.equal(result.complete, false);
    assert.ok(result.reasons.some((reason) => reason.includes('placeholder instructions')));
  });

  it('rejects placeholder content inside otherwise populated plan and verify states', () => {
    const plan = stageCompletion('plan.json', {
      demo_goal: 'Ship TODO',
      features: [{ name: '[fill in]', classification: 'KEEP' }],
      demo_path: [{ step: 1, action: 'Click save', expected_outcome: '{expected}' }],
      next_tasks: [{ task: '待填写' }],
    });
    assert.equal(plan.complete, false);
    const verify = stageCompletion('verify.json', {
      status: 'pass',
      steps: [{ step: 1, action: 'TODO', command: 'TODO', actual_outcome: 'TBD', status: 'pass' }],
    });
    assert.equal(verify.complete, false);
  });

  it('does not mistake a literal TODO token in a concrete product description for a placeholder', () => {
    const plan = {
      demo_goal: 'Visit a page containing TODO comments and highlight those tokens.',
      features: [{ name: 'TODO highlighter', classification: 'KEEP' }],
      demo_path: [{
        step: 1,
        action: 'Open a page containing TODO text.',
        expected_outcome: 'The extension highlights each token in yellow.',
      }],
      next_tasks: [{ task: 'Verify the extension loads without console errors.' }],
    };
    assert.equal(stageCompletion('plan.json', plan).complete, true);
  });

  it('requires seven unique canonical review dimensions and a consistent overall mean', () => {
    const review = stageCompletion('review.json', {
      generated_at: new Date().toISOString(),
      overall: 5,
      dimensions: Array.from({ length: 7 }, () => ({
        name: 'problem_clarity', score: 0, evidence: ['signal'],
      })),
    });
    assert.equal(review.complete, false);
  });

  it('rejects placeholders in review reasoning and fix priorities', () => {
    const names = [
      'problem_clarity', 'originality', 'completeness', 'technical_depth',
      'demo_quality', 'business_value', 'submission_readiness',
    ];
    const dimensions = names.map((name) => ({
      name,
      score: 4,
      deduction_reason: 'Observable evidence supports this score.',
      judge_questions: ['What changed?', 'How was it verified?'],
      improvements: ['Add one measured comparison.'],
      evidence: ['A concrete repository signal was observed.'],
    }));
    dimensions[0].deduction_reason = '<reason>';
    dimensions[1].judge_questions[0] = '{question}';
    dimensions[2].improvements[0] = 'TODO';
    const result = stageCompletion('review.json', {
      generated_at: new Date().toISOString(),
      dimensions,
      overall: 4,
      fix_priorities: { fix_now: ['<fix>'], fix_last_10min: [], do_not_touch: [] },
    });
    assert.equal(result.complete, false);
    assert.ok(result.reasons.some((reason) => reason.includes('placeholder reasoning')));
    assert.ok(result.reasons.some((reason) => reason.includes('fix priorities')));
  });

  it('rejects a truncated required Git history scan and placeholder packaging command', () => {
    const ship = stageCompletion('ship.json', {
      generated_at: new Date().toISOString(),
      secret_scan: {
        clean: true, findings: [], history_required: true,
        history_scanned: false, history_truncated: true,
      },
      checklist: { passed: ['readme'], failed: [] },
      reproducible: { ok: true },
      packaging_command: 'echo TODO',
    });
    assert.equal(ship.complete, false);
  });
});
