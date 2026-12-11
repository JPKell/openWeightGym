# shellcheck shell=bash
# Network model storage: an SMB share mounted by systemd, used by install.sh, owg nas and the
# uninstaller. Needs ui.sh and detect.sh. The password never reaches a command line or the log:
# it is read from the terminal (or OWG_NAS_PASSWORD) and written to a root-only credentials file.
#
# The share is mounted on first use (an automount), so a NAS that is off at boot delays nothing;
# a NAS that stops answering returns errors (soft) instead of hanging the programs reading it.

NAS_ETC=/etc/openweightgym

nas_valid_share() {
  [[ $1 =~ ^//[A-Za-z0-9._-]+/[A-Za-z0-9._\$-]+(/[A-Za-z0-9._-]+)*$ ]] && return 0
  ui_warn 'Give the share as //HOST/SHARE, such as //10.77.10.21/ai (no spaces)'
  return 1
}

nas_valid_where() {
  [[ $1 =~ ^/[A-Za-z0-9._/-]+$ && $1 != / && $1 != */ ]] && return 0
  ui_warn 'Give an absolute folder, such as /mnt/owg-nas'
  return 1
}

nas_valid_account() {
  [[ -z $1 || $1 =~ ^[A-Za-z0-9._@-]+(\\[A-Za-z0-9._@-]+)?$ ]] && return 0
  ui_warn 'Give a user name (or DOMAIN\name), or leave it empty for guest access'
  return 1
}

nas_valid_folder() {
  [[ -z $1 || $1 =~ ^/[A-Za-z0-9._/-]*$ ]] && return 0
  ui_warn 'Give an absolute folder inside the mount, or leave it empty'
  return 1
}

# The units for a mount point: NAS_MOUNT_UNIT and NAS_AUTOMOUNT_UNIT.
nas_units_for() {
  local base
  base=$(systemd-escape -p "$1")
  NAS_MOUNT_UNIT=$base.mount NAS_AUTOMOUNT_UNIT=$base.automount
}

# nas_mount SHARE WHERE ACCOUNT WRITABLE OWNER: mount the share at WHERE for OWNER, from every boot.
# ACCOUNT empty means guest. Sets NAS_UNITS and NAS_CREDENTIALS for the receipt; stops on failure,
# leaving nothing behind.
nas_mount() {
  local share=$1 where=$2 account=$3 writable=$4 owner=$5 password=${OWG_NAS_PASSWORD:-} options uid gid
  command -v systemctl >/dev/null || ui_die 'Mounting a network share needs systemd.' \
    "Mount $share yourself, then set the folder in the console's Settings"
  nas_units_for "$where"
  ui_sudo "mounting $share at $where"
  if ! command -v mount.cifs >/dev/null && [[ ! -x /sbin/mount.cifs && ! -x /usr/sbin/mount.cifs ]]; then
    ((${#PKG_INSTALL[@]})) || ui_die 'Mounting an SMB share needs cifs-utils, and the installer does not know this package manager.' \
      'Install cifs-utils, then try again: owg nas'
    [[ $PKG_MANAGER != apt ]] || ui_step 'Refreshing the package list' -- sudo -n apt-get update || true
    ui_step 'Installing cifs-utils' -- sudo -n "${PKG_INSTALL[@]}" cifs-utils ||
      ui_die 'Could not install cifs-utils.' "Install it yourself: $(pkg_command cifs-utils)"
  fi
  uid=$(id -u "$owner") gid=$(id -g "$owner")
  if [[ -n $account ]]; then
    if [[ -z $password ]]; then
      ui_secret password "Password for $account on ${share#//}" 1 once ||
        ui_die "The password for $account is needed, and there is no terminal to ask for it in." \
          'Run owg nas from a terminal, or set OWG_NAS_PASSWORD for this one run'
    fi
    [[ $password != *$'\n'* ]] || ui_die 'The password cannot contain a line break.'
    NAS_CREDENTIALS=$NAS_ETC/nas-${NAS_MOUNT_UNIT%.mount}.credentials
    sudo -n mkdir -p "$NAS_ETC"
    # printf is a shell builtin: the password goes down the pipe, never into a process list.
    printf 'username=%s\npassword=%s\n' "${account##*\\}" "$password" |
      sudo -n install -m 600 -o root -g root /dev/stdin "$NAS_CREDENTIALS"
    [[ $account != *\\* ]] || printf 'domain=%s\n' "${account%%\\*}" | sudo -n tee -a "$NAS_CREDENTIALS" >/dev/null
    options="credentials=$NAS_CREDENTIALS"
  else
    NAS_CREDENTIALS='' options=guest
  fi
  if ((writable)); then options+=",rw,file_mode=0664,dir_mode=0775"; else options+=",ro,file_mode=0444,dir_mode=0555"; fi
  options+=",uid=$uid,gid=$gid,soft,nofail,iocharset=utf8"
  sudo -n mkdir -p "$where"
  printf '%s\n' '# Made by openWeightGym (owg nas); the uninstaller removes it.' '[Unit]' \
    "Description=openWeightGym model storage $share" 'After=network-online.target' 'Wants=network-online.target' '' \
    '[Mount]' "What=$share" "Where=$where" 'Type=cifs' "Options=$options" 'TimeoutSec=30' |
    sudo -n tee "/etc/systemd/system/$NAS_MOUNT_UNIT" >/dev/null
  printf '%s\n' '# Made by openWeightGym (owg nas); the uninstaller removes it.' '[Unit]' \
    "Description=openWeightGym model storage $share, mounted on first use" '' \
    '[Automount]' "Where=$where" '' '[Install]' 'WantedBy=remote-fs.target' |
    sudo -n tee "/etc/systemd/system/$NAS_AUTOMOUNT_UNIT" >/dev/null
  sudo -n chmod 644 "/etc/systemd/system/$NAS_MOUNT_UNIT" "/etc/systemd/system/$NAS_AUTOMOUNT_UNIT"
  NAS_UNITS=$NAS_AUTOMOUNT_UNIT,$NAS_MOUNT_UNIT
  sudo -n systemctl daemon-reload
  if ! { sudo -n systemctl enable --now "$NAS_AUTOMOUNT_UNIT" >>"${OWG_LOG:-/dev/null}" 2>&1 &&
    sudo -n systemctl start "$NAS_MOUNT_UNIT" >>"${OWG_LOG:-/dev/null}" 2>&1; }; then
    sudo -n journalctl -u "$NAS_MOUNT_UNIT" -n 20 --no-pager >>"${OWG_LOG:-/dev/null}" 2>&1 || true
    nas_unmount "$where" "$NAS_CREDENTIALS" quiet
    ui_die "Could not mount $share." "The kernel's reason is near the end of the log: ${OWG_LOG:-journalctl -u $NAS_MOUNT_UNIT}" \
      'Check the share name, the account and that the NAS allows it (a disabled guest account refuses guest access)' \
      'Then try again: owg nas'
  fi
  ui_ok "Mounted $share" "at $where, $( ((writable)) && printf 'read and write' || printf 'read-only'), from every boot"
}

# nas_unmount WHERE [CREDENTIALS] [quiet]: stop and remove the units, the credentials file and the
# mount point when it is empty. Never touches the share's files.
nas_unmount() {
  local where=$1 credentials=${2:-} quiet=${3:-} unit
  nas_units_for "$where"
  for unit in "$NAS_AUTOMOUNT_UNIT" "$NAS_MOUNT_UNIT"; do
    sudo -n systemctl disable --now "$unit" >>"${OWG_LOG:-/dev/null}" 2>&1 || true
    sudo -n systemctl stop "$unit" >>"${OWG_LOG:-/dev/null}" 2>&1 || true
    sudo -n rm -f -- "/etc/systemd/system/$unit"
  done
  sudo -n systemctl daemon-reload >>"${OWG_LOG:-/dev/null}" 2>&1 || true
  [[ -z $credentials ]] || sudo -n rm -f -- "$credentials"
  mountpoint -q "$where" 2>/dev/null || sudo -n rmdir -- "$where" 2>/dev/null || true
  [[ -n $quiet ]] || ui_ok "Removed the network model storage mount" "$where"
}

# nas_storage_mount FILE FOLDER: set storage_mount in a node's loadcoach.toml, before its first table.
nas_storage_mount() {
  local file=$1 folder=$2
  [[ -f $file ]] || { ui_warn "No $file here, so storage_mount was not set"; return 0; }
  as_owner bash -c 'awk -v value="$2" '"'"'
    !done && /^\[/ { print "storage_mount = \"" value "\""; print ""; done = 1 }
    !done && /^#? *storage_mount *=/ { print "storage_mount = \"" value "\""; done = 1; next }
    { print }
    END { if (!done) print "storage_mount = \"" value "\"" }
  '"'"' "$1" >"$1.new" && mv "$1.new" "$1"' _ "$file" "$folder"
  ui_ok "This node reads Storage copies from $folder" 'storage_mount, in settings/loadcoach.toml; takes effect after owg restart'
}
