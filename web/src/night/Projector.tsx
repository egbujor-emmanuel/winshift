import { useFrame, useThree } from '@react-three/fiber';
import { useEffect, useMemo } from 'react';
import type { MutableRefObject } from 'react';
import * as THREE from 'three';
import { spacedKeys } from './spacing';
import type { Spot } from './spacing';

/** A point in the scene that an HTML label is pinned to. `spaced` labels (the hours) thin out where they crowd. */
export interface Pin {
  key: string;
  point: readonly [number, number, number];
  spaced?: boolean;
}

interface Props {
  pins: Pin[];
  labels: MutableRefObject<Map<string, HTMLElement>>;
  /** where the playhead stands along the floor: spaced labels are chosen walking outward from it */
  playheadX: number;
}

/** No two hour labels closer than this on screen. */
const LABEL_GAP_PX = 64;

/** After each frame the labels (hour numbers, PR links) are moved to where their point is on screen. */
export function Projector({ pins, labels, playheadX }: Props) {
  const invalidate = useThree((state) => state.invalidate);
  const vector = useMemo(() => new THREE.Vector3(), []);
  useEffect(() => invalidate(), [invalidate, pins, playheadX]);

  useFrame(({ camera, size }) => {
    camera.updateMatrixWorld();
    const visible = new Map<string, boolean>();
    const spots: Spot[] = [];
    for (const { key, point, spaced } of pins) {
      const el = labels.current.get(key);
      if (!el) continue;
      vector.set(point[0], point[1], point[2]).project(camera);
      const x = (vector.x * 0.5 + 0.5) * size.width;
      const y = (-vector.y * 0.5 + 0.5) * size.height;
      const shown = vector.z < 1 && x >= 0 && x <= size.width;
      el.style.transform = `translate(${x}px, ${y}px)`;
      el.style.display = shown ? '' : 'none';
      visible.set(key, shown);
      if (spaced && shown) spots.push({ key, x, y, along: point[0] - playheadX });
    }
    const drawn = spacedKeys(spots, LABEL_GAP_PX);
    for (const { key, spaced } of pins) {
      const el = labels.current.get(key);
      if (el) el.style.visibility = visible.get(key) && (!spaced || drawn.has(key)) ? 'visible' : 'hidden';
    }
  });
  return null;
}
