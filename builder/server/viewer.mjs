// Lecture seule des fichiers produits par les agents (historique du pipeline) :
// texte uniquement, jamais un dossier ou fichier caché (.env, .git, .claude),
// ni node_modules ou dist, chemin confiné au projet, 512 Ko au plus. Seule exception
// à « .claude » : les copies de travail des features (.claude/worktrees/US-XX-…/), aux
// mêmes règles une fois dedans.
import { readdir, readFile, stat } from "node:fs/promises";
import { extname, isAbsolute, join, normalize, resolve, sep } from "node:path";
import { usKey } from "./features.mjs";
import { HttpError } from "./files.mjs";
import { featureCopies, splitCopyPath } from "./worktrees.mjs";

const TEXT_EXT = new Set([
  ".md", ".mdx", ".txt", ".json", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".css", ".scss",
  ".html", ".yml", ".yaml", ".toml", ".sql", ".sh", ".py", ".dc.html",
]);
const EXCLUDED = new Set(["node_modules", "dist", "build", ".git", ".next"]);
const MAX_VIEW = 512 * 1024;

export async function readProjectFile(projectDir, rel) {
  if (typeof rel !== "string" || !rel || isAbsolute(rel)) throw new HttpError(400, "Chemin invalide.");
  const clean = normalize(rel).split(sep).join("/");
  // Livrables d'une copie de travail (.claude/worktrees/US-XX-…/) : mêmes règles, dans la copie.
  const parts = splitCopyPath(clean).inner.split("/");
  if (parts.some((p) => p === ".." || p.startsWith(".") || EXCLUDED.has(p))) throw new HttpError(404, "Fichier non consultable.");
  if (!TEXT_EXT.has(extname(clean).toLowerCase())) throw new HttpError(404, "Seuls les fichiers texte sont consultables.");
  const root = resolve(projectDir);
  const file = resolve(root, clean);
  if (!file.startsWith(root + sep)) throw new HttpError(404, "Fichier non consultable.");
  const info = await stat(file).catch(() => null);
  if (!info?.isFile()) throw new HttpError(404, "Fichier introuvable.");
  if (info.size > MAX_VIEW) throw new HttpError(413, "Fichier trop gros pour être affiché.");
  return { path: clean, content: await readFile(file, "utf8"), kind: /\.mdx?$/i.test(clean) ? "markdown" : "text" };
}

// Documents Markdown du projet (bouton « Documents ») : mêmes exclusions que la lecture,
// liens symboliques jamais suivis. Racine d'abord, puis les dossiers de la méthode.
const DOC_EXT = /\.mdx?$/i;
const GROUP_ORDER = ["", "specs", "design", "plans", "docs"];
const MAX_DOCS = 500;
const MAX_DEPTH = 8;

export async function listProjectDocs(projectDir) {
  const root = resolve(projectDir);
  const found = [];
  async function walk(rel, depth) {
    if (depth > MAX_DEPTH || found.length >= MAX_DOCS) return;
    const entries = await readdir(join(root, rel), { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (entry.name.startsWith(".") || EXCLUDED.has(entry.name)) continue;
      const path = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await walk(path, depth + 1);
      else if (entry.isFile() && DOC_EXT.test(entry.name) && found.length < MAX_DOCS) found.push(path);
    }
  }
  await walk("", 0);
  // Copies de travail : les livrables de leur feature (fiche, maquettes, plan), rangés avec ceux du projet.
  for (const copy of await featureCopies(root)) {
    const before = found.length;
    for (const top of ["specs", "design", "plans"]) await walk(`${copy.rel}/${top}`, 1);
    const own = found.splice(before).filter((path) => usKey(path.slice(copy.rel.length + 1).split("/")[1]) === copy.us);
    found.push(...own.slice(0, Math.max(0, MAX_DOCS - found.length)));
  }
  const rank = (full) => {
    const path = splitCopyPath(full).inner;
    const top = path.includes("/") ? path.split("/")[0] : "";
    const i = GROUP_ORDER.indexOf(top);
    return i === -1 ? GROUP_ORDER.length : i;
  };
  const inner = (path) => splitCopyPath(path).inner;
  const dir = (path) => inner(path).slice(0, Math.max(0, inner(path).lastIndexOf("/")));
  const byName = (a, b) => a.localeCompare(b, "fr", { sensitivity: "base" });
  found.sort((a, b) => rank(a) - rank(b) || byName(dir(a), dir(b)) || byName(inner(a), inner(b)) || byName(a, b));
  return Promise.all(
    found.map(async (path) => {
      const info = await stat(join(root, path));
      return { path, size: info.size, mtime: info.mtime.toISOString() };
    }),
  );
}
