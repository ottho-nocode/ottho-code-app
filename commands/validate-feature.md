---
description: Phase Validate du cycle SDD (code-reviewer et tester en même temps) sur une feature, dans sa copie de travail ou sur la branche courante.
argument-hint: "[US-XX]"
---

# /validate-feature

Exécute la phase **Validate** du cycle SDD sur une feature. `/new-feature` l'enchaîne déjà tout seul : cette commande sert à la relancer à la main sur une feature.

**Argument** (`$ARGUMENTS`) : `US-XX`, facultatif.

## Trouver la feature

1. `node "${CLAUDE_PLUGIN_ROOT}/scripts/worktree.mjs" list US-XX` (sans argument : `list`).
   - **Une copie de travail** correspond (avec l'argument, ou la seule en cours sans argument) : tout se passe dans son dossier (`dir`). Chaque demande d'agent commence par le bloc de `/new-feature` (`Fonctionnalité`, `Dossier de travail`, `Branche`, `Port`, `Base de comparaison` = `diffBase`), sans `Mode automatique` : l'utilisateur suit cette commande.
   - **Plusieurs copies** et pas d'argument : demande laquelle valider (liste des US avec leur titre).
   - **Aucune copie** : la feature est sur la branche courante du dossier du projet, qui doit être `feature/US-XX-<slug>` (`git branch --show-current`) ; sinon, refuse et explique.
2. Il faut des commits de code sur la branche (`codeCommits` de `list`, ou `git log develop..HEAD`) : sinon, il n'y a rien à valider, dis-le.

## Séquence d'exécution

1. **Invoquer `code-reviewer` et `tester` en même temps** (deux agents en arrière-plan) :
   - `code-reviewer` relit `git diff <base>...HEAD` (base : `diffBase` de la copie, sinon `develop`) ; écris son rapport dans `/reviews/US-XX-<slug>-review.md` et commite-le (`docs(US-XX): revue`).
   - `tester` écrit et lance les tests :
     - unitaires et intégration : `npm test` ;
     - E2E filmés : `npm run test:e2e` (vidéo, capture et trace par test), sur le port de la copie (`PORT=<port>`) ;
     - analyse visuelle : il ouvre chaque capture et les images extraites des vidéos (`ffmpeg`) et signale les anomalies (`PASS ⚠`) ;
     - couverture : 70 % minimum sur les fichiers modifiés ;
     - rapport de recette : `/reviews/test-report-US-XX.md`.
2. Si la revue dit **CORRECTIONS REQUISES** ou les tests sont **rouges** à cause du code :
   - Affiche le rapport (ou les deux).
   - Demande : « Je relance `developer` avec ces rapports ? (oui/non) »
   - Si oui : `developer` corrige, puis revue et tests repartent ensemble.
3. Si **au moins un `PASS ⚠`** : affiche la section « Points visuels à vérifier » du rapport et demande : « Bug à corriger ou rendu accepté ? (corriger/accepter) ». Si corriger : `developer` avec ces points, puis tests à nouveau.
4. Revue **APPROUVÉ**, tests **verts** et points visuels tranchés : « Validate OK. Tu peux maintenant lancer `/ship-feature US-XX` pour ouvrir la PR. »

---

**Règles** :

- Tu ne pousses **pas** vers le remote dans cette commande : c'est `/ship-feature` qui le fait.
- Tu ne modifies **pas** le code toi-même : tu orchestres `developer` si une correction est nécessaire.
- Tu produis un rapport final consolidé : revue de code, couverture de tests, liste des critères d'acceptation validés, avec le lien vers `/reviews/test-report-US-XX.md`.
- Dans une copie de travail : commandes Bash précédées de `cd "<dir>" && `, aucune modification du dossier principal du projet.
