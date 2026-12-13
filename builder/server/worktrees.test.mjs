import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { startApp } from "./app.mjs";
import { collectDeliverables, readDeliverable } from "./deliverables.mjs";
import { deriveFeatures, readSnapshot } from "./features.mjs";
import { collectQuestions } from "./questions.mjs";
import { signature } from "./signature.mjs";
import { tempDir } from "./tmpdirs.mjs";
import { listProjectDocs, readProjectFile } from "./viewer.mjs";
import { featureCopies, splitCopyPath } from "./worktrees.mjs";

const put = async (dir, rel, text) => {
  await mkdir(dirname(join(dir, rel)), { recursive: true });
  await writeFile(join(dir, rel), text);
};
const history = (validated) => `\n## Historique\n\n- 2026-12-01 : Création.\n${validated ? "- 2026-12-02 : Validé par l'utilisateur.\n" : ""}`;
const COPY = ".claude/worktrees/US-02-panier";

// Projet : US-01 dans le dossier principal ; US-02 dans sa copie de travail (qui contient aussi,
// venue de develop, une ancienne fiche US-01) ; des dossiers qui ne sont pas des copies de features.
async function project() {
  const dir = await tempDir("op-wt-");
  await put(dir, "specs/US-01-accueil.md", `# US-01 Accueil\n${history(true)}`);
  await put(dir, `${COPY}/.git`, "gitdir: /ailleurs/.git/worktrees/US-02-panier\n");
  await put(dir, `${COPY}/specs/US-01-accueil.md`, "# US-01 Ancienne version\n");
  await put(dir, `${COPY}/specs/US-02-panier.md`, `# US-02 Panier\n\n## 7. Questions ouvertes\n\n- [ ] Livraison offerte dès 50 euros ? (posée par spec-writer)\n${history(true)}`);
  await put(dir, `${COPY}/plans/US-02-panier.md`, `# Plan US-02\n${history(false)}`);
  await put(dir, `${COPY}/reviews/US-02-panier-review.md`, "APPROUVÉ\n");
  await put(dir, `${COPY}/e2e/US-02-panier.spec.ts`, "test()\n");
  await put(dir, `${COPY}/design/US-02-panier.md`, `# Maquettes\n> Maquettes : https://claude.ai/artifact/abc123\n${history(false)}`);
  await put(dir, `${COPY}/design/US-02-panier/Panier.dc.html`, "<html><body><p>Panier</p><script>alert(1)</script></body></html>");
  await put(dir, `${COPY}/design/US-02-panier/canvas.json`, JSON.stringify({ order: ["Panier.dc.html"], boards: { "Panier.dc.html": { title: "Panier", x: 0, y: 0, w: 390, h: 844 } } }));
  await put(dir, `${COPY}/.env.local`, "SECRET=1\n");
  await put(dir, `${COPY}/node_modules/x/README.md`, "# dépendance\n");
  await put(dir, ".claude/worktrees/US-03-sans-git/specs/US-03-sans-git.md", "# pas une copie\n");
  await put(dir, ".claude/worktrees/agent-a1b2/.git", "gitdir: x\n");
  await put(dir, ".claude/settings.json", "{}");
  return dir;
}

test("featureCopies et splitCopyPath : seulement les copies Git de features", async () => {
  const dir = await project();
  await symlink(join(dir, COPY), join(dir, ".claude/worktrees/US-04-lien")).catch(() => {});
  const copies = await featureCopies(dir);
  assert.deepEqual(copies.map((c) => [c.us, c.rel]), [["US-02", COPY]]);
  assert.deepEqual(splitCopyPath(`${COPY}/design/a.png`), { copy: "US-02-panier", prefix: `${COPY}/`, inner: "design/a.png" });
  assert.deepEqual(splitCopyPath("design/a.png"), { copy: null, prefix: "", inner: "design/a.png" });
  assert.equal(splitCopyPath(".claude/worktrees/agent-1/x.md").copy, null);
  assert.deepEqual(await featureCopies(await tempDir("op-wt-vide-")), []);
});

test("readSnapshot : la copie apporte sa feature (et seulement elle)", async () => {
  const snap = await readSnapshot(await project());
  assert.deepEqual([...snap.specs].sort(), ["US-01", "US-02"]);
  assert.deepEqual([...snap.plans], ["US-02"]);
  assert.equal(snap.reviews.get("US-02"), "ok");
  assert.ok(snap.e2e.has("US-02"));
  assert.equal(snap.titles.get("US-01"), "Accueil", "l'ancienne fiche de la copie n'écrase pas celle du projet");
  assert.equal(snap.titles.get("US-02"), "Panier");
  const features = deriveFeatures(snap, []).features;
  assert.deepEqual(features.map((f) => [f.us, f.copy]), [["US-01", null], ["US-02", COPY]]);
});

test("une copie toute neuve (sans fiche ni commit) apparaît déjà comme feature", async () => {
  const dir = await tempDir("op-wt-neuve-");
  await put(dir, ".claude/worktrees/US-05-profil/.git", "gitdir: x\n");
  const [feature] = deriveFeatures(await readSnapshot(dir), []).features;
  assert.equal(feature.us, "US-05");
  assert.equal(feature.copy, ".claude/worktrees/US-05-profil");
  assert.equal(feature.columns.spec, "todo");
});

test("livrables : chemins relatifs au projet, maquettes de la copie, lecture d'un livrable", async () => {
  const dir = await project();
  const list = await collectDeliverables(dir);
  assert.deepEqual(
    list.map((d) => [d.agent, d.us, d.file, d.validated]),
    [
      ["spec-writer", "US-01", "specs/US-01-accueil.md", true],
      ["spec-writer", "US-02", `${COPY}/specs/US-02-panier.md`, true],
      ["designer", "US-02", `${COPY}/design/US-02-panier.md`, false],
      ["architect", "US-02", `${COPY}/plans/US-02-panier.md`, false],
    ],
  );
  const mockups = list.find((d) => d.agent === "designer").mockups;
  assert.deepEqual(mockups.links, ["https://claude.ai/artifact/abc123"]);
  assert.deepEqual(mockups.screens.map((s) => [s.path, s.title]), [[`${COPY}/design/US-02-panier/Panier.dc.html`, "Panier"]]);

  const plan = await readDeliverable({ projectDir: dir, us: "US-02", agent: "architect" });
  assert.equal(plan.file, `${COPY}/plans/US-02-panier.md`);
  assert.match(plan.content, /Plan US-02/);
  assert.equal((await readDeliverable({ projectDir: dir, us: "US-01", agent: "spec-writer" })).file, "specs/US-01-accueil.md");
  await assert.rejects(readDeliverable({ projectDir: dir, us: "US-03", agent: "spec-writer" }), /introuvable/);
});

test("questions : celles de la fiche de la copie, réponse à consigner dans cette fiche", async () => {
  const qs = await collectQuestions({ projectDir: await project(), runs: [{ us: "US-02", agent: "architect", state: "done", questions: ["Stocker le panier en base ou en local ?"] }] });
  const fromSpec = qs.find((q) => q.origin === "livrable");
  assert.equal(fromSpec.text, "Livraison offerte dès 50 euros ?");
  assert.deepEqual(fromSpec.target, { file: `${COPY}/specs/US-02-panier.md` });
  assert.deepEqual(qs.find((q) => q.origin !== "livrable").target, { file: `${COPY}/specs/US-02-panier.md` });
});

test("viewer : livrables de la copie consultables, rien de caché ni hors de la copie", async () => {
  const dir = await project();
  const spec = await readProjectFile(dir, `${COPY}/specs/US-02-panier.md`);
  assert.equal(spec.kind, "markdown");
  for (const bad of [`${COPY}/.env.local`, `${COPY}/node_modules/x/README.md`, ".claude/settings.json", `${COPY}/../../settings.json`, ".claude/worktrees/agent-a1b2/x.md"]) {
    await assert.rejects(readProjectFile(dir, bad), /non consultable|introuvable|texte/, bad);
  }
  const docs = (await listProjectDocs(dir)).map((d) => d.path);
  assert.ok(docs.includes(`${COPY}/specs/US-02-panier.md`));
  assert.ok(docs.includes(`${COPY}/plans/US-02-panier.md`));
  assert.ok(!docs.includes(`${COPY}/specs/US-01-accueil.md`), "pas l'ancienne fiche venue de develop");
  assert.ok(docs.indexOf("specs/US-01-accueil.md") < docs.indexOf(`${COPY}/specs/US-02-panier.md`));
});

test("signature : une fiche modifiée dans une copie relance l'affichage", async () => {
  const dir = await project();
  const before = await signature(dir, 0);
  await put(dir, `${COPY}/specs/US-02-panier.md`, "# US-02 Panier modifié\n");
  assert.notEqual(await signature(dir, 0), before);
  const again = await signature(dir, 0);
  await put(dir, `${COPY}/node_modules/x/autre.js`, "x");
  assert.equal(await signature(dir, 0), again, "node_modules d'une copie n'est pas surveillé");
});

test("GET /api/design-preview et /api/design-file : maquettes d'une copie, jamais en dehors de son design/", async (t) => {
  const dir = await project();
  await put(dir, `${COPY}/design/US-02-panier/panier.png`, "PNGDATA");
  await put(dir, "package.json", "{}");
  const app = await startApp({ projectDir: dir, pluginDir: null, distDir: dir, port: 0 });
  t.after(() => app.close());
  const get = (route, p) => fetch(`http://127.0.0.1:${app.port}/api/${route}?path=${encodeURIComponent(p)}`);
  const page = await get("design-preview", `${COPY}/design/US-02-panier/Panier.dc.html`);
  assert.equal(page.status, 200);
  assert.equal(/<script/i.test(await page.text()), false);
  assert.equal((await get("design-file", `${COPY}/design/US-02-panier/panier.png`)).status, 200);
  for (const bad of [`${COPY}/specs/US-02-panier.md`, `${COPY}/design/../../../../package.json`, `${COPY}/design/../.env.local`, ".claude/worktrees/US-02-panier/x.html"]) {
    assert.equal((await get("design-preview", bad)).status, 404, bad);
  }
});
