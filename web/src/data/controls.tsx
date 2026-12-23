import { createContext, useContext, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { Playback } from './playback';
import type { Source } from './source';
import { openedMessage, parseEventsText } from './view';

const MAX_FILE_BYTES = 64 * 1024 * 1024;

export interface Opened {
  ok: boolean;
  message: string;
}

/** What the visitor can do: move the playhead, and open their own night. */
export interface Controls {
  playback: Playback;
  openFile(file: File): void;
  /** The sentence after a file was opened, or why it could not be. */
  opened: Opened | null;
}

const ControlsContext = createContext<Controls | null>(null);

export function useControls(): Controls {
  const controls = useContext(ControlsContext);
  if (!controls) throw new Error('useControls needs a ControlsProvider');
  return controls;
}

export function ControlsProvider({ value, children }: { value: Controls; children: ReactNode }) {
  return <ControlsContext.Provider value={value}>{children}</ControlsContext.Provider>;
}

/** Read a WinShift `events.jsonl` in the browser with `File.text()`; nothing is sent anywhere. */
export function useOpenNight(source: Source): { opened: Opened | null; openFile(file: File): void } {
  const [opened, setOpened] = useState<Opened | null>(null);
  const open = useRef(source.open);
  open.current = source.open;

  const openFile = (file: File) => {
    if (file.size > MAX_FILE_BYTES) {
      setOpened({ ok: false, message: `${file.name} is larger than 64 MB. Pick runs/<date>/events.jsonl from a WinShift work folder.` });
      return;
    }
    file
      .text()
      .then((text) => {
        const parsed = parseEventsText(text);
        const result = openedMessage(file.name, parsed);
        setOpened(result);
        if (result.ok) open.current(parsed.events);
      })
      .catch(() => setOpened({ ok: false, message: `${file.name} could not be read.` }));
  };

  const handler = useRef(openFile);
  handler.current = openFile;
  useEffect(() => {
    const over = (event: DragEvent) => event.preventDefault();
    const drop = (event: DragEvent) => {
      event.preventDefault();
      const file = event.dataTransfer?.files[0];
      if (file) handler.current(file);
    };
    window.addEventListener('dragover', over);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragover', over);
      window.removeEventListener('drop', drop);
    };
  }, []);
  return { opened, openFile };
}
