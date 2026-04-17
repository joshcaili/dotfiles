# Source this file AFTER: eval "$(jumper shell zsh)"
#
# Matches Neovim jumper2: directory rows in ~/.jfolders use backslash-space in
# the stored path (Mobile\ Documents), not quotes. Default precmd uses plain
# $PWD and duplicates that row — this overrides __jumper_update_db.

__jumper_update_db() {
  if [[ ! -z $__jumper_current_folder ]]; then
    local p
    p=$(printf '%s\n' "$PWD" | sed 's/ /\\ /g')
    if [[ $__jumper_current_folder != $PWD ]]; then
      jumper update --type=directories -w 1.0 "$p"
    else
      jumper update --type=directories -w 0.3 "$p"
    fi
  fi
  __jumper_current_folder=$PWD
  if [[ -n $__JUMPER_CLEAN_FREQ ]] && [[ $(( RANDOM % __JUMPER_CLEAN_FREQ )) == 0 ]]; then
    jumper clean > /dev/null 2>&1
  fi
}

# Ensure this updater is active even if jumper's shell snippet was not loaded yet.
if [[ -z "${precmd_functions[(r)__jumper_update_db]}" ]]; then
  precmd_functions+=(__jumper_update_db)
fi
