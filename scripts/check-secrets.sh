#!/usr/bin/env bash
# Read-only check that secrets are where they should be and not where they should not.
#   bash scripts/check-secrets.sh        (or: task secrets:check)
# FAIL makes the exit code 1; WARN is advice. Tests and AI-eval fixtures are not scanned (they hold fake keys on purpose).
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
cd "$REPO_ROOT"
fails=0; warns=0
ok()   { printf '  \033[32mok\033[0m    %s\n' "$*"; }
warn() { printf '  \033[33mWARN\033[0m  %s\n' "$*"; warns=$((warns + 1)); }
bad()  { printf '  \033[31mFAIL\033[0m  %s\n' "$*"; fails=$((fails + 1)); }

echo "1. .gitignore covers the secret locations"
for pat in '.env' 'secrets/' 'certs/' 'backups/'; do
  if [[ -f .gitignore ]] && grep -qxF "$pat" .gitignore; then ok "$pat is ignored"; else bad "$pat is not listed in .gitignore"; fi
done

echo "2. nothing secret is tracked by Git"
if git rev-parse --is-inside-work-tree > /dev/null 2>&1; then
  tracked="$(git ls-files | grep -E '(^|/)(\.env|secrets/|certs/|backups/)|\.(pem|key|p12|pfx|dump)$|(^|/)(credentials|cert)\.(json|pem)$' | grep -v -E '\.example$|\.env\.example$' || true)"
  if [[ -z $tracked ]]; then ok "no secret-looking paths in git ls-files"; else bad "tracked secret-looking paths:"; echo "$tracked" | sed 's/^/        /'; fi
else
  warn "not a Git repository here: skipped (the scan below covers the files on disk)"
fi

echo "3. file permissions"
check_mode() { # path max-allowed-octal-bits-to-forbid
  local f="$1" m; m="$(stat -c '%a' "$f")"
  if (( (8#$m & 8#077) == 0 )); then ok "$f is $m"; else warn "$f is $m: others can read it. Fix: chmod go-rwx '$f'"; fi
}
[[ -f .env ]] && check_mode .env || warn ".env not found"
if [[ -d compose/secrets ]]; then
  while IFS= read -r f; do check_mode "$f"; done < <(find compose/secrets -type f | sort)
else warn "compose/secrets not found"; fi
[[ -d certs ]] && while IFS= read -r f; do check_mode "$f"; done < <(find certs -type f | sort)

echo "4. the n8n encryption key"
key=compose/secrets/n8n_encryption_key
if [[ -s $key ]]; then
  len="$(tr -d '\n' < "$key" | wc -c)"
  if ((len >= 32)); then ok "present, $len characters (keep a copy off the VM, apart from the database dumps)"; else warn "present but only $len characters"; fi
else warn "$key is missing or empty"; fi

echo "5. secret patterns in files that Git would track"
if git rev-parse --is-inside-work-tree > /dev/null 2>&1; then
  files="$(git ls-files --cached --others --exclude-standard)"
else
  files="$(find . -type f -not -path './.git/*' -not -path './node_modules/*')"
fi
files="$(printf '%s\n' "$files" | grep -v -E '^(tests/|ai/eval/|\./tests/|\./ai/eval/|scripts/check-secrets\.sh|\./scripts/check-secrets\.sh)|\.(png|jpg|zip|dump)$' || true)"
PATTERNS='xox[abposr]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{35}|-----BEGIN [A-Z ]*PRIVATE KEY-----|hooks\.slack\.com/services/T[A-Z0-9]+/B[A-Z0-9]+/[A-Za-z0-9]+|eyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{15,}|ghp_[A-Za-z0-9]{30,}|"TunnelSecret"|postgres(ql)?://[^:@/ ]+:[^@/ ]{4,}@'
hits=""
if [[ -n $files ]]; then
  hits="$(printf '%s\n' "$files" | xargs -d '\n' grep -I -n -E "$PATTERNS" 2> /dev/null | grep -v -i -E 'secret-scan: allow|example|placeholder|REDACTED|<[a-z_-]+>' | cut -c1-140 || true)"
fi
if [[ -z $hits ]]; then ok "no known secret patterns"; else bad "possible secrets (file:line, first 140 characters):"; echo "$hits" | sed 's/^/        /'; echo "        (a harmless example can be marked with '# secret-scan: allow' on the same line)"; fi

echo
if ((fails)); then printf '\033[31m%d failure(s), %d warning(s)\033[0m\n' "$fails" "$warns"; exit 1; fi
printf '\033[32mno failures\033[0m, %d warning(s)\n' "$warns"
