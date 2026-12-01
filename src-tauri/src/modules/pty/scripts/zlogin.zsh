# maurf-shell-integration (zlogin)
#
# zshrc.zsh normally hands ZDOTDIR back to the user, so zsh reads their own
# .zlogin directly and this file is not used. It stays for shells that reach it
# with the integration directory still in place.
#
# It is the LAST init file zsh runs before entering the prompt loop, so its
# exit status becomes `$?` for the very first prompt. Without the trailing `:`,
# users without a personal ~/.zlogin (the common case) hit a non-zero $? on
# first render — themes that condition prompt color on `%?` (robbyrussell etc.)
# show a red error indicator on a clean shell start.
{
  _maurf_zdotdir="$ZDOTDIR"
  _maurf_user_zdotdir="${MAURF_USER_ZDOTDIR:-$HOME}"
  ZDOTDIR="$_maurf_user_zdotdir"
  [ -f "$_maurf_user_zdotdir/.zlogin" ] && source "$_maurf_user_zdotdir/.zlogin"
  ZDOTDIR="$_maurf_zdotdir"
  unset _maurf_zdotdir _maurf_user_zdotdir
}
:
