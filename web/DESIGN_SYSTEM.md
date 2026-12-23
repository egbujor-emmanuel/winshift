# The night board: design system

Subject: a night shift on a hospital ward. The patients are open source repos, the crew are agents, and the page is the
ward's night board. Everything on it comes from the run's real events. Nothing is invented, sampled or animated without
an event behind it.

## Palette

| Token | Hex | Use |
| --- | --- | --- |
| night ink | `#0F1B2D` | the page |
| ward wall | `#16263D` | panels, 1px border `#22354F` |
| chart paper | `#EEF2F5` | patient charts, the one light surface; ink text `#13202F` |
| dawn | `#F2A93B` | the heartbeat, the playhead and the agent at work, nothing else |
| Windows fail | `#E0524A` | failing things: fills, dots, lines, the stub of a rejected check |
| Linux pass | `#4C9BE8` | passing things: fills, dots, bars, columns |
| slate | `#8DA2B8` | secondary text on dark |
| muted ink | `#5B6B7C` | secondary text on chart paper |

Three derived tones exist only because the exact palette cannot reach 4.5:1 for text in these places. They are the same hues,
moved along lightness, and used for text and links, never for fills:

| Token | Hex | Use | Contrast |
| --- | --- | --- | --- |
| fail on dark | `#EE7A72` | red text on the wall | 5.5:1 on `#16263D` |
| fail on paper | `#B42318` | painted backslashes, drive letters and "Needs a person" on chart paper | 5.8:1 on `#EEF2F5` |
| pass on paper | `#1F5FA8` | links on chart paper | 5.7:1 on `#EEF2F5` |

Text pairs (all at least 4.5:1): chart paper `#EEF2F5` on night ink and on the wall (primary text on dark), slate on ink 6.6:1 and
on the wall 5.8:1, dawn on ink 8.7:1, muted ink on chart paper 4.8:1, chart ink `#13202F` on chart paper 14:1. The exact
`#E0524A` is 4.5:1 on ink and so only ever carries large or non-text marks there.

## Type

- Text: `"Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif`. Large numbers: `"Segoe UI Variable Display"`.
- Mono, only for evidence strings, test names, paths, SHAs, run ids and the log: `"Cascadia Mono", "Cascadia Code", Consolas, ui-monospace, monospace`.
- Scale in px: 13, 15, 18, 24, 40, 64. Body 15/1.5. Numbers use `font-variant-numeric: tabular-nums`.
- No web fonts, no CDN. These are the faces Windows ships: this is a Windows tool.

## Words

Sentence case everywhere. No all-caps labels, no eyebrow labels above headings, no strings joined with middle dots, no arrows
appended to buttons or links, no exclamation marks. Name things the way a maintainer would: "Replay the night", "Open draft
PR #2", "Needs a person".

## Shape

Panels have radius 6px. Chart paper has radius 2px and a hard 1px edge `#C9D3DC`, like a clipboard sheet. Buttons have radius 4px.
The one shadow is the chart paper on the wall: `0 1px 0 #0A1422`.

## Layout

Left aligned, max width 1440px, 32px gutters; one column under 900px. Top to bottom: the night (3D scene, 520px tall, 360px
under 900px), the crew, the patients, the morning and the log, and the transport, sticky at the bottom of the viewport.

## Motion

One orchestrated moment on first load: the floor fades up, the heartbeat draws from the left to the playhead in 1.6s, then the
columns rise in order. Once, never again on scrub. Everything else answers the playhead or a click: 160 to 240ms,
`power2.out`, transform and opacity only. Under `prefers-reduced-motion: reduce` there is no Lenis, no tween, the scene is the
SVG still, and values change in place.

## One playhead

A single time, the playhead, drives every visual. Bars fill up to it, columns rise as it passes them, statuses flip from queued
to running to done, and scrubbing back un-runs them. The page state at the playhead is `stateAt(events, playhead)`.

## Components

- Focus: every control is a `button` or a link with a visible 2px dawn focus ring, offset 2px.
- Tables are real tables. Expanding a row is a button with `aria-expanded`.
- Inspector checks: four small dots in a row (cluster tests, full suite, anti-cheat, Linux). Filled Linux blue when passed, a red
  ring when failed, an empty ring when not yet run.
- A cluster's outcome: a link "Draft PR #2", "Needs a person" in red, or "Working" with a dawn dot.

## Security

Event text comes from other people's repos. It is rendered only as React children (escaped). There is no
`dangerouslySetInnerHTML` anywhere. A link is made only when its URL starts with `https://github.com/`, and carries
`rel="noreferrer"`.
