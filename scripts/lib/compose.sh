# shellcheck shell=bash disable=SC2034
# The control node in Docker (migration plan phase 9): where the install receipt says container=compose,
# owg update builds the image from the checked-out commit and owg start, stop, restart, status, logs and
# rollback drive `docker compose` instead of the systemd user units. Shared by owg and install.sh.
# Needs receipt.sh and ui.sh loaded first.
#
# The receipt keys it reads and keeps (plain, nonsecret):
#   container=compose          this installation runs in Docker
#   suite_dir=/srv/suite/openweightgym   data, settings and keys the containers mount (compose.yaml)
#   lan_address=10.77.10.42    where compute nodes reach Turnstile's TLS
#   image=openweightgym:V-SHA  the image the last restart started
#   previous_image=…           the one before it, for owg rollback

# shellcheck disable=SC2153  # ROOT is the checkout, set by owg and install.sh
[[ -n ${OWG_COMPOSE_LOADED:-} ]] && return 0
OWG_COMPOSE_LOADED=1

COMPOSE_SERVICES=(turnstile weightroom toollocker voice-gateway)   # Turnstile first: the others join its network

compose_mode() { [[ ${RECEIPT[container]:-} == compose ]]; }

# The image tag for the checkout's commit: VERSION-SHORTSHA.
compose_tag() {
  local root=$1 version sha
  version=$(sed -n 's/^version = "\(.*\)"/\1/p' "$root/pyproject.toml" | head -1)
  sha=$(git -C "$root" rev-parse --short=7 HEAD)
  printf '%s-%s' "$version" "$sha"
}

# The variables compose.yaml needs: compose_env ROOT [TAG]
compose_env() {
  local root=$1 tag=${2:-}
  [[ -n ${RECEIPT[lan_address]:-} ]] || ui_die "The receipt has no lan_address for compose." \
    "Add it: the address compute nodes use for this machine, such as lan_address=192.168.1.10"
  export OWG_UID OWG_GID OWG_LAN_ADDRESS APP_VERSION OWG_COMMIT OWG_TAG
  OWG_UID=$(id -u) OWG_GID=$(id -g) OWG_LAN_ADDRESS=${RECEIPT[lan_address]}
  APP_VERSION=${tag:-$(compose_tag "$root")}
  OWG_COMMIT=$(git -C "$root" rev-parse HEAD)
  OWG_TAG=$(git -C "$root" describe --tags --abbrev=0 2>/dev/null || true)
}

owg_compose() {
  local -a profiles=()
  [[ ,${RECEIPT[services]:-}, == *,voice-gateway,* ]] && profiles=(--profile voice)
  docker compose --project-directory "$ROOT" -f "$ROOT/compose.yaml" "${profiles[@]}" "$@"
}

# The installed programs that run in compose, in start order: compose_programs [PROGRAM...]
compose_programs() {
  local service listed=",${RECEIPT[services]:-},"
  local -a asked=("$@")
  for service in "${COMPOSE_SERVICES[@]}"; do
    [[ $listed == *,$service,* ]] || continue
    if ((${#asked[@]})) && [[ " ${asked[*]} " != *" $service "* ]]; then continue; fi
    printf '%s\n' "$service"
  done
}

# Bring the image's own settings/defaults and settings/examples into the mounted settings folder, which
# covers the image's: they ship with the code, so they follow it on every update.
compose_sync_defaults() {
  local root=$1 suite=${RECEIPT[suite_dir]:-/srv/suite/openweightgym} part
  for part in defaults examples; do
    [[ -d $root/settings/$part ]] || continue
    rm -rf -- "$suite/settings/$part.new"
    cp -a -- "$root/settings/$part" "$suite/settings/$part.new"
    rm -rf -- "$suite/settings/$part.old"
    [[ ! -e $suite/settings/$part ]] || mv -- "$suite/settings/$part" "$suite/settings/$part.old"
    mv -- "$suite/settings/$part.new" "$suite/settings/$part"
    rm -rf -- "$suite/settings/$part.old"
  done
}

# The console's web build installs the suite's @jpkell packages from GitHub's npm registry, which
# needs a token that may read packages. compose passes NODE_AUTH_TOKEN to the build as a secret, so it
# never lands in a layer or a log; when it is not set, the GitHub CLI's own sign-in supplies it.
compose_npm_token() {
  [[ -n ${NODE_AUTH_TOKEN:-} ]] && return 0
  if command -v gh >/dev/null 2>&1 && NODE_AUTH_TOKEN=$(timeout 20 gh auth token 2>/dev/null) && [[ -n $NODE_AUTH_TOKEN ]]; then
    export NODE_AUTH_TOKEN
    return 0
  fi
  unset NODE_AUTH_TOKEN
  ui_die "The console's web build needs a GitHub token that may read packages." \
    "Sign the GitHub CLI in on this machine (gh auth login, with read:packages), or set NODE_AUTH_TOKEN, then run owg update again"
}

# owg update, after the code is fetched: build the image for the new commit.
compose_update() {
  local root=$1
  compose_env "$root"
  compose_npm_token
  ui_step "Building image openweightgym:$APP_VERSION" -- owg_compose build || ui_die "The image could not be built." \
    "The running containers are unchanged. See the update log, then run owg update again"
  ui_step "Bringing settings defaults in line with the image" -- compose_sync_defaults "$root" ||
    ui_die "The new settings defaults could not be copied to ${RECEIPT[suite_dir]:-/srv/suite/openweightgym}/settings." \
      "The running containers are unchanged. Check that folder, then run owg update again"
  ui_ok "Image ready" "openweightgym:$APP_VERSION · start it with owg restart"
}

# Wait for every chosen container to report healthy: compose_wait PROGRAM...
compose_wait() {
  local seconds=${OWG_COMPOSE_WAIT:-180} program state
  local -a waiting=("$@")
  while ((seconds > 0)); do
    local -a still=()
    for program in "${waiting[@]}"; do
      state=$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' \
        "openweightgym-$program-1" 2>/dev/null || true)
      [[ $state == healthy ]] || still+=("$program")
    done
    ((${#still[@]})) || return 0
    waiting=("${still[@]}")
    sleep 2; seconds=$((seconds - 2))
  done
  printf 'Not healthy after %ss: %s\n' "${OWG_COMPOSE_WAIT:-180}" "${waiting[*]}" >&2
  return 1
}

# owg start, stop and restart: compose_control ACTION [PROGRAM...]
compose_control() {
  local action=$1 failed=0
  shift
  local -a chosen
  mapfile -t chosen < <(compose_programs "$@")
  ((${#chosen[@]})) || ui_die "None of those programs runs in compose here." "The programs here: ${RECEIPT[services]:-}"
  # The others live in Turnstile's network namespace, so a new Turnstile container needs them new too.
  if [[ $action != stop && " ${chosen[*]} " == *" turnstile "* ]]; then mapfile -t chosen < <(compose_programs); fi
  local tag=${COMPOSE_TAG:-}
  compose_env "$ROOT" "$tag"
  case $action in
    stop) ui_step "Stop ${chosen[*]}" -- owg_compose stop "${chosen[@]}" || failed=1 ;;
    start|restart)
      docker image inspect "openweightgym:$APP_VERSION" >/dev/null 2>&1 || ui_die "There is no image openweightgym:$APP_VERSION." \
        "Build it first: owg update"
      if [[ $action == restart ]]; then
        # Every old reader lets go of the shared stores before any new one starts migrating them.
        ui_step "Stop ${chosen[*]} for restart" -- owg_compose stop "${chosen[@]}" || failed=1
        ((failed == 0)) || return 1
      fi
      ui_step "Bringing PostgreSQL stores' schemas up to date" -- compose_upgrade_schema || failed=1
      ((failed == 0)) || return 1
      ui_step "Start ${chosen[*]} (openweightgym:$APP_VERSION)" -- owg_compose up -d --no-build --force-recreate "${chosen[@]}" || failed=1
      ((failed == 0)) && { ui_step "Waiting for ${chosen[*]} to be healthy" -- compose_wait "${chosen[@]}" || failed=1; }
      if ((failed == 0)); then
        local running=${RECEIPT[image]:-} previous=${RECEIPT[previous_image]:-}
        if [[ $running != "openweightgym:$APP_VERSION" ]]; then
          receipt_set "previous_image=$running" "image=openweightgym:$APP_VERSION"
          previous=$running
        fi
        compose_prune_images "openweightgym:$APP_VERSION" "$previous"
        ui_step "Recording component versions" -- owg_compose exec -T weightroom python -m loadcoach.component_versions --root /app ||
          ui_warn "Component versions were not recorded" "the Components page shows the last ones"
        compose_storage_notice
      fi ;;
  esac
  return "$failed"
}

# Each update builds an image; only the one running and the one it replaced (for owg rollback) are kept.
# A removal Docker refuses, such as an image a container still uses, is left alone.
compose_prune_images() {
  local image removed=0
  while read -r image; do
    [[ $image == "$1" || $image == "${2:-}" ]] && continue
    docker image rm "$image" >/dev/null 2>&1 && removed=$((removed + 1))
  done < <(docker image ls --format '{{.Repository}}:{{.Tag}}' openweightgym 2>/dev/null)
  ((removed == 0)) || ui_info "Removed $removed older openweightgym image(s); kept ${1}${2:+ and $2}"
}

# Stores on the suite's PostgreSQL are reached by the programs with a role that may change no schema, so
# their migrations run first, once, with each store's migrate_dsn_file (db/upgrade.py). Only settings
# files that name a migrate role are passed; SQLite stores still migrate as their programs open them.
compose_upgrade_schema() {
  local suite=${RECEIPT[suite_dir]:-/srv/suite/openweightgym} name
  local -a configs=()
  for name in weightroom turnstile toollocker; do
    grep -qs '^[[:space:]]*migrate_dsn_file[[:space:]]*=' "$suite/settings/$name.toml" && configs+=(--config "settings/$name.toml")
  done
  ((${#configs[@]})) || return 0
  owg_compose run --rm --no-deps -T turnstile python -m db.upgrade "${configs[@]}"
}

# owg rollback: start the image the last restart replaced.
compose_rollback() {
  local previous=${RECEIPT[previous_image]:-}
  [[ -n $previous ]] || ui_die "There is no earlier image to go back to." "owg status shows the one running"
  COMPOSE_TAG=${previous#openweightgym:} compose_control restart
}

# Say when Turnstile runs without its model storage (a NAS that is off). Its readiness answers that
# without a key; a container that does not answer is reported by its own state instead.
compose_storage_notice() {
  timeout 15 docker exec openweightgym-turnstile-1 python -c \
    'import sys, urllib.request; sys.stdout.write(urllib.request.urlopen("http://127.0.0.1:8442/health/ready", timeout=8).read().decode())' \
    2>/dev/null | grep -q '"storage_unavailable"' || return 0
  ui_warn "Model storage cannot be reached" "is the NAS on? See: ls /mnt/owg/models · Turnstile keeps running, and the files return by themselves"
}

compose_status() {
  ui_note "$(receipt_mode_label) in Docker · ${RECEIPT[image]:-no image started yet} · ${RECEIPT[suite_dir]:-/srv/suite/openweightgym}"
  ui_section "Programs"
  local program state
  while read -r program; do
    state=$(docker inspect -f '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}} since {{.State.StartedAt}}' \
      "openweightgym-$program-1" 2>/dev/null || true)
    case $state in
      running\ healthy*) ui_ok "$program" "$state" ;;
      running*) ui_warn "$program" "$state" ;;
      *) ui_fail "$program" "${state:-no container} · owg logs $program" 2>&1 ;;
    esac
  done < <(compose_programs)
  compose_storage_notice
  [[ -z ${RECEIPT[previous_image]:-} ]] || ui_kv "Going back" "owg rollback starts ${RECEIPT[previous_image]}"
  printf '\n'
}

compose_logs() {
  local program=$1 lines=$2
  shift 2
  local -a chosen
  mapfile -t chosen < <(compose_programs ${program:+"$program"})
  local running=${RECEIPT[image]:-}
  compose_env "$ROOT" "${running#openweightgym:}"
  owg_compose logs --tail "$lines" "$@" "${chosen[@]}"
}
