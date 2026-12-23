import { MARKER_LOOK } from './sceneMath';
import type { MarkerKind } from '../data/view';

/** What each colour of column stands for, in the order a cluster meets them. */
const ENTRIES: ReadonlyArray<[MarkerKind, string]> = [
  ['cluster', 'cluster found'],
  ['fix', 'Tirion fixed'],
  ['accepted', 'Inspector accepted'],
  ['pr', 'draft PR'],
  ['needs-person', 'needs a person'],
];

/** The key to the columns, bottom right of the night. Decorative for screen readers: the sections below say the same in words. */
export function Legend() {
  return (
    <ul aria-hidden="true" className="pointer-events-none absolute bottom-3 right-4 m-0 flex max-w-[60%] list-none flex-wrap justify-end gap-x-3 gap-y-1 p-0 text-[13px] text-slate min-[900px]:right-8">
      {ENTRIES.map(([kind, label]) => (
        <li key={kind} className="inline-flex items-center gap-1.5">
          <span className="inline-block h-3 w-1.5 rounded-[1px]" style={{ background: MARKER_LOOK[kind].color }} />
          {label}
        </li>
      ))}
    </ul>
  );
}
