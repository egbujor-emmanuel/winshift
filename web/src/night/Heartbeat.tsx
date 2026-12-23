import { useFrame, useThree } from '@react-three/fiber';
import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import { countBehind } from './ecg';
import type { Ecg } from './ecg';
import type { Intro } from './intro';
import { COLORS } from './sceneMath';

interface Props {
  ecg: Ecg;
  /** where the playhead stands along the floor */
  playheadX: number;
  /** the plug is pulled: the lane's light drops */
  dim: boolean;
  intro: Intro;
}

/** One lane's heartbeat: a faint line for the whole night, and the amber line drawn only up to the playhead. */
export function Heartbeat({ ecg, playheadX, dim, intro }: Props) {
  const invalidate = useThree((state) => state.invalidate);
  const { line, ghost } = useMemo(() => {
    const position = new THREE.BufferAttribute(ecg.positions, 3);
    const lit = new THREE.BufferGeometry();
    lit.setAttribute('position', position);
    lit.setAttribute('color', new THREE.BufferAttribute(ecg.colors, 3));
    const faint = new THREE.BufferGeometry();
    faint.setAttribute('position', position);
    const ghostLine = new THREE.Line(faint, new THREE.LineBasicMaterial({ color: COLORS.edge, transparent: true, opacity: 0, depthWrite: false }));
    const litLine = new THREE.Line(lit, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false }));
    ghostLine.renderOrder = 1;
    litLine.renderOrder = 2;
    litLine.geometry.setDrawRange(0, 0);
    return { line: litLine, ghost: ghostLine };
  }, [ecg]);

  useEffect(() => () => {
    for (const item of [line, ghost]) {
      item.geometry.dispose();
      (item.material as THREE.Material).dispose();
    }
  }, [line, ghost]);

  useFrame(() => {
    line.geometry.setDrawRange(0, countBehind(ecg.xs, playheadX * intro.beat));
    (line.material as THREE.LineBasicMaterial).opacity = dim ? 0.5 : 1;
    (ghost.material as THREE.LineBasicMaterial).opacity = intro.floor;
  });
  useEffect(() => invalidate(), [invalidate, playheadX, dim, ecg]);

  return (
    <>
      <primitive object={ghost} />
      <primitive object={line} />
    </>
  );
}
