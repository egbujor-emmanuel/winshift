import { useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';

/** True while the viewport is narrower than `px` wide. */
export function useBelow(px: number): boolean {
  const query = `(max-width: ${px - 1}px)`;
  const [below, setBelow] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const list = window.matchMedia(query);
    const onChange = () => setBelow(list.matches);
    onChange();
    list.addEventListener('change', onChange);
    return () => list.removeEventListener('change', onChange);
  }, [query]);
  return below;
}

/** True under 900px wide, where the page is one column. */
export const useNarrow = (): boolean => useBelow(900);

/** The width of an element, kept up to date. */
export function useElementWidth<T extends HTMLElement | SVGElement>(): [RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.round(entry.contentRect.width)));
    observer.observe(el);
    setWidth(Math.round(el.getBoundingClientRect().width));
    return () => observer.disconnect();
  }, []);
  return [ref, width];
}
