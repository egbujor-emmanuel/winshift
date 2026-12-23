import { useGSAP } from '@gsap/react';
import { Component, useMemo, useRef } from 'react';
import type { ReactNode } from 'react';
import { useNight } from '../data/night';
import { githubUrl } from '../lib/links';
import { hasWebGl } from '../lib/motion';
import { useNarrow } from '../lib/size';
import { GapNotice } from './GapNotice';
import { newIntro, playIntro } from './intro';
import { NightOverlay } from './NightOverlay';
import { NightSvg } from './NightSvg';
import type { Pin } from './Projector';
import { SceneCanvas } from './SceneCanvas';
import { MARKER_LOOK, gapAt, hourTicks, lanesOf, laneZ, progressOf, riseOf, skyCss, xOf } from './sceneMath';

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
  const prs = useMemo(() => markers.filter((m) => m.kind === 'pr' && lanes.includes(m.repo)), [markers, lanes]);
  const pins = useMemo<Pin[]>(
    () => [
      ...ticks.map((tick) => ({ key: `hour-${tick.t}`, point: [xOf(bounds, tick.t), 0, 2] as const, spaced: true })),
      ...prs.map((m) => ({ key: `pr-${m.t}-${m.clusterId}`, point: [xOf(bounds, m.t), MARKER_LOOK.pr.height + 0.3, laneZ(lanes.indexOf(m.repo))] as const })),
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
          {prs.map((m) => {
            const link = githubUrl(m.url);
            const rise = riseOf(m, playhead);
            return (
              <div key={`${m.t}-${m.clusterId}`} ref={register(`pr-${m.t}-${m.clusterId}`)} className="absolute left-0 top-0 invisible">
                <span className="block -translate-x-1/2 -translate-y-full text-[13px] text-pass" hidden={rise <= 0} style={{ opacity: rise }}>
                  {link ? <a className="pointer-events-auto underline" href={link} rel="noreferrer">{m.label}</a> : m.label}
                </span>
              </div>
            );
          })}
        </div>
      )}
      <NightOverlay />
      <GapNotice />
    </section>
  );
}
