import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { runIntake } from '../../src/intake/run.ts';
import type { ClassifiedFailure } from '../../src/intake/run.ts';

const FIXTURE = new URL('../fixtures/reporters/vitest-json-schema.json', import.meta.url);
const OPTIONS = { timeoutMs: 60_000, maxOutputBytes: 5_000_000 };
const dirs: string[] = [];

after(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

/** The real Vitest fixture through runIntake's parse and classify path, served by a fake `vitest` bin. */
async function intakeFixture(): Promise<ClassifiedFailure[]> {
  const dir = await mkdtemp(join(tmpdir(), 'winshift-classes-'));
  dirs.push(dir);
  await writeFile(join(dir, 'package.json'), JSON.stringify({ type: 'module', scripts: { test: 'vitest run' } }));
  await copyFile(FIXTURE, join(dir, 'fixture.json'));
  const pkg = join(dir, 'node_modules', 'vitest');
  await mkdir(pkg, { recursive: true });
  await writeFile(join(pkg, 'package.json'), JSON.stringify({ name: 'vitest', bin: { vitest: 'cli.js' } }));
  const source = [
    "import { copyFileSync } from 'node:fs';",
    "const out = process.argv.find((arg) => arg.startsWith('--outputFile=')).slice('--outputFile='.length);",
    "copyFileSync(new URL('../../fixture.json', import.meta.url), out);",
    'process.exit(1);',
  ].join('\n');
  await writeFile(join(pkg, 'cli.js'), source);
  const result = await runIntake(dir, join(dir, 'run'), OPTIONS);
  assert.equal(result.status, 'completed', JSON.stringify(result));
  return result.status === 'completed' ? result.failures : [];
}

function tally(values: string[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const value of values) counts[value] = (counts[value] ?? 0) + 1;
  return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)));
}

describe('real json-schema Vitest fixture: class counts', () => {
  test('per class and per rule, so a rule change shows up as a diff', async () => {
    const failures = await intakeFixture();
    assert.equal(failures.length, 31);
    assert.deepEqual(tally(failures.map((failure) => failure.classification.cls)), { DRIVE_LETTER: 1, OTHER: 27, PATH_SEPARATOR: 3 });
    assert.deepEqual(tally(failures.map((failure) => failure.classification.rule)), {
      'drive-letter-file-url': 1,
      none: 27,
      'path-separator-diff': 1,
      'path-separator-url': 2,
    });
  });

  test('the InvalidIriError failures are PATH_SEPARATOR with the backslash token as evidence', async () => {
    const failures = await intakeFixture();
    const iri = failures.filter((failure) => failure.message.includes('InvalidIriError'));
    assert.equal(iri.length, 2);
    for (const failure of iri) {
      assert.equal(failure.classification.cls, 'PATH_SEPARATOR');
      assert.ok(failure.classification.evidence.includes('\\'), failure.classification.evidence);
      assert.ok(failure.message.includes(failure.classification.evidence));
    }
  });
});
