import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { renderWorkflow, shellQuote, WITNESS_WORKFLOW_PATH } from '../../src/witness/workflow.ts';

const REF = '0123456789abcdef0123456789abcdef01234567';
const INJECTIONS = ['x;curl a|sh', 'a b', '$(id)', '${{ secrets.X }}', 'a:b', 'a#b', '`id`', "a'b"];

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

  test('a patient with no lockfile installs with npm install --no-package-lock; scripts opt in; others unchanged', () => {
    const unlocked = renderWorkflow({ packageManager: 'npm', winshiftRef: REF, unlocked: true });
    assert.match(unlocked, /run: npm install --no-package-lock --ignore-scripts --no-audit --no-fund\n\s+working-directory: patient\n/);
    assert.match(unlocked, /run: npm ci\n\s+working-directory: winshift\n/);
    assert.ok(!renderWorkflow({ packageManager: 'npm', winshiftRef: REF, unlocked: true, installScripts: true }).includes('--ignore-scripts'));
    assert.equal(renderWorkflow({ packageManager: 'npm', winshiftRef: REF, unlocked: false }), text);
    assert.equal(renderWorkflow({ packageManager: 'pnpm', winshiftRef: REF, unlocked: true }), renderWorkflow({ packageManager: 'pnpm', winshiftRef: REF }));
  });

  test('renders unchanged without packageDir, yarn or installScripts', () => {
    assert.equal(renderWorkflow({ packageManager: 'npm', winshiftRef: REF }), text);
    assert.equal(renderWorkflow({ packageManager: 'yarn', winshiftRef: REF, yarn: { berry: false } }), renderWorkflow({ packageManager: 'yarn', winshiftRef: REF }));
    assert.ok(!text.includes('--package-dir'));
  });

  test('packageDir: the Linux side runs in the package, and its paths lead back to the checkout root', () => {
    const mono = renderWorkflow({ packageManager: 'yarn', winshiftRef: REF, packageDir: 'packages/kaoto-web' });
    assert.match(mono, /run: "node \.\.\/\.\.\/\.\.\/winshift\/bin\/winshift\.ts witness-run --project \.\.\/\.\.\/\.\.\/patient --package-dir 'packages\/kaoto-web' --out \.\.\/\.\.\/\.\.\/witness\.json"\n\s+working-directory: "patient\/packages\/kaoto-web"\n/);
    assert.match(mono, /run: yarn install --frozen-lockfile\n\s+working-directory: patient\n/, 'the install stays at the repository root');
    assert.match(renderWorkflow({ packageManager: 'npm', winshiftRef: REF, packageDir: 'pkg' }), /run: "node \.\.\/\.\.\/winshift\/bin\/winshift\.ts witness-run --project \.\.\/\.\.\/patient --package-dir 'pkg' --out \.\.\/\.\.\/witness\.json"\n\s+working-directory: "patient\/pkg"\n/);
  });

  test('packageDir is validated again: nothing that could leave the checkout or add a line is rendered', () => {
    for (const packageDir of ['..', '../x', '/etc', '-x', 'a\0b', 'a\nrun: curl evil', 'a/../b', '']) {
      assert.throws(() => renderWorkflow({ packageManager: 'npm', winshiftRef: REF, packageDir }), TypeError, JSON.stringify(packageDir));
    }
  });

  test('a packageDir with a space and a yarnPath with a command substitution are refused with a clear message', () => {
    assert.throws(() => renderWorkflow({ packageManager: 'npm', winshiftRef: REF, packageDir: 'a b' }), /^TypeError: refusing to render the workflow: packageDir /);
    assert.throws(() => renderWorkflow({ packageManager: 'yarn', winshiftRef: REF, yarn: { berry: true, yarnPath: '.yarn/$(id).cjs' } }), /^TypeError: refusing to render the workflow: yarnPath /);
  });

  test('packageDir and yarnPath are refused when they could reach a shell line or change the YAML', () => {
    for (const bad of INJECTIONS) {
      assert.throws(() => renderWorkflow({ packageManager: 'npm', winshiftRef: REF, packageDir: bad }), TypeError, `packageDir ${bad}`);
      assert.throws(() => renderWorkflow({ packageManager: 'yarn', winshiftRef: REF, yarn: { berry: true, yarnPath: `${bad}.cjs` } }), TypeError, `yarnPath ${bad}`);
    }
  });

  test('shellQuote single-quotes a value and escapes embedded quotes', () => {
    assert.equal(shellQuote('packages/a'), "'packages/a'");
    assert.equal(shellQuote("a'b"), "'a'\\''b'");
  });

  test('Yarn 2+ installs with --immutable --mode=skip-build through the repo yarnPath, without Corepack', () => {
    const berry = renderWorkflow({ packageManager: 'yarn', winshiftRef: REF, yarn: { berry: true, yarnPath: '.yarn/releases/yarn-4.18.1.cjs' } });
    assert.match(berry, /run: "node '\.yarn\/releases\/yarn-4\.18\.1\.cjs' install --immutable --mode=skip-build"\n\s+working-directory: patient\n/);
    assert.ok(!berry.includes('corepack'));
    const scripts = renderWorkflow({ packageManager: 'yarn', winshiftRef: REF, installScripts: true, yarn: { berry: true, yarnPath: '.yarn/y.cjs' } });
    assert.match(scripts, /run: "node '\.yarn\/y\.cjs' install --immutable"\n/);
    const corepack = renderWorkflow({ packageManager: 'yarn', winshiftRef: REF, yarn: { berry: true } });
    assert.match(corepack, /run: corepack enable\n\s+- run: "yarn install --immutable --mode=skip-build"/);
    for (const yarnPath of ['../x.cjs', '/x.cjs', '.yarn/yarn.sh', 'a\nb.cjs']) {
      assert.throws(() => renderWorkflow({ packageManager: 'yarn', winshiftRef: REF, yarn: { berry: true, yarnPath } }), TypeError, yarnPath);
    }
  });

  test('input cannot add lines or keys: a ref that is not a full SHA is refused, bun is unsupported', () => {
    for (const ref of ['main', REF.toUpperCase(), `${REF}\nrun: curl evil`, REF.slice(1), '']) {
      assert.throws(() => renderWorkflow({ packageManager: 'npm', winshiftRef: ref }), /40-character/);
    }
    assert.throws(() => renderWorkflow({ packageManager: 'bun', winshiftRef: REF }), /cannot install with bun/);
  });
});
