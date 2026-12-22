# Biblioteca comum dos hooks: a main só muda por pull request no GitHub.
# O GitHub gratuito não protege branch em repositório privado; estes hooks evitam
# commits e pushes diretos por descuido. `--no-verify` ainda passa por cima.

PROTECTED_BRANCH="main"

protected_refuse() {
  printf '\n\033[31m✖ %s\033[0m\n' "$1" >&2
  printf '  A %s só é atualizada por pull request. Crie uma branch:\n' "$PROTECTED_BRANCH" >&2
  printf '    git switch -c <tipo>/<descricao>\n\n' >&2
  exit 1
}

protected_current_branch_is_main() {
  [ "$(git symbolic-ref --quiet --short HEAD 2>/dev/null)" = "$PROTECTED_BRANCH" ]
}
