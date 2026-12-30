import type { CodeSessionMeta } from "./ipc";

export interface SessionGroup {
  /** The workspace path, or null for sessions that never had one. */
  path: string | null;
  /** What the rail shows: the folder's own name. */
  name: string;
  sessions: CodeSessionMeta[];
}

/** A workspace's folder name, whichever separator its path uses. */
export function workspaceName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

/** The session rail grouped by workspace. Sessions arrive newest first, and
 *  so do the groups: a workspace sits where its most recent session would, and
 *  keeps its sessions in the order they came. */
export function groupSessionsByWorkspace(sessions: CodeSessionMeta[]): SessionGroup[] {
  const groups = new Map<string | null, SessionGroup>();
  for (const s of sessions) {
    const path = s.workspace || null;
    let g = groups.get(path);
    if (!g) {
      g = { path, name: path ? workspaceName(path) : "", sessions: [] };
      groups.set(path, g);
    }
    g.sessions.push(s);
  }
  return [...groups.values()];
}

/** The folders sessions were worked in, the latest first, each once. */
export function recentWorkspaces(sessions: CodeSessionMeta[], most: number): string[] {
  const seen = new Set<string>();
  for (const s of [...sessions].sort((a, b) => b.updatedAt - a.updatedAt)) {
    if (s.workspace) seen.add(s.workspace);
    if (seen.size >= most) break;
  }
  return [...seen];
}

/** Where a folder is: the path over it, the home folder as `~`. */
export function dirAbove(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  const cut = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  const above = cut > 0 ? trimmed.slice(0, cut) : trimmed.slice(0, cut + 1);
  return above.replace(/^(?:\/(?:Users|home)\/[^/]+|[A-Za-z]:\\Users\\[^\\]+)(?=[\\/]|$)/, "~");
}
