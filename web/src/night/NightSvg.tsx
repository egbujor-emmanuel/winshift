import { useMemo } from 'react';
import type { Night } from '../data/night';
import { useElementWidth } from '../lib/size';
import { githubUrl } from '../lib/links';
import { BASE, buildEcg, countBehind } from './ecg';
import { COLORS, LENGTH, MARKER_LOOK, hourTicks, repoName, riseOf, xOf } from './sceneMath';

interface Props {
  night: Night;
  lanes: string[];
  height: number;
}

const TOP = 120;
const BOTTOM = 44;

/** The same lanes, heartbeat and markers as the 3D scene, in SVG: for reduced motion and for a browser with no WebGL. */
export function NightSvg({ night, lanes, height }: Props) {
  const [ref, width] = useElementWidth<HTMLDivElement>();
  const { bounds, playhead, beats, gaps, markers } = night;
  const side = width < 600 ? 16 : 32;
  const inner = Math.max(1, width - side * 2);
  const laneH = Math.min(130, Math.max(60, (height - TOP - BOTTOM) / Math.max(1, lanes.length)));
  const px = (sceneX: number) => side + (sceneX / LENGTH) * inner;
  const baseline = (index: number) => TOP + laneH * (index + 0.75);
  const playheadX = xOf(bounds, playhead);

  const traces = useMemo(
    () => lanes.map((repo, index) => buildEcg(beats.filter((b) => b.repo === repo || b.repo === ''), gaps, bounds, index)),
    [lanes, beats, gaps, bounds],
  );

  return (
    <div ref={ref} className="h-full w-full">
      {width > 0 && (
        <svg width={width} height={height} role="group" aria-label="The night, one lane for each patient" className="block">
          {hourTicks(bounds).map((tick) => (
            <g key={tick.t}>
              <line x1={px(xOf(bounds, tick.t))} x2={px(xOf(bounds, tick.t))} y1={TOP - 24} y2={height - BOTTOM + 8} stroke={COLORS.edge} />
              <text x={px(xOf(bounds, tick.t)) + 4} y={height - 16} fill={COLORS.slate} fontSize={13}>{tick.label}</text>
            </g>
          ))}
          {lanes.map((repo, index) => {
            const y = baseline(index);
            const ecg = traces[index];
            const shown = countBehind(ecg.xs, playheadX);
            const scale = laneH * 0.28;
            const points = Array.from({ length: shown }, (_, i) => `${px(ecg.xs[i]).toFixed(1)},${(y - (ecg.positions[i * 3 + 1] - BASE) * scale).toFixed(1)}`).join(' ');
            return (
              <g key={repo}>
                <rect x={side} y={y - laneH * 0.7} width={inner} height={laneH * 0.9} fill={COLORS.wall} opacity={0.7} />
                <text x={side + 8} y={y - laneH * 0.7 + 18} fill={COLORS.slate} fontSize={13}>{repoName(repo)}</text>
                <polyline points={points} fill="none" stroke={COLORS.dawn} strokeWidth={1.5} />
                {gaps.filter((g) => playheadX > xOf(bounds, g.from)).map((g) => (
                  <line key={g.from} x1={px(xOf(bounds, g.from))} x2={px(Math.min(xOf(bounds, g.to), playheadX))} y1={y} y2={y} stroke={COLORS.fail} strokeWidth={2} />
                ))}
                {markers.filter((m) => m.repo === repo).map((m) => {
                  const rise = riseOf(m, playhead);
                  const high = MARKER_LOOK[m.kind].height * laneH * 0.2 * rise;
                  const x = px(xOf(bounds, m.t));
                  const link = m.kind === 'pr' ? githubUrl(m.url) : undefined;
                  return (
                    <g key={`${m.t}-${m.kind}-${m.clusterId}`}>
                      <rect x={x - 1.5} y={y - high} width={3} height={high} fill={MARKER_LOOK[m.kind].color} />
                      {m.kind === 'pr' && rise > 0 && (link ? <a href={link} rel="noreferrer"><text x={x + 5} y={y - high - 4} fill={COLORS.pass} fontSize={13} textDecoration="underline">{m.label}</text></a> : <text x={x + 5} y={y - high - 4} fill={COLORS.pass} fontSize={13}>{m.label}</text>)}
                    </g>
                  );
                })}
              </g>
            );
          })}
          <line x1={px(playheadX)} x2={px(playheadX)} y1={TOP - 24} y2={height - BOTTOM + 8} stroke={COLORS.dawn} strokeWidth={2} />
        </svg>
      )}
    </div>
  );
}
