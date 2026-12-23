import { useGSAP } from '@gsap/react';
import gsap from 'gsap';
import { useRef } from 'react';
import { EASE } from '../lib/motion';

const format = new Intl.NumberFormat('en-US');

interface Props {
  /** null while the number is not known yet */
  value: number | null;
  reduced: boolean;
}

/** A number that counts up once, when the playhead first reaches it; afterwards it changes in place. */
export function CountUp({ value, reduced }: Props) {
  const ref = useRef<HTMLSpanElement>(null);
  const counted = useRef(false);
  const shown = useRef({ n: 0 });

  useGSAP(
    () => {
      const el = ref.current;
      if (!el) return;
      const paint = () => {
        el.textContent = format.format(Math.round(shown.current.n));
      };
      if (value === null) {
        el.textContent = '–';
      } else if (reduced || counted.current || value === 0) {
        shown.current.n = value;
        counted.current = counted.current || value > 0;
        paint();
      } else {
        counted.current = true;
        gsap.to(shown.current, { n: value, duration: 0.9, ease: EASE, onUpdate: paint, overwrite: true });
      }
    },
    { dependencies: [value, reduced] },
  );

  return <span ref={ref} />;
}
