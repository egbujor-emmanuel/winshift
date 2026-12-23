import { useFrame, useThree } from '@react-three/fiber';
import { useEffect, useMemo } from 'react';
import type { MutableRefObject } from 'react';
import * as THREE from 'three';

/** A point in the scene that an HTML label is pinned to. */
export interface Pin {
  key: string;
  point: readonly [number, number, number];
}

interface Props {
  pins: Pin[];
  labels: MutableRefObject<Map<string, HTMLElement>>;
}

/** After each frame the labels (hour numbers, PR links) are moved to where their point is on screen. */
export function Projector({ pins, labels }: Props) {
  const invalidate = useThree((state) => state.invalidate);
  const vector = useMemo(() => new THREE.Vector3(), []);
  useEffect(() => invalidate(), [invalidate, pins]);

  useFrame(({ camera, size }) => {
    camera.updateMatrixWorld();
    for (const { key, point } of pins) {
      const el = labels.current.get(key);
      if (!el) continue;
      vector.set(point[0], point[1], point[2]).project(camera);
      const shown = vector.z < 1 && Math.abs(vector.x) < 1.02;
      el.style.transform = `translate(${(vector.x * 0.5 + 0.5) * size.width}px, ${(-vector.y * 0.5 + 0.5) * size.height}px)`;
      el.style.visibility = shown ? 'visible' : 'hidden';
    }
  });
  return null;
}
