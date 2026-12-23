import gsap from 'gsap';
import { useEffect, useRef, useState } from 'react';
import type { Mode } from './source';
import { initialPlayhead } from './view';

export const SPEEDS = [60, 240, 600] as const;
export type Speed = (typeof SPEEDS)[number];

export interface Bounds {
  start: number;
  end: number;
}

export interface Playback {
  playhead: number;
  playing: boolean;
  speed: Speed;
  /** Live mode only: the playhead sits at the newest event. */
  following: boolean;
  toggle(): void;
  seek(t: number): void;
  setSpeed(speed: Speed): void;
  backToNow(): void;
  /** Start again from the beginning of the night at 240x. */
  replay(): void;
}

const MAX_STEP_MS = 100;
const PUBLISH_MS = 33;
const AT_END_MS = 1000;

/** The one playhead that drives every visual: a time in the night, moved by the clock, the rail or the keyboard. */
export function usePlayback(bounds: Bounds, mode: Mode): Playback {
  const live = mode === 'live';
  const autoplay = useRef(new URLSearchParams(window.location.search).has('autoplay')).current;
  const [time, setTime] = useState(() => initialPlayhead(mode, bounds, autoplay));
  const [playing, setPlaying] = useState(() => !live && autoplay);
  const [speed, setSpeed] = useState<Speed>(240);
  const [following, setFollowing] = useState(true);
  const clock = useRef(time);
  const seen = useRef(bounds);
  const follows = live && following;

  useEffect(() => {
    const before = seen.current;
    seen.current = bounds;
    if (before === bounds || (live && before.start === bounds.start)) return;
    const at = initialPlayhead(mode, bounds, autoplay);
    clock.current = at;
    setTime(at);
  }, [bounds, mode, live, autoplay]);

  useEffect(() => {
    if (!playing || follows) return undefined;
    let sincePublish = 0;
    const tick = (_t: number, delta: number) => {
      const step = Math.min(delta, MAX_STEP_MS);
      clock.current = Math.min(bounds.end, clock.current + step * speed);
      sincePublish += step;
      const done = clock.current >= bounds.end;
      if (sincePublish >= PUBLISH_MS || done) {
        sincePublish = 0;
        setTime(clock.current);
      }
      if (done) {
        setPlaying(false);
        if (live) setFollowing(true);
      }
    };
    gsap.ticker.add(tick);
    return () => gsap.ticker.remove(tick);
  }, [playing, follows, speed, live, bounds.end]);

  const seek = (t: number) => {
    const at = Math.min(bounds.end, Math.max(bounds.start, t));
    clock.current = at;
    setTime(at);
    if (live) {
      setFollowing(bounds.end - at < AT_END_MS);
      setPlaying(false);
    }
  };
  const toggle = () => {
    if (follows) return;
    if (playing) setTime(clock.current);
    else if (clock.current >= bounds.end) seek(bounds.start);
    setPlaying(!playing);
  };
  const replay = () => {
    seek(bounds.start);
    setSpeed(240);
    setPlaying(true);
  };
  const backToNow = () => {
    setFollowing(true);
    setPlaying(false);
  };

  return { playhead: follows ? bounds.end : Math.min(time, bounds.end), playing: playing || follows, speed, following: follows, toggle, seek, setSpeed, backToNow, replay };
}
