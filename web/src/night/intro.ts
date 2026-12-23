import gsap from 'gsap';
import { EASE } from '../lib/motion';

/** How far the one orchestrated moment has come, each part 0 to 1. Plain numbers a tween writes and the scene reads. */
export interface Intro {
  floor: number;
  beat: number;
  columns: number;
}

export const newIntro = (done: boolean): Intro => ({ floor: done ? 1 : 0, beat: done ? 1 : 0, columns: done ? 1 : 0 });

/** The floor fades up, the heartbeat draws to the playhead in 1.6 s, then the columns rise in order. Once. */
export function playIntro(intro: Intro, onUpdate: () => void): gsap.core.Timeline {
  return gsap
    .timeline({ onUpdate })
    .to(intro, { floor: 1, duration: 0.6, ease: EASE })
    .to(intro, { beat: 1, duration: 1.6, ease: EASE })
    .to(intro, { columns: 1, duration: 0.8, ease: EASE }, '>-0.2');
}
