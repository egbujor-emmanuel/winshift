import { checkStates } from '../data/view';
import type { Cluster } from '../data/view';
import { cn } from '../lib/cn';

const WORDS = { passed: 'passed', failed: 'failed', pending: 'not run yet' } as const;

/** The Inspector's four checks in a row: a filled Linux-blue dot when passed, a red ring when failed, empty when not yet run. */
export function InspectorDots({ cluster }: { cluster: Cluster }) {
  const checks = checkStates(cluster.inspections);
  return (
    <ul className="m-0 flex list-none gap-1.5 p-0" aria-label="Inspector checks">
      {checks.map((check) => (
        <li key={check.id} title={`${check.label}: ${WORDS[check.state]}`} className="flex items-center">
          <span
            className={cn('block size-3 rounded-full border-2', check.state === 'passed' && 'border-pass bg-pass', check.state === 'failed' && 'border-fail bg-transparent', check.state === 'pending' && 'border-muted bg-transparent')}
            aria-hidden="true"
          />
          <span className="sr-only">{`${check.label} ${WORDS[check.state]}`}</span>
        </li>
      ))}
    </ul>
  );
}
