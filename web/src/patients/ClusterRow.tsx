import { ChevronRight } from 'lucide-react';
import { Fragment, useState } from 'react';
import { CAUSE_LABELS } from '../data/view';
import type { Cluster } from '../data/view';
import { cn } from '../lib/cn';
import { githubUrl } from '../lib/links';
import { Evidence } from './Evidence';
import { InspectorDots } from './InspectorDots';

const cell = 'border-t border-paper-edge px-3 py-2 align-top';
/** Below 700 px each row is a card: the cells stack, each under its column's name. */
const PHONE_CELL = 'max-[699px]:block max-[699px]:border-t-0 max-[699px]:px-0 max-[699px]:py-1 max-[699px]:text-left';
const LABELLED = 'max-[699px]:before:block max-[699px]:before:text-[13px] max-[699px]:before:text-muted max-[699px]:before:content-[attr(data-label)]';
const stacked = (...extra: string[]) => cn(cell, PHONE_CELL, LABELLED, ...extra);

function Outcome({ cluster }: { cluster: Cluster }) {
  if (cluster.outcome === 'accepted' && cluster.pr) {
    const href = githubUrl(cluster.pr.url);
    const label = `Draft PR #${cluster.pr.number}`;
    return href ? <a className="font-semibold text-pass-on-paper underline" href={href} rel="noreferrer">{label}</a> : <span className="font-semibold">{label}</span>;
  }
  if (cluster.outcome === 'needs-person') return <span className="font-semibold text-fail-on-paper">Needs a person</span>;
  return (
    <span className="inline-flex items-center gap-2">
      <span className="size-2 rounded-full bg-dawn" aria-hidden="true" />
      Working
    </span>
  );
}

const tries = (n: number) => (n === 0 ? '–' : `${n} ${n === 1 ? 'try' : 'tries'}`);

/** One cluster: its cause, evidence, tests, Tirion's tries, the Inspector's checks and the outcome; a button lists its test names. */
export function ClusterRow({ cluster }: { cluster: Cluster }) {
  const [open, setOpen] = useState(false);
  const panel = `tests-${cluster.id}`;
  return (
    <Fragment>
      <tr className="max-[699px]:grid max-[699px]:grid-cols-2 max-[699px]:gap-x-4 max-[699px]:border-t max-[699px]:border-paper-edge max-[699px]:py-2">
        <td className={cn(cell, PHONE_CELL, 'max-[699px]:col-span-2')}>
          <button type="button" aria-expanded={open} aria-controls={panel} onClick={() => setOpen(!open)} className="inline-flex items-center gap-1 rounded-[4px] text-left font-semibold">
            <ChevronRight size={14} aria-hidden="true" className={cn('shrink-0 transition-transform', open && 'rotate-90')} />
            {CAUSE_LABELS[cluster.cls] ?? (cluster.cls || 'Cause not named yet')}
          </button>
        </td>
        <td data-label="Evidence" className={stacked('max-w-[28rem] [overflow-wrap:anywhere] max-[699px]:col-span-2')}>{cluster.evidence === '' ? <span className="text-muted">Not recorded yet</span> : <Evidence text={cluster.evidence} />}</td>
        <td data-label="Tests" className={stacked('text-right')}>{cluster.testCount}</td>
        <td data-label="Tirion" className={stacked()}>{tries(cluster.fixes.length)}</td>
        <td data-label="Inspector" className={stacked()}><InspectorDots cluster={cluster} /></td>
        <td data-label="Outcome" className={stacked()}><Outcome cluster={cluster} /></td>
      </tr>
      {open && (
        <tr id={panel} className="max-[699px]:block">
          <td colSpan={6} className="bg-paper-edge/30 px-3 py-2 max-[699px]:block">
            {cluster.tests.length === 0 ? (
              <p className="text-[13px] text-muted">The test names are listed once Tirion has settled this cluster.</p>
            ) : (
              <ul className="m-0 list-none p-0">
                {cluster.tests.map((name) => (
                  <li key={name} className="mono break-all py-0.5 text-[13px]">{name}</li>
                ))}
              </ul>
            )}
          </td>
        </tr>
      )}
    </Fragment>
  );
}
