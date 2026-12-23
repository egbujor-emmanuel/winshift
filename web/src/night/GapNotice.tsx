import { useNight } from '../data/night';
import { gapSentences } from '../data/view';
import { noticeAt } from './sceneMath';

/** When the plug was pulled: when it stopped and for how long, then what the night kept. All from the gap's real times and step ids. */
export function GapNotice() {
  const { gaps, playhead } = useNight();
  const gap = noticeAt(gaps, playhead);
  if (!gap) return null;
  const { stopped, resumed } = gapSentences(gap);
  return (
    <div role="status" className="wall absolute bottom-12 left-4 max-w-[34rem] px-4 py-3 min-[900px]:left-8">
      <p className="text-[15px] font-semibold text-fail-on-dark">{stopped}</p>
      {playhead >= gap.to && <p className="text-[15px] text-paper">{resumed}</p>}
    </div>
  );
}
