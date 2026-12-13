import { after, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { create, findProject, includeFiles, list, nextUs, phaseOf, prune, remove, resolveBase, slugify, testsVerdict } from "../scripts/worktree.mjs";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SCRIPT = join(ROOT, "scripts", "worktree.mjs");
for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"]) delete process.env[k];

const dirs = [];
after(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
const tempDir = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), "worktree-")));
  dirs.push(d);
  return d;
};
const git = (dir, ...args) => execFileSync("git", ["-C", dir, ...args], { stdio: "pipe", windowsHide: true }).toString().trim();
const write = (dir, rel, text) => {
  mkdirSync(dirname(join(dir, rel)), { recursive: true });
  writeFileSync(join(dir, rel), text);
};
const commit = (dir, rel, text, message) => {
  write(dir, rel, text);
  git(dir, "add", rel);
  git(dir, "commit", "-q", "-m", message);
};

// Projet de test : serveur (dépôt nu), clone avec main et develop poussées, .env.local ignoré.
function project() {
  const base = tempDir();
  const origin = join(base, "origin.git");
  const dir = join(base, "app");
  git(base, "init", "-q", "--bare", "-b", "main", origin);
  git(base, "clone", "-q", origin, dir);
  for (const [k, v] of [["user.email", "test@example.com"], ["user.name", "Test"], ["commit.gpgsign", "false"]]) git(dir, "config", k, v);
  git(dir, "checkout", "-q", "-b", "main");
  write(dir, ".gitignore", ".env\n.env.local\nnode_modules\n");
  write(dir, ".env.example", "PUBLIC=1\n");
  commit(dir, "README.md", "app\n", "init");
  git(dir, "add", ".gitignore", ".env.example");
  git(dir, "commit", "-q", "-m", "config");
  git(dir, "checkout", "-q", "-b", "develop");
  git(dir, "push", "-q", "-u", "origin", "main", "develop");
  write(dir, ".env.local", "SECRET=local\n");
  return { dir, origin, base };
}

const spec = (title, validated) => `# ${title}\n\nContenu.\n\n## Historique\n\n- 2026-12-01 : Création par \`spec-writer\`.\n${validated ? "- 2026-12-02 : Validé par l'utilisateur.\n" : ""}`;

test("slugify : minuscules, sans accents, tirets, 40 caractères au plus", () => {
  assert.equal(slugify("Paiement Stripé !"), "paiement-stripe");
  assert.equal(slugify("US-04 Connexion par lien magique"), "connexion-par-lien-magique");
  assert.equal(slugify("   "), "feature");
  assert.ok(slugify("a".repeat(80)).length <= 40);
});

test("findProject : depuis une copie de travail, renvoie le projet principal", () => {
  const { dir } = project();
  const p = findProject(dir);
  const made = create(p, "US-01", "accueil", { fetch: false });
  assert.equal(findProject(made.dir).root, p.root);
});

test("next-us : après les livrables, les copies et les branches (locales et serveur)", () => {
  const { dir } = project();
  commit(dir, "specs/US-01-accueil.md", spec("Accueil"), "docs(US-01): spec");
  commit(dir, "docs/questions/US-02.md", "# Questions : US-02\n", "docs: questions");
  git(dir, "branch", "feature/US-03-profil");
  git(dir, "push", "-q", "origin", "feature/US-03-profil");
  git(dir, "branch", "-D", "feature/US-03-profil");
  const p = findProject(dir);
  assert.deepEqual(nextUs(p, 2), ["US-04", "US-05"]);
  git(dir, "rm", "-q", "--cached", "docs/questions/US-02.md");
  write(dir, "docs/questions/US-11.md", "# Questions : US-11\n");
  assert.deepEqual(nextUs(p), ["US-12"], "docs/questions/US-XX.md compte aussi");
  rmSync(join(dir, "docs/questions/US-11.md"));
  create(p, "US-07", "panier", { fetch: false });
  assert.deepEqual(nextUs(p), ["US-08"]);
  assert.deepEqual(nextUs(findProject(tempDirRepo())), ["US-01"]);
});

function tempDirRepo() {
  const d = tempDir();
  git(d, "init", "-q", "-b", "main");
  git(d, "-c", "user.email=t@e.st", "-c", "user.name=T", "commit", "-q", "--allow-empty", "-m", "init");
  return d;
}

test("create : branche feature depuis le develop le plus récent, fichiers d'environnement, port, exclusion", () => {
  const { dir, base } = project();
  // Quelqu'un a poussé sur develop : le develop local est en retard.
  const other = join(base, "other");
  git(base, "clone", "-q", "-b", "develop", join(base, "origin.git"), other);
  commit(other, "news.md", "nouveau\n", "chore: nouveauté");
  git(other, "push", "-q", "origin", "develop");

  const p = findProject(dir);
  const made = create(p, "US-04", "Paiement Stripe", { fetch: true });
  assert.equal(made.created, true);
  assert.equal(made.branch, "feature/US-04-paiement-stripe");
  assert.equal(made.relDir, ".claude/worktrees/US-04-paiement-stripe");
  assert.equal(made.port, 3201);
  assert.equal(made.phase, "cadrage");
  assert.deepEqual(made.copied, [".env.local"]);
  assert.equal(readFileSync(join(made.dir, ".env.local"), "utf8"), "SECRET=local\n");
  assert.ok(existsSync(join(made.dir, "news.md")), "part de origin/develop, plus récent");
  assert.equal(made.diffBase, "origin/develop", "le develop local, en retard, gonflerait la revue");
  assert.equal(git(made.dir, "rev-parse", "--abbrev-ref", "HEAD"), "feature/US-04-paiement-stripe");
  assert.equal(spawnSync("git", ["-C", made.dir, "rev-parse", "@{u}"], { windowsHide: true }).status === 0, false, "pas de suivi de develop");
  // Dossier principal intact et propre ; la copie aussi.
  assert.equal(git(dir, "rev-parse", "--abbrev-ref", "HEAD"), "develop");
  assert.equal(git(dir, "status", "--porcelain"), "");
  assert.equal(git(made.dir, "status", "--porcelain"), "");
  assert.match(readFileSync(join(dir, ".git", "info", "exclude"), "utf8"), /^\/\.claude\/worktrees\/$/m);

  const second = create(p, "US-05", "profil", { fetch: false });
  assert.equal(second.port, 3202);
  const again = create(p, "US-04", "autre nom", { fetch: false });
  assert.equal(again.created, false);
  assert.equal(again.dir, made.dir);
  assert.equal(list(p).length, 2);
  assert.equal(readFileSync(join(dir, ".git", "info", "exclude"), "utf8").match(/^\/\.claude\/worktrees\/$/gm).length, 1, "ajoutée une seule fois");
});

test("create : --base empile sur une autre fonctionnalité ; branche existante réutilisée", () => {
  const { dir } = project();
  const p = findProject(dir);
  const first = create(p, "US-01", "auth", { fetch: false });
  commit(first.dir, "src/auth.ts", "export {}\n", "feat(US-01): auth");
  const stacked = create(p, "US-02", "profil", { base: first.branch, fetch: false });
  assert.equal(stacked.base, "feature/US-01-auth");
  assert.equal(stacked.diffBase, "feature/US-01-auth");
  assert.ok(existsSync(join(stacked.dir, "src", "auth.ts")));
  assert.equal(stacked.commits, 0, "les commits de US-01 ne comptent pas pour US-02");

  git(dir, "branch", "feature/US-09-ancien-nom", "develop");
  const reused = create(p, "US-09", "nouveau nom", { fetch: false });
  assert.equal(reused.branch, "feature/US-09-ancien-nom");
  assert.throws(() => create(p, "US-03", "x", { base: "inexistante", fetch: false }), /Branche de départ introuvable/);
  assert.throws(() => create(p, "pas-un-numero", "x", { fetch: false }), /invalide/);
});

test("create : refuse une branche ouverte dans le dossier principal", () => {
  const { dir } = project();
  git(dir, "checkout", "-q", "-b", "feature/US-06-x");
  assert.throws(() => create(findProject(dir), "US-06", "x", { fetch: false }), /ouverte dans le dossier principal/);
});

test("includeFiles : .worktreeinclude (noms, étoiles, chemins), jamais de lien symbolique", () => {
  const d = tempDir();
  write(d, ".worktreeinclude", "# commentaire\n.env.local\nconfig/*.secret\n!ignore\nsupabase/\n");
  write(d, ".env.local", "a");
  write(d, ".env", "pas listé");
  write(d, "config/a.secret", "b");
  write(d, "config/b.txt", "c");
  assert.deepEqual(includeFiles(d), [".env.local", "config/a.secret"]);
  const e = tempDir();
  write(e, ".env", "x");
  write(e, ".env.test.local", "y");
  write(e, "env.txt", "z");
  if (process.platform !== "win32") symlinkSync("/etc/hostname", join(e, ".env.piege"));
  assert.deepEqual(includeFiles(e), [".env", ".env.test.local"]);
});

test("list : la phase suit les livrables, les commits, la revue, les tests et le serveur", () => {
  const { dir } = project();
  const p = findProject(dir);
  const wt = create(p, "US-01", "accueil", { fetch: false }).dir;
  const phase = () => list(p, "US-01")[0];

  assert.equal(phase().phase, "cadrage");
  commit(wt, "specs/US-01-accueil.md", spec("US-01 Accueil", false), "docs(US-01): spec");
  commit(wt, "plans/US-01-accueil.md", spec("Plan", false), "docs(US-01): plan");
  assert.equal(phase().phase, "a-valider");
  commit(wt, "specs/US-01-accueil.md", spec("US-01 Accueil", true), "docs(US-01): spec validée");
  commit(wt, "plans/US-01-accueil.md", spec("Plan", true), "docs(US-01): plan validé");
  assert.equal(phase().phase, "code");
  assert.equal(phase().specValidated, true);
  commit(wt, "src/page.tsx", "export default 1\n", "feat(US-01): page d'accueil");
  assert.equal(phase().phase, "revue");
  assert.equal(phase().codeCommits, 1);
  write(wt, "reviews/US-01-accueil-review.md", "CORRECTIONS REQUISES\n");
  assert.equal(phase().dirty, true);
  assert.equal(phase().review, "ko");
  write(wt, "reviews/US-01-accueil-review.md", "CORRECTIONS REQUISES\n…\nAPPROUVÉ\n");
  assert.equal(phase().phase, "tests");
  write(wt, "reviews/test-report-US-01.md", "Verdict tests : ROUGES\n");
  assert.equal(phase().tests, "rouges");
  write(wt, "reviews/test-report-US-01.md", "Verdict tests : **VERTS**\n");
  assert.equal(phase().phase, "a-livrer");
  git(wt, "add", "-A");
  git(wt, "commit", "-q", "-m", "docs(US-01): rapports");
  git(wt, "push", "-q", "-u", "origin", "feature/US-01-accueil");
  assert.equal(phase().phase, "livree");
  assert.equal(phase().merged, false);
});

test("testsVerdict : ligne de verdict, sinon nombre de FAIL de la ligne Résultat", () => {
  assert.equal(testsVerdict("…\nVerdict tests : ROUGES\n…\nVerdict tests : VERTS\n"), "verts");
  assert.equal(testsVerdict("# Rapport\nRésultat : 12 PASS · 0 PASS ⚠ · 0 FAIL · couverture 100 %\n"), "verts");
  assert.equal(testsVerdict("Résultat : 5 PASS · 1 PASS ⚠ · 2 FAIL\n"), "rouges");
  assert.equal(testsVerdict("Résultat : 2 FAIL\nVerdict tests : **VERTS**\n"), "verts");
  assert.equal(testsVerdict("| 1 | Critère | FAIL |\n"), null);
  assert.equal(testsVerdict(""), null);
});

test("phaseOf : fusionnée prime sur tout le reste", () => {
  assert.equal(phaseOf({ merged: true }), "fusionnee");
  assert.equal(phaseOf({ merged: false, pushed: true, codeCommits: 0, spec: null }), "cadrage");
});

test("remove et prune : seulement les copies propres ; prune ne retire que le fusionné (squash compris)", () => {
  const { dir } = project();
  const p = findProject(dir);
  const merged = create(p, "US-01", "fusionnee", { fetch: false });
  commit(merged.dir, "a.txt", "a\n", "feat(US-01): a");
  const squashed = create(p, "US-02", "squash", { fetch: false });
  commit(squashed.dir, "b.txt", "b1\n", "feat(US-02): b");
  commit(squashed.dir, "b.txt", "b2\n", "fix(US-02): b");
  const open = create(p, "US-03", "en-cours", { fetch: false });
  commit(open.dir, "c.txt", "c\n", "feat(US-03): c");
  const fresh = create(p, "US-04", "neuve", { fetch: false });

  // Fusion classique de US-01, fusion « squash » de US-02, sur develop (comme une PR GitHub).
  git(dir, "merge", "-q", "--no-ff", "-m", "Merge US-01", merged.branch);
  git(dir, "merge", "-q", "--squash", squashed.branch);
  git(dir, "commit", "-q", "-m", "US-02 (#2)");
  git(dir, "push", "-q", "origin", "develop");

  write(open.dir, "c.txt", "brouillon\n");
  assert.throws(() => remove(p, "US-03"), /non commitées/);
  assert.equal(list(p, "US-04")[0].merged, false, "une copie neuve n'est pas « fusionnée »");

  const result = prune(p, { fetch: true });
  assert.deepEqual(result.removed, ["US-01", "US-02"]);
  assert.deepEqual(result.kept.map((k) => k.us), ["US-03", "US-04"]);
  assert.ok(!existsSync(merged.dir) && !existsSync(squashed.dir) && existsSync(open.dir));
  assert.ok(!existsSync(join(p.worktreesDir, "US-01-fusionnee.json")));
  assert.equal(spawnSync("git", ["-C", dir, "rev-parse", "--verify", "-q", merged.branch], { windowsHide: true }).status === 0, false, "branche fusionnée supprimée");

  assert.deepEqual(remove(p, "US-04"), { removed: "US-04-neuve", branch: "feature/US-04-neuve" });
  assert.ok(git(dir, "branch", "--list", "feature/US-04-neuve"), "remove garde la branche");
  assert.throws(() => remove(p, "US-04"), /Aucune copie/);
});

test("resolveBase : develop local en avance (non poussé) l'emporte ; sans develop, main", () => {
  const { dir } = project();
  commit(dir, "local.md", "x\n", "chore: local");
  assert.deepEqual(resolveBase(dir), { name: "develop", ref: "develop" });
  git(dir, "push", "-q", "origin", "develop");
  assert.deepEqual(resolveBase(dir), { name: "develop", ref: "origin/develop" });
  assert.equal(resolveBase(tempDirRepo()).name, "main");
});

test("CLI : JSON sur la sortie standard ; erreur lisible et code 1", () => {
  const { dir } = project();
  const env = { ...process.env, CLAUDE_PROJECT_DIR: dir };
  const cli = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { env, encoding: "utf8", windowsHide: true });
  const made = cli("create", "US-02", "Liste", "des", "tâches", "--no-fetch");
  assert.equal(made.status, 0, made.stderr);
  assert.equal(JSON.parse(made.stdout).branch, "feature/US-02-liste-des-taches");
  const listed = JSON.parse(cli("list").stdout);
  assert.equal(listed.worktrees[0].us, "US-02");
  assert.deepEqual(JSON.parse(cli("next-us", "3").stdout).next, ["US-03", "US-04", "US-05"]);
  const bad = cli("create");
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /Usage/);
  assert.equal(cli("inconnue").status, 1);
});
