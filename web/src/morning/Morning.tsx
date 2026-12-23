import { useNight } from '../data/night';
import { CAUSE_LABELS, morningSentence } from '../data/view';
import { githubUrl } from '../lib/links';

/** At the end of the night: how many fixes wait for review, and a list of the draft PRs. */
export function Morning() {
  const { state } = useNight();
  if (state.night?.endedAt === undefined) return null;
  const rows = state.patients.flatMap((patient) =>
    patient.clusters.flatMap((cluster) => (cluster.pr ? [{ patient, cluster, pr: cluster.pr }] : [])),
  );
  return (
    <section aria-labelledby="morning-heading" className="mx-auto w-full max-w-[1440px] px-4 min-[900px]:px-8">
      <h2 id="morning-heading" className="sr-only">The morning</h2>
      <p className="display max-w-[40ch] text-[24px] font-semibold leading-snug">{morningSentence(state.totals)}</p>
      {rows.length > 0 && (
        <ul className="m-0 mt-3 list-none p-0 text-[15px]">
          {rows.map(({ patient, cluster, pr }) => {
            const href = githubUrl(pr.url);
            const name = `${patient.repo.split('/')[1] ?? patient.repo} #${pr.number}`;
            const cause = (CAUSE_LABELS[cluster.cls] ?? cluster.cls).toLowerCase();
            return (
              <li key={`${patient.repo}-${pr.number}`} className="py-0.5">
                {href ? <a className="underline" href={href} rel="noreferrer">{name}</a> : name}
                {`, ${cause}, ${cluster.testCount} ${cluster.testCount === 1 ? 'test' : 'tests'}`}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
