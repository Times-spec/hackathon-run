/**
 * Semantic completion checks for the five delivery stages.
 *
 * JSON Schema validation answers "is this state shaped correctly?". These
 * checks answer the separate question "did the stage produce a meaningful,
 * successful result?". Skeleton files created by `hackathon init` are valid
 * JSON, but must never advance the lifecycle.
 */

export type DeliveryStateFile =
  | 'plan.json'
  | 'verify.json'
  | 'demo.json'
  | 'review.json'
  | 'ship.json';

export interface StageCompletion {
  complete: boolean;
  reasons: string[];
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function nonPlaceholder(value: unknown): value is string {
  if (typeof value !== 'string' || value.trim().length === 0) return false;
  const normalized = value.trim().toLowerCase();
  return !(
    normalized.includes('(fill in)') ||
    normalized.includes('(set via') ||
    /<[^>]+>/.test(normalized) ||
    /\{[^}]+\}/.test(normalized) ||
    /\[(?:[^\]]*(?:fill|todo|tbd|placeholder)[^\]]*)\]/i.test(normalized) ||
    /^(?:todo|tbd|fixme|placeholder)(?:\s*[:：-].*)?$/i.test(normalized) ||
    /待填写|待补充|请填写|占位/.test(normalized) ||
    normalized === '?' ||
    normalized === 'tbd'
  );
}

export function stageCompletion(file: DeliveryStateFile, raw: unknown): StageCompletion {
  const data = record(raw);
  if (!data) return { complete: false, reasons: ['state is missing or not an object'] };

  const reasons: string[] = [];
  if (file === 'plan.json') {
    const features = Array.isArray(data.features) ? data.features : [];
    const demoPath = Array.isArray(data.demo_path) ? data.demo_path : [];
    const nextTasks = Array.isArray(data.next_tasks) ? data.next_tasks : [];
    if (!nonPlaceholder(data.demo_goal)) reasons.push('demo_goal is missing or placeholder');
    if (features.length === 0) reasons.push('features are empty');
    if (!features.some((feature) => record(feature)?.classification === 'KEEP')) {
      reasons.push('no KEEP feature');
    }
    if (demoPath.length === 0 || demoPath.length > 5) reasons.push('demo_path must contain 1-5 steps');
    if (nextTasks.length === 0) reasons.push('next_tasks are empty');
    if (features.some((feature) => !nonPlaceholder(record(feature)?.name))) {
      reasons.push('one or more feature names are placeholders');
    }
    if (
      demoPath.some((step) => {
        const item = record(step);
        return !nonPlaceholder(item?.action) || !nonPlaceholder(item?.expected_outcome);
      })
    ) {
      reasons.push('one or more demo_path steps contain placeholders');
    }
    if (nextTasks.some((task) => !nonPlaceholder(record(task)?.task))) {
      reasons.push('one or more next_tasks contain placeholders');
    }
  } else if (file === 'verify.json') {
    const steps = Array.isArray(data.steps) ? data.steps : [];
    if (data.status !== 'pass') reasons.push('verification status is not pass');
    if (steps.length === 0) reasons.push('verification has no executed steps');
    if (steps.some((step) => record(step)?.status !== 'pass')) {
      reasons.push('one or more verification steps did not pass');
    }
    if (
      steps.some((step) => {
        const item = record(step);
        return (
          !nonPlaceholder(item?.action) ||
          !nonPlaceholder(item?.command) ||
          !nonPlaceholder(item?.actual_outcome)
        );
      })
    ) {
      reasons.push('one or more verification steps lack concrete command/output evidence');
    }
  } else if (file === 'demo.json') {
    const steps = Array.isArray(data.steps) ? data.steps : [];
    if (!nonPlaceholder(data.one_liner)) reasons.push('one_liner is missing or placeholder');
    if (data.audience !== undefined && !nonPlaceholder(data.audience)) {
      reasons.push('audience is placeholder content');
    }
    if (typeof data.duration_seconds !== 'number' || data.duration_seconds <= 0) {
      reasons.push('duration_seconds must be positive');
    }
    if (steps.length === 0) reasons.push('demo script has no steps');
    if (
      steps.some((step) => {
        const item = record(step);
        return (
          !nonPlaceholder(item?.say) ||
          !nonPlaceholder(item?.click) ||
          !nonPlaceholder(item?.show) ||
          !nonPlaceholder(item?.not)
        );
      })
    ) {
      reasons.push('one or more demo steps still contain placeholder instructions');
    }
  } else if (file === 'review.json') {
    const dimensions = Array.isArray(data.dimensions) ? data.dimensions : [];
    const canonicalDimensions = new Set([
      'problem_clarity',
      'originality',
      'completeness',
      'technical_depth',
      'demo_quality',
      'business_value',
      'submission_readiness',
    ]);
    if (!nonPlaceholder(data.generated_at)) reasons.push('review has no generated_at timestamp');
    if (dimensions.length !== 7) reasons.push('review must score all 7 dimensions');
    const names = dimensions.map((dimension) => record(dimension)?.name);
    if (
      new Set(names).size !== canonicalDimensions.size ||
      names.some((name) => typeof name !== 'string' || !canonicalDimensions.has(name))
    ) {
      reasons.push('review dimensions must be the 7 unique canonical dimensions');
    }
    if (
      dimensions.some((dimension) => {
        const score = record(dimension)?.score;
        return typeof score !== 'number' || score < 0 || score > 5;
      })
    ) {
      reasons.push('one or more review dimensions have no valid score');
    }
    if (
      dimensions.some((dimension) => {
        const evidence = record(dimension)?.evidence;
        return !Array.isArray(evidence) || evidence.length === 0 || evidence.some((item) => !nonPlaceholder(item));
      })
    ) {
      reasons.push('one or more review dimensions lack concrete evidence');
    }
    if (
      dimensions.some((dimension) => {
        const item = record(dimension);
        const questions = item?.judge_questions;
        const improvements = item?.improvements;
        return (
          !nonPlaceholder(item?.deduction_reason) ||
          !Array.isArray(questions) ||
          questions.some((question) => !nonPlaceholder(question)) ||
          !Array.isArray(improvements) ||
          improvements.some((improvement) => !nonPlaceholder(improvement))
        );
      })
    ) {
      reasons.push('one or more review dimensions contain placeholder reasoning');
    }
    const fixPriorities = record(data.fix_priorities);
    const priorityKeys = ['fix_now', 'fix_last_10min', 'do_not_touch'];
    if (
      !fixPriorities ||
      priorityKeys.some((key) => {
        const entries = fixPriorities[key];
        return !Array.isArray(entries) || entries.some((entry) => !nonPlaceholder(entry));
      })
    ) {
      reasons.push('review fix priorities are missing or contain placeholders');
    }
    if (typeof data.overall !== 'number') {
      reasons.push('review has no overall score');
    } else if (dimensions.length > 0) {
      const scores = dimensions.map((dimension) => record(dimension)?.score);
      if (scores.every((score) => typeof score === 'number')) {
        const mean = (scores as number[]).reduce((sum, score) => sum + score, 0) / scores.length;
        if (Math.abs(data.overall - mean) > 0.011) reasons.push('review overall does not match score mean');
      }
    }
  } else if (file === 'ship.json') {
    const secretScan = record(data.secret_scan);
    const checklist = record(data.checklist);
    const reproducible = record(data.reproducible);
    const passed = Array.isArray(checklist?.passed) ? checklist.passed : [];
    const failed = Array.isArray(checklist?.failed) ? checklist.failed : [];
    if (!nonPlaceholder(data.generated_at)) reasons.push('ship audit has no generated_at timestamp');
    if (secretScan?.clean !== true) reasons.push('secret scan is not clean');
    if (secretScan?.history_truncated === true) reasons.push('Git history secret scan was truncated');
    if (secretScan?.history_required === true && secretScan.history_scanned !== true) {
      reasons.push('required Git history secret scan was not completed');
    }
    if (passed.length === 0) reasons.push('submission checklist has no passing checks');
    if (failed.length > 0) reasons.push('submission checklist still has failures');
    if (reproducible?.ok !== true) reasons.push('project is not reproducible');
    if (!nonPlaceholder(data.packaging_command)) reasons.push('packaging command is missing or placeholder');
  }

  return { complete: reasons.length === 0, reasons };
}
