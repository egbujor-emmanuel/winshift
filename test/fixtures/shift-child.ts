// Test-only child process: `node shift-child.ts <start|resume> <root> <workflowRunId>`.
// Layout under <root>: state/, journal/, run/ (night.log, events.jsonl) and effects.jsonl.
// Env: WINSHIFT_TEST_HANG_IN=<tool> hangs that tool; WINSHIFT_TEST_FIX_IDEMPOTENT=false makes `fix` non-idempotent.
import { join } from 'node:path';
import { createShiftRunner } from '../../src/durable/shift-runner.ts';
import { createRunLog } from '../../src/log/events.ts';
import { createFixtureTools, createFixtureWorkflow } from './shift-workflow.ts';

const [mode, root, workflowRunId] = process.argv.slice(2);
if ((mode !== 'start' && mode !== 'resume') || root === undefined || workflowRunId === undefined) {
  process.stderr.write('usage: shift-child.ts <start|resume> <root> <workflowRunId>\n');
  process.exit(2);
}

const runner = createShiftRunner({
  stateDir: join(root, 'state'),
  journalDir: join(root, 'journal'),
  log: createRunLog(join(root, 'run')),
  tools: createFixtureTools({
    effectsFile: join(root, 'effects.jsonl'),
    hangIn: process.env.WINSHIFT_TEST_HANG_IN,
    fixIdempotent: process.env.WINSHIFT_TEST_FIX_IDEMPOTENT !== 'false',
  }),
});

const outcome =
  mode === 'start'
    ? await runner.start(createFixtureWorkflow(), { clusterId: 'c1' }, workflowRunId)
    : await runner.resume(workflowRunId);

const summary =
  outcome.kind === 'ran'
    ? { kind: outcome.kind, status: outcome.run.status, output: outcome.run.output, error: outcome.run.steps.find((s) => s.status === 'failed')?.error }
    : { kind: outcome.kind };
process.stdout.write(`${JSON.stringify(summary)}\n`);
