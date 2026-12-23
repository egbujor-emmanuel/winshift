import { useNight } from '../data/night';
import { CAUSE_LABELS, morningSentence } from '../data/view';
import { githubUrl } from '../lib/links';

/** How a cluster is named in a sentence: its cause, or for an unnamed cause the first words of its evidence. */
function causeOf(cls: string, evidence: string): string {
  const named = CAUSE_LABELS[cls];
  if (named !== undefined && cls !== 'OTHER') return named.toLowerCase();
  const words = evidence.trim();
  return words === '' ? 'cause not named' : `"${words.length > 56 ? `${words.slice(0, 55)}…` : words}"`;
}

const testsOf = (n: number) => `${n} ${n === 1 ? 'test' : 'tests'}`;

/** At the end of the night: how many fixes wait for review, and a list of the draft PRs. */
export function Morning() {
  const { state } = useNight();
  if (state.night?.endedAt === undefined) return null;
  const rows = state.patients.flatMap((patient) =>
    patient.clusters.flatMap((cluster) => (cluster.pr ? [{ patient, cluster, pr: cluster.pr }] : [])),
  );
  const left = state.patients.flatMap((patient) => patient.clusters.filter((cluster) => cluster.outcome === 'needs-person').map((cluster) => ({ patient, cluster })));
  return (
    <section aria-labelledby="morning-heading" className="mx-auto w-full max-w-[1440px] px-4 min-[900px]:px-8">
      <h2 id="morning-heading" className="sr-only">The morning</h2>
      <p className="display max-w-[40ch] text-[24px] font-semibold leading-snug">{morningSentence(state.totals)}</p>
      {rows.length > 0 && (
        <ul className="m-0 mt-3 list-none p-0 text-[15px]">
          {rows.map(({ patient, cluster, pr }) => {
            const href = githubUrl(pr.url);
            const name = `${patient.repo.split('/')[1] ?? patient.repo} #${pr.number}`;
            const cause = causeOf(cluster.cls, cluster.evidence);
            return (
              <li key={`${patient.repo}-${pr.number}`} className="py-0.5">
                {href ? <a className="underline" href={href} rel="noreferrer">{name}</a> : name}
                {`, ${cause}, ${testsOf(cluster.testCount)}`}
              </li>
            );
          })}
        </ul>
      )}
      {left.length > 0 && (
        <ul className="m-0 mt-3 list-none p-0 text-[15px]">
          {left.map(({ patient, cluster }) => (
            <li key={`${patient.repo}-${cluster.id}`} className="py-0.5">
              <span className="font-semibold text-fail-on-dark">For a person: </span>
              {`${patient.repo.split('/')[1] ?? patient.repo}, ${causeOf(cluster.cls, cluster.evidence)}, ${testsOf(cluster.testCount)}, ${cluster.fixes.length} ${cluster.fixes.length === 1 ? 'try' : 'tries'} by Tirion, none passed the Inspector.`}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
