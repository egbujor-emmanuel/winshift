import { useGSAP } from '@gsap/react';
import { Component, useMemo, useRef } from 'react';
import type { ReactNode } from 'react';
import { useNight } from '../data/night';
import type { Marker } from '../data/view';
import { githubUrl } from '../lib/links';
import { hasWebGl } from '../lib/motion';
import { useNarrow } from '../lib/size';
import { GapNotice } from './GapNotice';
import { Legend } from './Legend';
import { newIntro, playIntro } from './intro';
import { NightOverlay } from './NightOverlay';
import { NightSvg } from './NightSvg';
import type { Pin } from './Projector';
import { SceneCanvas } from './SceneCanvas';
import { MARKER_LOOK, gapAt, hourTicks, lanesOf, laneZ, progressOf, repoName, riseOf, skyCss, xOf } from './sceneMath';

/** The scene wrapper clips everything inside it (hidden labels included) so nothing can widen the page: `overflow: hidden` is the fallback for `overflow: clip`. */
export const SCENE_CLASS = 'relative h-[360px] w-full overflow-hidden overflow-clip [contain:paint] min-[900px]:h-[520px]';

/** If the 3D scene throws (no usable WebGL after all), the same night is drawn as SVG. */
class SceneBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

/** PRs opened within this long of the first one share one label (one line per repo), so their links never sit on top of each other. */
const PR_GROUP_MS = 30 * 60_000;

/** The PR markers in time order, grouped by time: each group is opened within PR_GROUP_MS of its first PR, on any lane. */
export function prGroups(prs: readonly Marker[]): Marker[][] {
  const groups: Marker[][] = [];
  for (const m of [...prs].sort((a, b) => a.t - b.t)) {
    const group = groups.find((g) => m.t - g[0].t < PR_GROUP_MS);
    if (group) group.push(m);
    else groups.push([m]);
  }
  return groups;
}

/** A group's PRs per repo, numbers in order: [["json-schema", [...]], ["trash-cli", [...]]]. */
export function byRepo(group: readonly Marker[]): Array<[string, Marker[]]> {
  const repos = new Map<string, Marker[]>();
  for (const m of group) repos.set(m.repo, [...(repos.get(m.repo) ?? []), m]);
  return [...repos].map(([repo, list]) => [repo, [...list].sort((a, b) => (a.number ?? 0) - (b.number ?? 0))]);
}

/** The night, hero of the page: a three.js ward floor with a heartbeat per patient, or the same in SVG. Hidden from assistive tech: the same facts are in the sections below. */
export function NightScene() {
  const night = useNight();
  const { events, bounds, playhead, gaps, markers, reduced } = night;
  const narrow = useNarrow();
  const height = narrow ? 360 : 520;
  const lanes = useMemo(() => lanesOf(events), [events]);
  const use3d = useMemo(hasWebGl, []) && !reduced;
  const intro = useRef(newIntro(!use3d)).current;
  const invalidateRef = useRef<(() => void) | null>(null);
  const labels = useRef(new Map<string, HTMLElement>());
  const register = (key: string) => (el: HTMLElement | null) => {
    if (el) labels.current.set(key, el);
    else labels.current.delete(key);
  };

  useGSAP(
    () => {
      if (use3d) playIntro(intro, () => invalidateRef.current?.());
    },
    { dependencies: [use3d, intro] },
  );

  const ticks = useMemo(() => hourTicks(bounds), [bounds]);
  const prs = useMemo(() => prGroups(markers.filter((m) => m.kind === 'pr' && lanes.includes(m.repo))), [markers, lanes]);
  const pins = useMemo<Pin[]>(
    () => [
      ...ticks.map((tick) => ({ key: `hour-${tick.t}`, point: [xOf(bounds, tick.t), 0, 2] as const, spaced: true })),
      ...prs.map(([m]) => ({ key: `pr-${m.t}-${m.clusterId}`, point: [xOf(bounds, m.t), MARKER_LOOK.pr.height + 0.3, laneZ(lanes.indexOf(m.repo))] as const })),
    ],
    [ticks, prs, bounds, lanes],
  );

  const graphic = <NightSvg night={night} lanes={lanes} height={height} />;
  return (
    <section aria-label="The night" className={SCENE_CLASS} style={{ background: skyCss(progressOf(bounds, playhead)) }}>
      <div className="absolute inset-0" style={{ filter: gapAt(gaps, playhead) ? 'saturate(0.15)' : undefined }}>
        {use3d ? (
          <div className="h-full w-full" aria-hidden="true">
            <SceneBoundary fallback={graphic}>
              <SceneCanvas night={night} lanes={lanes} intro={intro} labels={labels} pins={pins} invalidateRef={invalidateRef} />
            </SceneBoundary>
          </div>
        ) : (
          graphic
        )}
      </div>
      {use3d && (
        <div className="pointer-events-none absolute inset-0 overflow-hidden">
          {ticks.map((tick) => (
            <div key={tick.t} ref={register(`hour-${tick.t}`)} className="absolute left-0 top-0 invisible">
              <span className="block -translate-x-1/2 text-[13px] text-slate" aria-hidden="true">{tick.label}</span>
            </div>
          ))}
          {prs.map((group) => {
            const [first] = group;
            const rise = riseOf(first, playhead);
            return (
              <div key={`${first.t}-${first.clusterId}`} ref={register(`pr-${first.t}-${first.clusterId}`)} className="absolute left-0 top-0 invisible">
                <span className="block -translate-x-1/2 -translate-y-full whitespace-nowrap text-[13px] leading-snug text-pass max-[599px]:hidden" hidden={rise <= 0} style={{ opacity: rise }}>
                  {byRepo(group).map(([repo, list]) => (
                    <span key={repo} className="block">
                      {`${repoName(repo)} ${list.length > 1 ? 'PRs' : 'PR'} `}
                      {list.map((m, index) => {
                        const link = githubUrl(m.url);
                        const text = m.number === undefined ? m.label : `#${m.number}`;
                        return (
                          <span key={m.clusterId}>
                            {index > 0 && ', '}
                            {link ? <a className="pointer-events-auto underline" href={link} rel="noreferrer">{text}</a> : text}
                          </span>
                        );
                      })}
                    </span>
                  ))}
                </span>
              </div>
            );
          })}
        </div>
      )}
      <NightOverlay />
      <Legend />
      <GapNotice />
    </section>
  );
}
