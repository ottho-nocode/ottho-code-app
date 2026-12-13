---
description: Finalise une feature validée (doc + PR vers develop + notification Notion), dans sa copie de travail ou sur la branche courante.
argument-hint: "[US-XX]"
---

# /ship-feature

Finalise une feature ayant passé la phase Validate. `/new-feature` enchaîne déjà ces étapes tout seul : cette commande sert à les relancer à la main sur une feature.

**Argument** (`$ARGUMENTS`) : `US-XX`, facultatif.

## Trouver la feature

Comme `/validate-feature` : `node "${CLAUDE_PLUGIN_ROOT}/scripts/worktree.mjs" list US-XX` ; une copie de travail correspond → tout se passe dans son dossier (`dir`), chaque commande Bash précédée de `cd "<dir>" && ` ; aucune copie → branche courante du dossier du projet, qui doit être `feature/US-XX-<slug>`.

## Pré-requis

- `code-reviewer` a APPROUVÉ (`review` = `ok` dans `list`, ou rapport `/reviews/US-XX-<slug>-review.md`).
- `tester` a tous les tests verts (`tests` = `verts`, ou rapport `/reviews/test-report-US-XX.md`).

## Séquence d'exécution

1. **Vérifier les pré-requis**, dans le dossier de la feature :
   - `git status --porcelain` vide (commits prêts à pousser).
   - `npm test -- --run --reporter=verbose` : tous verts.
   - `npm run lint && npm run typecheck && npm run build` : tous verts (chaque script seulement s'il existe dans `package.json`).
   - Si l'un échoue : afficher l'erreur et **refuser** de continuer.
2. **Invoquer `doc-writer`** pour mettre à jour :
   - `README.md` (si feature visible utilisateur)
   - `/docs/api.md` (si nouveaux endpoints)
   - `CHANGELOG.md` (entrée `## [Unreleased]`)
3. **Commit doc** : `docs(US-XX): update README and CHANGELOG`.
4. **Push** : `git push -u origin feature/US-XX-<slug>`.
5. **Ouvrir la PR** vers `develop` via le MCP `github` (sinon `gh pr create`, lancé dans le dossier de la feature) :
   - Titre : `[US-XX] Titre de la US`
   - Body : résumé de la feature, lien vers `/specs/US-XX-<slug>.md`, lien vers `/plans/US-XX-<slug>.md`, lien vers le rapport de tests, checklist de validation.
6. **Notification Notion** (si MCP `notion` configuré) : poster un résumé dans la page projet avec lien vers la PR.
7. Afficher : « PR ouverte : <URL>. Merge dans `develop` après revue humaine. La feature est livrée quand `develop` part vers `main` à la prochaine release. »

---

**Règles strictes** :

- Aucune PR directe vers `main` : toujours vers `develop`.
- Si un test échoue à cette étape, **refuser le ship** et renvoyer vers `/validate-feature`.
- Ne **jamais** force-push (la garde `git-safe` du plugin l'empêche de toute façon).
- Marquer la PR comme **draft** si la feature dépend d'autres PR en cours (une copie créée avec `--base feature/…`, ou qui a fusionné la branche d'une autre feature).
- Une fois la PR fusionnée, la copie de travail peut être retirée : `worktree.mjs prune` (seulement les copies fusionnées et sans modification en cours).
