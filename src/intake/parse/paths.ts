/**
 * Turn the file names reporters print into project-relative paths with forward
 * slashes, so a test has the same id on Windows and Linux.
 * Pure string handling: the result does not depend on the platform running it.
 */
const DRIVE_PATH = /^[A-Za-z]:\//;

function decode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** `file:///C:/a/b` -> `C:/a/b`, `file:///home/a` -> `/home/a`. */
function fromFileUrl(text: string): string {
  if (!text.startsWith('file://')) return text;
  const path = decode(text.slice('file://'.length));
  const trimmed = path.startsWith('/') ? path : `/${path}`;
  return DRIVE_PATH.test(trimmed.slice(1)) ? trimmed.slice(1) : trimmed;
}

/** Forward slashes, no trailing slash, no `file://` prefix. */
export function normalizeSlashes(text: string): string {
  const slashed = fromFileUrl(text).replaceAll('\\', '/');
  return slashed.length > 1 && slashed.endsWith('/') ? slashed.slice(0, -1) : slashed;
}

/** Drop a trailing `:line` or `:line:col` that reporters append to a location. */
export function stripLineColumn(text: string): string {
  let end = text.length;
  for (let n = 0; n < 2; n++) {
    let i = end;
    while (i > 0 && text.charCodeAt(i - 1) >= 0x30 && text.charCodeAt(i - 1) <= 0x39) i--;
    if (i === end || i === 0 || text[i - 1] !== ':') break;
    end = i - 1;
  }
  return text.slice(0, end);
}

/**
 * `file` relative to `projectDir`. Paths outside the project, or relative
 * paths that are already project-relative, keep their normalised form.
 * Drive letters compare case-insensitively (Windows paths).
 */
export function relativeToProject(file: string, projectDir: string): string {
  const path = normalizeSlashes(file);
  const root = normalizeSlashes(projectDir);
  const windows = DRIVE_PATH.test(root);
  const left = windows ? path.toLowerCase() : path;
  const right = windows ? root.toLowerCase() : root;
  if (left === right) return '';
  if (left.startsWith(`${right}/`)) return path.slice(root.length + 1);
  return path.startsWith('./') ? path.slice(2) : path;
}
