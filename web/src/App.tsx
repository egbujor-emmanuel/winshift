import { useGSAP } from '@gsap/react';
import gsap from 'gsap';
import { useMemo } from 'react';
import { ControlsProvider, useOpenNight } from './data/controls';
import { NightProvider, useNightModel } from './data/night';
import { usePlayback } from './data/playback';
import { useSource } from './data/source';
import { nightBounds } from './data/view';
import { CrewLanes } from './crew/CrewLanes';
import { useReducedMotion } from './lib/motion';
import { useSmoothScroll } from './lib/smooth';
import { Morning } from './morning/Morning';
import { NightLog } from './morning/NightLog';
import { PhoneHeadline } from './night/NightOverlay';
import { NightScene } from './night/NightScene';
import { Patients } from './patients/Patients';
import { Transport } from './transport/Transport';

gsap.registerPlugin(useGSAP);

/** The night board: the night, the crew, the patients, the morning and the log, with the transport sticky at the bottom. One playhead drives all of it. */
export function App() {
  const reduced = useReducedMotion();
  useSmoothScroll(reduced);
  const source = useSource();
  const { openFile, opened } = useOpenNight(source);
  const bounds = useMemo(() => nightBounds(source.events), [source.events]);
  const playback = usePlayback(bounds, source.mode);
  const night = useNightModel(source.events, source.mode, reduced, playback.playhead);

  return (
    <NightProvider value={night}>
      <ControlsProvider value={{ playback, openFile, opened }}>
        <header>
          <NightScene />
          <PhoneHeadline />
        </header>
        <main className="mx-auto flex w-full flex-col gap-10 py-8 max-[899px]:pb-28">
          {source.problem && <p role="alert" className="mx-auto w-full max-w-[1440px] px-4 text-[15px] text-fail-on-dark min-[900px]:px-8">{source.problem}</p>}
          {source.events.length === 0 && !source.problem && (
            <p className="mx-auto w-full max-w-[1440px] px-4 text-[15px] text-slate min-[900px]:px-8">
              {source.mode === 'live' ? 'Waiting for the night to start. The first event will appear here.' : 'This night has no events.'}
            </p>
          )}
          <CrewLanes />
          <Patients />
          <Morning />
          <NightLog />
        </main>
        <Transport />
      </ControlsProvider>
    </NightProvider>
  );
}
