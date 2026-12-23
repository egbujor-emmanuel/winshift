import { Canvas, useThree } from '@react-three/fiber';
import { useEffect, useMemo } from 'react';
import type { MutableRefObject } from 'react';
import type { Night } from '../data/night';
import { CameraRig } from './CameraRig';
import { Columns } from './Columns';
import { buildEcg } from './ecg';
import { Floor } from './Floor';
import { Heartbeat } from './Heartbeat';
import type { Intro } from './intro';
import { Projector } from './Projector';
import type { Pin } from './Projector';
import { gapAt, hourTicks, laneZ, xOf } from './sceneMath';

interface Props {
  night: Night;
  lanes: string[];
  intro: Intro;
  labels: MutableRefObject<Map<string, HTMLElement>>;
  pins: Pin[];
  invalidateRef: MutableRefObject<(() => void) | null>;
}

/** Lets the intro tween ask for a frame: the canvas renders on demand. */
function Bridge({ invalidateRef }: { invalidateRef: MutableRefObject<(() => void) | null> }) {
  const invalidate = useThree((state) => state.invalidate);
  useEffect(() => {
    invalidateRef.current = invalidate;
    return () => {
      invalidateRef.current = null;
    };
  }, [invalidate, invalidateRef]);
  return null;
}

/** The three.js scene: a ward floor, a heartbeat per patient lane, and light columns for what happened. */
export function SceneCanvas({ night, lanes, intro, labels, pins, invalidateRef }: Props) {
  const { bounds, playhead, markers, beats, gaps } = night;
  const playheadX = xOf(bounds, playhead);
  const ecgs = useMemo(
    () => lanes.map((repo, index) => buildEcg(beats.filter((b) => b.repo === repo || b.repo === ''), gaps, bounds, laneZ(index))),
    [lanes, beats, gaps, bounds],
  );
  const standing = useMemo(
    () => markers.flatMap((marker) => (lanes.includes(marker.repo) ? [{ marker, z: laneZ(lanes.indexOf(marker.repo)) }] : [])),
    [markers, lanes],
  );
  const workEndX = useMemo(() => (standing.length === 0 ? undefined : Math.max(...standing.map(({ marker }) => xOf(bounds, marker.t)))), [standing, bounds]);
  const hours = useMemo(() => hourTicks(bounds).map((tick) => xOf(bounds, tick.t)), [bounds]);
  const dim = gapAt(gaps, playhead) !== undefined;

  return (
    <Canvas frameloop="demand" dpr={[1, 2]} camera={{ fov: 38, near: 0.1, far: 400, position: [playheadX - 24, 3.2, 8.5] }} gl={{ alpha: true, antialias: true }}>
      <Bridge invalidateRef={invalidateRef} />
      <Floor laneCount={lanes.length} hours={hours} intro={intro} />
      {ecgs.map((ecg, index) => (
        <Heartbeat key={lanes[index]} ecg={ecg} playheadX={playheadX} dim={dim} intro={intro} />
      ))}
      <Columns items={standing} bounds={bounds} playhead={playhead} intro={intro} />
      <CameraRig playheadX={playheadX} workEndX={workEndX} />
      <Projector pins={pins} labels={labels} playheadX={playheadX} />
    </Canvas>
  );
}
