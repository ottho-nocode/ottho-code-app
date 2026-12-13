---
description: Développe une ou plusieurs fonctionnalités en parallèle (3 à la fois) : cadrage, une seule validation groupée, puis code, revue, tests et PR sans intervention.
argument-hint: '["Titre 1" "Titre 2" …] [--max N]'
---

# /new-feature

Développe des fonctionnalités **en parallèle**, chacune dans sa copie de travail (worktree Git) : `.claude/worktrees/US-XX-<slug>`, sur sa branche `feature/US-XX-<slug>`. L'utilisateur n'intervient qu'**une fois**, pour valider d'un coup les fiches et les plans de toutes les fonctionnalités. Ensuite le code, la revue, les tests, la doc et la PR s'enchaînent seuls ; il relit les PR à la fin.

**Arguments** (`$ARGUMENTS`) :

- des titres entre guillemets (`"Page de connexion" "Paiement Stripe"`) : une fonctionnalité par titre ;
- sans titre : reprend les copies de travail en cours s'il y en a ; sinon, prend les fonctionnalités MVP de `docs/PRD.md` (section « Fonctionnalités MVP ») qui n'ont pas encore de fiche, dans l'ordre du PRD ;
- `--max N` : nombre de fonctionnalités menées en même temps (3 par défaut, 5 au plus).

L'outil des copies de travail, appelé avec Bash depuis le dossier du projet :

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/worktree.mjs" <commande>
```

| Commande | Effet |
|---|---|
| `next-us <n>` | les `n` prochains numéros libres (fiches, copies, branches locales et distantes comprises) |
| `create US-XX "<titre>" [--base <branche>] [--no-fetch]` | crée la copie depuis le `develop` le plus récent (ou `--base`), y recopie `.env.local` et les fichiers de `.worktreeinclude`, lui donne un port (3201 à 3299) ; sans effet si elle existe |
| `list [US-XX]` | état de chaque copie : `dir`, `branch`, `port`, `diffBase`, fiche et plan validés, commits, revue, tests, poussée, fusionnée, et `phase` |
| `remove US-XX` | retire une copie sans modification en cours (la branche reste) |
| `prune` | retire les copies déjà fusionnées dans `develop` |

`phase` vaut `cadrage`, `a-valider`, `code`, `revue`, `tests`, `a-livrer`, `livree` ou `fusionnee` : c'est l'état de référence pour reprendre après une interruption.

## 1. Préparer

1. Vérifie que `develop` existe (`git branch -a --list develop origin/develop`). Sinon : le projet n'est pas initialisé, propose `/init-agency-project` et arrête-toi.
2. `list` : les copies dont la phase n'est ni `livree` ni `fusionnee` sont **reprises** (dis-le en une ligne), à l'étape qui correspond à leur phase.
3. Les nouvelles fonctionnalités : les titres donnés ; sans titre, aucune s'il y a des copies reprises, sinon celles du PRD (voir Arguments). Écarte celles qui ont déjà une fiche (`specs/US-*`) ou une copie au titre proche, et dis lesquelles.
4. `next-us <n>` pour leurs numéros, puis `create` pour chacune, tout de suite (les numéros sont ainsi réservés) : `--no-fetch` à partir de la deuxième. Le dossier principal du projet ne change pas de branche.
5. Annonce le plan en quelques lignes : les fonctionnalités, leur numéro, « 3 à la fois », et ce qui attend l'utilisateur (une validation groupée, puis les PR à relire). Ajoute une fois : « Pour que tout s'enchaîne sans te demander d'autorisation à chaque commande, passe Claude Code en mode auto (Maj+Tab). »

## 2. Lancer les agents : les règles communes

- **Toujours en arrière-plan** (`run_in_background: true`). Tu es notifié à la fin de chaque agent : enchaîne alors l'étape suivante de **cette** fonctionnalité, sans attendre les autres.
- **N fonctionnalités à la fois** au plus (3 par défaut) : une fonctionnalité occupe une place tant qu'un de ses agents travaille ou qu'elle attend son tour d'étape. Quand une place se libère, démarre la suivante dans l'ordre des numéros.
- **Chaque demande d'agent commence par ce bloc**, la ligne `Fonctionnalité` en premier (Ottho Builder 2 en tire le numéro) :

  ```
  Fonctionnalité : US-04 « Paiement Stripe »
  Dossier de travail : <dir donné par list>
  Branche : feature/US-04-paiement-stripe
  Port : <port>
  Base de comparaison : <diffBase>
  Mode automatique : cadrage   (ou : développement)
  ```

  Puis la consigne de l'étape, avec les chemins des livrables **dans la copie** (`<dir>/specs/US-04-paiement-stripe.md`). Les agents savent travailler dans ce dossier (section « Dossier de travail » de chacun).
- **Tu commites toi-même** ce que produisent les agents qui n'ont pas Bash (spec-writer, designer, architect, doc-writer) et les rapports de code-reviewer, dans la copie : `cd "<dir>" && git add <fichiers> && git commit -m "docs(US-XX): <livrable>"`. Jamais `git add -A` dans le dossier principal ; jamais de commit hors d'une copie.
- **Questions des agents** : en mode `cadrage`, elles sont posées avec une recommandation et gardées pour la validation groupée. En mode `développement`, les agents tranchent eux-mêmes et le disent dans « Décisions prises sans toi » : garde ces décisions pour la PR et le bilan, et consigne chacune dans la section « Questions ouvertes » de la fiche (`- [x] question ? (posée par <agent>)` puis `  > Réponse (AAAA-MM-JJ) : suivre la recommandation, <choix> (décidé pendant le développement).`).
- **Fonctionnalité bloquée** (accès ou clé manquante, action payante, 3 tours de correction sans succès, conflit de fusion, contrôle final rouge après correction) : arrête-la, note pourquoi, libère sa place, continue les autres. Tu la signales au bilan. Ne pose pas la question tout de suite : les autres fonctionnalités n'attendent pas.
- Ne touche jamais au dossier principal du projet (aucun fichier, aucune branche) ni à `main`/`develop`.

## 3. Phase A : cadrage en parallèle

Pour chaque fonctionnalité, à la suite (mode `cadrage`) :

1. **`spec-writer`** : fiche `<dir>/specs/US-XX-<slug>.md` à partir du titre, du PRD et de `docs/questions/US-XX.md` s'il existe. Pas de `brainstorming` ici : spec-writer pose ses questions avec une recommandation et avance avec elle. Commit `docs(US-XX): spec`.
2. **`designer`** si la fiche a une dimension interface (section « Notes UX/UI », ou recommandation de spec-writer) : en arrière-plan, il prépare le canevas dans `<dir>/design/US-XX-<slug>/` et te demande de le publier. Commit `docs(US-XX): maquettes`. Garde sa demande de publication pour l'étape 4.
3. **`architect`** (mode feature) : plan `<dir>/plans/US-XX-<slug>.md`. Commit `docs(US-XX): plan`.

Quand toutes les fonctionnalités ont fini leur cadrage :

4. **Maquettes** : publie chaque canevas préparé avec l'outil `Artifact`, comme le designer le demande, et note le lien dans son livrable (puis commit). Outil absent ou refusé : continue, les écrans restent visibles dans Ottho Builder 2.
5. **Chevauchements** : compare les plans deux à deux (sections « Composants à créer / modifier », « API routes », « Schéma BDD »). Deux fonctionnalités qui créent ou modifient le même fichier, la même table ou la même route ne codent pas en même temps : la plus haute **dépend** de l'autre. Note chaque dépendance avec sa raison en une ligne.

## 4. La validation groupée : le seul arrêt

Termine ton tour par un récapitulatif, une fonctionnalité après l'autre, court et sans jargon :

- titre, puis en 2 ou 3 phrases ce que l'utilisateur pourra faire ;
- chemins de la fiche, du plan et des maquettes (relatifs au projet : `.claude/worktrees/US-04-…/specs/…`), lien du canevas s'il est publié ;
- **Choix techniques retenus** : les questions techniques des agents (formats, arrondis, cas limites, messages d'erreur, versions, bibliothèques), une ligne chacune avec la recommandation appliquée. Ce ne sont pas des questions : l'utilisateur ne code pas, il peut les lire et en contester une ;
- l'ordre de passage : les dépendances (« US-05 commencera son code après US-04 : même table `orders` »).

Puis le bloc, toujours en dernier, **10 puces au plus** :

```
Questions pour toi :
- Je valide tout et tu suis tes recommandations ? (recommandé)
- <une puce par question qui change ce que l'utilisateur final voit ou peut faire, avec la recommandation>
```

Une question de produit (prix, textes affichés, qui a le droit de faire quoi, ce qui est inclus ou non) reste une question ; un choix d'implémentation n'en est pas une.

**Arrête-toi.** Sur la réponse :

- **Accord explicite** (« je valide tout », « OK, suis tes recos », ou feature par feature) : pour chaque fonctionnalité validée, consigne les réponses dans la section « Questions ouvertes » de la fiche, ajoute `- AAAA-MM-JJ : Validé par l'utilisateur.` à la fin de la section `## Historique` de la fiche, du livrable de maquettes s'il existe et du plan, puis commit `docs(US-XX): validation`. Vérifie avec `list` : la phase doit être `code`.
- **Changement demandé** sur une fonctionnalité : relance spec-writer et/ou architect dans sa copie avec la réponse ; les fonctionnalités validées passent à la phase B **sans attendre**. Une fois la révision faite, redemande la validation de celle-ci seulement.
- **Fonctionnalité abandonnée** : `remove US-XX` (la branche reste, rien n'est perdu).
- Ne valide **jamais** à la place de l'utilisateur, ni sur un silence.

## 5. Phase B : développement automatique

Pour chaque fonctionnalité validée (mode `développement`), dans l'ordre des numéros, N à la fois :

1. **Dépendance** : si elle dépend d'une autre, attends que celle-ci soit en phase `a-livrer` ou au-delà, puis récupère son travail : `cd "<dir>" && git merge --no-edit <branche de l'autre>`. Conflit : `cd "<dir>" && git merge --abort`, fonctionnalité bloquée.
2. **`developer`** : implémente la fiche et le plan validés, commits `feat(US-XX): …`.
3. **`code-reviewer` et `tester` en même temps**, deux agents en arrière-plan sur la même copie : la revue lit `git diff <diffBase>...HEAD` (tu écris son rapport dans `<dir>/reviews/US-XX-<slug>-review.md` et tu le commites) ; tester écrit et lance les tests sur le port de la fonctionnalité et rédige `<dir>/reviews/test-report-US-XX.md`, qui se termine par la ligne `Verdict tests : VERTS` ou `ROUGES` (si elle manque, ajoute celle de sa réponse et commite).
4. **Corrections** : revue `CORRECTIONS REQUISES` ou `Verdict tests : ROUGES` → `developer` reçoit les deux rapports, corrige, puis revue et tests repartent ensemble. **3 tours au plus**, ensuite la fonctionnalité est bloquée. Points `PASS ⚠` du rapport de tests : un tour de correction si l'analyse décrit un défaut visible (texte coupé, éléments qui se chevauchent, écran vide) ; les autres vont dans la PR, rubrique « Points visuels à vérifier ».
5. **`doc-writer`** : README, CHANGELOG (`## [Unreleased]`), doc d'API si besoin. Commit `docs(US-XX): documentation`.
6. **Contrôles finaux** dans la copie, chaque script seulement s'il existe dans `package.json` : `cd "<dir>" && npm test -- --run`, puis `npm run lint`, `npm run typecheck`, `npm run build`, et `git status --porcelain` vide. Un échec : un tour de `developer` avec l'erreur, puis les contrôles à nouveau ; second échec : bloquée.
7. **Push** : `cd "<dir>" && git push -u origin feature/US-XX-<slug>`.
8. **PR vers `develop`** (MCP `github`, sinon `gh pr create` lancé dans la copie) : titre `[US-XX] <titre>` ; corps : ce que fait la fonctionnalité en 3 lignes, liens vers la fiche, le plan et le rapport de tests, « Décisions prises sans toi », « Points visuels à vérifier ». **Brouillon** si elle dépend d'une PR pas encore fusionnée (dis laquelle). Puis la note Notion si le MCP `notion` est branché.
9. Sa place se libère : démarre la fonctionnalité suivante.

## 6. Bilan

Quand plus rien ne tourne, un tableau : US, titre, état (PR ouverte avec son lien, ou bloquée avec la raison en une phrase), puis :

- les décisions prises sans l'utilisateur, regroupées par fonctionnalité ;
- ce qu'il doit faire lui-même : relire et fusionner les PR (dans l'ordre des dépendances), débloquer ce qui l'est (clé, accès), répondre aux questions restantes ;
- « Fusionne les PR une par une. Après chaque fusion, dis-le moi : je mets à jour les autres pour qu'elles restent fusionnables, puis je retire les copies de travail déjà fusionnées. » (étape 7).

## 7. Après une fusion : mettre à jour les autres PR

Des features développées en même temps touchent souvent les mêmes endroits (CHANGELOG, README, menu de navigation, liste de routes) : une fois la première PR fusionnée, les suivantes peuvent être en conflit avec `develop`. Quand l'utilisateur dit qu'une PR est fusionnée (ou demande de « faire le ménage » ou de « mettre à jour les PR ») :

1. `prune` : retire les copies déjà fusionnées.
2. Pour chaque copie restante dont la PR est ouverte (phase `livree`) : `cd "<dir>" && git fetch origin && git merge --no-edit origin/develop`.
   - Sans conflit : contrôles finaux (étape 5.6), puis `git push`.
   - Conflit d'ajouts des deux côtés (entrées de CHANGELOG ou de README, liens de menu, routes ou exports ajoutés) : garde les deux, dans l'ordre des numéros de feature, puis `git add` et `git commit --no-edit`, contrôles, `git push`.
   - Autre conflit : `developer` (mode `développement`) le résout dans la copie en respectant les deux fiches validées ; puis revue et tests comme à l'étape 5.3, contrôles, `git push`. Échec : `git merge --abort`, signale-le.
   - Jamais de rebase ni de force-push : la PR se met à jour toute seule avec le nouveau commit de fusion.
3. Une PR brouillon dont la dépendance vient d'être fusionnée : retire-lui le statut brouillon (MCP `github`), en le disant.
4. Résume en une ligne par PR : à jour, ou ce qui bloque.

## Règles strictes

- Une seule validation humaine : la validation groupée de la phase A (plus, le cas échéant, celle d'une fonctionnalité révisée). Le reste ne s'arrête pas pour demander.
- Aucun commit sur `main` ou `develop`, aucune PR vers `main`, jamais de force-push : les gardes du plugin les bloquent de toute façon.
- Tout se passe dans les copies de travail ; le dossier principal du projet reste tel que l'utilisateur l'a laissé.
- Vérifications (tests, lint, build) toujours lancées **dans la copie** de la fonctionnalité, jamais dans le dossier principal tant que des copies existent : leurs fichiers seraient comptés avec ceux du projet.
- Aucune action destructrice sans accord explicite : `remove` et `prune` ne retirent que des copies sans modification en cours, et gardent les branches non fusionnées.
