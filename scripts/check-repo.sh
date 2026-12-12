#!/usr/bin/env bash
# Repository hygiene checks.
#   check-repo.sh               staged diff (pre-commit)
#   check-repo.sh --msg FILE    commit message and identity (commit-msg)
#   check-repo.sh --history     every commit on the current branch
#   check-repo.sh --tree        every tracked file, as if all of it were new
set -u

JENNY_NAME="Jennycruzy"
JENNY_MAIL="103373316+Jennycruzy@users.noreply.github.com"
HOLLY_NAME="holybunnie"
HOLLY_MAIL="122739099+holybunnie@users.noreply.github.com"
JENNY_IDENT="$JENNY_NAME <$JENNY_MAIL>"
HOLLY_IDENT="$HOLLY_NAME <$HOLLY_MAIL>"

# Words that never appear in a message, a file name or added text.
# Bracket letters keep this file from matching its own patterns.
BANNED_AI='Cl[a]ude|Anthr[o]pic|noreply@ant[h]r|Generated wi[t]h|A[I]-generat[e]d|\bAI\b|'$'\xf0\x9f\xa4\x96'
BANNED_INTERNAL='\bG([0-9]|10)[bc]?\b|\bP([1-9]|1[0-3])\b|\bv0\.[0-9]+|[Ss]pec\b|[Mm]ilestone|\b[Pp]hase\b|hackathon tas[k]|showup-pri[v]ate|/roo[t]/'
BANNED_FILLER='coming soo[n]|stretch goa[l]|if time allow[s]|might not finis[h]|\bTOD[O]\b|\bWIP\b|[Tt]rustles[s]|can.t stea[l]|nobody can chea[t]'
# Names of other projects live outside the repository, one pattern per line.
BANNED_PROJECTS=$(grep -vE '^(#|$)' "${SHOWUP_BANNED_FILE:-/etc/showup/banned-words.txt}" 2>/dev/null | paste -sd'|' -)
[ -z "$BANNED_PROJECTS" ] && BANNED_PROJECTS='^$-never-matches-$^'
BANNED_NAMES='(^|/)(SPEC|HANDOFF|NOTES|STATUS|QUESTIONS|AUDIT|DECISIONS)[^/]*$|(^|/)\.env|\.env$|(^|/)keys/|\.key$|\.private\.|\.sqlite3?$|\.db$'
SECRET_PATTERN='-----BEGIN [A-Z ]*PRIVATE KEY-----|\bgh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|(key|secret|priv|seed|mnemonic|token)[A-Za-z_]*["'"'"']?[[:space:]]*[:=][[:space:]]*["'"'"']?(0x)?[0-9a-fA-F]{64}\b'

fail=0
bad() { echo "check-repo: $1" >&2; fail=1; }

# scan_text LABEL  (stdin: lines to check)
scan_text() {
  local label="$1" text
  text=$(cat)
  [ -z "$text" ] && return 0
  local pat name
  for pat in BANNED_AI BANNED_INTERNAL BANNED_PROJECTS BANNED_FILLER SECRET_PATTERN; do
    local hit
    local flags=-nE
    [ "$pat" = SECRET_PATTERN ] && flags=-niE
    hit=$(printf '%s\n' "$text" | grep $flags -e "${!pat}" | head -3)
    if [ -n "$hit" ]; then
      bad "$label matches $pat:"
      printf '%s\n' "$hit" | sed 's/^/    /' >&2
    fi
  done
}

check_names() {
  local label="$1" names hit
  names=$(cat)
  hit=$(printf '%s\n' "$names" | grep -E -e "$BANNED_NAMES" | head -5)
  if [ -n "$hit" ]; then
    bad "$label has files that must stay private:"
    printf '%s\n' "$hit" | sed 's/^/    /' >&2
  fi
}

# Files whose text is not scanned (generated or third-party).
SKIP_CONTENT='(^|/)(pnpm-lock\.yaml|package-lock\.json|LICENSE)$|^packages/wallet/vendor/|\.(png|jpg|jpeg|gif|webp|ico|woff2?|wasm|mp4)$'

staged_added_text() {
  local f
  git diff --cached --name-only --diff-filter=ACMR | grep -Ev -e "$SKIP_CONTENT" | while IFS= read -r f; do
    git diff --cached -U0 -- "$f" | grep -E '^\+' | grep -vE '^\+\+\+' | sed 's/^+//'
  done
}

check_identity() {
  local who="$1" ident="$2"
  case "$ident" in
    "$JENNY_IDENT"|"$HOLLY_IDENT") ;;
    *) bad "$who is '$ident'; only $JENNY_IDENT or $HOLLY_IDENT may commit" ;;
  esac
}

ident_of() { # strip the timestamp from a git ident
  git var "$1" | sed -E 's/ [0-9]+ [+-][0-9]{4}$//'
}

check_message_text() { # stdin: message
  local msg subject trailers other
  msg=$(grep -vE '^#' | sed -e :a -e '/^\n*$/{$d;N;ba' -e '}')
  subject=$(printf '%s\n' "$msg" | head -1)
  [ -z "$subject" ] && bad "empty commit message"
  [ ${#subject} -gt 72 ] && bad "subject is longer than 72 characters"
  scan_text "message" <<<"$msg"
  grep -qE '^[0-9a-f]{40}$' <<<"$msg" && bad "message holds a bare hash"
  trailers=$(grep -iE '^co-authored-by:' <<<"$msg" || true)
  grep -qiE '^signed-off-by:' <<<"$msg" && bad "no sign-off lines"
  local line
  while IFS= read -r line; do
    [ -z "$line" ] && continue
    [ "$line" = "Co-authored-by: $JENNY_IDENT" ] || [ "$line" = "Co-authored-by: $HOLLY_IDENT" ] || bad "only the two teammates may appear in Co-authored-by"
  done <<<"$trailers"
  case "$MSG_AUTHOR" in
    "$JENNY_IDENT") other="Co-authored-by: $HOLLY_IDENT" ;;
    "$HOLLY_IDENT") other="Co-authored-by: $JENNY_IDENT" ;;
    *) other="" ;;
  esac
  # The trailer is optional. When it is there it names the other teammate, once.
  if [ -n "$other" ] && [ -n "$trailers" ]; then
    [ "$trailers" = "$other" ] || bad "a Co-authored-by line may only name the other teammate, once"
  fi
}

case "${1:-}" in
  --msg)
    file="${2:?message file}"
    a=$(ident_of GIT_AUTHOR_IDENT); c=$(ident_of GIT_COMMITTER_IDENT)
    check_identity "author" "$a"; check_identity "committer" "$c"
    MSG_AUTHOR="$a"
    check_message_text < "$file"
    ;;
  --history)
    while IFS= read -r h; do
      MSG_AUTHOR=$(git log -1 --format='%an <%ae>' "$h")
      c=$(git log -1 --format='%cn <%ce>' "$h")
      check_identity "author of $h" "$MSG_AUTHOR"; check_identity "committer of $h" "$c"
      check_message_text < <(git log -1 --format=%B "$h")
      check_names "commit $h" < <(git diff-tree --no-commit-id --name-only -r --root "$h")
      scan_text "commit $h" < <(git show --format= -U0 "$h" -- . ':!packages/wallet/vendor' ':!pnpm-lock.yaml' ':!LICENSE' | grep -E '^\+' | grep -vE '^\+\+\+' | sed 's/^+//')
    done < <(git rev-list HEAD)
    ;;
  --tree)
    check_names "tree" < <(git ls-files)
    scan_text "tree" < <(git ls-files | grep -Ev -e "$SKIP_CONTENT" | xargs -r cat)
    ;;
  "")
    check_names "staged change" < <(git diff --cached --name-only --diff-filter=ACMR)
    scan_text "staged change" < <(staged_added_text)
    ;;
  *) echo "usage: check-repo.sh [--msg FILE | --history | --tree]" >&2; exit 2 ;;
esac

exit $fail
