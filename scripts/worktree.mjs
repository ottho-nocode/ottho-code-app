#!/usr/bin/env node
// Copies de travail (git worktrees) du développement en parallèle : une par fonctionnalité,
// dans <projet>/.claude/worktrees/US-XX-slug, sur la branche feature/US-XX-slug, avec ses
// fichiers d'environnement (.env.local…) et son propre port. Utilisé par /new-feature
// (orchestration parallèle), /validate-feature et /ship-feature. Sans dépendance.
//
//   node worktree.mjs next-us [nombre]                  premiers numéros US libres
//   node worktree.mjs create US-XX <slug> [--base <branche>] [--no-fetch]
//   node worktree.mjs list [US-XX]                      état de chaque copie
//   node worktree.mjs remove US-XX                      retire une copie propre (garde la branche)
//   node worktree.mjs prune [--no-fetch]                retire les copies fusionnées et propres
//
// Réponse en JSON sur la sortie standard. Erreur : message en clair sur la sortie d'erreur, code 1.
// Le projet est celui de CLAUDE_PROJECT_DIR, sinon du dossier courant (une copie de travail
// renvoie au projet principal).
import { execFileSync } from "node:child_process";
import { appendFileSync, constants as fsConstants, copyFileSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { historyState } from "../builder/server/deliverables.mjs";
import { reviewVerdict, usKey } from "../builder/server/features.mjs";

export const WORKTREES_DIR = join(".claude", "worktrees");
export const PORT_RANGE = [3201, 3299];
const EXCLUDE_LINE = "/.claude/worktrees/";
const DEFAULT_BASES = ["develop", "main", "master"];
// Dossiers où un livrable porte son numéro (US-04-…) : sert à trouver le prochain numéro libre.
const US_DIRS = ["specs", "plans", "reviews", "e2e", "design", "docs", join("docs", "questions")];
const DEFAULT_INCLUDE = [".env", ".env.*"];
const NAME_RE = /^US-\d+(?:-[a-z0-9-]+)?$/i;
const CODE_COMMIT_RE = /^(?:feat|fix|refactor|perf|test)\((US-0*\d{1,4})\)/i;
const TESTS_RE = /Verdict tests\s*:\s*\**\s*(VERTS|ROUGES)/gi;
// Ligne d'en-tête du rapport de recette (« Résultat : 5 PASS · 1 PASS ⚠ · 0 FAIL »), lue quand la ligne de verdict manque.
const RESULT_FAIL_RE = /^Résultat\s*:.*?(\d+)\s+FAIL\b/im;

const ENV = { ...process.env };
for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_PREFIX"]) delete ENV[k];

class UserError extends Error {}

export function git(args, cwd, { allowFail = false, timeout = 30_000 } = {}) {
  try {
    return execFileSync("git", args, { cwd, env: ENV, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout, windowsHide: true }).replace(/\s+$/, "");
  } catch (err) {
    if (allowFail) return null;
    const detail = String(err.stderr || err.message).trim().split("\n").at(-1);
    throw new UserError(`git ${args.join(" ")} : ${detail}`);
  }
}

const realOrSelf = (p) => {
  try {
    return realpathSync.native(p);
  } catch {
    return resolve(p);
  }
};
const samePath = (a, b) => {
  const [x, y] = [realOrSelf(a), realOrSelf(b)];
  return process.platform === "win32" ? x.toLowerCase() === y.toLowerCase() : x === y;
};
const inside = (child, parent) => {
  const rel = relative(realOrSelf(parent), realOrSelf(child));
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
};
const toSlash = (p) => p.split(sep).join("/");
const readText = (path) => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
};
const listDir = (dir) => {
  try {
    return readdirSync(dir).sort();
  } catch {
    return [];
  }
};
const refExists = (cwd, ref) => git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], cwd, { allowFail: true }) !== null;
const isAncestor = (cwd, a, b) => git(["merge-base", "--is-ancestor", a, b], cwd, { allowFail: true }) !== null;

// « Paiement Stripe ! » → « paiement-stripe ».
export function slugify(text) {
  const slug = String(text ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/^us-?\d+[-\s]*/, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");
  return slug || "feature";
}

// Projet principal (premier worktree de la liste), même appelé depuis une copie de travail.
export function findProject(start = process.env.CLAUDE_PROJECT_DIR || process.cwd()) {
  const top = git(["rev-parse", "--show-toplevel"], start, { allowFail: true });
  if (top === null) throw new UserError(`Pas de dépôt Git dans ${start}.`);
  const first = /^worktree (.+)$/m.exec(git(["worktree", "list", "--porcelain"], top) ?? "");
  const root = resolve(first ? first[1] : top);
  return { root, worktreesDir: join(root, WORKTREES_DIR) };
}

// Copies de travail US-XX du projet (celles de .claude/worktrees/ uniquement).
export function worktrees(project) {
  git(["worktree", "prune"], project.root, { allowFail: true });
  const out = git(["worktree", "list", "--porcelain"], project.root) ?? "";
  const list = [];
  for (const block of out.split(/\n\s*\n/)) {
    const path = /^worktree (.+)$/m.exec(block)?.[1];
    if (!path) continue;
    const dir = resolve(path);
    const name = basename(dir);
    if (!NAME_RE.test(name) || !inside(dir, project.worktreesDir) || !samePath(dirname(dir), project.worktreesDir)) continue;
    const branch = /^branch refs\/heads\/(.+)$/m.exec(block)?.[1] ?? null;
    list.push({ us: usKey(name), name, dir, branch });
  }
  return list.sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }));
}

const metaPath = (project, name) => join(project.worktreesDir, `${name}.json`);
function readMeta(project, name) {
  try {
    return JSON.parse(readFileSync(metaPath(project, name), "utf8"));
  } catch {
    return {};
  }
}

// Numéros déjà pris : livrables du projet et des copies, branches feature/US-XX locales et distantes.
export function usedNumbers(project) {
  const nums = new Set();
  const add = (text) => {
    const key = usKey(text);
    if (key) nums.add(Number(key.slice(3)));
  };
  for (const root of [project.root, ...worktrees(project).map((w) => w.dir)]) {
    for (const sub of US_DIRS) for (const name of listDir(join(root, sub))) add(name);
  }
  for (const name of listDir(project.worktreesDir)) add(name);
  const refs = git(["for-each-ref", "--format=%(refname)", "refs/heads/feature", "refs/remotes"], project.root, { allowFail: true }) ?? "";
  for (const ref of refs.split("\n")) {
    const at = ref.indexOf("/feature/");
    if (at !== -1) add(ref.slice(at + 9));
  }
  return nums;
}

export function nextUs(project, count = 1) {
  const nums = usedNumbers(project);
  const max = nums.size ? Math.max(...nums) : 0;
  return Array.from({ length: Math.max(1, count) }, (_, i) => `US-${String(max + 1 + i).padStart(2, "0")}`);
}

// Branche de départ : la demandée, sinon develop (puis main, master). Entre la branche locale
// et celle du serveur, la plus récente ; si elles ont divergé, la locale.
export function resolveBase(cwd, requested) {
  const names = requested ? [requested] : DEFAULT_BASES;
  for (const name of names) {
    const local = refExists(cwd, `refs/heads/${name}`) ? name : null;
    const remote = refExists(cwd, `refs/remotes/origin/${name}`) ? `origin/${name}` : null;
    if (local && remote) return { name, ref: isAncestor(cwd, local, remote) ? remote : local };
    if (local || remote) return { name, ref: local ?? remote };
  }
  if (requested) throw new UserError(`Branche de départ introuvable : ${requested}.`);
  return { name: git(["symbolic-ref", "--short", "-q", "HEAD"], cwd, { allowFail: true }) ?? "HEAD", ref: "HEAD" };
}

function ensureExcluded(project) {
  const common = git(["rev-parse", "--git-common-dir"], project.root);
  const file = join(resolve(project.root, common), "info", "exclude");
  const current = readText(file);
  if (current.split(/\r?\n/).some((l) => l.trim() === EXCLUDE_LINE)) return;
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, `${current && !current.endsWith("\n") ? "\n" : ""}# Copies de travail du développement en parallèle (ottho-code-app)\n${EXCLUDE_LINE}\n`);
}

const globRe = (glob) =>
  new RegExp(`^${glob.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*\*/g, "\u0000").replace(/\*/g, "[^/]*").replace(/\?/g, "[^/]").replace(/\u0000/g, ".*")}$`);

// Fichiers ignorés par Git à recopier dans une copie neuve : lignes de .worktreeinclude (même
// fichier que Claude Code ; motifs simples : un nom, une étoile, un chemin), sinon .env et .env.*.
// Jamais un lien symbolique, jamais un fichier que la branche contient déjà.
export function includeFiles(root) {
  const raw = readText(join(root, ".worktreeinclude"));
  const patterns = raw
    ? raw.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#") && !l.startsWith("!"))
    : DEFAULT_INCLUDE;
  const files = new Set();
  for (const pattern of patterns) {
    const clean = pattern.replace(/^\/+/, "");
    if (!clean || clean.endsWith("/")) continue;
    const cut = clean.lastIndexOf("/");
    const folder = cut === -1 ? "" : clean.slice(0, cut);
    if (/[*?[]/.test(folder) || folder.split("/").includes("..")) continue;
    const re = globRe(clean.slice(cut + 1));
    for (const name of listDir(join(root, folder))) {
      if (!re.test(name)) continue;
      const rel = folder ? `${folder}/${name}` : name;
      try {
        if (lstatSync(join(root, rel)).isFile()) files.add(rel);
      } catch {
        // disparu entre-temps
      }
    }
  }
  return [...files].sort();
}

function copyIncluded(project, dir) {
  const copied = [];
  for (const rel of includeFiles(project.root)) {
    const to = join(dir, rel);
    try {
      lstatSync(to);
      continue; // déjà là (fichier suivi par Git)
    } catch {
      // absent : on copie
    }
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(join(project.root, rel), to, fsConstants.COPYFILE_EXCL);
    copied.push(rel);
  }
  return copied;
}

function allocatePort(project, except) {
  const taken = new Set(worktrees(project).filter((w) => w.name !== except).map((w) => readMeta(project, w.name).port));
  for (let port = PORT_RANGE[0]; port <= PORT_RANGE[1]; port++) if (!taken.has(port)) return port;
  return null;
}

// Branche feature/US-XX-… existante (locale, sinon sur le serveur), quel que soit son slug.
function existingBranch(cwd, key) {
  const refs = (git(["for-each-ref", "--format=%(refname)", "refs/heads/feature", "refs/remotes/origin/feature"], cwd, { allowFail: true }) ?? "").split("\n");
  const pick = (prefix) =>
    refs
      .filter((r) => r.startsWith(prefix))
      .map((r) => `feature/${r.slice(prefix.length)}`)
      .find((b) => /^feature\/US-\d+(?:-|$)/i.test(b) && usKey(b) === key);
  const local = pick("refs/heads/feature/");
  if (local) return { branch: local, remote: false };
  const remote = pick("refs/remotes/origin/feature/");
  return remote ? { branch: remote, remote: true } : null;
}

export function create(project, us, slugText, { base = null, fetch = true } = {}) {
  const key = usKey(us);
  if (!key) throw new UserError(`Numéro de fonctionnalité invalide : ${us} (attendu : US-04).`);
  const found = worktrees(project).find((w) => w.us === key);
  if (found) return { ...statusOf(project, found), created: false, copied: [] };

  const existing = existingBranch(project.root, key);
  const branch = existing?.branch ?? `feature/${key}-${slugify(slugText ?? key)}`;
  const name = branch.slice("feature/".length);
  const dir = join(project.worktreesDir, name);
  if (listDir(dir).length) throw new UserError(`Le dossier ${toSlash(relative(project.root, dir))} existe déjà et n'est pas une copie de travail Git : retire-le ou choisis un autre nom.`);

  const mainBranch = git(["symbolic-ref", "--short", "-q", "HEAD"], project.root, { allowFail: true });
  if (mainBranch === branch) throw new UserError(`La branche ${branch} est ouverte dans le dossier principal du projet : repasse-le sur develop (git checkout develop) avant de lancer le développement en parallèle.`);

  ensureExcluded(project);
  mkdirSync(project.worktreesDir, { recursive: true });
  let baseInfo;
  if (existing && !existing.remote) {
    git(["worktree", "add", dir, branch], project.root);
    baseInfo = resolveBase(project.root, base ?? undefined);
  } else if (existing?.remote) {
    if (fetch) git(["fetch", "origin", branch], project.root, { allowFail: true, timeout: 60_000 });
    git(["worktree", "add", "--track", "-b", branch, dir, `origin/${branch}`], project.root);
    baseInfo = resolveBase(project.root, base ?? undefined);
  } else {
    if (fetch) git(["fetch", "origin", base ?? "develop"], project.root, { allowFail: true, timeout: 60_000 });
    baseInfo = resolveBase(project.root, base ?? undefined);
    git(["worktree", "add", "--no-track", "-b", branch, dir, baseInfo.ref], project.root);
  }
  const copied = copyIncluded(project, dir);
  const meta = {
    us: key,
    branch,
    base: baseInfo.name,
    baseCommit: git(["rev-parse", "HEAD"], dir),
    port: allocatePort(project, name),
    createdAt: new Date().toISOString(),
  };
  writeFileSync(metaPath(project, name), JSON.stringify(meta, null, 2) + "\n");
  const status = statusOf(project, { us: key, name, dir, branch });
  return { ...status, created: true, copied };
}

function firstUsFile(dir, key, prefix = "") {
  return listDir(dir).find((n) => n.toLowerCase().startsWith(prefix) && /\.md$/i.test(n) && usKey(n) === key && (prefix || /^US-\d+/i.test(n))) ?? null;
}

const lastMatch = (re, text) => {
  let last = null;
  for (const m of text.matchAll(re)) last = m[1];
  return last;
};

// Verdict du rapport de recette : la ligne « Verdict tests : … », sinon le nombre de FAIL de la ligne « Résultat ».
export function testsVerdict(text) {
  const verdict = lastMatch(TESTS_RE, text);
  if (verdict) return verdict.toLowerCase();
  const fails = RESULT_FAIL_RE.exec(text)?.[1];
  if (fails === undefined) return null;
  return Number(fails) === 0 ? "verts" : "rouges";
}

// Fusionnée dans develop : contenue dans la branche, ou déjà appliquée telle quelle (fusion
// « squash » de GitHub : fusionner la copie dans develop n'y changerait rien).
function mergedInto(cwd, targets, head) {
  for (const target of targets) {
    if (isAncestor(cwd, head, target)) return true;
    const tree = git(["merge-tree", "--write-tree", target, head], cwd, { allowFail: true });
    if (tree && tree.split("\n")[0] === git(["rev-parse", `${target}^{tree}`], cwd, { allowFail: true })) return true;
  }
  return false;
}

export function phaseOf(s) {
  if (s.merged) return "fusionnee";
  if (s.pushed && s.codeCommits > 0) return "livree";
  if (!s.spec || !s.plan) return "cadrage";
  if (!s.specValidated || !s.planValidated) return "a-valider";
  if (s.codeCommits === 0) return "code";
  if (s.review !== "ok") return "revue";
  if (s.tests !== "verts") return "tests";
  return "a-livrer";
}

export function statusOf(project, w) {
  const meta = readMeta(project, w.name);
  const key = w.us;
  const at = (...parts) => join(w.dir, ...parts);
  const spec = firstUsFile(at("specs"), key);
  const plan = firstUsFile(at("plans"), key);
  const reviewFile = firstUsFile(at("reviews"), key);
  const testReport = firstUsFile(at("reviews"), key, "test-report-");
  const head = git(["rev-parse", "HEAD"], w.dir, { allowFail: true });

  const baseName = meta.base ?? "develop";
  const bases = [baseName, `origin/${baseName}`].filter((ref) => refExists(w.dir, ref));
  const subjects = head && bases.length ? (git(["log", "--format=%s", "HEAD", "--not", ...bases], w.dir, { allowFail: true }) ?? "").split("\n").filter(Boolean) : [];
  const codeCommits = subjects.filter((s) => usKey(CODE_COMMIT_RE.exec(s)?.[1]) === key).length;

  const remote = w.branch && refExists(w.dir, `refs/remotes/origin/${w.branch}`) ? `origin/${w.branch}` : null;
  const pushed = Boolean(remote && head && isAncestor(w.dir, head, remote));
  const targets = ["develop", "origin/develop"].filter((ref) => refExists(w.dir, ref));
  // Une copie sans aucun commit depuis sa création n'est pas « fusionnée » : elle n'a rien apporté.
  const worked = meta.baseCommit ? head !== meta.baseCommit : subjects.length > 0;
  const merged = Boolean(head && worked && mergedInto(w.dir, targets, head));

  const status = {
    us: key,
    name: w.name,
    branch: w.branch,
    dir: w.dir,
    relDir: toSlash(relative(project.root, w.dir)),
    port: meta.port ?? null,
    base: baseName,
    // Point de comparaison du travail de la copie (revue : git diff <diffBase>...HEAD).
    diffBase: bases.length ? resolveBase(w.dir, baseName).ref : null,
    spec: spec && `specs/${spec}`,
    specValidated: spec ? historyState(readText(at("specs", spec))).validated : false,
    plan: plan && `plans/${plan}`,
    planValidated: plan ? historyState(readText(at("plans", plan))).validated : false,
    commits: subjects.length,
    codeCommits,
    dirty: (git(["status", "--porcelain"], w.dir, { allowFail: true }) ?? "") !== "",
    review: reviewFile ? reviewVerdict(readText(at("reviews", reviewFile))) : null,
    tests: testReport ? testsVerdict(readText(at("reviews", testReport))) : null,
    pushed,
    merged,
  };
  return { ...status, phase: phaseOf(status) };
}

export function list(project, us = null) {
  const key = us ? usKey(us) : null;
  if (us && !key) throw new UserError(`Numéro de fonctionnalité invalide : ${us}.`);
  return worktrees(project)
    .filter((w) => !key || w.us === key)
    .map((w) => statusOf(project, w));
}

export function remove(project, us) {
  const key = usKey(us);
  const found = worktrees(project).find((w) => w.us === key);
  if (!found) throw new UserError(`Aucune copie de travail pour ${us}.`);
  if ((git(["status", "--porcelain"], found.dir, { allowFail: true }) ?? "x") !== "") {
    throw new UserError(`La copie ${found.name} contient des modifications non commitées : rien n'est supprimé.`);
  }
  git(["worktree", "remove", found.dir], project.root);
  rmSync(metaPath(project, found.name), { force: true });
  return { removed: found.name, branch: found.branch };
}

export function prune(project, { fetch = true } = {}) {
  if (fetch) git(["fetch", "origin", "--prune"], project.root, { allowFail: true, timeout: 60_000 });
  const removed = [];
  const kept = [];
  for (const s of list(project)) {
    if (!s.merged) kept.push({ us: s.us, reason: "pas encore fusionnée dans develop" });
    else if (s.dirty) kept.push({ us: s.us, reason: "modifications non commitées" });
    else {
      git(["worktree", "remove", s.dir], project.root);
      rmSync(metaPath(project, s.name), { force: true });
      git(["branch", "-d", s.branch], project.root, { allowFail: true });
      removed.push(s.us);
    }
  }
  return { removed, kept };
}

export function main(argv = process.argv.slice(2)) {
  const flags = new Set(argv.filter((a) => a.startsWith("--") && a !== "--base"));
  const baseAt = argv.indexOf("--base");
  const base = baseAt !== -1 ? argv[baseAt + 1] : null;
  if (baseAt !== -1 && !base) throw new UserError("--base demande un nom de branche.");
  const args = argv.filter((a, i) => !a.startsWith("--") && (baseAt === -1 || i !== baseAt + 1));
  const [command, ...rest] = args;
  const fetch = !flags.has("--no-fetch");
  const project = findProject();
  switch (command) {
    case "next-us":
      return { project: project.root, next: nextUs(project, Number(rest[0]) || 1) };
    case "create":
      if (!rest[0]) throw new UserError("Usage : worktree.mjs create US-XX <slug> [--base <branche>] [--no-fetch]");
      return create(project, rest[0], rest.slice(1).join(" ") || null, { base, fetch });
    case "list":
      return { project: project.root, worktrees: list(project, rest[0] ?? null) };
    case "remove":
      if (!rest[0]) throw new UserError("Usage : worktree.mjs remove US-XX");
      return remove(project, rest[0]);
    case "prune":
      return prune(project, { fetch });
    default:
      throw new UserError("Commandes : next-us [n], create US-XX <slug> [--base <branche>], list [US-XX], remove US-XX, prune.");
  }
}

const invoked = process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
if (invoked) {
  try {
    process.stdout.write(JSON.stringify(main(), null, 2) + "\n");
  } catch (err) {
    process.stderr.write(`${err instanceof UserError ? err.message : `Erreur interne : ${err.stack ?? err}`}\n`);
    process.exit(1);
  }
}
