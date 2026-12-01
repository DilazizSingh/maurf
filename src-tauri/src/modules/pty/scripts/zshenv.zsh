# maurf-shell-integration (zshenv)
#
# Maurf points ZDOTDIR at its integration directory so zsh reads these wrappers
# first. The user's files are sourced with ZDOTDIR switched back to their own
# directory, so `$ZDOTDIR/conf.d/*.zsh` style loaders resolve where they expect.
# A ZDOTDIR the user's .zshenv sets itself is remembered in MAURF_USER_ZDOTDIR,
# otherwise zsh would continue with their .zshrc and skip ours.
#
# Trailing `:` is load-bearing — without it, a missing user .zshenv leaves $?=1,
# which propagates through the rest of init and ultimately into the first
# prompt's `%?` (rendering robbyrussell's `➜` red on a clean shell start).
{
  _maurf_zdotdir="$ZDOTDIR"
  _maurf_assigned="${MAURF_USER_ZDOTDIR:-$HOME}"
  ZDOTDIR="$_maurf_assigned"
  [ -f "$_maurf_assigned/.zshenv" ] && source "$_maurf_assigned/.zshenv"
  if [[ "${ZDOTDIR-}" != "$_maurf_assigned" || -n "${MAURF_USER_ZDOTDIR-}" ]]; then
    export MAURF_USER_ZDOTDIR="${ZDOTDIR:-$HOME}"
  fi
  # An interactive shell goes on to our .zprofile and .zshrc; a script or
  # `zsh -c` reads nothing else, so it keeps the user's own ZDOTDIR.
  if [[ -o interactive ]]; then
    ZDOTDIR="$_maurf_zdotdir"
  elif [[ -n "${MAURF_USER_ZDOTDIR-}" ]]; then
    ZDOTDIR="$MAURF_USER_ZDOTDIR"
  else
    unset ZDOTDIR
  fi
  unset _maurf_zdotdir _maurf_assigned
}
:
