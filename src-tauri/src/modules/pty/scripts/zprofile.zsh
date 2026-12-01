# maurf-shell-integration (zprofile)
#
# See zshenv.zsh for how ZDOTDIR is handled and the rationale on the trailing `:`.
{
  _maurf_zdotdir="$ZDOTDIR"
  _maurf_user_zdotdir="${MAURF_USER_ZDOTDIR:-$HOME}"
  ZDOTDIR="$_maurf_user_zdotdir"
  [ -f "$_maurf_user_zdotdir/.zprofile" ] && source "$_maurf_user_zdotdir/.zprofile"
  if [[ "${ZDOTDIR-}" != "$_maurf_user_zdotdir" || -n "${MAURF_USER_ZDOTDIR-}" ]]; then
    export MAURF_USER_ZDOTDIR="${ZDOTDIR:-$HOME}"
  fi
  ZDOTDIR="$_maurf_zdotdir"
  unset _maurf_zdotdir _maurf_user_zdotdir
}
:
