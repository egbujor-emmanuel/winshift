import type { ReactNode } from 'react';
import { useNight } from '../data/night';
import type { Patient } from '../data/view';
import { runUrl } from '../lib/links';
import { ClusterRow } from './ClusterRow';
import { CountUp } from './CountUp';

const number = new Intl.NumberFormat('en-US');

/** The proof in one sentence: what Linux made of the failures that Windows saw. */
export function proofOf(patient: Patient): string {
  const { failed } = patient.tests;
  const { conclusion, windowsOnly } = patient.witness;
  if (conclusion === null) return 'The Linux witness has not reported yet.';
  if (failed > 0 && windowsOnly === failed) return `Linux passed all ${number.format(failed)}: they fail only on Windows.`;
  return `Linux passed ${number.format(windowsOnly)} of ${number.format(failed)}: those fail only on Windows.`;
}

function Figure({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col-reverse justify-end gap-1">
      <dt className="text-[13px] text-muted">{label}</dt>
      <dd className="display m-0 text-[26px] font-semibold leading-none tabular-nums min-[600px]:text-[40px]">{children}</dd>
    </div>
  );
}

/** One patient's chart, on the chart paper: the numbers, the proof, and a table of its clusters. */
export function PatientChart({ patient }: { patient: Patient }) {
  const { reduced, forks } = useNight();
  const witnessed = patient.witness.conclusion !== null;
  const run = runUrl(forks.get(patient.repo), patient.witness.runId);
  const name = patient.repo.split('/')[1] ?? patient.repo;
  return (
    <article className="sheet min-w-0 p-4 min-[900px]:p-6" aria-labelledby={`chart-${name}`}>
      <header className="flex flex-wrap items-baseline gap-x-3">
        <h3 id={`chart-${name}`} className="text-[24px] font-semibold">{patient.repo}</h3>
        {patient.sha && <p className="text-[15px] text-muted">at <span className="mono text-paper-ink">{patient.sha.slice(0, 7)}</span></p>}
      </header>
      <dl className="mt-4 grid grid-cols-3 gap-3 max-w-xl min-[600px]:gap-4">
        <Figure label="tests run"><CountUp value={patient.tests.total} reduced={reduced} /></Figure>
        <Figure label="failed on Windows"><CountUp value={patient.tests.failed} reduced={reduced} /></Figure>
        <Figure label="failed on Linux"><CountUp value={witnessed ? patient.witness.failsEverywhere : null} reduced={reduced} /></Figure>
      </dl>
      <p className="mt-4 text-[15px]">
        {proofOf(patient)}
        {witnessed && patient.witness.runId !== null && (
          <>
            {' '}
            {run ? <a className="mono text-[13px] text-pass-on-paper underline" href={run} rel="noreferrer">run {patient.witness.runId}</a> : <span className="mono text-[13px] text-muted">run {patient.witness.runId}</span>}
          </>
        )}
      </p>
      {patient.clusters.length > 0 && (
        <div className="relative mt-4 max-w-full rounded-[2px]">
          <table className="w-full border-collapse text-left text-[15px] max-[699px]:block">
            <caption className="sr-only">Failure clusters of {patient.repo}</caption>
            <thead className="max-[699px]:sr-only">
              <tr className="text-[13px] text-muted">
                <th scope="col" className="px-3 py-1 font-normal">Cause</th>
                <th scope="col" className="px-3 py-1 font-normal">Evidence</th>
                <th scope="col" className="px-3 py-1 text-right font-normal">Tests</th>
                <th scope="col" className="px-3 py-1 font-normal">Tirion</th>
                <th scope="col" className="px-3 py-1 font-normal">Inspector</th>
                <th scope="col" className="px-3 py-1 font-normal">Outcome</th>
              </tr>
            </thead>
            <tbody className="max-[699px]:block">
              {patient.clusters.map((cluster) => (
                <ClusterRow key={cluster.id} cluster={cluster} />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </article>
  );
}
