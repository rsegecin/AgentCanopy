import { parse } from 'node:path';
import type { ProtectedEdits } from '../../../shared';

const PROTECTED_DIRECTORIES = new Set(['.git', '.vscode', '.claude', '.husky', '.devcontainer']);
const PROTECTED_FILES = new Set(['.mcp.json', '.npmrc', '.netrc', '.env', '.gitattributes']);

/**
 * The lower-case segments of a relative path, `/` or `\` separated, with trailing dots and spaces
 * removed and empty segments dropped. `colon` when a segment has one (an alternate data stream, a
 * drive letter): such a path is protected whatever its name.
 */
function segmentsOf(relPath: string): string[] | 'colon' {
  const segments: string[] = [];
  for (const raw of relPath.toLowerCase().split(/[\\/]/)) {
    if (raw.includes(':')) return 'colon';
    const segment = raw.replace(/[. ]+$/, '');
    if (segment !== '') segments.push(segment);
  }
  return segments;
}

const isEnvFile = (name: string | undefined): boolean =>
  name !== undefined && (name === '.env' || name.startsWith('.env.'));

/**
 * True for files that configure the editor, Claude Code, git or the build, or that hold secrets:
 * a change to them can run code or approve things later, so every edit asks. `.gitattributes` is
 * one: it selects diff and filter drivers that git's system configuration defines (Git for Windows
 * defines `astextplain` and `git-lfs`), so an unprompted edit followed by an allowed read-only
 * `git diff` would make git run them on files the agent chose. `relPath` is relative to the
 * workspace folder and uses forward slashes (a backslash also separates). Case is ignored. Directory
 * names count at any depth, so `packages/x/.vscode/tasks.json` is protected too.
 *
 * Windows ignores trailing dots and spaces in a name, so `.git./hooks` is `.git/hooks`: they are
 * removed before the check. A segment with a colon (an alternate data stream, a drive letter) is
 * protected whatever its name.
 */
export function isProtectedPath(relPath: string): boolean {
  const segments = segmentsOf(relPath);
  if (segments === 'colon') return true;
  const last = segments.length - 1;
  for (let i = 0; i <= last; i += 1) {
    const segment = segments[i] as string;
    if (PROTECTED_DIRECTORIES.has(segment)) return true;
    if (segment === '.github' && segments[i + 1] === 'workflows') return true;
  }
  const name = segments[last];
  if (name === undefined) return false;
  return PROTECTED_FILES.has(name) || name.startsWith('.env.');
}

/**
 * True when an edit to `relPath`, inside the workspace folder, asks as a protected file under
 * `agentCanopy.agent.protectedEdits`. `all` is `isProtectedPath`. `git-env` keeps what review and
 * checkpoints cannot show or undo: anything below a `.git` at any depth (it is not tracked, and a
 * hook there runs at the next git command) and `.env` / `.env.*` (checkpoints never store them).
 * `none` asks for nothing. A segment with a colon asks under every value: it is a spelling the other
 * checks cannot judge. Outside the folder the full list applies (`isProtectedAbsolutePath`).
 */
export function editAsksInFolder(relPath: string, setting: ProtectedEdits): boolean {
  const segments = segmentsOf(relPath);
  if (segments === 'colon') return true;
  switch (setting) {
    case 'all':
      return isProtectedPath(relPath);
    case 'git-env':
      return segments.includes('.git') || isEnvFile(segments[segments.length - 1]);
    case 'none':
      return false;
  }
}

/**
 * `isProtectedPath` for the real, absolute path of a file or directory outside the workspace folder.
 * The root (a drive, `/`, a share) is left out, since its colon is not a stream; every segment after
 * it counts, so a path anywhere below a `.git` or a `.claude` is protected whichever directory was
 * allowed.
 */
export function isProtectedAbsolutePath(real: string): boolean {
  return isProtectedPath(real.slice(parse(real).root.length));
}
