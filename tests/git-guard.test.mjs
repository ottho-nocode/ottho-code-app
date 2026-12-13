import { after, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { check, gitCommands, pushTargets } from "../scripts/git-guard.mjs";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const WRAPPER = join(ROOT, "scripts", "git-guard.sh");
const isWindows = process.platform === "win32";

// Fausses clés assemblées à l'exécution : ce fichier ne contient aucun motif que le secret-scan
// bloquerait (il doit pouvoir être commité avec le plugin activé).
const FAKE = {
  stripe: "sk_" + "live_" + "a1B2c3D4e5F6g7H8i9J0k1L2",
  supabase: "sb_" + "secret_" + "Zx9Yw8Vu7Ts6Rq5Po4Nm3Lk",
  pem: "-----BEGIN " + "OPENSSH PRIVATE KEY-----",
};

for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"]) delete process.env[k];

const dirs = [];
after(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
const tempDir = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), "git-guard-")));
  dirs.push(d);
  return d;
};
const git = (dir, ...args) => execFileSync("git", ["-C", dir, ...args], { stdio: "pipe", windowsHide: true }).toString();

// Dépôt de test : un commit sur main, une branche develop, puis la branche demandée.
function repo({ branch = "main", dir = tempDir() } = {}) {
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "test@example.com");
  git(dir, "config", "user.name", "Test");
  git(dir, "config", "commit.gpgsign", "false");
  writeFileSync(join(dir, "a.txt"), "a\n");
  writeFileSync(join(dir, ".gitignore"), "node_modules/\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "init");
  git(dir, "branch", "develop");
  if (branch !== "main") git(dir, "checkout", "-q", "-b", branch);
  return dir;
}

const blocked = (dir, command, re = undefined, cwd = dir) => {
  const { blocks } = check(command, { projectDir: dir, cwd });
  assert.ok(blocks.length, `devrait bloquer : ${command}`);
  if (re) assert.match(blocks.join("\n"), re, command);
};
const allowed = (dir, command, cwd = dir) => {
  const { blocks } = check(command, { projectDir: dir, cwd });
  assert.deepEqual(blocks, [], `devrait passer : ${command}`);
};

// ---------------------------------------------------------------------------------------------
// Découpage de la commande
// ---------------------------------------------------------------------------------------------

test("découpage : cd, git -C, git -c clé=valeur ; le texte entre guillemets n'est pas une commande", () => {
  const cmds = gitCommands('cd sub && git -C .. -c user.name=x commit -m "a && git push origin main"', "/p");
  assert.deepEqual(cmds, [{ dir: "/p", sub: "commit", args: ["-m", "a && git push origin main"] }]);
});

test("découpage : message de commit en heredoc (forme de Claude Code) : un seul appel à git", () => {
  const command = "git commit -m \"$(cat <<'EOF'\nfeat(US-01): connexion\n\nNe jamais faire git push origin main (1) ni \"git reset --hard\".\nEOF\n)\"";
  const cmds = gitCommands(command, "/p");
  assert.equal(cmds.length, 1);
  assert.equal(cmds[0].sub, "commit");
});

test("découpage : corps d'un heredoc ignoré, commande suivante lue ; redirections retirées", () => {
  const cmds = gitCommands("cat > notes.md <<EOF\ngit push origin main\nEOF\ngit push origin feature/x 2>&1 | tail -5", "/p");
  assert.deepEqual(cmds, [{ dir: "/p", sub: "push", args: ["origin", "feature/x"] }]);
});

test("découpage : bash -c, bash -lc, eval et substitutions sont lus ; echo \"git …\" ne l'est pas", () => {
  assert.equal(gitCommands('bash -c "git push origin main"', "/p")[0].sub, "push");
  assert.equal(gitCommands("bash -lc 'git reset --hard'", "/p")[0].sub, "reset");
  assert.equal(gitCommands('eval "git clean -fd"', "/p")[0].sub, "clean");
  assert.equal(gitCommands("x=$(git rev-parse HEAD) && echo $x", "/p")[0].sub, "rev-parse");
  assert.deepEqual(gitCommands('echo "git reset --hard" && GIT_X=1 time git status', "/p"), [{ dir: "/p", sub: "status", args: [] }]);
});

test("pushTargets : branches du serveur modifiées par un git push", () => {
  assert.deepEqual(pushTargets(["-u", "origin", "main"], "feature/x").targets, ["main"]);
  assert.deepEqual(pushTargets(["origin", "HEAD:main"], "feature/x").targets, ["main"]);
  assert.deepEqual(pushTargets([], "main").targets, ["main"]);
  assert.deepEqual(pushTargets(["origin"], "feature/x").targets, ["feature/x"]);
  assert.deepEqual(pushTargets(["origin", "+feature/x:refs/heads/develop"], "feature/x").targets, ["develop"]);
  assert.deepEqual(pushTargets(["origin", "--delete", "main"], "feature/x").targets, ["main"]);
  assert.deepEqual(pushTargets(["origin", "--tags"], "main").targets, []);
  assert.equal(pushTargets(["--all", "origin"], "feature/x").all, true);
});

// ---------------------------------------------------------------------------------------------
// branch-guard
// ---------------------------------------------------------------------------------------------

test("branch-guard sur main : commit, fusion et toutes les formes de push vers main bloqués", () => {
  const dir = repo();
  for (const command of [
    "git commit -m x",
    "git -c user.name=x commit -m y",
    "git push origin main",
    "git push -u origin main",
    "git push origin HEAD:main",
    "git push",
    "git push origin feature/x:main",
    "git push --all origin",
    "git merge feature/US-01-x",
    "git cherry-pick abc123",
    "git pull origin feature/US-01-x",
    'bash -c "git push origin main"',
  ]) {
    blocked(dir, command, /branch-guard/);
  }
});

test("branch-guard sur main : mise à jour depuis le serveur et création de branche autorisées", () => {
  const dir = repo();
  for (const command of [
    "git pull",
    "git pull origin main",
    "git merge origin/main",
    "git merge --abort",
    "git checkout -b feature/US-02-y && git commit -m x",
    "git switch -c fix/bug && git push -u origin fix/bug",
    "git status",
    "git log --oneline -5",
  ]) {
    allowed(dir, command);
  }
});

test("branch-guard sur une branche feature : travail normal autorisé, texte des messages ignoré", () => {
  const dir = repo({ branch: "feature/US-01-x" });
  for (const command of [
    'git commit -m "doc: ne jamais faire git push origin main"',
    "git commit -m \"$(cat <<'EOF'\nfeat(US-01): x\n\ngit push origin main\nEOF\n)\"",
    "git push -u origin feature/US-01-x",
    "git push",
    "git push origin HEAD",
    // Séquence de /new-feature.
    "git checkout develop && git pull origin develop && git checkout -b feature/US-02-y",
  ]) {
    allowed(dir, command);
  }
});

test("branch-guard : la branche change dans la commande (git checkout main && git commit) : bloqué", () => {
  const dir = repo({ branch: "feature/US-01-x" });
  blocked(dir, "git checkout main && git commit -m x", /commit direct interdit sur "main"/);
  blocked(dir, "git switch develop && git merge feature/US-01-x", /fusion directe dans "develop"/);
  blocked(dir, "git checkout develop && git push", /push direct vers "develop"/);
});

test("branch-guard : un autre dépôt n'est pas concerné ; un worktree du projet l'est", () => {
  const dir = repo({ branch: "feature/US-01-x" });
  const other = repo();
  allowed(dir, `cd ${other} && git commit -m x`);
  allowed(dir, `git -C ${other} commit -m x`);
  // Worktree du même dépôt (développement en parallèle), sur develop puis sur une branche feature.
  const wt = join(tempDir(), "wt");
  git(dir, "worktree", "add", "-q", wt, "develop");
  blocked(dir, `cd ${wt} && git commit -m x`, /commit direct interdit sur "develop"/);
  blocked(dir, "git commit -m x", /develop/, wt);
  const wt2 = join(tempDir(), "wt2");
  git(dir, "worktree", "add", "-q", "-b", "feature/US-02-y", wt2);
  allowed(dir, "git commit -m x && git push -u origin feature/US-02-y", wt2);
});

// ---------------------------------------------------------------------------------------------
// git-safe
// ---------------------------------------------------------------------------------------------

test("git-safe : commandes destructrices bloquées, sous toutes leurs formes", () => {
  const dir = repo({ branch: "feature/US-01-x" });
  for (const command of [
    "git reset --hard",
    "git reset HEAD~1 --hard",
    "git reset --hard origin/main",
    "git push --force origin feature/US-01-x",
    "git push -f",
    "git push -uf origin feature/US-01-x",
    "git push origin +feature/US-01-x",
    "git checkout -- a.txt",
    "git checkout .",
    "git checkout HEAD -- a.txt",
    "git checkout a.txt",
    "git checkout -f develop",
    "git restore .",
    "git restore a.txt",
    "git restore --staged --worktree a.txt",
    "git clean -fd",
    "git clean -f",
    "git branch -D old",
    "git branch -d -f old",
    "git branch --delete --force old",
    "git rebase -i develop",
    `cd ${tmpdir()} && git reset --hard`,
  ]) {
    blocked(dir, command, /git-safe/);
  }
});

test("git-safe : commandes sûres autorisées", () => {
  const dir = repo({ branch: "feature/US-01-x" });
  for (const command of [
    "git push --force-with-lease origin feature/US-01-x",
    "git restore --staged a.txt",
    "git clean -n",
    "git clean -nd",
    "git checkout develop",
    "git checkout -b feature/US-03-z",
    "git branch -d old",
    "git reset --soft HEAD~1",
    "git reset HEAD a.txt",
    'git log --grep="reset --hard"',
    'echo "git reset --hard"',
    'git commit -m "git reset --hard est interdit"',
  ]) {
    allowed(dir, command);
  }
});

// ---------------------------------------------------------------------------------------------
// secret-scan
// ---------------------------------------------------------------------------------------------

test("secret-scan : .env ajouté dans la même commande que le commit : bloqué, index réel intact", () => {
  const dir = repo({ branch: "feature/US-01-x" });
  writeFileSync(join(dir, ".env"), `STRIPE_SECRET_KEY=${FAKE.stripe}\n`);
  for (const command of ['git add .env && git commit -m "wip"', 'git add -A && git commit -m "wip"', "git add .", "git add . && git commit -m wip"]) {
    blocked(dir, command, /secret-scan : fichier \.env/);
  }
  assert.equal(git(dir, "diff", "--cached", "--name-only"), "");
  // Déjà dans l'index (deux commandes séparées) : bloqué aussi.
  git(dir, "add", ".env");
  blocked(dir, 'git commit -m "wip"', /\.env/);
});

test("secret-scan : .env ignoré par .gitignore non ajouté par git add -A ; forcé (-f) : bloqué ; .env.example autorisé", () => {
  const dir = repo({ branch: "feature/US-01-x" });
  appendFileSync(join(dir, ".gitignore"), ".env\n");
  git(dir, "commit", "-qam", "ignore .env");
  writeFileSync(join(dir, ".env"), "SECRET=1\n");
  writeFileSync(join(dir, ".env.example"), "STRIPE_SECRET_KEY=\n");
  allowed(dir, "git add -A && git commit -m x");
  allowed(dir, "git add .env.example && git commit -m x");
  blocked(dir, "git add -f .env && git commit -m x", /\.env/);
});

test("secret-scan : clé dans un fichier suivi : commit -am, -a -m, add puis commit, commit <fichier> bloqués", () => {
  const dir = repo({ branch: "feature/US-01-x" });
  appendFileSync(join(dir, "a.txt"), `const key = "${FAKE.stripe}";\n`);
  for (const command of ['git commit -am "x"', 'git commit -a -m "x"', "git add a.txt && git commit -m x", "git commit -m x a.txt"]) {
    blocked(dir, command, /secret détecté.*Stripe/);
  }
  // Rien dans l'index et ni -a ni fichier : ce commit n'enregistre pas la clé.
  allowed(dir, "git commit -m x");
});

test("secret-scan : clé privée et clé secrète Supabase dans un nouveau fichier : bloqué", () => {
  const dir = repo({ branch: "feature/US-01-x" });
  writeFileSync(join(dir, "deploy_key"), `${FAKE.pem}\nb3BlbnNzaC1rZXk=\n`);
  blocked(dir, "git add -A && git commit -m key", /clé privée/);
  rmSync(join(dir, "deploy_key"));
  mkdirSync(join(dir, "lib"));
  writeFileSync(join(dir, "lib", "supabase.ts"), `export const key = "${FAKE.supabase}";\n`);
  blocked(dir, "git add lib/supabase.ts && git commit -m x", /Supabase/);
});

test("secret-scan : retirer une clé déjà commitée est autorisé (seules les lignes ajoutées comptent)", () => {
  const dir = repo({ branch: "feature/US-01-x" });
  writeFileSync(join(dir, "config.ts"), `export const key = "${FAKE.stripe}";\nexport const n = 1;\n`);
  git(dir, "add", "config.ts");
  git(dir, "commit", "-qm", "ancienne erreur");
  writeFileSync(join(dir, "config.ts"), "export const key = process.env.STRIPE_SECRET_KEY;\nexport const n = 1;\n");
  allowed(dir, 'git commit -am "retire la clé du code"');
});

test("secret-scan : s'applique aussi à un autre dépôt et à un dépôt sans commit", () => {
  const dir = repo({ branch: "feature/US-01-x" });
  const other = repo();
  writeFileSync(join(other, ".env"), "X=1\n");
  blocked(dir, `cd ${other} && git add -A && git commit -m x`, /\.env/);
  const fresh = tempDir();
  git(fresh, "init", "-q", "-b", "feature/US-01-x");
  writeFileSync(join(fresh, ".env"), "X=1\n");
  blocked(fresh, 'git add -A && git commit -m "init"', /\.env/);
});

test("secret-scan : console.log ajouté : simple avertissement", () => {
  const dir = repo({ branch: "feature/US-01-x" });
  writeFileSync(join(dir, "page.tsx"), 'console.log("debug");\n');
  const { blocks, warnings } = check("git add -A && git commit -m x", { projectDir: dir });
  assert.deepEqual(blocks, []);
  assert.match(warnings.join("\n"), /1 ligne\(s\) console\.log/);
});

// ---------------------------------------------------------------------------------------------
// Hook complet : lanceur git-guard.sh
// ---------------------------------------------------------------------------------------------

const runHook = (dir, command, env = { ...process.env, CLAUDE_PROJECT_DIR: dir }, bash = "bash") =>
  spawnSync(bash, [WRAPPER], {
    input: JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command }, cwd: dir }),
    env,
    encoding: "utf8",
    windowsHide: true,
  });

test("hook : sortie 2 et explication sur stderr pour un blocage, 0 sinon ; entrée illisible : 0", () => {
  const dir = repo();
  const r = runHook(dir, "git push -u origin main");
  assert.equal(r.status, 2);
  assert.match(r.stderr, /branch-guard : push direct vers "main" interdit/);
  assert.equal(runHook(dir, "ls -la").status, 0);
  const bad = spawnSync("bash", [WRAPPER], { input: "pas du json", encoding: "utf8", windowsHide: true });
  assert.equal(bad.status, 0);
});

test("hook sans Node : toute commande git bloquée avec l'explication, les autres passent", { skip: isWindows }, () => {
  const dir = repo({ branch: "feature/US-01-x" });
  const bin = tempDir();
  const which = (name) => execFileSync("bash", ["-c", `command -v ${name}`]).toString().trim();
  for (const name of ["cat", "grep", "dirname"]) symlinkSync(which(name), join(bin, name));
  const env = { PATH: bin, CLAUDE_PROJECT_DIR: dir };
  const r = runHook(dir, "git status", env, which("bash"));
  assert.equal(r.status, 2);
  assert.match(r.stderr, /Node\.js est introuvable/);
  assert.equal(runHook(dir, "ls -la", env, which("bash")).status, 0);
});

test("hooks.json : les commandes Bash passent par git-guard.sh, exécutable", () => {
  const hooks = JSON.parse(readFileSync(join(ROOT, "hooks", "hooks.json"), "utf8")).hooks;
  const bash = hooks.PreToolUse.find((h) => h.matcher === "Bash");
  assert.deepEqual(
    bash.hooks.map((h) => h.command),
    ['"${CLAUDE_PLUGIN_ROOT}"/scripts/git-guard.sh'],
  );
  if (!isWindows) assert.ok(statSync(WRAPPER).mode & 0o111, "git-guard.sh doit être exécutable");
});
