import { Fragment } from 'react';
import { splitEvidence } from '../data/view';

/** The text with a line-break opportunity after every backslash and slash. Spaces already wrap. */
function Breakable({ text }: { text: string }) {
  return text.split(/(?<=[\\/])/).map((piece, index) => (
    <Fragment key={index}>
      {index > 0 && <wbr />}
      {piece}
    </Fragment>
  ));
}

/** Evidence in mono, with every backslash and every drive letter painted Windows red and bold. Text only, never HTML. */
export function Evidence({ text }: { text: string }) {
  return (
    <code className="mono text-[13px] break-words">
      {splitEvidence(text).map((part, index) =>
        part.kind === 'plain' ? <span key={index}><Breakable text={part.text} /></span> : <span key={index} className="font-bold text-fail-on-paper"><Breakable text={part.text} /></span>,
      )}
    </code>
  );
}
