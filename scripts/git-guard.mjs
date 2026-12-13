#!/usr/bin/env node
// Gardes de sécurité Git du plugin ottho-code-app : hook PreToolUse (matcher Bash), lancé par
// scripts/git-guard.sh. Lit la commande Bash que Claude s'apprête à exécuter et la bloque
// (sortie 2, explication sur stderr, que Claude lit et suit) si elle enfreint une des trois gardes :
//   branch-guard : commit, fusion ou push qui écrirait directement sur main ou develop
//                  (dépôt du projet courant, worktrees compris) ;
//   git-safe     : commande Git qui détruit du travail sans retour possible (tout dépôt) ;
//   secret-scan  : enregistrement d'un fichier .env ou d'une clé secrète (tout dépôt).
//
// La commande est découpée comme le ferait le shell (guillemets, &&, ;, |, sous-commandes $(…),
// heredocs, bash -c) : chaque appel à git est vérifié dans le dossier où il s'exécutera
// (cd, git -C) et dans l'ordre (`git checkout main && git commit` est vu sur main). C'est un
// découpage au mieux, pas un vrai shell : le filet final reste la protection des branches sur GitHub.
//
// Le secret-scan rejoue les `git add` et `git commit -a` de la commande dans une copie de l'index
// (GIT_INDEX_FILE) : il voit ce qui sera enregistré, même ajouté dans la même commande que le
// commit (`git add -A && git commit`). L'index réel n'est jamais modifié.
//
// Node seul, sans dépendance (remplace branch-guard.sh, git-safe.sh et secret-scan.sh, qui
// demandaient python3, souvent absent sous Windows : sans lui, les gardes ne protégeaient plus).
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const PROTECTED = new Set(["main", "develop"]);

// ---------------------------------------------------------------------------------------------
// Découpage de la commande
// ---------------------------------------------------------------------------------------------

// Séparateur entre deux commandes (&&, ||, ;, |, &, retour à la ligne, parenthèses, backquote).
export const SEP = Symbol("séparateur");

// Découpe une commande en mots (guillemets retirés) et séparateurs. Les commandes lancées dans
// une substitution ($(…), `…`) sont rendues à part, dans `subs` : elles s'exécutent aussi.
export function tokenize(src) {
  const subs = [];
  const { tokens } = scan(src, 0, false, subs);
  return { tokens, subs };
}

// Fin d'une substitution `…` (backquote non échappée) à partir de i.
function backquoteEnd(src, i) {
  for (let j = i; j < src.length; j++) {
    if (src[j] === "\\") j++;
    else if (src[j] === "`") return j;
  }
  return src.length;
}

function scan(src, start, nested, subs) {
  const tokens = [];
  const heredocs = [];
  let word = null;
  let dropNext = false; // mot suivant = cible d'une redirection (fichier), pas un argument
  let depth = 0;
  let i = start;
  const add = (s) => {
    word = (word ?? "") + s;
  };
  const flush = () => {
    if (word === null) return;
    if (dropNext) dropNext = false;
    else tokens.push(word);
    word = null;
  };
  const sep = () => {
    flush();
    if (tokens.length && tokens[tokens.length - 1] !== SEP) tokens.push(SEP);
  };
  const substitution = (j) => {
    const r = scan(src, j, true, subs);
    subs.push(r.tokens);
    add("$(…)");
    return r.end;
  };
  while (i < src.length) {
    const c = src[i];
    if (c === "\\") {
      if (src[i + 1] !== "\n" && i + 1 < src.length) add(src[i + 1]);
      i += 2;
      continue;
    }
    if (c === "'") {
      const end = src.indexOf("'", i + 1);
      const stop = end === -1 ? src.length : end;
      add(src.slice(i + 1, stop));
      i = stop + 1;
      continue;
    }
    if (c === '"') {
      add("");
      i++;
      while (i < src.length && src[i] !== '"') {
        if (src[i] === "\\" && i + 1 < src.length) {
          if ('$`"\\'.includes(src[i + 1])) add(src[i + 1]);
          else if (src[i + 1] !== "\n") add(src[i] + src[i + 1]);
          i += 2;
        } else if (src[i] === "$" && src[i + 1] === "(") {
          i = substitution(i + 2);
        } else if (src[i] === "`") {
          const end = backquoteEnd(src, i + 1);
          const inner = tokenize(src.slice(i + 1, end));
          subs.push(inner.tokens, ...inner.subs);
          add("`…`");
          i = end + 1;
        } else {
          add(src[i]);
          i++;
        }
      }
      i++;
      continue;
    }
    if (c === "$" && src[i + 1] === "(") {
      i = substitution(i + 2);
      continue;
    }
    if (c === "`") {
      const end = backquoteEnd(src, i + 1);
      const inner = tokenize(src.slice(i + 1, end));
      subs.push(inner.tokens, ...inner.subs);
      add("`…`");
      i = end + 1;
      continue;
    }
    if (c === "#" && word === null) {
      while (i < src.length && src[i] !== "\n") i++;
      continue;
    }
    if (c === "\n") {
      sep();
      i++;
      // Corps des heredocs ouverts sur la ligne : du texte, pas des commandes.
      for (const { delim, strip } of heredocs.splice(0)) {
        while (i < src.length) {
          const nl = src.indexOf("\n", i);
          const line = src.slice(i, nl === -1 ? src.length : nl);
          i = nl === -1 ? src.length : nl + 1;
          if ((strip ? line.replace(/^\t+/, "") : line) === delim) break;
        }
      }
      continue;
    }
    if (c === " " || c === "\t" || c === "\r") {
      flush();
      i++;
      continue;
    }
    if (c === "<" || c === ">" || (c === "&" && src[i + 1] === ">")) {
      // Redirection : un numéro de flux collé (2>) n'est pas un argument.
      if (word !== null && /^\d+$/.test(word)) word = null;
      flush();
      let j = i;
      if (src[j] === "&") j++;
      while (src[j] === "<" || src[j] === ">") j++;
      if (src[j] === "&" || src[j] === "|") j++;
      const op = src.slice(i, j);
      i = j;
      if (op === "<<" || op === "<<-") {
        while (src[i] === " " || src[i] === "\t") i++;
        let delim = "";
        while (i < src.length && !/[\s;&|<>()]/.test(src[i])) {
          if (src[i] !== "'" && src[i] !== '"' && src[i] !== "\\") delim += src[i];
          i++;
        }
        heredocs.push({ delim, strip: op === "<<-" });
        continue;
      }
      if (op.endsWith("&") && /[\d-]/.test(src[i] ?? "")) {
        while (/[\d-]/.test(src[i] ?? "")) i++;
        continue;
      }
      dropNext = true;
      continue;
    }
    if (c === "&" || c === "|" || c === ";") {
      sep();
      i += src[i + 1] === c || (c === "|" && src[i + 1] === "&") ? 2 : 1;
      continue;
    }
    if (c === "(") {
      sep();
      depth++;
      i++;
      continue;
    }
    if (c === ")") {
      if (nested && depth === 0) {
        flush();
        return { tokens, end: i + 1 };
      }
      sep();
      depth = Math.max(0, depth - 1);
      i++;
      continue;
    }
    add(c);
    i++;
  }
  flush();
  return { tokens, end: i };
}

// ---------------------------------------------------------------------------------------------
// Appels à git d'une commande
// ---------------------------------------------------------------------------------------------

const ASSIGN_RE = /^[A-Za-z_][A-Za-z0-9_]*=/;
// Préfixes qui lancent la commande qui les suit.
const WRAPPERS = new Set(["sudo", "command", "builtin", "exec", "nohup", "time", "env", "nice", "xargs", "caffeinate"]);
const SHELLS = new Set(["bash", "sh", "zsh", "dash", "ksh"]);
// Options globales de git suivies d'une valeur (git -C dir, git -c clé=valeur…).
const GIT_VALUE_OPTS = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--config-env", "--super-prefix"]);

// Chemin du shell vers un chemin de la machine : ~, et /c/Users/… de Git Bash sous Windows.
function expandPath(path, base, platform = process.platform) {
  let p = path;
  if (p === "~" || p.startsWith("~/")) p = join(homedir(), p.slice(1));
  if (platform === "win32") {
    const m = /^\/([a-zA-Z])(?:\/(.*))?$/.exec(p);
    if (m) p = `${m[1].toUpperCase()}:\\${(m[2] ?? "").replace(/\//g, "\\")}`;
  }
  return isAbsolute(p) ? resolve(p) : resolve(base, p);
}

const isGit = (word) => /^git(\.exe)?$/i.test(basename(word));

// Les appels à git de la commande, dans l'ordre : { dir, sub, args }. `cd` est suivi d'une
// commande à l'autre ; bash -c "…", eval et les substitutions sont lus aussi.
export function gitCommands(command, startDir, depth = 0) {
  const out = [];
  if (depth > 3) return out;
  const { tokens, subs } = tokenize(command);
  let cwd = startDir;
  const visit = (seq) => {
    let words = [];
    const segment = () => {
      const w = words;
      words = [];
      let k = 0;
      // VAR=valeur devant la commande, puis préfixes (sudo, env, time…) et leurs options.
      for (;;) {
        while (k < w.length && ASSIGN_RE.test(w[k])) k++;
        if (k < w.length && WRAPPERS.has(basename(w[k]))) {
          k++;
          while (k < w.length && (w[k].startsWith("-") || ASSIGN_RE.test(w[k]))) k++;
          continue;
        }
        break;
      }
      const name = w[k];
      if (name === undefined) return;
      if (name === "cd" || name === "pushd") {
        const target = w.slice(k + 1).find((a) => !a.startsWith("-"));
        if (target === undefined) cwd = homedir();
        else if (target !== "-") cwd = expandPath(target, cwd);
        return;
      }
      if (SHELLS.has(basename(name))) {
        // bash -c "…", bash -lc "…" : la commande est le premier argument après l'option.
        const at = w.findIndex((a, n) => n > k && /^-[a-zA-Z]*c[a-zA-Z]*$/.test(a));
        const script = at === -1 ? undefined : w.slice(at + 1).find((a) => !a.startsWith("-"));
        if (script !== undefined) out.push(...gitCommands(script, cwd, depth + 1));
        return;
      }
      if (name === "eval") {
        out.push(...gitCommands(w.slice(k + 1).join(" "), cwd, depth + 1));
        return;
      }
      if (!isGit(name)) return;
      let dir = cwd;
      let j = k + 1;
      while (j < w.length && w[j].startsWith("-")) {
        if (w[j] === "-C" && w[j + 1] !== undefined) dir = expandPath(w[j + 1], dir);
        j += GIT_VALUE_OPTS.has(w[j]) ? 2 : 1;
      }
      if (j < w.length) out.push({ dir, sub: w[j], args: w.slice(j + 1) });
    };
    for (const t of seq) {
      if (t === SEP) segment();
      else words.push(t);
    }
    segment();
  };
  // Une substitution s'exécute avant la commande qui la contient.
  for (const s of subs) visit(s);
  visit(tokens);
  return out;
}

// Options d'une sous-commande : `flags` (noms longs ou lettres courtes), `values` (option -> valeur),
// `pos` (arguments), `rest` (après --). valueOpts : options suivies d'une valeur.
export function parseArgs(args, valueOpts = new Set()) {
  const flags = new Set();
  const values = new Map();
  const pos = [];
  let rest = null;
  for (let k = 0; k < args.length; k++) {
    const a = args[k];
    if (rest) rest.push(a);
    else if (a === "--") rest = [];
    else if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      if (eq !== -1) values.set(a.slice(0, eq), a.slice(eq + 1));
      else if (valueOpts.has(a)) values.set(a, args[++k] ?? "");
      else flags.add(a);
    } else if (a.startsWith("-") && a.length > 1) {
      // Lettres groupées (-am "msg", -uf) : une lettre à valeur prend la suite, ou l'argument suivant.
      for (let n = 1; n < a.length; n++) {
        const letter = `-${a[n]}`;
        if (valueOpts.has(letter)) {
          values.set(letter, n + 1 < a.length ? a.slice(n + 1) : (args[++k] ?? ""));
          break;
        }
        flags.add(letter);
      }
    } else pos.push(a);
  }
  return { flags, values, pos, rest: rest ?? [] };
}

const has = (parsed, ...names) => names.some((n) => parsed.flags.has(n) || parsed.values.has(n));

// ---------------------------------------------------------------------------------------------
// Git
// ---------------------------------------------------------------------------------------------

function git(dir, args, env = undefined) {
  const r = spawnSync("git", ["-C", dir, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 15_000,
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
    ...(env ? { env } : {}),
  });
  return { ok: r.status === 0, out: r.stdout ?? "" };
}

const real = (p) => {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
};

// Dépôt d'un dossier (mis en cache) : racine du worktree, dépôt commun (worktrees compris),
// branche courante (null si HEAD détachée), chemin de l'index.
function repoOf(cache, dir) {
  if (cache.has(dir)) return cache.get(dir);
  let repo = null;
  const r = git(dir, ["rev-parse", "--show-toplevel", "--git-common-dir", "--git-path", "index"]);
  if (r.ok) {
    const [top, common, index] = r.out.split(/\r?\n/);
    const branch = git(dir, ["symbolic-ref", "--short", "-q", "HEAD"]);
    repo = {
      top: real(top),
      common: real(resolve(dir, common)),
      index: resolve(dir, index),
      branch: branch.ok ? branch.out.trim() || null : null,
    };
  }
  cache.set(dir, repo);
  return repo;
}

const isRef = (dir, name) => git(dir, ["rev-parse", "--verify", "--quiet", `${name}^{commit}`]).ok;

// ---------------------------------------------------------------------------------------------
// branch-guard
// ---------------------------------------------------------------------------------------------

const MERGE_VALUES = new Set(["-m", "-s", "-X", "-F", "--into-name", "--strategy", "--strategy-option", "--file", "--cleanup"]);
const PULL_VALUES = new Set([...MERGE_VALUES, "--depth", "--deepen", "--shallow-since", "--shallow-exclude", "--upload-pack", "-o", "--server-option", "--recurse-submodules", "-j", "--jobs"]);
const PUSH_VALUES = new Set(["--repo", "-o", "--push-option", "--receive-pack", "--exec"]);
const CHECKOUT_VALUES = new Set(["-b", "-B", "--orphan", "--conflict", "--pathspec-from-file"]);
const SWITCH_VALUES = new Set(["-c", "-C", "--create", "--force-create", "--orphan", "--conflict"]);

const shortRef = (ref) => ref.replace(/^refs\/heads\//, "");

// Fusion qui ne fait que mettre la branche à jour depuis le serveur (origin/main dans main).
function isSync(ref, branch) {
  return ["@{u}", "@{upstream}", "FETCH_HEAD", `origin/${branch}`, `upstream/${branch}`, `refs/remotes/origin/${branch}`].includes(ref);
}

// Branches du serveur qu'un `git push` modifierait (branch : branche courante, null si inconnue).
export function pushTargets(args, branch) {
  const p = parseArgs(args, PUSH_VALUES);
  if (has(p, "--all", "--mirror", "--branches")) return { all: true, targets: [] };
  const refspecs = [...p.pos.slice(1), ...p.rest];
  if (!refspecs.length) {
    // Sans refspec : la branche courante est poussée (sauf --tags seul).
    return { all: false, targets: has(p, "--tags") || !branch ? [] : [branch] };
  }
  const targets = refspecs.map((spec) => {
    const s = spec.replace(/^\+/, "");
    const colon = s.indexOf(":");
    let dst = colon === -1 ? s : s.slice(colon + 1) || s.slice(0, colon);
    if (dst === "HEAD" || dst === "@") dst = branch ?? "HEAD";
    return shortRef(dst);
  });
  return { all: false, targets };
}

// Branche après un checkout / switch (undefined : inchangée ; null : inconnue ou HEAD détachée).
function branchAfter(c) {
  if (c.sub === "checkout") {
    const p = parseArgs(c.args, CHECKOUT_VALUES);
    for (const opt of ["-b", "-B", "--orphan"]) if (p.values.has(opt)) return p.values.get(opt);
    if (p.rest.length || has(p, "-p", "--patch")) return undefined; // fichiers restaurés, branche inchangée
    if (has(p, "--detach")) return null;
    const target = p.pos[0];
    if (target === undefined) return undefined;
    if (target === "-") return null;
    if (has(p, "-t", "--track") && target.includes("/")) return target.slice(target.indexOf("/") + 1);
    return p.pos.length === 1 ? target : undefined;
  }
  if (c.sub === "switch") {
    const p = parseArgs(c.args, SWITCH_VALUES);
    for (const opt of ["-c", "-C", "--create", "--force-create", "--orphan"]) if (p.values.has(opt)) return p.values.get(opt);
    if (has(p, "-d", "--detach")) return null;
    const target = p.pos[0];
    if (target === undefined) return undefined;
    return target === "-" ? null : target;
  }
  return undefined;
}

const BRANCH_HELP = "Méthode Ottho : travailler sur une branche feature/US-XX-slug (ou fix/*, refactor/*, chore/*), la pousser, puis ouvrir une PR vers develop.";

function branchGuard(c, branch) {
  const onProtected = branch !== null && PROTECTED.has(branch);
  const p = (values) => parseArgs(c.args, values);
  switch (c.sub) {
    case "commit":
      if (onProtected) return `🛡️  branch-guard : commit direct interdit sur "${branch}".\n${BRANCH_HELP}\nExemple : git checkout -b feature/US-01-login`;
      return null;
    case "merge": {
      if (!onProtected) return null;
      const m = p(MERGE_VALUES);
      if (has(m, "--abort", "--quit") || (m.pos.length && m.pos.every((ref) => isSync(ref, branch)))) return null;
      return `🛡️  branch-guard : fusion directe dans "${branch}" interdite (${m.pos.join(" ") || "fusion"}).\n${BRANCH_HELP}`;
    }
    case "cherry-pick":
    case "revert":
    case "am": {
      if (!onProtected || has(parseArgs(c.args), "--abort", "--quit", "--skip")) return null;
      return `🛡️  branch-guard : git ${c.sub} crée des commits directement sur "${branch}", interdit.\n${BRANCH_HELP}`;
    }
    case "pull": {
      if (!onProtected) return null;
      const refs = p(PULL_VALUES).pos.slice(1);
      const foreign = refs.filter((ref) => {
        const s = ref.replace(/^\+/, "");
        return shortRef(s.includes(":") ? s.slice(0, s.indexOf(":")) : s) !== branch;
      });
      if (!foreign.length) return null;
      return `🛡️  branch-guard : git pull de "${foreign.join(" ")}" fusionne une autre branche dans "${branch}", interdit.\n${BRANCH_HELP}`;
    }
    case "push": {
      const { all, targets } = pushTargets(c.args, branch);
      if (all) return `🛡️  branch-guard : git push de toutes les branches (main et develop comprises) interdit.\nPousse ta branche par son nom : git push -u origin feature/US-XX-slug`;
      const hit = targets.find((t) => PROTECTED.has(t));
      if (hit) return `🛡️  branch-guard : push direct vers "${hit}" interdit.\n${BRANCH_HELP}`;
      return null;
    }
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------------------------
// git-safe
// ---------------------------------------------------------------------------------------------

const RESTORE_VALUES = new Set(["-s", "--source", "--conflict", "--pathspec-from-file"]);
const REBASE_VALUES = new Set(["-s", "-X", "-x", "--strategy", "--strategy-option", "--exec", "--onto", "-C"]);

function gitSafe(c) {
  switch (c.sub) {
    case "reset":
      if (c.args.includes("--hard"))
        return "🛡️  git-safe : git reset --hard efface les changements non commités, sans retour possible.\nAlternative : git stash, ou git reset --soft pour préserver les changements.\nSi c'est vraiment voulu : demande à l'utilisateur d'exécuter la commande lui-même.";
      return null;
    case "push": {
      const p = parseArgs(c.args, PUSH_VALUES);
      const lease = [...p.flags, ...p.values.keys()].some((f) => f === "--force-with-lease");
      const forced = has(p, "--force", "-f") && !lease;
      const plus = [...p.pos.slice(1), ...p.rest].some((s) => s.startsWith("+"));
      if (forced || plus)
        return "🛡️  git-safe : git push forcé (--force, -f ou refspec +branche) écrase l'historique du serveur.\nAlternative : --force-with-lease, ou un nouveau commit qui annule (git revert).";
      return null;
    }
    case "checkout": {
      const p = parseArgs(c.args, CHECKOUT_VALUES);
      const message = "🛡️  git-safe : ce git checkout écrase des changements non commités (fichiers restaurés ou -f).\nAlternative : git stash pour les mettre de côté, ou demande à l'utilisateur de le faire lui-même.";
      if (has(p, "-f", "--force")) return message;
      if (p.rest.length) return message;
      if (has(p, "-b", "-B", "--orphan")) return null;
      if (p.pos.length > 1) return message;
      const target = p.pos[0];
      if (target === undefined || target === "-") return null;
      if (target === "." || (existsSync(resolve(c.dir, target)) && !isRef(c.dir, target))) return message;
      return null;
    }
    case "restore": {
      const p = parseArgs(c.args, RESTORE_VALUES);
      // --staged seul ne fait que retirer de l'index : les fichiers restent intacts.
      if (has(p, "-S", "--staged") && !has(p, "-W", "--worktree")) return null;
      return "🛡️  git-safe : git restore efface les changements non commités des fichiers visés.\nAlternative : git stash pour les mettre de côté ; git restore --staged <fichier> pour seulement les retirer de l'index.";
    }
    case "clean":
      if (has(parseArgs(c.args, new Set(["-e", "--exclude"])), "-n", "--dry-run")) return null;
      return "🛡️  git-safe : git clean supprime des fichiers non suivis sans retour possible.\nAlternative : git clean -n d'abord (simulation) pour voir ce qui serait supprimé, puis demande à l'utilisateur.";
    case "branch": {
      const p = parseArgs(c.args);
      if (has(p, "-D") || (has(p, "-d", "--delete") && has(p, "-f", "--force")))
        return "🛡️  git-safe : git branch -D supprime une branche même si elle n'est pas fusionnée.\nAlternative : git branch -d (refuse si non fusionnée), ou vérifier d'abord que la branche est fusionnée.";
      return null;
    }
    case "rebase":
      if (has(parseArgs(c.args, REBASE_VALUES), "-i", "--interactive"))
        return "🛡️  git-safe : git rebase -i demande un terminal interactif et casse en automatique.\nAlternative : rebase non interactif (git rebase <base>), ou laisser l'utilisateur le faire à la main.";
      return null;
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------------------------
// secret-scan
// ---------------------------------------------------------------------------------------------

export const SECRET_PATTERNS = [
  ["clé Stripe (sk_live_)", /sk_live_[A-Za-z0-9]{20,}/],
  ["clé Stripe de test (sk_test_)", /sk_test_[A-Za-z0-9]{20,}/],
  ["clé Stripe restreinte (rk_live_ / rk_test_)", /rk_(?:live|test)_[A-Za-z0-9]{20,}/],
  ["clé secrète Supabase (sb_secret_)", /sb_secret_[A-Za-z0-9_-]{20,}/],
  ["clé Resend (re_)", /\bre_[A-Za-z0-9]{20,}/],
  ["clé Brevo (xkeysib-)", /xkeysib-[A-Za-z0-9]{30,}/],
  ["clé AWS (AKIA)", /AKIA[0-9A-Z]{16}/],
  ["jeton GitHub (ghp_ / gho_ / github_pat_)", /gh[po]_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{40,}/],
  ["clé privée (BEGIN … PRIVATE KEY)", /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/],
];

const ENV_RE = /(^|\/)\.env($|\.)/;
const ENV_OK_RE = /(^|\/)\.env\.example$/;
const ADD_INTERACTIVE = ["-p", "--patch", "-i", "--interactive", "-e", "--edit"];
const COMMIT_VALUES = new Set([
  "-m", "-F", "-C", "-c", "-t", "--message", "--file", "--reuse-message", "--reedit-message", "--template",
  "--author", "--date", "--fixup", "--squash", "--cleanup", "--trailer", "--pathspec-from-file",
]);

// Lignes ajoutées d'un diff (pas les lignes retirées : retirer un secret n'est pas bloqué).
export function addedLines(diff) {
  return diff.split("\n").filter((l) => l.startsWith("+") && !l.startsWith("+++"));
}

export function findSecrets({ names, diff }) {
  const envFiles = names.filter((n) => ENV_RE.test(n) && !ENV_OK_RE.test(n));
  const added = addedLines(diff).join("\n");
  const secret = SECRET_PATTERNS.find(([, re]) => re.test(added));
  const consoleLogs = addedLines(diff).filter((l) => /console\.log\(/.test(l)).length;
  return { envFiles, secret: secret ? secret[0] : null, consoleLogs };
}

// Rejoue les git add / git commit -a / git commit <fichiers> d'un dépôt dans une copie de son
// index, puis lit ce que le commit contiendrait. null : rien à vérifier.
function simulateStaging(repo, commands) {
  const tmp = mkdtempSync(join(tmpdir(), "ottho-git-guard-"));
  try {
    const index = join(tmp, "index");
    if (existsSync(repo.index)) copyFileSync(repo.index, index);
    const env = { ...process.env, GIT_INDEX_FILE: index };
    for (const c of commands) {
      if (c.sub === "add" || c.sub === "stage") {
        if (c.args.some((a) => ADD_INTERACTIVE.includes(a))) continue;
        git(c.dir, ["add", ...c.args], env);
      } else if (c.sub === "commit") {
        const p = parseArgs(c.args, COMMIT_VALUES);
        if (has(p, "-a", "--all")) git(c.dir, ["add", "-u"], env);
        const paths = [...p.pos, ...p.rest];
        if (paths.length) git(c.dir, ["add", "--", ...paths], env);
      }
    }
    const top = repo.top;
    const names = git(top, ["-c", "core.quotePath=false", "diff", "--cached", "--name-only", "--no-renames"], env).out.split(/\r?\n/).filter(Boolean);
    const diff = names.length ? git(top, ["diff", "--cached", "--no-color", "--no-ext-diff", "--no-renames", "-U0"], env).out : "";
    return { names, diff };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

function secretScan(repo, commands) {
  if (!commands.some((c) => ["add", "stage", "commit"].includes(c.sub))) return { block: null, warning: null };
  const staged = simulateStaging(repo, commands);
  const { envFiles, secret, consoleLogs } = findSecrets(staged);
  if (envFiles.length) {
    return {
      block: `🛡️  secret-scan : fichier .env sur le point d'être enregistré dans Git, interdit.\nFichiers concernés :\n${envFiles.map((f) => `  - ${f}`).join("\n")}\nAction : ne pas l'ajouter (git restore --staged <fichier> s'il est déjà dans l'index) et le mettre dans .gitignore. Seul .env.example (sans vraies valeurs) se versionne.`,
      warning: null,
    };
  }
  if (secret) {
    return {
      block: `🛡️  secret-scan : secret détecté dans ce qui serait enregistré : ${secret}.\nAction : retirer le secret du code et le mettre dans .env.local (ignoré par Git), lu via process.env ; puis git restore --staged <fichier> s'il est déjà dans l'index, et recommencer.`,
      warning: null,
    };
  }
  return {
    block: null,
    warning: consoleLogs ? `⚠️  secret-scan : ${consoleLogs} ligne(s) console.log ajoutée(s). Pense à les retirer ou à utiliser un logger avant de fusionner vers develop.` : null,
  };
}

// ---------------------------------------------------------------------------------------------
// Vérification d'une commande
// ---------------------------------------------------------------------------------------------

// blocks : explications des blocages (vide : commande autorisée) ; warnings : avertissements.
export function check(command, { projectDir, cwd = projectDir }) {
  const blocks = [];
  const warnings = [];
  const commands = gitCommands(command, cwd);
  if (!commands.length) return { blocks, warnings };
  const cache = new Map();
  const project = repoOf(cache, projectDir);
  // Branche suivie d'une commande à l'autre (git checkout main && git commit), par worktree.
  const branches = new Map();
  const byRepo = new Map();
  for (const c of commands) {
    const safe = gitSafe(c);
    if (safe) blocks.push(safe);
    const repo = repoOf(cache, c.dir);
    if (!repo) continue;
    if (!branches.has(repo.top)) branches.set(repo.top, repo.branch);
    if (project && repo.common === project.common) {
      const guard = branchGuard(c, branches.get(repo.top));
      if (guard) blocks.push(guard);
    }
    const next = branchAfter(c);
    if (next !== undefined) branches.set(repo.top, next);
    if (!byRepo.has(repo.top)) byRepo.set(repo.top, { repo, commands: [] });
    byRepo.get(repo.top).commands.push(c);
  }
  for (const { repo, commands: list } of byRepo.values()) {
    const { block, warning } = secretScan(repo, list);
    if (block) blocks.push(block);
    if (warning) warnings.push(warning);
  }
  return { blocks: [...new Set(blocks)], warnings };
}

function main() {
  let payload;
  try {
    payload = JSON.parse(readFileSync(0, "utf8"));
  } catch {
    return 0;
  }
  const command = payload?.tool_input?.command;
  if (typeof command !== "string" || !command.trim()) return 0;
  const projectDir = process.env.CLAUDE_PROJECT_DIR || payload.cwd || process.cwd();
  const { blocks, warnings } = check(command, { projectDir, cwd: payload.cwd || projectDir });
  if (blocks.length) {
    process.stderr.write(`${blocks.join("\n\n")}\n`);
    return 2;
  }
  if (warnings.length) process.stderr.write(`${warnings.join("\n")}\n`);
  return 0;
}

const invoked = process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
if (invoked) {
  let code;
  try {
    code = main();
  } catch (err) {
    // Erreur imprévue : signalée (sortie 1, visible dans Claude Code) sans bloquer.
    process.stderr.write(`gardes Git (ottho-code-app) : erreur interne, commande non vérifiée : ${err?.message ?? err}\n`);
    code = 1;
  }
  process.exit(code);
}
