import { useFrame, useThree } from '@react-three/fiber';
import { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import type { Marker } from '../data/view';
import type { Bounds } from '../data/playback';
import type { Intro } from './intro';
import { MARKER_LOOK, riseOf, xOf } from './sceneMath';

export interface Standing {
  marker: Marker;
  z: number;
}

interface Props {
  items: Standing[];
  bounds: Bounds;
  playhead: number;
  intro: Intro;
}

const WIDTH = 0.16;

/** Every marker as a thin light column on its lane: one InstancedMesh, one draw call. Columns grow from 0 as the playhead passes. */
export function Columns({ items, bounds, playhead, intro }: Props) {
  const mesh = useRef<THREE.InstancedMesh>(null);
  const invalidate = useThree((state) => state.invalidate);
  const dummy = useMemo(() => new THREE.Object3D(), []);

  useEffect(() => {
    const instanced = mesh.current;
    if (!instanced) return;
    items.forEach(({ marker }, index) => instanced.setColorAt(index, new THREE.Color(MARKER_LOOK[marker.kind].color)));
    if (instanced.instanceColor) instanced.instanceColor.needsUpdate = true;
    invalidate();
  }, [items, invalidate]);

  useFrame(() => {
    const instanced = mesh.current;
    if (!instanced) return;
    items.forEach(({ marker, z }, index) => {
      const entered = Math.min(1, Math.max(0, intro.columns * items.length - index));
      const height = Math.max(0.0001, MARKER_LOOK[marker.kind].height * riseOf(marker, playhead) * entered);
      dummy.position.set(xOf(bounds, marker.t), height / 2, z);
      dummy.scale.set(1, height, 1);
      dummy.updateMatrix();
      instanced.setMatrixAt(index, dummy.matrix);
    });
    instanced.instanceMatrix.needsUpdate = true;
  });
  useEffect(() => invalidate(), [invalidate, playhead, items]);

  if (items.length === 0) return null;
  return (
    <instancedMesh key={items.length} ref={mesh} args={[undefined, undefined, items.length]} frustumCulled={false}>
      <boxGeometry args={[WIDTH, 1, WIDTH]} />
      <meshBasicMaterial />
    </instancedMesh>
  );
}
