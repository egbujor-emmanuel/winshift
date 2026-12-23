import { splitEvidence } from '../data/view';

/** Evidence in mono, with every backslash and every drive letter painted Windows red and bold. Text only, never HTML. */
export function Evidence({ text }: { text: string }) {
  return (
    <code className="mono break-all text-[13px]">
      {splitEvidence(text).map((part, index) =>
        part.kind === 'plain' ? <span key={index}>{part.text}</span> : <span key={index} className="font-bold text-fail-on-paper">{part.text}</span>,
      )}
    </code>
  );
}
