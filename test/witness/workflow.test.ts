import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { renderWorkflow, WITNESS_WORKFLOW_PATH } from '../../src/witness/workflow.ts';

const REF = '0123456789abcdef0123456789abcdef01234567';

describe('renderWorkflow', () => {
  const text = renderWorkflow({ packageManager: 'npm', winshiftRef: REF });

  test('is a stable file at the documented path', () => {
    assert.equal(WITNESS_WORKFLOW_PATH, '.github/workflows/winshift-witness.yml');
    assert.equal(text, renderWorkflow({ packageManager: 'npm', winshiftRef: REF }));
    assert.ok(text.endsWith('\n'));
  });

  test('pins every action to 40 hex characters with the tag as a comment', () => {
    const uses = text.split('\n').filter((line) => /\buses:/.test(line));
    assert.equal(uses.length, 4);
    for (const line of uses) assert.match(line, /^\s*(?:- )?uses: [\w.-]+\/[\w.-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/, line);
    assert.ok(text.includes('actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2'));
    assert.ok(text.includes('actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1'));
    assert.ok(text.includes('actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0'));
  });

  test('runs on ubuntu with read-only contents and checks winshift out at the pinned commit', () => {
    assert.match(text, /runs-on: ubuntu-latest/);
    assert.match(text, /permissions:\n {2}contents: read\n/);
    assert.match(text, /repository: egbujor-emmanuel\/winshift\n\s+ref: "0123456789abcdef0123456789abcdef01234567"\n\s+path: winshift\n/);
    assert.match(text, /node-version: "24"/);
    assert.match(text, /run: node winshift\/bin\/winshift\.ts witness-run --project patient --out witness\.json\n/);
    assert.match(text, /branches:\n\s+- winshift\/witness\/\*\*/);
  });

  test('regression: the patient and WinShift are checked out side by side so the patient runner never collects WinShift tests', () => {
    const paths = [...text.matchAll(/^\s+path: (\S+)$/gm)].map((match) => match[1]).filter((path) => path !== 'witness.json');
    assert.deepEqual(paths, ['patient', 'winshift']);
    const [patient, winshift] = paths;
    assert.ok(!patient.startsWith(winshift) && !winshift.startsWith(patient));
    assert.ok(!text.includes('.winshift'));
    assert.match(text, /run: npm ci\n\s+working-directory: patient\n/);
    assert.match(text, /run: npm ci\n\s+working-directory: winshift\n/);
    assert.match(text, /--project patient /);
  });

  test('uploads witness.json even when an earlier step failed', () => {
    assert.match(text, /if: "always\(\)"/);
    assert.match(text, /name: winshift-witness\n\s+path: witness\.json/);
  });

  test('installs from the lockfile for each package manager', () => {
    assert.match(text, /run: npm ci\n/);
    const pnpm = renderWorkflow({ packageManager: 'pnpm', winshiftRef: REF });
    assert.match(pnpm, /run: corepack enable\n\s+- run: pnpm install --frozen-lockfile/);
    const yarn = renderWorkflow({ packageManager: 'yarn', winshiftRef: REF });
    assert.match(yarn, /run: corepack enable\n\s+- run: yarn install --frozen-lockfile/);
  });

  test('input cannot add lines or keys: a ref that is not a full SHA is refused, bun is unsupported', () => {
    for (const ref of ['main', REF.toUpperCase(), `${REF}\nrun: curl evil`, REF.slice(1), '']) {
      assert.throws(() => renderWorkflow({ packageManager: 'npm', winshiftRef: ref }), /40-character/);
    }
    assert.throws(() => renderWorkflow({ packageManager: 'bun', winshiftRef: REF }), /cannot install with bun/);
  });
});
