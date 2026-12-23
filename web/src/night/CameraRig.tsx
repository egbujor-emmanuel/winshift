import { useGSAP } from '@gsap/react';
import { useThree } from '@react-three/fiber';
import gsap from 'gsap';
import { useRef } from 'react';
import { EASE, useReducedMotion } from '../lib/motion';

const OFFSET = { x: -24, y: 3.2, z: 8.5 } as const;
const LOOK_Y = 0.5;
const LOOK_Z = -2;
/** Half the height the camera sees at the playhead, in scene units: about 26 away at a 38 degree field of view. */
const HALF_HEIGHT = 9;

interface Props {
  /** where the playhead stands along the floor */
  playheadX: number;
  /** where the last thing happened along the floor: once the playhead is past it, the camera stays on the work */
  workEndX?: number;
}

/** Scene units of floor kept in view past the last thing that happened. */
const WORK_MARGIN = 2;

/** Where the camera follows: the playhead, but never past the last thing that happened (the idle hours are an empty floor). */
export function focusOf(playheadX: number, workEndX?: number): number {
  return workEndX === undefined ? playheadX : Math.min(playheadX, workEndX + WORK_MARGIN);
}

/**
 * The camera sits low and in front, looking along the night at about 20 degrees, and dollies to keep the playhead a
 * third in from the right; once the work is over it stays on the last of it. It is placed at once on mount and on every resize; only later playhead moves are tweened,
 * and never under reduced motion.
 */
export function CameraRig({ playheadX, workEndX }: Props) {
  const focus = focusOf(playheadX, workEndX);
  const { camera, invalidate, size } = useThree();
  const reduced = useReducedMotion();
  const target = useRef({ x: focusOf(playheadX, workEndX) });
  const placedFor = useRef('');
  const sizeKey = `${size.width}x${size.height}`;
  const aspect = size.width / Math.max(1, size.height);
  const ahead = (HALF_HEIGHT * aspect) / 3;

  useGSAP(
    () => {
      const place = () => {
        camera.position.set(target.current.x + OFFSET.x, OFFSET.y, OFFSET.z);
        camera.lookAt(target.current.x, LOOK_Y, LOOK_Z);
        invalidate();
      };
      if (reduced || placedFor.current !== sizeKey) {
        placedFor.current = sizeKey;
        gsap.killTweensOf(target.current);
        target.current.x = focus - ahead;
        place();
        return;
      }
      gsap.to(target.current, { x: focus - ahead, duration: 0.24, ease: EASE, onUpdate: place, overwrite: true });
    },
    { dependencies: [focus, ahead, camera, invalidate, sizeKey, reduced] },
  );
  return null;
}
