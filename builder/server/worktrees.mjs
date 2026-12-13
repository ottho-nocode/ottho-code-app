// Copies de travail du développement en parallèle (/new-feature) : une par feature, dans
// .claude/worktrees/US-XX-slug, sur sa branche feature/US-XX-slug. Chacune porte les livrables
// à jour de SA feature (spec, maquettes, plan, rapports) : le Builder les lit là, avec des chemins
// relatifs au projet (« .claude/worktrees/US-04-x/specs/US-04-x.md »). Rien n'y est écrit.
import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";

export const COPIES_DIR = ".claude/worktrees";
const NAME_RE = /^US-0*(\d{1,4})(?:-[A-Za-z0-9-]*)?$/;
const PATH_RE = /^\.claude\/worktrees\/(US-\d{1,4}(?:-[A-Za-z0-9-]*)?)\/(.+)$/;

// Copies Git de features (un fichier .git à leur racine), dans l'ordre des numéros ; une seule par
// feature. Les copies jetables de Claude Code (agent-…) et les liens symboliques sont ignorés.
export async function featureCopies(projectDir) {
  let entries;
  try {
    entries = await readdir(join(projectDir, ".claude", "worktrees"), { withFileTypes: true });
  } catch {
    return [];
  }
  const copies = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const m = NAME_RE.exec(entry.name);
    if (!m || !entry.isDirectory()) continue;
    const dir = join(projectDir, ".claude", "worktrees", entry.name);
    const marker = await lstat(join(dir, ".git")).catch(() => null);
    if (!marker?.isFile()) continue;
    const us = `US-${m[1].padStart(2, "0")}`;
    if (copies.some((c) => c.us === us)) continue;
    copies.push({ us, name: entry.name, rel: `${COPIES_DIR}/${entry.name}`, dir });
  }
  return copies.sort((a, b) => Number(a.us.slice(3)) - Number(b.us.slice(3)));
}

// « .claude/worktrees/US-04-x/design/a.png » → copie « US-04-x », préfixe et chemin dans la copie ;
// tout autre chemin : copy null, chemin inchangé.
export function splitCopyPath(rel) {
  const m = PATH_RE.exec(typeof rel === "string" ? rel : "");
  return m ? { copy: m[1], prefix: `${COPIES_DIR}/${m[1]}/`, inner: m[2] } : { copy: null, prefix: "", inner: rel };
}
