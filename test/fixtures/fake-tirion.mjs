// A fake headless Tirion for tests. FAKE_TIRION_PLAN names a JSON file {"steps":[...]}; the Nth call plays step N
// (the last step repeats). A step may have: write {file: text} (into the cwd), stderr, result (printed as JSON on
// stdout), stdout (printed as is) and exit. Every call is appended to FAKE_TIRION_LOG as {argv, cwd}.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const plan = JSON.parse(readFileSync(process.env.FAKE_TIRION_PLAN, 'utf8'));
const log = process.env.FAKE_TIRION_LOG;
const calls = existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).length : 0;
appendFileSync(log, `${JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), secrets: ['SONAR_TOKEN', 'GITHUB_TOKEN', 'GH_TOKEN', 'GITHUB_PAT'].filter((name) => name in process.env) })}\n`);
const step = plan.steps[Math.min(calls, plan.steps.length - 1)];
for (const [file, text] of Object.entries(step.write ?? {})) writeFileSync(join(process.cwd(), file), text);
// hang: stay silent so a test can kill the parent; give up after 20 s so no orphan lives on.
if (step.hang === true) await new Promise((resolve) => setTimeout(resolve, 20_000));
if (step.stderr !== undefined) process.stderr.write(`${step.stderr}\n`);
if (step.result !== undefined) process.stdout.write(`${JSON.stringify(step.result)}\n`);
if (step.stdout !== undefined) process.stdout.write(step.stdout);
process.exitCode = step.exit ?? 0;
