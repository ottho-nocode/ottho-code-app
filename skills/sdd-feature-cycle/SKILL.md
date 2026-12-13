---
name: sdd-feature-cycle
description: Use when the user wants to add one or several features, build a new module, implement user stories, or asks about how to ship a feature with the Ottho method. Guides through the 4-phase SDD cycle (Specify → Plan → Implement → Validate), run in parallel for several features (one git worktree each, 3 at a time) with a single grouped human validation of specs and plans.
---

# Cycle SDD par feature — Ottho Code App

Quand l'utilisateur demande à **ajouter une fonctionnalité** / **nouvelle feature** / **implémenter une US** / **construire un module**, applique ce cycle.

## Principes

- **4 phases strictes** : Specify → Plan → Implement → Validate.
- **Plusieurs features en parallèle** : la commande `/new-feature` mène chaque feature dans sa copie de travail (worktree Git `.claude/worktrees/US-XX-slug`, branche `feature/US-XX-slug` créée depuis `develop`), 3 à la fois. Lance-la dès que l'utilisateur demande une ou plusieurs features : c'est le chemin par défaut, même pour une seule.
- **Une validation humaine groupée**, entre le cadrage (Specify + Plan) et le code : l'utilisateur valide d'un coup les fiches, maquettes et plans de toutes les features. Ensuite Implement, Validate et la PR s'enchaînent sans arrêt ; il relit les PR à la fin. Ne passe **jamais** au code d'une feature sans son OK explicite.
- **Validation donnée dans le terminal** : consigne-la à la fin de la section `## Historique` du livrable validé (spec, maquettes, plan) avec la ligne `- AAAA-MM-JJ : Validé par l'utilisateur.` ; Ottho Builder 2 la lit (voir `agency-method`, « Validations »).
- **Une fiche spec + un plan + des tests + de la doc** par feature.
- **Pas en même temps sur les mêmes fichiers** : deux features qui touchent le même fichier, la même table ou la même route codent l'une après l'autre (la seconde part du travail de la première).

## Phase 1 — Specify

**Objectif** : produire la fiche fonctionnalité SDD complète.

1. Si la feature mérite un cadrage (problème pas clair, plusieurs personas concernés) : invoquer `brainstorming` pour clarifier vision et personas de la feature.
2. Invoquer `spec-writer` pour formaliser la fiche dans `/specs/US-XX-<slug>.md` (template : `${CLAUDE_PLUGIN_ROOT}/templates/feature-spec.md.template`).
3. Si la feature a une dimension UI/UX : invoquer `designer` pour wireframes puis maquettes.
## Phase 2 — Plan

**Objectif** : produire le plan technique.

1. Invoquer `architect` (mode feature) pour produire `/plans/US-XX-<slug>.md` (template : `${CLAUDE_PLUGIN_ROOT}/templates/plan.md.template`).
2. **STOP** : validation humaine groupée de la spec, des maquettes et du plan (de toutes les features en cours de cadrage).

## Phase 3 — Implement

**Objectif** : produire le code de la feature.

1. Invoquer `developer` avec la spec et le plan validés en contexte.
2. `developer` commit au fil de l'eau sous forme `feat(US-XX): ...`.

## Phase 4 — Validate

**Objectif** : garantir qualité + conformité aux critères d'acceptation.

1. Invoquer `code-reviewer` (audit qualité/sécurité/perf, lecture seule) et `tester` (tests écrits et exécutés) **en même temps**.
2. Revue **CORRECTIONS REQUISES** ou tests rouges : re-invoquer `developer` avec les deux rapports, puis revue et tests à nouveau (3 tours au plus).
3. Revue **APPROUVÉ** et tests verts : passer au Post-Validate.

## Post-Validate

1. Invoquer `doc-writer` pour mettre à jour la doc.
2. Contrôles finaux, push et PR vers `develop` (étapes de `/ship-feature`, enchaînées par `/new-feature`).

## Templates de référence

- Fiche feature : `${CLAUDE_PLUGIN_ROOT}/templates/feature-spec.md.template`
- Plan technique : `${CLAUDE_PLUGIN_ROOT}/templates/plan.md.template`

## Récapitulatif rapide

```
Pour chaque feature, 3 features à la fois, chacune dans sa copie de travail :

spec-writer → designer (si UI) → architect                   ← Specify + Plan
   ↓ validation humaine groupée (toutes les features d'un coup)
developer                                                    ← Implement
   ↓
code-reviewer ∥ tester  (corrections par developer, 3 tours) ← Validate
   ↓
doc-writer → contrôles → push → PR vers develop              ← Post-Validate
```

## Designer : publication des maquettes

Dans `/new-feature`, `designer` tourne en arrière-plan comme les autres : il prépare le canevas dans `/design/US-XX-<slug>/` (Ottho Builder 2 l'affiche déjà) et demande à la session principale de le publier ; la session principale le publie avec l'outil `Artifact` juste avant la validation groupée (c'est elle qui peut demander l'autorisation à l'utilisateur).

Appelé seul hors de `/new-feature` (maquettes du niveau projet, reprise d'une maquette), **lance `designer` au premier plan** (`run_in_background: false`) : il publie lui-même le canevas Claude Design, ce qui demande l'autorisation de l'utilisateur, et le canevas s'ouvre alors dans son navigateur.
