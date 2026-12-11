#!/usr/bin/env bash
# Remove openWeightGym from this machine, choosing what to keep. Run it either way:
#
#   owg uninstall             or ./uninstall.sh from the installation
#   curl -fsSL https://raw.githubusercontent.com/JPKell/openWeightGym/main/uninstall.sh | bash
#
# Only what install.sh made, as its receipt lists, is removed: an installation from before
# install.sh is pointed out and left alone. Settings, keys, data and models are kept unless you
# tick them, and a backup is offered before any of them goes.
#
# Everything happens inside main(), called on the last line.

set -Eeuo pipefail

OWG_RAW=${OWG_RAW:-https://raw.githubusercontent.com/JPKell/openWeightGym}
OWG_REF=${OWG_REF:-main}

usage() {
  cat <<'EOF'
Usage: uninstall.sh [options]        (curl ... | bash -s -- [options])

  --dir PATH        the installation to remove (default: found from its receipt)
  --yes             remove the program and keep settings, keys, data and models, without asking
  --everything      remove settings, keys, data and models too (a backup is made first)
  --no-backup       with --everything: do not make the backup
  --plain           no colour or animation
  -h, --help        show this help
EOF
}

main() {
  parse_arguments "$@"
  load_ui
  ui_init
  : "${OWG_LOG:=${XDG_STATE_HOME:-$HOME/.local/state}/openweightgym/uninstall-$(date +%Y%m%d-%H%M%S).log}"
  : "${OWG_STOP_TITLE:=Uninstalling stopped}"
  : "${OWG_RETRY=Run the uninstaller again: it carries on with what is left}"
  export OWG_STOP_TITLE OWG_RETRY
  ui_log_init || ui_die "Cannot create a private uninstaller log at $OWG_LOG." \
    "Check that this account can write to $(dirname "$OWG_LOG"), or name another log: OWG_LOG=/tmp/uninstall.log"
  export OWG_LOG
  if [[ -n $ARGUMENT_ERROR ]]; then
    OWG_STOP_TITLE='Nothing was changed' OWG_RETRY='' ui_die --status 2 "$ARGUMENT_ERROR" \
      'See every option and what it takes: run the same command with --help'
  fi
  trap 'restore_stopped_services; ui_cleanup' EXIT
  trap 'ui_cleanup; printf "\n"; ui_fail "Stopped. What was removed so far stays removed; run this again to finish."; exit 130' INT

  printf '\n  %s%s%s  %s%s%s\n' "$C_BOLD" "$(ui_gradient openWeightGym)" "$C_RESET" "$C_MUTED" "uninstaller" "$C_RESET"
  ui_section "Cool-down" "Finding openWeightGym"
  find_installation
  inventory
  choose
  if [[ -n ${OWG_OWNER:-} || -n ${REMOVE[postgresql]:-} || -n ${REMOVE[nas]:-} ]]; then
    ui_sudo "backing up and removing the selected components"
  fi
  backup
  confirm
  remove
  finish
}

parse_arguments() {
  DIR=${OWG_HOME:-} ASSUME_YES=0 EVERYTHING=0 BACKUP_WANTED='' FOR_REINSTALL=0
  # A mistake in the options is told once the screen is set up (main), as loudly as any other stop.
  ARGUMENT_ERROR=''
  while (($#)); do
    case "$1" in
      --dir) [[ -n ${2:-} ]] || { ARGUMENT_ERROR='--dir needs a folder.'; return 0; }; DIR=$2; shift 2 ;;
      --yes) ASSUME_YES=1; shift ;;
      --everything|--purge) EVERYTHING=1; shift ;;
      --no-backup) BACKUP_WANTED=0; shift ;;
      # Internal recovery handoff: distinguish cancellation from completed removal.
      --for-reinstall) FOR_REINSTALL=1; shift ;;
      --plain) export OWG_PLAIN=1; shift ;;
      -h|--help) usage; exit 0 ;;
      *) ARGUMENT_ERROR="The uninstaller has no option $1."; return 0 ;;
    esac
  done
  ((ASSUME_YES || EVERYTHING)) && export OWG_DEFAULTS=1
  return 0
}

# A stop before the look is loaded, said as plainly and as loudly: boot_failed "What went wrong" STEP...
boot_failed() {
  local n=0 step
  printf '\n  FAILED: %s\n\n  What to do next:\n' "$1" >&2
  shift
  for step in "$@" 'Then run the uninstaller again'; do n=$((n + 1)); printf '    %d. %s\n' "$n" "$step" >&2; done
  printf '\n' >&2
  exit 1
}

load_ui() {
  local self=${BASH_SOURCE[0]:-} part base
  if [[ -n $self && -f $self && -f $(dirname "$self")/scripts/lib/ui.sh ]]; then
    base=$(cd -- "$(dirname -- "$self")" && pwd)/scripts/lib
    for part in ui detect receipt nas; do
      # shellcheck disable=SC1090
      source "$base/$part.sh"
    done
  else
    command -v curl >/dev/null || boot_failed "The uninstaller needs curl, and it is not installed." \
      "Install it: sudo apt-get install curl, sudo dnf install curl, sudo zypper install curl or sudo pacman -S curl"
    base=$(mktemp -d)
    for part in ui detect receipt nas; do
      curl -fsSL --retry 2 "$OWG_RAW/$OWG_REF/scripts/lib/$part.sh" -o "$base/$part.sh" ||
        boot_failed "The uninstaller could not download its parts from $OWG_RAW (branch $OWG_REF)." \
          "Check this machine can reach GitHub: curl -sSI https://raw.githubusercontent.com | head -1" \
          "Behind a proxy? Tell the uninstaller about it: export https_proxy=http://PROXY:PORT" \
          "Or run the uninstaller kept in the installation itself: ~/openWeightGym/uninstall.sh (or owg uninstall)"
      # shellcheck disable=SC1090
      source "$base/$part.sh"
    done
    rm -rf "$base"
  fi
}

# ---- what is installed ----------------------------------------------------------------------

find_installation() {
  local -a candidates=() found=()
  local candidate owg
  if [[ -n $DIR ]]; then
    DIR=$(realpath -m -- "$DIR")
    receipt_find "$DIR" >/dev/null || ui_die --status 2 "No install receipt was found in $DIR, so nothing was touched." \
      "Give the folder the installer made, the one holding .install-receipt: --dir /path/to/openWeightGym" \
      "Or leave out --dir to look in the usual places"
    candidates=("$DIR")
  else
  [[ -r ${XDG_CONFIG_HOME:-$HOME/.config}/openweightgym/install ]] && candidates+=("$(<"${XDG_CONFIG_HOME:-$HOME/.config}/openweightgym/install")")
  [[ -r /etc/openweightgym/install ]] && candidates+=("$(</etc/openweightgym/install)")
  if owg=$(command -v owg 2>/dev/null); then candidates+=("$(dirname "$(dirname "$(readlink -f "$owg")")")"); fi
  candidates+=("$HOME/openWeightGym" /opt/openweightgym)
  fi
  for candidate in "${candidates[@]}"; do
    candidate=$(realpath -m -- "$candidate")
    receipt_find "$candidate" >/dev/null || continue
    [[ " ${found[*]} " == *" $candidate "* ]] || found+=("$candidate")
    [[ -n $DIR ]] && break
  done
  if ((${#found[@]} == 0)); then
    legacy_report
    exit 0
  fi
  if ((${#found[@]} > 1)); then
    local choice=0 options=()
    for candidate in "${found[@]}"; do options+=("$candidate|openWeightGym installation"); done
    ui_choose choice "Which installation should be removed?" 0 "${options[@]}"
    DIR=${found[choice]}
  else
    DIR=${found[0]}
  fi
  receipt_load "$DIR"
  MODE=$(receipt_get mode)
  [[ $MODE == user || $MODE == system ]] || ui_die "The install receipt in $DIR has no valid installation mode, so nothing was touched." \
    "Look at it: cat $(shell_path "$(receipt_find "$DIR")")" \
    "Its mode= line should say user or system; put that right and run the uninstaller again"
  if [[ $MODE == system ]]; then OWG_OWNER=$(receipt_get service_user); export OWG_OWNER; fi
  ui_ok "Found openWeightGym in $DIR" "$(receipt_mode_label) · installed $(receipt_get installed)"
}

# An installation with no receipt was not made by install.sh: say where it is, and touch nothing.
legacy_report() {
  detect_units ""
  if ((${#UNITS_OTHER[@]} + ${#UNITS_DROPINS[@]})); then
    units_retire_steps
    ui_info "This uninstaller removes only what install.sh made, so it leaves that installation alone"
    ui_attention "openWeightGym (or AiSuite) runs from $(shell_path "${UNITS_OTHER_ROOT:-$UNITS_DIR}"), installed before install.sh" \
      "${UNITS_STEPS[@]}" \
      "Then delete its folder if you no longer want it, keeping a copy of settings/, keys/ and data/"
    ui_attention_box
  else
    ui_info "No openWeightGym installation was found here."
  fi
}

# Folders and sizes. ITEMS is the order shown; each item has a label, a description and a default.
inventory() {
  ui_section "What is here"
  local services unit_dir count=0 service
  services=$(receipt_get services) unit_dir=$(receipt_unit_dir)
  for service in ${services//,/ }; do [[ -f $unit_dir/$service.service ]] && count=$((count + 1)); done
  ITEMS=() declare -gA LABEL=() ABOUT=() DEFAULT=()

  add_item services "Services" "stop and remove $count service$( ((count == 1)) || printf s)" on
  if [[ -n $(receipt_get owg_link) && -L $(receipt_get owg_link) ]]; then add_item command "The owg command" "$(receipt_get owg_link | sed "s#^$HOME#~#")" on; fi
  if [[ $(receipt_get created_dir) == 1 ]]; then
    add_item program "Program files" "the code and its Python, $(size_of_program)" on
  else
    add_item program "Python environment" "$(size_of "$DIR/.venv" "$DIR/.python" "$DIR/.tools"); your checkout itself stays" on
  fi
  [[ -e $DIR/runtimes ]] && add_item runtimes "Engine runtimes" "llama.cpp and other engines, $(size_of "$DIR/runtimes")" on
  add_item settings "Settings and keys" "settings/*.toml and keys/: this machine's setup and secrets" off
  [[ -e $DIR/data ]] && add_item data "Data" "accounts, chats, history and uploads, $(size_of "$DIR/data")" off
  [[ -e $DIR/models ]] && add_item models "Models" "downloaded model files, $(size_of "$DIR/models")" off
  if compgen -G "$DIR/keys/postgresql/*.dsn" >/dev/null 2>&1; then add_item postgresql "PostgreSQL databases" "the openWeightGym role and databases made by the installer" off; fi
  [[ $(receipt_get linger_enabled) == 1 ]] && add_item linger "Keep-running setting" "turned on by the installer (loginctl linger)" on
  [[ -n $(receipt_get nas_at) ]] && add_item nas "Network model storage mount" "$(receipt_get nas_share) at $(receipt_get nas_at); the files on the NAS stay" on
  [[ -n $(receipt_get polkit_rule) && -e $(receipt_get polkit_rule) ]] && add_item polkit "Power control rule" "$(receipt_get polkit_rule)" on
  [[ $MODE == system ]] && add_item account "The $(receipt_get service_user) account" "the service account system installations run as" on

  local id
  for id in "${ITEMS[@]}"; do ui_kv "${LABEL[$id]}" "${ABOUT[$id]}"; done
}

add_item() { ITEMS+=("$1"); LABEL[$1]=$2; ABOUT[$1]=$3; DEFAULT[$1]=$4; }

size_of() {
  local total
  total=$(as_reader du -scLh "$@" 2>/dev/null | tail -1 | cut -f1) || total=''
  printf '%s' "${total:-0}"
}

size_of_program() {
  local entries=() entry
  for entry in "$DIR"/* "$DIR"/.[!.]*; do
    case "${entry##*/}" in data|models|keys|settings|runtimes) continue ;; esac
    [[ -e $entry ]] && entries+=("$entry")
  done
  size_of "${entries[@]}"
}

# Read files that may belong to the service account.
as_reader() { if [[ -n ${OWG_OWNER:-} ]] && ((EUID != 0)); then sudo -n "$@" 2>/dev/null || "$@"; else "$@"; fi; }

choose() {
  local id rows=() ticked='' index
  for id in "${ITEMS[@]}"; do
    local state=${DEFAULT[$id]}
    ((EVERYTHING)) && state=on
    rows+=("${LABEL[$id]}|${ABOUT[$id]}|$state")
  done
  ui_checklist ticked "What should be removed? Unticked things are kept." "${rows[@]}"
  declare -gA REMOVE=()
  for index in $ticked; do REMOVE[${ITEMS[index]}]=1; done
  if ((${#REMOVE[@]} == 0)); then cancel "Nothing ticked, so nothing was removed."; fi
  # A service account that still owns kept files stays, so a reinstall finds them as they were.
  if [[ -n ${REMOVE[account]:-} ]] && { [[ -z ${REMOVE[data]:-} && -e $DIR/data ]] || [[ -z ${REMOVE[settings]:-} ]] || [[ -z ${REMOVE[models]:-} && -e $DIR/models ]]; }; then
    unset 'REMOVE[account]'
    ui_note "Keeping the $(receipt_get service_user) account: it owns the files you are keeping."
  fi
  return 0
}

removing_data() { [[ -n ${REMOVE[settings]:-}${REMOVE[data]:-}${REMOVE[models]:-}${REMOVE[postgresql]:-} ]]; }

cancel() {
  ui_info "$1"
  # A normal uninstall still exits successfully when the user changes their mind.
  if ((${FOR_REINSTALL:-0})); then exit 3; fi
  exit 0
}

# ---- the backup -----------------------------------------------------------------------------

backup() {
  BACKUP_FILE='' NOTHING_TO_BACK_UP=0
  removing_data || return 0
  local parts=()
  [[ -d $DIR/settings ]] && parts+=(settings)
  [[ -e $DIR/keys ]] && parts+=(keys)
  [[ -e $DIR/data ]] && parts+=(data)
  # An installation that stopped early may not have made any of these yet: a backup would be empty.
  if ((${#parts[@]} == 0)) && [[ -z ${REMOVE[postgresql]:-} ]]; then
    NOTHING_TO_BACK_UP=1
    ui_info "No backup needed" "there are no settings, keys or data here yet"
    return 0
  fi
  if [[ -z $BACKUP_WANTED ]]; then
    if ui_confirm "Make a backup of settings, keys and data first? (models are not included)" y; then BACKUP_WANTED=1; else BACKUP_WANTED=0; fi
  fi
  ((BACKUP_WANTED)) || return 0
  stop_services
  local stamp work extra=()
  stamp=$(date +%Y%m%d-%H%M%S)
  work=$(mktemp -d)
  if [[ -n ${REMOVE[postgresql]:-} ]]; then dump_postgresql "$work"; fi
  [[ -d $work/postgresql ]] && extra=(-C "$work" postgresql)
  if ! ui_step "Writing the backup" -- as_reader tar --create --gzip --dereference --file "$work/backup.tar.gz" \
      --exclude='settings/defaults' --exclude='settings/examples' -C "$DIR" "${parts[@]}" "${extra[@]}"; then
    rm -rf -- "$work"
    ui_die "The backup could not be written, so nothing was removed." \
      "The lines above, from the log, say why (often a full disk: df -h ~): put that right" \
      "Or remove without a backup, once you have your own copy: uninstall.sh --no-backup"
  fi
  # The backup gets its name in your home folder only once it is whole, so a failure leaves nothing behind.
  BACKUP_FILE=$(mktemp "$HOME/openWeightGym-backup-$stamp-XXXXXX.tar.gz")
  if ! as_reader cat "$work/backup.tar.gz" >"$BACKUP_FILE"; then
    rm -f -- "$BACKUP_FILE"
    rm -rf -- "$work"
    ui_die "The backup could not be saved in $HOME, so nothing was removed." \
      "Make room there (see how full it is: df -h ~), then run the uninstaller again" \
      "Or remove without a backup, once you have your own copy: uninstall.sh --no-backup"
  fi
  chmod 600 "$BACKUP_FILE"
  rm -rf -- "$work"
  ui_ok "Backup written" "$BACKUP_FILE"
}

# Ask PostgreSQL's own account; names travel as psql variables, never inside the SQL text.
pg_query() {  # pg_query SQL NAME=VALUE...
  local statement=$1 arguments=() pair
  shift
  for pair in "$@"; do arguments+=(-v "$pair"); done
  printf '%s\n' "$statement" | (cd / && sudo -n -u postgres psql -X -qAt -v ON_ERROR_STOP=1 "${arguments[@]}" postgres)
}

# Each DSN file names a database; dump them all beside the files being backed up.
dump_postgresql() {
  local work=$1/postgresql dsn database found
  mkdir -p "$work"
  for dsn in "$DIR"/keys/postgresql/*.dsn; do
    database=$(as_reader cat "$dsn" | sed -E 's#.*/([^/?]+).*#\1#')
    # An earlier, interrupted uninstall may have dropped it already; when PostgreSQL cannot say, the dump reports why.
    found=$(pg_query "SELECT 1 FROM pg_database WHERE datname = :'name'" name="$database" 2>/dev/null) || found=unknown
    if [[ -z $found ]]; then
      ui_ok "PostgreSQL $database" "already removed, so there is nothing to back up"
      continue
    fi
    ui_step "Dumping PostgreSQL $database" -- bash -c 'cd / && sudo -n -u postgres pg_dump --format=custom "$1" >"$2"' _ "$database" "$work/$database.dump" ||
      ui_die "Could not dump $database, so nothing was removed." \
        "The lines above, from the log, say why; is PostgreSQL running? systemctl status postgresql" \
        "Or keep the databases: run the uninstaller again and leave PostgreSQL databases unticked"
  done
}

confirm() {
  local id lines=()
  for id in "${ITEMS[@]}"; do [[ -n ${REMOVE[$id]:-} ]] && lines+=("${C_ERR}remove${C_RESET}  ${LABEL[$id]}"); done
  for id in "${ITEMS[@]}"; do [[ -z ${REMOVE[$id]:-} ]] && lines+=("${C_OK}keep  ${C_RESET}  ${LABEL[$id]}"); done
  ui_box "The cool-down" "${lines[@]}"
  ((ASSUME_YES || EVERYTHING)) && return 0
  if removing_data && [[ -z $BACKUP_FILE ]] && ((!${NOTHING_TO_BACK_UP:-0})); then
    local typed=''
    ui_warn "Data will be deleted and there is no backup."
    ui_input typed "Type delete to go ahead" ""
    [[ $typed == delete ]] || cancel "Nothing was removed."
  else
    ui_confirm "Go ahead?" n || cancel "Nothing was removed."
  fi
}

# ---- removing -------------------------------------------------------------------------------

SERVICES_STOPPED=0
REMOVAL_STARTED=0
STOPPED_SERVICES=()

restore_stopped_services() {
  ((BASH_SUBSHELL == 0 && !REMOVAL_STARTED)) || return 0
  local service index
  for ((index = ${#STOPPED_SERVICES[@]} - 1; index >= 0; index--)); do
    service=${STOPPED_SERVICES[index]}
    owg_systemctl start "$service.service" >>"$OWG_LOG" 2>&1 ||
      ui_warn "Could not restart $service after stopping the uninstall" "Start it with owg start $service."
  done
}

stop_services() {
  ((SERVICES_STOPPED)) && return 0
  SERVICES_STOPPED=1
  local services service stopped=()
  services=$(receipt_get services)
  for service in ${services//,/ }; do stopped=("$service" "${stopped[@]}"); done
  for service in "${stopped[@]}"; do
    owg_systemctl is-active --quiet "$service.service" 2>/dev/null || continue
    ui_step "Stopping $service" -- owg_systemctl stop "$service.service" ||
      ui_die "Could not stop $service, so nothing was removed." \
        "See why: owg logs $service" "Stop it yourself if need be (owg stop $service), then run the uninstaller again"
    STOPPED_SERVICES+=("$service")
  done
}

# Delete a path, but only one that belongs to this installation. A symbolic link to a folder
# (a system installation's data and keys) takes its target with it.
remove_path() {
  local path=$1 target root allowed=0
  [[ -e $path || -L $path ]] || return 0
  target=$(realpath -m -- "$path")
  # The installation's own folders: the one it is in, and a system installation's /etc and /var parts.
  for root in "$DIR" "$(receipt_get etc_dir)" "$(receipt_get var_dir)"; do
    [[ $root == /?* && $root != "$HOME" ]] || continue
    [[ $target == "$root" || $target == "$root"/* ]] && allowed=1
  done
  if ((!allowed)) || [[ $target == / || $target == "$HOME" ]]; then
    ui_warn "Left $path alone: it is outside the installation"
    return 0
  fi
  if [[ -L $path ]]; then as_root rm -rf -- "$target"; as_root rm -f -- "$path"
  else as_root rm -rf -- "$path"; fi
}

# A system installation's files belong to its service account; removing them needs root.
as_root() { if [[ -n ${OWG_OWNER:-} ]] && ((EUID != 0)); then sudo -n "$@"; else "$@"; fi; }

remove() {
  ui_section "Cool-down" "Removing what you ticked"
  receipt_publish "$DIR"
  stop_services
  REMOVAL_STARTED=1
  local service unit_dir
  if [[ -n ${REMOVE[services]:-} ]]; then
    unit_dir=$(receipt_unit_dir)
    for service in $(receipt_get services | tr , ' '); do
      owg_systemctl disable --quiet "$service.service" >>"$OWG_LOG" 2>&1 || true
      as_root rm -f -- "$unit_dir/$service.service"
      if [[ $service == loadcoach ]] && as_root cmp -s "$unit_dir/loadcoach.service.d/50-owg-strata.conf" "$DIR/services/loadcoach-strata.conf"; then
        as_root rm -f -- "$unit_dir/loadcoach.service.d/50-owg-strata.conf"
      fi
    done
    owg_systemctl daemon-reload >>"$OWG_LOG" 2>&1 || true
    ui_ok "Removed the services"
  fi
  if [[ -n ${REMOVE[postgresql]:-} ]]; then drop_postgresql; fi
  [[ -n ${REMOVE[runtimes]:-} ]] && { remove_path "$DIR/runtimes"; ui_ok "Removed the engine runtimes"; }
  [[ -n ${REMOVE[models]:-} ]] && { remove_path "$DIR/models"; ui_ok "Removed the models"; }
  if [[ -n ${REMOVE[settings]:-} ]]; then
    local file
    for file in "$DIR"/settings/*.toml "$DIR"/settings/*.toml.before-*; do [[ -e $file ]] && as_root rm -f -- "$file"; done
    remove_path "$DIR/keys"
    ui_ok "Removed the settings and keys"
  fi
  [[ -n ${REMOVE[data]:-} ]] && { remove_path "$DIR/data"; ui_ok "Removed the data"; }
  if [[ -n ${REMOVE[program]:-} ]]; then remove_program; fi
  if [[ -n ${REMOVE[command]:-} ]]; then as_root rm -f -- "$(receipt_get owg_link)"; ui_ok "Removed the owg command"; fi
  if [[ -n ${REMOVE[linger]:-} ]]; then
    local who=${OWG_OWNER:-${USER:-$(id -un)}}
    as_root loginctl disable-linger "$who" 2>>"$OWG_LOG" || sudo -n loginctl disable-linger "$who" 2>>"$OWG_LOG" || true
    ui_ok "Turned off keep-running for $who"
  fi
  if [[ -n ${REMOVE[nas]:-} ]]; then nas_unmount "$(receipt_get nas_at)" "$(receipt_get nas_credentials)"; fi
  if [[ -n ${REMOVE[polkit]:-} ]]; then sudo -n rm -f -- "$(receipt_get polkit_rule)" && ui_ok "Removed the power control rule"; fi
  if [[ -n ${REMOVE[account]:-} ]]; then
    sudo -n loginctl disable-linger "$OWG_OWNER" 2>/dev/null || true
    sudo -n loginctl terminate-user "$OWG_OWNER" 2>/dev/null || true
    # shellcheck disable=SC2024  # the log is ours, not root's
    if sudo -n userdel "$OWG_OWNER" >>"$OWG_LOG" 2>&1; then ui_ok "Removed the $OWG_OWNER account"; else ui_attention "Could not remove the $OWG_OWNER account" "Its message is in the log; remove it by hand: sudo userdel $OWG_OWNER"; fi
    remove_path "$(receipt_get var_dir)"
  fi
  # The pointers that let owg and this uninstaller find the installation.
  local pointer
  pointer=$(receipt_get pointer)
  pointer=${pointer:-${XDG_CONFIG_HOME:-$HOME/.config}/openweightgym/install}
  local id keep_metadata=0
  for id in "${ITEMS[@]}"; do [[ -z ${REMOVE[$id]:-} ]] && keep_metadata=1; done
  if ((!keep_metadata)); then remove_path "$DIR/.install-receipt"; fi
  if ((!keep_metadata)) && [[ $(basename "$pointer") == install ]]; then
    as_root rm -f -- "$pointer"
    as_root rmdir -- "$(dirname "$pointer")" 2>/dev/null || true
    if [[ $MODE == system && -n $(receipt_get etc_dir) ]]; then as_root rmdir -- "$(receipt_get etc_dir)" 2>/dev/null || true; fi
    [[ $(receipt_get created_dir) == 1 ]] && as_root rmdir -- "$DIR" 2>/dev/null || true
  fi
}

# The program's own files. A folder install.sh cloned goes, but what you are keeping in it stays;
# a checkout of your own keeps everything but the Python environment.
remove_program() {
  local entry keep
  if [[ $(receipt_get created_dir) == 1 ]]; then
    for entry in "$DIR"/* "$DIR"/.[!.]*; do
      [[ -e $entry || -L $entry ]] || continue
      keep=0
      case "${entry##*/}" in
        .install-receipt) keep=1 ;;
        data) [[ -z ${REMOVE[data]:-} ]] && keep=1 ;;
        models) [[ -z ${REMOVE[models]:-} ]] && keep=1 ;;
        keys) [[ -z ${REMOVE[settings]:-} ]] && keep=1 ;;
        settings) [[ -z ${REMOVE[settings]:-} ]] && keep=1 ;;
        runtimes) [[ -z ${REMOVE[runtimes]:-} ]] && keep=1 ;;
      esac
      ((keep)) || as_root rm -rf -- "$entry"
    done
    # Only examples and defaults left in settings/ means nothing of yours is there.
    if [[ -d $DIR/settings ]] && ! compgen -G "$DIR/settings/*.toml" >/dev/null; then as_root rm -rf -- "$DIR/settings"; fi
    as_root rmdir -- "$DIR" 2>/dev/null || true
    # A system installation's settings are shown in /etc through a link to the program's folder.
    if [[ $MODE == system && -L $(receipt_get etc_dir)/settings ]]; then as_root rm -f -- "$(receipt_get etc_dir)/settings"; fi
    ui_ok "Removed the program files"
  else
    remove_path "$DIR/.venv"
    remove_path "$DIR/.python"
    remove_path "$DIR/.tools"
    ui_ok "Removed the Python environment" "your checkout in $DIR is untouched"
  fi
}

drop_postgresql() {
  local dsn role database roles=()
  for dsn in "$DIR"/keys/postgresql/*.dsn; do
    [[ -e $dsn ]] || continue
    database=$(as_reader cat "$dsn" | sed -E 's#.*/([^/?]+).*#\1#')
    role=$(as_reader cat "$dsn" | sed -E 's#^postgresql://([^:@/]+).*#\1#')
    roles+=("$role")
    ui_step "Dropping PostgreSQL database $database" -- bash -c 'cd / && sudo -n -u postgres dropdb --if-exists "$1"' _ "$database" ||
      ui_die "Could not remove PostgreSQL database $database; its connection files were kept." \
        "The lines above, from the log, say why (a program still connected to it, often): put that right"
  done
  mapfile -t roles < <(printf '%s\n' "${roles[@]}" | sort -u)
  local leftovers
  for role in "${roles[@]}"; do
    [[ $role == suite_* ]] || { ui_warn "Kept PostgreSQL role $role: the installer did not make it"; continue; }
    # A backup's restore check that was cut short (a restart mid-backup) leaves its scratch database, owned by this role.
    mapfile -t leftovers < <(pg_query "SELECT d.datname FROM pg_database d JOIN pg_roles r ON r.oid = d.datdba
      WHERE r.rolname = :'role' AND d.datname LIKE 'suite\_verify\_%'" role="$role" 2>/dev/null)
    for database in "${leftovers[@]}"; do
      [[ -n $database ]] || continue
      ui_step "Dropping leftover backup-check database $database" -- bash -c 'cd / && sudo -n -u postgres dropdb --if-exists --force "$1"' _ "$database" ||
        ui_die "Could not remove PostgreSQL database $database; its connection files were kept." \
          "The lines above, from the log, say why: put that right"
    done
    ui_step "Dropping PostgreSQL role $role" -- bash -c 'cd / && sudo -n -u postgres dropuser --if-exists "$1"' _ "$role" ||
      ui_die "Could not remove PostgreSQL role $role; its connection files were kept." \
        "The lines above, from the log, say why (it may still own something): put that right"
  done
}

finish() {
  if ((${#UI_ATTENTION[@]})); then ui_finale "Cool-down complete, with things to fix"; else ui_finale "Cool-down complete"; fi
  local lines=() id kept=0
  for id in "${ITEMS[@]}"; do
    if [[ -z ${REMOVE[$id]:-} ]]; then lines+=("${C_OK}kept${C_RESET}     ${LABEL[$id]}"); kept=1; fi
  done
  [[ -n $BACKUP_FILE ]] && lines+=("" "${C_MUTED}Backup   ${C_RESET}$BACKUP_FILE")
  if ((kept)) && [[ -e $DIR ]]; then
    lines+=("" "What you kept is in ${DIR/#$HOME/\~}. Installing again there picks it up.")
  fi
  lines+=("" "${C_DIM}Log: ${OWG_LOG/#$HOME/\~}${C_RESET}")
  ((${#lines[@]} > 2)) || lines=("Everything is gone. Thanks for training with openWeightGym." "${lines[@]}")
  ui_box "Done" "${lines[@]}"
  ui_attention_box
  printf '\n'
}

main "$@"
