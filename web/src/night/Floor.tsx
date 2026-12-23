import { useFrame } from '@react-three/fiber';
import { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import type { Intro } from './intro';
import { COLORS, LANE_GAP, LENGTH, laneZ } from './sceneMath';

interface Props {
  laneCount: number;
  /** the x of every hour line */
  hours: number[];
  intro: Intro;
}

const MARGIN = 8;

/** The ward floor in night ink, a strip under every lane, and a faint line at every hour. */
export function Floor({ laneCount, hours, intro }: Props) {
  const lanes = Math.max(1, laneCount);
  const depth = lanes * LANE_GAP + 3;
  const centerZ = -((lanes - 1) * LANE_GAP) / 2;
  const materials = useRef<THREE.Material[]>([]);
  const keep = (material: THREE.Material | null) => {
    if (material && !materials.current.includes(material)) materials.current.push(material);
  };

  const hourLines = useMemo(() => {
    const geometry = new THREE.BufferGeometry();
    const points = hours.flatMap((x) => [x, 0.01, centerZ + depth / 2, x, 0.01, centerZ - depth / 2]);
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(points), 3));
    const material = new THREE.LineBasicMaterial({ color: COLORS.edge, transparent: true, opacity: 0 });
    return new THREE.LineSegments(geometry, material);
  }, [hours, centerZ, depth]);

  useEffect(() => () => {
    hourLines.geometry.dispose();
    (hourLines.material as THREE.Material).dispose();
  }, [hourLines]);

  useFrame(() => {
    for (const material of materials.current) material.opacity = intro.floor;
    (hourLines.material as THREE.LineBasicMaterial).opacity = intro.floor;
  });

  return (
    <group>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[LENGTH / 2, 0, centerZ]}>
        <planeGeometry args={[LENGTH + MARGIN * 2, depth]} />
        <meshBasicMaterial ref={keep} color={COLORS.ink} transparent opacity={0} />
      </mesh>
      {Array.from({ length: lanes }, (_, index) => (
        <mesh key={index} rotation={[-Math.PI / 2, 0, 0]} position={[LENGTH / 2, 0.004, laneZ(index)]}>
          <planeGeometry args={[LENGTH, LANE_GAP - 0.9]} />
          <meshBasicMaterial ref={keep} color={COLORS.wall} transparent opacity={0} />
        </mesh>
      ))}
      <primitive object={hourLines} />
    </group>
  );
}
