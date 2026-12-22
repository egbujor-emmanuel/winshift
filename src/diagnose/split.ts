/** Cap a cluster at 15 failing tests: a bigger one is split by test file, in sorted order, so a Tirion session stays small. */
import type { ClassifiedFailure } from '../intake/run.ts';

export const MAX_CLUSTER_TESTS = 15;

export interface Part {
  failures: ClassifiedFailure[];
  knockOn: ClassifiedFailure[];
}

function emptyPart(): Part {
  return { failures: [], knockOn: [] };
}

/**
 * `failures` and `knockOn` must already be sorted by file and title. A file stays whole while it fits in a part; a
 * file with more tests than the cap is cut. A knock-on rides with the part that holds a failure of its file, else
 * with the first part.
 */
export function splitParts(failures: readonly ClassifiedFailure[], knockOn: readonly ClassifiedFailure[], max = MAX_CLUSTER_TESTS): Part[] {
  const parts: Part[] = [emptyPart()];
  let current = parts[0] as Part;
  let lastFile: string | undefined;
  for (const failure of failures) {
    if (failure.file !== lastFile) {
      lastFile = failure.file;
      const size = failures.filter((other) => other.file === failure.file).length;
      if (current.failures.length > 0 && current.failures.length + size > max) {
        current = emptyPart();
        parts.push(current);
      }
    }
    if (current.failures.length >= max) {
      current = emptyPart();
      parts.push(current);
    }
    current.failures.push(failure);
  }
  for (const other of knockOn) {
    const owner = other.file === '' ? undefined : parts.find((part) => part.failures.some((failure) => failure.file === other.file));
    (owner ?? (parts[0] as Part)).knockOn.push(other);
  }
  return parts;
}
