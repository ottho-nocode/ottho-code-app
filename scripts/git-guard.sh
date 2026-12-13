#!/usr/bin/env bash
# Gardes de sécurité Git du plugin ottho-code-app (branch-guard, git-safe, secret-scan) :
# hook PreToolUse, matcher Bash. Toute la logique vit dans git-guard.mjs (Node 20 ou plus,
# déjà requis par le plugin) ; ce lanceur ne fait que le démarrer.
#
# Sans Node, les gardes ne peuvent rien vérifier : plutôt que de laisser passer en silence,
# toute commande qui appelle git est bloquée avec l'explication (les autres passent).
# Exit code 2 = bloque la commande. stderr = message que Claude lit.

DIR=$(cd "$(dirname "$0")" && pwd)

if command -v node >/dev/null 2>&1; then
    exec node "$DIR/git-guard.mjs"
fi

payload=$(cat)
if printf '%s' "$payload" | grep -qE '"command"[[:space:]]*:[[:space:]]*"([^"\\]|\\.)*git'; then
    echo "🛡️  gardes Git (ottho-code-app) : Node.js est introuvable, les gardes de sécurité Git ne peuvent pas vérifier cette commande." >&2
    echo "Demande à l'utilisateur d'installer Node.js 20 ou plus (https://nodejs.org), puis de relancer Claude Code." >&2
    exit 2
fi
exit 0
