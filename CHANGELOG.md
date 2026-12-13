# Changelog

Tous les changements notables de ce plugin sont documentés ici. Format basé sur [Keep a Changelog](https://keepachangelog.com/) et le plugin respecte le [SemVer](https://semver.org/).

## [1.5.0] - 2026-12-13

### Ajouté

- **Développement des features en parallèle, sans intervention.** `/new-feature` accepte plusieurs titres (ou, sans titre, prend les fonctionnalités MVP du PRD pas encore spécifiées) et mène les features **3 à la fois** (`--max N`), chacune dans sa copie de travail : un worktree Git `.claude/worktrees/US-XX-<slug>` sur la branche `feature/US-XX-<slug>`, avec ses fichiers d'environnement et son propre port. Cadrage en parallèle (spec-writer, designer, architect), puis **une seule validation groupée** des fiches, maquettes et plans, puis code, revue et tests en même temps, corrections (3 tours au plus), doc, contrôles, push et PR vers `develop` sans s'arrêter. Les questions qui surviennent pendant le développement sont tranchées selon la recommandation de l'agent et listées dans la PR (« Décisions prises sans toi »). Deux features qui touchent les mêmes fichiers ou la même table codent l'une après l'autre (PR brouillon pour la seconde). Bilan final : PR à relire, features bloquées et pourquoi. Après chaque fusion, Claude met à jour les autres PR (fusion de `develop`, petits conflits résolus, jamais de force-push) et retire les copies fusionnées. Reprise après interruption : `/new-feature` sans argument repart de l'état de chaque copie.
- **`scripts/worktree.mjs`** (Node, sans dépendance) : `next-us` (prochains numéros libres, fiches, copies et branches locales ou distantes comprises), `create` (copie depuis le `develop` le plus récent, ou empilée sur une autre feature avec `--base`, recopie de `.env.local` ou des fichiers listés dans `.worktreeinclude`, port de 3201 à 3299, exclusion de `.claude/worktrees/` dans `.git/info/exclude`), `list` (état et phase de chaque copie), `remove` et `prune` (seulement les copies sans modification en cours ; `prune` ne retire que les copies fusionnées dans `develop`, fusion « squash » de GitHub comprise).
- **Agents** : sections « Dossier de travail » (chemins absolus dans la copie, `cd "<dossier>" &&` devant chaque commande, jamais de changement de branche, `npm ci` si besoin, serveur de dev sur le port de la feature) et « Mode automatique » (cadrage : questions avec recommandation ; développement : décisions tranchées et consignées).
- **Ottho Builder 2** lit les fiches, plans, maquettes, rapports et questions des copies de travail (chemins relatifs au projet), les affiche et les surveille comme ceux du projet ; une copie toute neuve apparaît déjà comme feature.

### Modifié

- `/validate-feature` et `/ship-feature` prennent un numéro (`US-XX`) et travaillent dans la copie de la feature ; la revue de code et les tests y tournent en même temps.
- `tester` : `playwright.config.ts` lit le port dans `PORT` (serveur de dev démarré par Playwright sur ce port), données de test préfixées par le numéro de la feature.
- `code-reviewer` compare à la « Base de comparaison » donnée (le `develop` le plus récent, ou la feature sur laquelle la copie est empilée).
- Skills `sdd-feature-cycle` et `agency-method` : plus de règle « une seule feature en cours » ; designer en arrière-plan dans `/new-feature` (la session principale publie le canevas avant la validation groupée).
- Ottho Builder 2 : prompts du bandeau sans « GO PLAN » ni « GO IMPLEMENT » ; une feature d'une copie de travail se reprend avec `/new-feature` ; projet prêt : `/new-feature` lance toutes les features du MVP.
- Template `.gitignore` : `.claude/worktrees/`.

## [1.4.1] - 2026-12-13

### Corrigé

- **Gardes de sécurité Git réécrites** (`scripts/git-guard.mjs`, lancé par `scripts/git-guard.sh`, un seul hook `PreToolUse` Bash à la place de `branch-guard.sh`, `git-safe.sh` et `secret-scan.sh`). Mêmes trois gardes, mêmes messages, sans les trous trouvés en essayant les anciennes :
  - **secret-scan** : un `.env` ou une clé ajouté dans la même commande que le commit passait (`git add -A && git commit`, `git add .env && git commit`, `git commit -am`), car la garde ne regardait que l'index avant la commande. Les `git add`, `git commit -a` et `git commit <fichiers>` de la commande sont désormais rejoués dans une copie de l'index (l'index réel n'est pas touché). La détection des clés privées ne marchait jamais (le motif, qui commence par des tirets, était pris pour une option de `grep`) : corrigée et élargie (OPENSSH, EC, etc.). Seules les lignes ajoutées comptent (retirer une clé du code n'est plus bloqué). Motifs ajoutés : `rk_live_`/`rk_test_` (Stripe restreinte), `sb_secret_` (Supabase), `github_pat_`. Vérifie le dépôt réellement visé par la commande (`cd`, `git -C`), plus seulement celui du projet.
  - **branch-guard** : laissait passer `git push -u origin main`, `git push origin HEAD:main`, `git push` seul depuis `main`, `git merge` dans `main`/`develop`, et `git checkout main && git commit`. Bloque maintenant tout push qui modifierait `main` ou `develop` sur le serveur (refspecs, `--all`), les fusions, cherry-pick, revert et `git pull` d'une autre branche sur `main`/`develop` (se mettre à jour avec `git pull` reste permis), suit la branche d'une commande à l'autre, lit `git -c clé=valeur`, `bash -c "…"` et `$(…)`, et protège aussi les worktrees du projet (développement en parallèle).
  - **git-safe** : bloque aussi `git reset <ref> --hard`, `git push origin +branche`, `git push -uf`, `git checkout .`, `git checkout <fichier>`, `git checkout -f`, `git restore` (sauf `--staged` seul), `git clean` hors simulation (`-n`), `git branch -d -f`.
  - Le texte d'un message de commit (heredoc compris) n'est jamais pris pour une commande.
- **Plus besoin de Python.** Les anciennes gardes demandaient `python3` : sans lui (fréquent sous Windows), elles échouaient sans bloquer et ne protégeaient plus rien, sans que personne le sache. Elles tournent désormais avec Node (20 ou plus, déjà requis par le plugin). Sans Node, toute commande `git` est bloquée avec l'explication, au lieu de passer en silence.
- **Journal des agents** (`.claude/pipeline-events.jsonl`) : depuis la 1.4.0, il n'était plus réduit qu'au lancement d'Ottho Builder 2 ; sans `/pipeline`, il grossissait sans fin (et le panneau « Agents Ottho » le relit en entier). Le hook le réduit lui-même aux 1 000 dernières lignes au-delà de 5 Mo.
- **Message d'Ottho Builder 2** quand il ne tourne pas : il disait encore qu'il démarre avec Claude Code ; il renvoie à `/pipeline`.
- **README** : prérequis Node.js indiqué, tableau des gardes à jour, conseil d'activer la protection des branches sur GitHub, mention périmée de Pencil retirée.

### Ajouté

- **Icône du plugin** (`.claude-plugin/icon.png`, 1024 px) : le robot développeur sur le dégradé chaud Ottho. À remplacer avant la première soumission au catalogue si une autre est préférée (le catalogue ne la prend qu'une fois).

## [1.4.0] — 2026-11-21

### Modifié

- **Ottho Builder 2 ne s'ouvre plus tout seul.** Le hook `SessionStart` qui le démarrait et ouvrait le navigateur à chaque session Claude Code est retiré de `hooks.json` : la commande `/pipeline` est désormais son seul lanceur (`scripts/visual-engine.mjs --open`, qui le retrouve ou le démarre détaché, puis ouvre le navigateur). Le script garde son mode hook, simplement plus branché au démarrage.
- **Arrêt du Builder** : plus de session inscrite au démarrage, donc plus d'arrêt « avec Claude Code ». Il s'arrête 30 min après la fermeture de son dernier onglet (`--idle-exit 30`, panneau Équipe compris). Le hook `SessionEnd` reste en place pour un Builder lancé avec `--session`.

## [1.3.1] — 2026-10-29

### Corrigé

- **Windows : fenêtres de terminal qui s'ouvraient et se fermaient en boucle.** Ottho Builder 2 tourne détaché, sans console ; chaque `git` qu'il lançait pour relire le projet (6 par relecture, au moins une fois par minute) ouvrait une fenêtre. Tous les processus lancés par le Builder et les hooks (`git`, `npm` de l'aperçu, `taskkill`, ouverture du navigateur) passent désormais `windowsHide: true` ; un test le vérifie sur chaque appel.
- **Relectures en chaîne** : `git status` réécrivait `.git/index`, que le Builder surveille, ce qui déclenchait une nouvelle relecture. Les commandes `git` du Builder passent `--no-optional-locks` (l'index n'est plus touché).
- **Rien n'est relu quand aucun onglet n'est ouvert** : l'état est recalculé à l'ouverture d'un onglet.

### Modifié

- **Ottho Builder 2 s'arrête avec Claude Code.** Le hook `SessionStart` inscrit la session auprès du Builder du projet, un nouveau hook `SessionEnd` l'en retire ; le Builder s'arrête une dizaine de secondes après la fermeture de la dernière session ouverte sur le projet (un `/clear`, qui ferme puis rouvre une session, ne l'arrête pas). Filet conservé : arrêt 30 min après la fermeture du dernier onglet si Claude Code n'a pas pu prévenir le Builder (fenêtre fermée de force, plantage).

## [1.3.0] — 2026-10-29

### Modifié

- **Agent `tester` v2 : recette filmée et analysée.** Ajout de `mcp__playwright__*` dans `tools` (navigateur en direct, facultatif). Pour chaque critère Given-When-Then joué dans un navigateur, il écrit un test Playwright, active `video: 'on', screenshot: 'on', trace: 'on'` dans `playwright.config.ts`, puis **regarde lui-même les preuves** : il ouvre chaque capture, découpe chaque vidéo en images avec `ffmpeg` (`fps=2`) et cherche ce qu'aucune assertion ne teste (texte coupé, élément qui déborde, montant mal formaté, erreur affichée). Nouveau verdict `PASS ⚠` (assertions vertes, anomalie visible). Il rend un rapport de recette `/reviews/test-report-US-XX.md` (verdict, preuves et observation par critère, sections Échecs et Points visuels à vérifier). Vidéos, captures et traces restent hors de Git.
- **`/validate-feature`** : enchaîne les tests E2E filmés, l'analyse visuelle et le rapport de recette ; s'arrête sur les `PASS ⚠` pour demander « corriger ou accepter ».
- **README** : rôle de `tester` mis à jour, MCP Playwright et `ffmpeg` documentés comme facultatifs pour `tester`.

- La ligne `Verdict tests : VERTS / ROUGES` (1.2.0) est conservée : un `PASS ⚠` compte comme vert, ses points visuels sont dans le rapport.

Support du cours academy **« Tester ton app »** (Claude for Builders). Avant cette version, l'élève devait modifier lui-même le fichier de l'agent, et `claude plugin update` écrasait sa modification.

## [1.2.0] — 2026-10-28

### Ajouté

- **Ottho Builder 2 inclus dans le plugin (dossier builder/), plus rien à installer** : le hook de démarrage lance `builder/bin/cli.mjs` avec le Node qui l'exécute (plugin : `CLAUDE_PLUGIN_ROOT`) ; serveur sans dépendance, interface déjà construite (`builder/dist/`, versionné), jamais publié sur npm. Plus de `npx ottho-pipeline --install` ni de `~/.ottho-pipeline/engine.json` ; `~/.ottho-pipeline/briefs` garde les exemples de brief. `builder/bin/cli.mjs` absent : le hook signale un plugin incomplet. Tests serveur du Builder dans `node --test` à la racine.
- **Ottho Builder 2 lancé au démarrage de Claude Code** (hook `SessionStart`, `scripts/visual-engine.mjs`) : retrouve le Builder du projet (ports 4317 à 4326) ou, dans un projet Ottho (`docs/brief.md`, `docs/PRD.md`, `design/charte.md` ou une spec `specs/US-*.md`) ou un dossier neuf, jamais dans le dossier personnel, le démarre détaché (`--idle-exit 30`, journal `.claude/ottho-builder.log`, jamais écrit à travers un lien symbolique) ; adresse affichée à l'utilisateur, commandes du brief et de réouverture données à Claude. Verrou `.claude/ottho-builder.lock` (deux sessions simultanées : un seul Builder) ; après `compact` ou `clear`, lancé sans ouvrir le navigateur. Jamais bloquant.
- **Panneau « Équipe » dans Claude Code** (module de hooks `hooks/equipe/register.tsx`, déclaré dans `hooks/hooks.json` sous `modules`, état typé dans `types/index.d.ts`) : lit `/api/state` du Builder de ce projet (ports 4317 à 4326) toutes les 4 secondes et affiche les étapes de la feature en cours, ce qui attend l'utilisateur (questions sans réponse, livrables à valider, prochaine étape, agent silencieux depuis 8 min) avec un bouton qui prépare le message dans la zone de saisie sans l'envoyer, et les 10 agents (robot, statut, passages, dernières actions). S'ouvre seul une fois quand un Builder suit le projet, sinon `/equipe`. Garde le Builder en vie (`/api/health?project=`). Têtes des robots intégrées (`hooks/equipe/heads.ts`, généré depuis `builder/web/src/assets/robots/heads/`). Tests : `tests/equipe.test.tsx` (`claude plugin test`). Exige les modules de hooks de Claude Code (accès anticipé).
- **Panneau « Agents Ottho » dans Claude Code** (module `hooks/agents-pane/register.tsx`, commande `/ottho-agents`) : les agents du pipeline lus dans `.claude/pipeline-events.jsonl`, sans Ottho Builder 2 (en cours avec ce qu'il fait, terminé avec verdict, interrompu, au repos ; attente de Claude ; prochaine étape), et notifications au démarrage, à la fin d'un agent et quand Claude attend. S'ouvre seul dans un projet Ottho, jamais sous `claude -p`. Les deux panneaux passent par un point d'entrée unique, `hooks/register.tsx`.
- **Choix « Suivre tes recos »** sur chaque question du sélecteur (`AskUserQuestion`, ajouté par `answered-guard` via `updatedInput`) : l'IA tranche selon sa recommandation et la consigne dans le livrable.

- **Commande `/pipeline`** (6e commande) : rouvre Ottho Builder 2 dans le navigateur, ou le démarre s'il ne tourne pas (`scripts/visual-engine.mjs --open`) ; rien à lancer dans un terminal à part.
- **Hooks `PreToolUse` / `PostToolUse` sur les sub-agents** : journalisent début, fin, agent recommandé, verdict et questions du bloc « Questions pour toi » dans `.claude/pipeline-events.jsonl` (métadonnées seulement, jamais bloquant, sans effet si Node est absent).

### Modifié

- **Les 10 agents** : section « Questions pour l'utilisateur » (bloc `Questions pour toi :` en fin de réponse quand une réponse est nécessaire pour avancer).
- **Agent `tester`** : termine toujours par `Verdict tests : VERTS` ou `Verdict tests : ROUGES`.
- **Agent `designer`** : maquettes dans Claude Design (outil `Artifact`) si le compte l'a, sinon Pencil (noms d'outils mis à jour pour le serveur Pencil actuel : `get_app_state`, `read_skill`, `get_style`, `execute`), sinon texte. Livrable `/design/US-XX-<slug>.md` avec la ligne `> Maquettes : …` ; copie des écrans du canevas dans `/design/US-XX-<slug>/` (aperçu dans Ottho Builder 2).
- **Agent `developer`** : lit les maquettes du designer (outil `Artifact` en lecture, ou serveur Pencil) et applique `/design/charte.md`.
- **Éléments de marque** : `/design/assets/` (logo, images, polices, charte en PDF glissés dans le terminal Claude Code, copiés par Claude ; Ottho Builder 2 les affiche) ; lus par le designer (charte, assets du canevas) et repris par le développeur.
- **Charte graphique** : `/design/charte.md` (source, dans le dépôt) + design system Claude Design tiré d'elle et installé dans chaque canevas. Sans charte, le designer la demande toujours d'abord (couleurs, polices, logo, références) et s'arrête ; il n'en propose une que si l'utilisateur n'en a pas, puis attend sa validation avant toute maquette.
- **Agent `spec-writer`** : questions ouvertes au format `- [ ] question ?`, reprise de `docs/questions/US-XX.md`, passage de main au format standard « Prochaine étape recommandée ».
- **Template `.gitignore`** : ignore `.claude/pipeline-events.jsonl`.

- **Questions du terminal central dans le pipeline** : hooks `Stop` (questions de fin de tour de la session principale : bloc « Questions pour toi », liste de questions ou dernière phrase interrogative), `UserPromptSubmit` (l'utilisateur a répondu, sans le contenu de son message) et `Notification` `permission_prompt` (Claude attend une autorisation). L'app les affiche en notification ; l'utilisateur répond dans son terminal Claude Code.

- **Brief du projet** : écrit dans le terminal, étape 0 de `project-bootstrap` (exemple enregistré, ou les six blocs du canevas du module « De l'idée au projet validé » posés un par un, puis commande `brief` du Builder : `--list`, `--preset <nom>`, `--json <fichier>`). `brainstorming` part de `docs/brief.md`, coche les critères de chaque bloc et ne pose que les questions qui manquent ; `spec-writer` s'en sert pour le PRD ; `project-bootstrap` le transmet et fait écrire `docs/architecture.md`. Le modèle de PRD a une section « Historique ».

- **Ottho Builder 2 en lecture seule** (seul son panneau Config écrit, dans `.env.local`) : les validations se donnent dans le terminal et Claude les consigne en fin de section « Historique » du livrable (`- AAAA-MM-JJ : Validé par l'utilisateur.`, lue par l'app) ; les fichiers de marque glissés dans le terminal sont copiés dans `design/assets/`. Skills `agency-method`, `project-bootstrap`, `sdd-feature-cycle`, agents `designer`, `brainstorming`, `spec-writer` et README mis à jour.

### Corrigé

- **Maquettes : Claude Design uniquement** (Pencil retiré de `designer` et `developer`). La session principale lance `designer` au premier plan : la publication du canevas demande l'autorisation de l'utilisateur, et le canevas s'ouvre dans son navigateur (en arrière-plan, elle était refusée). Consignes pour le niveau projet (canevas « <Projet> : écrans clés », copie dans `design/projet/`) ; sans `Artifact` ou publication refusée, canevas prêt à publier (`*.dc.html` + `canvas.json`) et demande de publication à la session principale, jamais de Pencil ni de page HTML unique.

- **Après le PRD, spec-writer recommandait `architect`** (et le modèle de PRD aussi) : le designer était sauté. Il est désormais recommandé dès que le PRD est écrit (ou la spec d'une feature avec interface) : il demande ou propose la charte et les maquettes pendant la relecture du PRD ; `architect` vient ensuite.

- **Le designer ne demandait jamais les maquettes existantes** : il les demande désormais avec la charte (liens Figma, Claude Design, Pencil, ou images et PDF glissés dans le terminal) et part d'elles s'il y en a, au lieu de tout redessiner.

- **Notification « Claude attend ton autorisation » qui restait affichée** : après une demande d'autorisation, le premier outil exécuté par la session principale journalise une reprise (`resume`, marqueur `.claude/ottho-waiting`).

- **Le designer n'intervenait pas au démarrage d'un projet** : `project-bootstrap` et `/init-agency-project` passent en 5 étapes, avec `designer` (charte demandée d'abord, design system, maquettes des écrans clés) entre le PRD et l'architecture.
- **Questions : un seul canal, le terminal** (plus de double réponse app / terminal). `PreToolUse` `AskUserQuestion` journalise les questions posées (Ottho Builder 2 les affiche) ; la méthode demande de consigner chaque réponse dans le livrable concerné.

- **Réponses consignées dans les fichiers du projet ignorées par la session principale** (elle lançait l'agent suivant avec ses propres hypothèses) : à chaque message de l'utilisateur, `answered-guard` ajoute au contexte les réponses consignées depuis le dernier tour, qui priment sur toute hypothèse. Chaque agent fait primer les réponses consignées sur les hypothèses de sa demande et signale les contradictions.

- **Questions reposées dans le terminal alors que l'utilisateur y avait déjà répondu** (réponse consignée dans le livrable) : nouveau hook `PreToolUse` `AskUserQuestion` (`scripts/answered-guard.mjs`) qui lit les réponses consignées (`docs/questions/*.md`, specs, PRD), refuse les questions déjà répondues et donne les réponses à Claude ; il ne repose que les autres. Dans l'autre sens, `PostToolUse` `AskUserQuestion` journalise les réponses données dans le sélecteur (événement `answered`) pour que l'app ne les laisse pas en attente. Consigne ajoutée au skill `agency-method`.

- **Questions coupées à 300 caractères** : une question longue (avec sa recommandation) arrivait tronquée dans le pipeline. Limite portée à 2 000 caractères, coupe sur un mot entier avec « … » au-delà ; une question numérotée suivie d'une recommandation est reconnue.

- **Les agents peuvent enfin utiliser les MCP que leurs consignes citent.** La ligne `tools:` d'un sous-agent est une liste fermée : devops, developer, architect, spec-writer, doc-writer et brainstorming parlaient de GitHub, Vercel, Supabase, Context7 ou Notion sans y avoir accès. Chaque agent reçoit désormais les services de son métier, par serveur entier (`mcp__supabase`) et sous le nom du connecteur claude.ai (`mcp__claude_ai_Supabase`). security-auditor ne dépend plus du nom exact du serveur Supabase.
- **Actions payantes ou destructives retirées** (`disallowedTools`) : créer un projet ou une branche Supabase, confirmer un coût, fusionner, réinitialiser, mettre en pause ; achats Vercel. architect et security-auditor lisent Supabase sans pouvoir l'écrire. Stripe : compte de test exigé, arrêt sur `livemode: true`.
- README : colonne « Utilisé par », garde-fous (`?project_ref=` du projet de dev, noms de serveurs à garder), conduite quand un service manque. Test `tests/agents-tools.test.mjs` : cohérence entre consignes et outils accordés.

## [1.1.0] — 2026-07-21

### Ajouté

- **Agent `security-auditor`** (10e agent) : Opus, lecture seule (`disallowedTools: Write, Edit`), `tools: Read, Glob, Grep, Bash, mcp__supabase__get_advisors`. Balaie tout le projet sur les failles transverses (secrets exposés, `NEXT_PUBLIC_` mal placé, `service_role` côté client, RLS manquante, policies trop permissives, code mort) et croise le code avec les advisors Supabase. Dicte un rapport classé bloquant / important / mineur (il n'écrit pas lui-même).
- **Slash command `/audit-securite`** (5e commande) : orchestre `security-auditor` sur l'ensemble du projet et écrit le rapport dans `/reviews/security-audit.md`, avec récap par gravité et verdict PRÊT / CORRECTIONS REQUISES.
- **Skill `security-checklist`** (4e skill) : la liste de contrôle avant mise en ligne (5 fronts : code, base, utilisateur, performance, environnement), chargée automatiquement quand tu prépares un lancement. Se combine avec `/audit-securite` pour la partie automatisable.

Support du cours academy **« Sécurité & bonnes pratiques »** (Claude for Builders). Rien de cassant : les composants existants sont inchangés.

## [1.0.2] — 2026-06-12

### Modifié

- **MCP non installés par défaut** : le plugin n'embarque plus de `.mcp.json`. Les 9 MCP (github, vercel, supabase, stripe, brevo, resend, notion, figma, context7) restent recommandés et documentés dans le README, avec des blocs `.mcp.json` prêts à copier par projet. Fini les serveurs « Failed to connect » dans les projets qui n'en ont pas l'usage.
- **`userConfig` retiré** (`github_token`, `brevo_api_key`, `resend_api_key`) : il n'alimentait que le `.mcp.json` embarqué. Les clés passent désormais par les variables d'environnement du projet (cf README).

### Corrigé

- **`branch-guard.sh`** : le hook lisait toujours la branche du projet courant (`CLAUDE_PROJECT_DIR`), même quand la commande git visait un autre repo (`cd /tmp/x && git commit`, `git -C /tmp/x commit`) — blocages à tort. Il résout désormais le repo cible de chaque commande git (suivi des `cd`, support de `git -C`) et n'applique la garde qu'au repo du projet courant. Bonus : un message de commit contenant « git push origin main » ne déclenche plus le bloc push.

## [1.0.1] — 2026-06-11

### Corrigé

- **`rls-watch.sh`** compatible bash 3.2 / macOS : suppression de `mapfile` (bash 4+) et de `sleep infinity` (non supporté par le sleep BSD). Le monitor plantait systématiquement sur macOS (exit 127 / usage error).

## [1.0.0] — 2026-05-13

### Ajouté

- **9 agents spécialisés** : `brainstorming`, `spec-writer`, `designer`, `architect`, `developer`, `code-reviewer`, `tester`, `devops`, `doc-writer`.
- **3 skills** : `agency-method`, `project-bootstrap`, `sdd-feature-cycle`.
- **4 slash commands** : `/init-agency-project`, `/new-feature`, `/validate-feature`, `/ship-feature`.
- **10 MCP préconfigurés** : `github`, `vercel`, `supabase`, `stripe`, `brevo`, `resend`, `notion`, `figma`, `pencil`, `context7`.
- **3 hooks de sécurité Git** : `branch-guard.sh` (anti-commit direct main/develop), `git-safe.sh` (anti-reset --hard / push --force), `secret-scan.sh` (anti-fuite de clés API et de fichiers .env).
- **5 templates** : `CLAUDE.md`, `PRD`, fiche feature SDD, plan technique, `.gitignore`.
- **Monitor expérimental** (prêt, non-wiré) : `supabase-rls-watch` qui alerte si une migration crée une table sans RLS. À activer manuellement quand le CLI supporte le champ `experimental.monitors` (cf README).
- **`userConfig`** pour 6 credentials (Supabase, Stripe, Brevo, Resend, Notion, Vercel) — stockage keychain via `sensitive: true`.
- README complet avec installation, premiers pas, cycle SDD, conventions Git, et désinstallation.
