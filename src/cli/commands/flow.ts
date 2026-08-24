/**
 * flow.ts — guided end-to-end pipeline (scope → verify → demo → judge → ship).
 *
 * The Hackathon Run skills are designed to be invoked by an agent that
 * reads each SKILL.md, runs the Python scripts, and writes the state files.
 * `hackathon flow` is a planning aid that:
 *
 *   - reads the current state and decides which stage is next
 *   - prints the exact python command to run for each stage
 *   - can optionally --execute each step (requires python on PATH)
 *   - stops on first failure or missing prereq
 *
 * Stages (canonical 36-hour pipeline):
 *   1. scope-knife   → .hackathon/state/plan.json
 *   2. fast-verify   → .hackathon/state/verify.json
 *   3. demo-coach    → .hackathon/state/demo.json
 *   4. judge-sim     → .hackathon/state/review.json
 *   5. ship-pack     → .hackathon/state/ship.json
 */

import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

import { findSkillDirs } from '../../harness/loader.js';
import { appendTrace, readTraces } from '../../harness/trace.js';
import { readSession, updateSession } from '../../harness/session.js';
import { stageCompletion, type DeliveryStateFile } from '../../harness/lifecycle.js';
import { readState, writeState } from '../../harness/state.js';
import { c } from '../lib/colors.js';
import { log } from '../lib/logger.js';

interface StageStep {
  /** script filename under <skill>/scripts/ */
  script: string;
  /** argv for the script; `{repoRoot}` is replaced with the resolved cwd */
  args: string[];
}

interface StageSpec {
  /** order in the pipeline */
  order: number;
  /** skill name (matches skills/<name>) */
  skill: string;
  /** state file this stage produces */
  produces: string;
  /** one-line description shown in the plan */
  summary: string;
  /** stage that must be complete before this one runs */
  requires?: string;
  /** what to ask the agent for if --execute can't auto-resolve */
  requiredArgs?: string[];
  /** python script + argv to run for this stage */
  steps: StageStep[];
}

const STAGES: StageSpec[] = [
  {
    order: 1,
    skill: 'scope-knife',
    produces: 'plan.json',
    summary: 'classify every feature KEEP/CUT/DEFER + lock the demo path',
    requiredArgs: ['demo_goal', 'time_remaining_minutes'],
    steps: [
      { script: 'scan_repo.py', args: ['{repoRoot}'] },
      {
        script: 'classify.py',
        args: [
          '--inventory',
          '{inventory}',
          '--demo-goal',
          '{demoGoal}',
          '--time-remaining',
          '{timeRemaining}',
          '--out-dir',
          '{repoRoot}/.hackathon',
        ],
      },
    ],
  },
  {
    order: 2,
    skill: 'fast-verify',
    produces: 'verify.json',
    summary: 'run each demo_path step end-to-end, capture pass/fail',
    requires: 'plan.json',
    requiredArgs: [],
    steps: [
      {
        script: 'verify_step.py',
        args: ['--command', '{verifyCommand}', '--expected-outcome', 'exit code 0'],
      },
    ],
  },
  {
    order: 3,
    skill: 'demo-coach',
    produces: 'demo.json',
    summary: 'generate a 60-second pitch script with 6 canonical steps',
    requires: 'verify.json',
    requiredArgs: ['duration_seconds'],
    steps: [
      {
        script: 'coach.py',
        args: [
          '--duration',
          '{duration}',
          '--demo-goal',
          '{demoGoal}',
          '--out-dir',
          '{repoRoot}/.hackathon',
        ],
      },
    ],
  },
  {
    order: 4,
    skill: 'judge-sim',
    produces: 'review.json',
    summary: 'simulate a judge panel + score across 7 dimensions',
    requires: 'demo.json',
    requiredArgs: [],
    steps: [
      {
        script: 'score.py',
        args: ['--repo-root', '{repoRoot}', '--out-dir', '{repoRoot}/.hackathon'],
      },
    ],
  },
  {
    order: 5,
    skill: 'ship-pack',
    produces: 'ship.json',
    summary: 'secret scan + README checklist + reproducible packaging command',
    requires: 'review.json',
    requiredArgs: [],
    steps: [
      {
        script: 'audit.py',
        args: ['--repo-root', '{repoRoot}', '--out-dir', '{repoRoot}/.hackathon'],
      },
    ],
  },
];

export interface FlowPlan {
  cwd: string;
  initialized: boolean;
  pythonAvailable: boolean;
  traceCount?: number;
  /** index into STAGES: 0 = nothing done, STAGES.length = everything done */
  cursor: number;
  /** per-stage status */
  stages: Array<{
    order: number;
    skill: string;
    produces: string;
    summary: string;
    done: boolean;
    incompleteReasons: string[];
    commands: string[];
    steps: Array<{ script: string; args: string[] }>;
    requiredArgs?: string[];
    requires?: string;
  }>;
  nextCommand: string | null;
}

function findPython(): string | null {
  const candidates = process.platform === 'win32' ? ['python', 'python3'] : ['python3', 'python'];
  for (const candidate of candidates) {
    const r = spawnSync(candidate, ['-c', 'import sys; print(sys.version_info[0])'], {
      stdio: 'ignore',
    });
    if (r.status === 0) return candidate;
  }
  return null;
}

function quoteArg(arg: string): string {
  if (/^[\w./:+-]+$/.test(arg)) return arg;
  return `"${arg.replace(/(["\\])/g, '\\$1')}"`;
}

function skillScript(cwd: string, skill: string, script: string): string {
  const dir = findSkillDirs(cwd).find((d) => basename(d) === skill);
  if (dir) return join(dir, 'scripts', script);
  return join(cwd, 'skills', skill, 'scripts', script);
}

export interface FlowOptions {
  cwd: string;
  json?: boolean;
  execute?: boolean;
  demoGoal?: string;
  timeRemaining?: number;
  verifyCommand?: string;
  duration?: number;
}

function resolvedArg(arg: string, opts: FlowOptions, cwd: string): string {
  const inventory = join(cwd, '.hackathon', 'artifacts', 'feature-inventory.json');
  return arg
    .replace(/\{repoRoot\}/g, cwd)
    .replace(/\{inventory\}/g, inventory)
    .replace(/\{demoGoal\}/g, opts.demoGoal ?? 'REQUIRED: --demo-goal')
    .replace(/\{timeRemaining\}/g, String(opts.timeRemaining ?? 'REQUIRED: --time-remaining'))
    .replace(/\{verifyCommand\}/g, opts.verifyCommand ?? 'REQUIRED: --verify-command')
    .replace(/\{duration\}/g, String(opts.duration ?? 60));
}

export function buildPlan(opts: FlowOptions): FlowPlan {
  const cwd = resolve(opts.cwd);
  const stateDir = join(cwd, '.hackathon', 'state');
  const initialized = existsSync(stateDir);
  const python = findPython();
  const enriched = STAGES.map((s) => {
    const statePath = join(stateDir, s.produces);
    let state: unknown = null;
    let schemaError: string | null = null;
    if (existsSync(statePath)) {
      try {
        state = readState({ repoRoot: cwd, file: s.produces });
      } catch (error) {
        state = null;
        schemaError = error instanceof Error ? error.message.split('\n')[0] : 'schema validation failed';
      }
    }
    const completion = schemaError
      ? { complete: false, reasons: [schemaError] }
      : stageCompletion(s.produces as DeliveryStateFile, state);
    const done = completion.complete;
    const steps = s.steps.map((step) => ({
      script: skillScript(cwd, s.skill, step.script),
      args: step.args.map((arg) => resolvedArg(arg, opts, cwd)),
    }));
    const commands = steps.map(
      (step) =>
        `${python ?? 'python3'} ${quoteArg(step.script)} ${step.args.map(quoteArg).join(' ')}`,
    );
    return {
      order: s.order,
      skill: s.skill,
      produces: s.produces,
      summary: s.summary,
      done,
      incompleteReasons: completion.reasons,
      commands,
      steps,
      requiredArgs: s.requiredArgs,
      requires: s.requires,
    };
  });
  let cursor = enriched.findIndex((s) => !s.done);
  if (cursor < 0) cursor = enriched.length;
  const nextStage = cursor < enriched.length ? enriched[cursor] : null;
  return {
    cwd,
    initialized,
    pythonAvailable: python !== null,
    traceCount: readTraces(cwd).length,
    cursor,
    stages: enriched,
    nextCommand: nextStage?.commands[0] ?? null,
  };
}

interface VerifyResult {
  status: 'pass' | 'fail';
  duration_seconds?: number;
  actual_outcome?: string;
  error_signature?: string;
  timestamp?: string;
}

function runPython(
  python: string,
  script: string,
  args: string[],
  cwd: string,
  capture = false,
): ReturnType<typeof spawnSync> {
  log.info('$ ' + `${python} ${quoteArg(script)} ${args.map(quoteArg).join(' ')}`);
  return spawnSync(python, [script, ...args], {
    cwd,
    encoding: 'utf8',
    stdio: capture ? 'pipe' : 'inherit',
  });
}

function executeStage(python: string, stage: FlowPlan['stages'][number], opts: FlowOptions): number {
  const cwd = resolve(opts.cwd);
  const outDir = join(cwd, '.hackathon');
  const script = (filename: string) => skillScript(cwd, stage.skill, filename);

  if (stage.skill === 'scope-knife') {
    if (!opts.demoGoal?.trim() || !Number.isFinite(opts.timeRemaining) || opts.timeRemaining! <= 0) {
      log.err('scope-knife requires --demo-goal and a positive --time-remaining.');
      return 2;
    }
    const scan = runPython(python, script('scan_repo.py'), [cwd], cwd, true);
    if (scan.status !== 0) {
      if (scan.stderr) log.err(String(scan.stderr).trim());
      return scan.status ?? 1;
    }
    let inventory: unknown;
    try {
      inventory = JSON.parse(String(scan.stdout));
    } catch {
      log.err('scope-knife scan did not return valid JSON inventory.');
      return 1;
    }
    const inventoryPath = join(outDir, 'artifacts', 'feature-inventory.json');
    mkdirSync(join(outDir, 'artifacts'), { recursive: true });
    writeFileSync(inventoryPath, JSON.stringify(inventory, null, 2));
    const classified = runPython(
      python,
      script('classify.py'),
      [
        '--inventory',
        inventoryPath,
        '--demo-goal',
        opts.demoGoal.trim(),
        '--time-remaining',
        String(opts.timeRemaining),
        '--out-dir',
        outDir,
      ],
      cwd,
    );
    return classified.status ?? 1;
  }

  if (stage.skill === 'fast-verify') {
    const command = opts.verifyCommand?.trim() || readSession(cwd)?.environment?.verify_command;
    if (!command) {
      log.err('fast-verify requires --verify-command (or session.environment.verify_command).');
      return 2;
    }
    const startedAt = new Date().toISOString();
    const verified = runPython(
      python,
      script('verify_step.py'),
      ['--command', command, '--expected-outcome', 'exit code 0', '--timeout', '30'],
      cwd,
      true,
    );
    let result: VerifyResult;
    try {
      const lines = String(verified.stdout).trim().split(/\r?\n/);
      result = JSON.parse(lines.at(-1) ?? '{}') as VerifyResult;
    } catch {
      log.err('fast-verify did not return a valid result.');
      return verified.status ?? 1;
    }
    writeState({
      repoRoot: cwd,
      file: 'verify.json',
      data: {
        version: '1.0',
        started_at: startedAt,
        finished_at: result.timestamp ?? new Date().toISOString(),
        status: result.status,
        steps: [
          {
            step: 1,
            action: 'Run the project verification command.',
            command,
            expected_outcome: 'exit code 0',
            actual_outcome: result.actual_outcome ?? '',
            status: result.status,
            duration_seconds: result.duration_seconds ?? 0,
            error_signature: result.error_signature ?? '',
          },
        ],
      },
    });
    return verified.status ?? 1;
  }

  if (stage.skill === 'demo-coach') {
    const plan = readState<{ demo_goal: string }>({ repoRoot: cwd, file: 'plan.json' });
    const goal = opts.demoGoal?.trim() || plan?.demo_goal;
    const duration = opts.duration ?? 60;
    if (!goal || ![30, 60, 90].includes(duration)) {
      log.err('demo-coach requires --duration 30, 60, or 90 and a demo goal.');
      return 2;
    }
    const coached = runPython(
      python,
      script('coach.py'),
      ['--duration', String(duration), '--demo-goal', goal, '--out-dir', outDir],
      cwd,
    );
    return coached.status ?? 1;
  }

  if (stage.skill === 'judge-sim') {
    const scored = runPython(
      python,
      script('score.py'),
      ['--repo-root', cwd, '--out-dir', outDir],
      cwd,
    );
    return scored.status ?? 1;
  }

  const audited = runPython(
    python,
    script('audit.py'),
    ['--repo-root', cwd, '--out-dir', outDir],
    cwd,
  );
  return audited.status ?? 1;
}

export function flow(opts: FlowOptions): number {
  const plan = buildPlan(opts);
  if (opts.json) {
    console.log(JSON.stringify(plan, null, 2));
    return plan.cursor === plan.stages.length ? 0 : 1;
  }
  console.log(c.bold('\u{1F3AF}  hackathon flow \u2014 ' + plan.cwd));
  console.log(c.dim('state dir: ' + join(plan.cwd, '.hackathon', 'state')));
  console.log(c.dim('python: ' + (plan.pythonAvailable ? 'available' : 'NOT FOUND on PATH')));
  console.log();
  if (!plan.initialized) {
    log.warn('.hackathon/state/ not found in ' + plan.cwd);
    log.dim('Run: hackathon init');
    return 1;
  }
  for (const s of plan.stages) {
    const mark = s.done ? c.green('\u2713') : c.gray('\u00b7');
    console.log(
      '  ' +
        mark +
        '  ' +
        c.bold('Stage ' + s.order + ': ' + s.skill) +
        c.dim('  \u2192 ' + s.produces),
    );
    console.log('     ' + c.dim(s.summary));
    if (!s.done) {
      for (const cmd of s.commands) console.log('     ' + c.cyan('$ ' + cmd));
      if (s.requiredArgs && s.requiredArgs.length > 0) {
        console.log('     ' + c.yellow('args required: ' + s.requiredArgs.join(', ')));
      }
    }
  }
  console.log();
  if (plan.cursor === plan.stages.length) {
    console.log(c.green('All 5 stages complete. Ready to ship.'));
    return 0;
  }
  const next = plan.stages[plan.cursor];
  console.log(c.bold('Next: ') + c.cyan(next?.skill ?? '?'));
  if (plan.nextCommand) {
    console.log(c.dim('Run: ') + plan.nextCommand);
  }
  if (opts.execute) {
    const python = findPython();
    if (!python) {
      log.err('python not available; cannot --execute. Run the commands above manually.');
      return 2;
    }
    log.info('--execute: invoking the python scripts for each remaining stage');
    for (let i = plan.cursor; i < plan.stages.length; i++) {
      const stage = plan.stages[i];
      if (!stage) continue;
      appendTrace(plan.cwd, {
        type: 'flow.stage.start',
        actor: 'cli',
        skill: stage.skill,
        status: 'ok',
        summary: `Stage ${stage.order} ${stage.skill} started`,
      });
      const result = executeStage(python, stage, opts);
      if (result !== 0) {
        appendTrace(plan.cwd, {
          type: 'flow.stage.fail',
          actor: 'cli',
          skill: stage.skill,
          status: 'error',
          summary: `Stage ${stage.skill} failed with exit ${result}`,
        });
        log.err('stage ' + stage.skill + ' failed (exit ' + result + ')');
        return result;
      }
      let state: unknown;
      try {
        state = readState({ repoRoot: plan.cwd, file: stage.produces });
      } catch (error) {
        const summary = error instanceof Error ? error.message : String(error);
        appendTrace(plan.cwd, {
          type: 'flow.stage.fail',
          actor: 'cli',
          skill: stage.skill,
          status: 'error',
          summary: `Stage ${stage.skill} produced schema-invalid state: ${summary}`,
        });
        log.err(`stage ${stage.skill} produced schema-invalid state: ${summary}`);
        return 1;
      }
      const completion = stageCompletion(stage.produces as DeliveryStateFile, state);
      if (!completion.complete) {
        const summary = completion.reasons.join('; ');
        appendTrace(plan.cwd, {
          type: 'flow.stage.fail',
          actor: 'cli',
          skill: stage.skill,
          status: 'error',
          summary: `Stage ${stage.skill} produced incomplete state: ${summary}`,
        });
        log.err(`stage ${stage.skill} produced incomplete state: ${summary}`);
        return 1;
      }
      appendTrace(plan.cwd, {
        type: 'flow.stage.done',
        actor: 'cli',
        skill: stage.skill,
        status: 'ok',
        summary: `Stage ${stage.order} ${stage.skill} completed`,
      });
      updateSession(plan.cwd, {
        current_stage: stage.skill,
        next_task: `Continue after ${stage.skill}; re-run hackathon resume for the next handoff.`,
        completed: [
          ...(readSession(plan.cwd)?.completed ?? []),
          `${stage.skill} -> ${stage.produces}`,
        ],
      });
    }
    console.log();
    const finalPlan = buildPlan(opts);
    if (finalPlan.cursor !== finalPlan.stages.length) {
      log.err('pipeline stopped without five semantically complete stages.');
      return 1;
    }
    console.log(c.green('All stages executed and semantically complete.'));
    return 0;
  }
  return plan.cursor === 0 ? 1 : 0;
}
