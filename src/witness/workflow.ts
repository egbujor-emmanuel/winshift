/**
 * The `winshift-witness.yml` workflow, rendered from data. Every value goes through `scalar`, which quotes anything
 * that is not plainly safe, so no input can add a key or a line to the YAML. Every action is pinned to a full SHA.
 */
import { unlockedInstallArgs } from '../intake/npm-unlocked.ts';
import { packageDirProblem } from '../intake/package-dir.ts';
import type { PackageManager } from '../intake/types.ts';
import { berryArguments } from '../intake/yarnrc.ts';

export const WITNESS_WORKFLOW_PATH = '.github/workflows/winshift-witness.yml';
export const WITNESS_ARTIFACT_NAME = 'winshift-witness';
export const WITNESS_BRANCH_GLOB = 'winshift/witness/**';
export const WINSHIFT_REPOSITORY = 'egbujor-emmanuel/winshift';
/** The patient and WinShift are checked out side by side, so the patient's runner never sees WinShift's files. */
export const PATIENT_CHECKOUT_DIR = 'patient';
export const WINSHIFT_CHECKOUT_DIR = 'winshift';

const CHECKOUT = { sha: '3d3c42e5aac5ba805825da76410c181273ba90b1', tag: 'v7.0.1' };
const SETUP_NODE = { sha: '8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce', tag: 'v7.2.0' };
const UPLOAD_ARTIFACT = { sha: 'cf430e030ddbb5b0abf93d22962f4752f3646cd9', tag: 'v7.0.2' };

export interface WorkflowInput {
  /** The patient's package manager; `bun` is not supported on the witness. */
  packageManager: PackageManager;
  /** The full commit SHA of `egbujor-emmanuel/winshift` that holds `witness-run`. */
  winshiftRef: string;
  /** Monorepo: the package whose tests run; the Linux side runs in it (a relative POSIX path, validated again here). */
  packageDir?: string;
  /** Yarn 2+: install with `install --immutable`, through the repo's own `yarnPath` when it has one. */
  yarn?: { berry: boolean; yarnPath?: string };
  /** Let the patient's install scripts run; off by default, as on Windows. */
  installScripts?: boolean;
  /** The patient has no lockfile: install with `npm install --no-package-lock` instead of `npm ci` (npm only). */
  unlocked?: boolean;
}

interface Step {
  uses?: { action: string; pin: { sha: string; tag: string } };
  run?: string;
  condition?: string;
  workingDirectory?: string;
  /** Always render `working-directory` as a double-quoted scalar (for values that come from the patient or a config). */
  quoteDirectory?: boolean;
  with?: Record<string, string>;
}

const INSTALL: Partial<Record<PackageManager, { setup: string[]; command: string }>> = {
  npm: { setup: [], command: 'npm ci' },
  pnpm: { setup: ['corepack enable'], command: 'pnpm install --frozen-lockfile' },
  yarn: { setup: ['corepack enable'], command: 'yarn install --frozen-lockfile' },
};

const PLAIN = /^[A-Za-z0-9_./@*-][A-Za-z0-9_./@* -]*$/;
const RESERVED = /^(true|false|null|yes|no|on|off|y|n|~)$/i;
const NUMBER = /^[-+.]?\d/;

/** A YAML scalar: plain when that is safe, else a double-quoted JSON string (valid YAML). */
function scalar(value: string): string {
  const plain = PLAIN.test(value) && !value.endsWith(' ') && !RESERVED.test(value) && !NUMBER.test(value);
  return plain ? value : JSON.stringify(value);
}

/** A POSIX `sh` single-quoted word: defence in depth on top of the path allowlist. */
export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

/** The install step of a Yarn 2+ patient: the repo's own release under `node`, else Corepack's `yarn`. */
function berryInstall(input: WorkflowInput, yarnPath: string | undefined): { setup: string[]; command: string } {
  const args = berryArguments(input.installScripts === true).join(' ');
  if (yarnPath === undefined) return { setup: ['corepack enable'], command: `yarn ${args}` };
  return { setup: [], command: `node ${shellQuote(yarnPath)} ${args}` };
}

function installFor(input: WorkflowInput): { setup: string[]; command: string } | undefined {
  if (input.unlocked === true && input.packageManager === 'npm') return { setup: [], command: `npm ${unlockedInstallArgs(input.installScripts === true).join(' ')}` };
  if (input.packageManager === 'yarn' && input.yarn?.berry === true) return berryInstall(input, input.yarn.yarnPath);
  return INSTALL[input.packageManager];
}

/** The witness-run step: in `<patient>/<packageDir>` when there is one, with paths back to the checkout root. */
function witnessRunStep(packageDir: string | undefined): Step {
  const base = `node ${WINSHIFT_CHECKOUT_DIR}/bin/winshift.ts witness-run --project ${PATIENT_CHECKOUT_DIR} --out witness.json`;
  if (packageDir === undefined) return { run: base };
  const up = '../'.repeat(packageDir.split('/').length + 1);
  return {
    run: `node ${up}${WINSHIFT_CHECKOUT_DIR}/bin/winshift.ts witness-run --project ${up}${PATIENT_CHECKOUT_DIR} --package-dir ${shellQuote(packageDir)} --out ${up}witness.json`,
    workingDirectory: `${PATIENT_CHECKOUT_DIR}/${packageDir}`,
    quoteDirectory: true,
  };
}

function steps(input: WorkflowInput): Step[] {
  const install = installFor(input);
  if (install === undefined) throw new TypeError(`the witness cannot install with ${input.packageManager}; use npm, pnpm or yarn`);
  return [
    { uses: { action: 'actions/checkout', pin: CHECKOUT }, with: { path: PATIENT_CHECKOUT_DIR } },
    { uses: { action: 'actions/checkout', pin: CHECKOUT }, with: { repository: WINSHIFT_REPOSITORY, ref: input.winshiftRef, path: WINSHIFT_CHECKOUT_DIR } },
    { uses: { action: 'actions/setup-node', pin: SETUP_NODE }, with: { 'node-version': '24' } },
    ...install.setup.map((run) => ({ run })),
    { run: install.command, workingDirectory: PATIENT_CHECKOUT_DIR },
    { run: 'npm ci', workingDirectory: WINSHIFT_CHECKOUT_DIR },
    witnessRunStep(input.packageDir),
    { uses: { action: 'actions/upload-artifact', pin: UPLOAD_ARTIFACT }, condition: 'always()', with: { name: WITNESS_ARTIFACT_NAME, path: 'witness.json', 'if-no-files-found': 'error' } },
  ];
}

function renderStep(step: Step): string[] {
  const lines: string[] = [];
  const add = (text: string): void => {
    lines.push(`${lines.length === 0 ? '      - ' : '        '}${text}`);
  };
  if (step.uses !== undefined) add(`uses: ${step.uses.action}@${step.uses.pin.sha} # ${step.uses.pin.tag}`);
  if (step.condition !== undefined) add(`if: ${scalar(step.condition)}`);
  if (step.run !== undefined) add(`run: ${scalar(step.run)}`);
  if (step.workingDirectory !== undefined) add(`working-directory: ${step.quoteDirectory === true ? JSON.stringify(step.workingDirectory) : scalar(step.workingDirectory)}`);
  if (step.with !== undefined) {
    add('with:');
    for (const [key, value] of Object.entries(step.with)) lines.push(`          ${scalar(key)}: ${scalar(value)}`);
  }
  return lines;
}

function refuseUnsafe(value: string | undefined, what: string): void {
  if (value === undefined) return;
  const problem = packageDirProblem(value);
  if (problem !== undefined) throw new TypeError(`refusing to render the workflow: ${what} ${problem}: ${JSON.stringify(value)}`);
}

function assertInput(input: WorkflowInput): void {
  if (!/^[0-9a-f]{40}$/.test(input.winshiftRef)) throw new TypeError('winshiftRef must be a full 40-character lowercase commit SHA');
  refuseUnsafe(input.packageDir, 'packageDir');
  const yarnPath = input.yarn?.yarnPath;
  if (yarnPath === undefined) return;
  refuseUnsafe(yarnPath, 'yarnPath');
  if (!/\.(?:cjs|js)$/.test(yarnPath)) throw new TypeError(`yarnPath must be a .cjs or .js file: ${JSON.stringify(yarnPath)}`);
}

/** The workflow file's text. Throws a TypeError for an unsupported package manager or a ref that is not a full SHA. */
export function renderWorkflow(input: WorkflowInput): string {
  assertInput(input);
  const lines = [
    'name: WinShift witness',
    '',
    'on:',
    '  push:',
    '    branches:',
    `      - ${scalar(WITNESS_BRANCH_GLOB)}`,
    '',
    'permissions:',
    '  contents: read',
    '',
    'jobs:',
    '  witness:',
    '    runs-on: ubuntu-latest',
    '    timeout-minutes: 60',
    '    steps:',
    ...steps(input).flatMap(renderStep),
  ];
  return `${lines.join('\n')}\n`;
}
