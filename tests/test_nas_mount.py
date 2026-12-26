"""Network model storage: the SMB mount the installer and `owg nas` make, and what they record."""
import tomllib

from test_setup_recovery import ROOT, shell
from settings_files import write_settings
from loadcoach.suite_settings import read_file


# sudo stand-in: logs each command line, keeps what would be written as root under $CAPTURE, and
# fails `systemctl start` when $FAIL_START is set. Nothing reaches the real /etc or systemd.
PRELUDE = r'''
set -u
source "$TEST_REPO/scripts/lib/ui.sh"
source "$TEST_REPO/scripts/lib/detect.sh"
source "$TEST_REPO/scripts/lib/receipt.sh"
source "$TEST_REPO/scripts/lib/nas.sh"
ui_init
captured() { printf '%s' "$CAPTURE/${1//\//_}"; }
sudo() {
  [[ $1 == -n ]] && shift
  printf '%s\n' "$*" >>"$COMMANDS"
  case "$1" in
    tee) if [[ $2 == -a ]]; then cat >>"$(captured "$3")"; else cat >"$(captured "$2")"; fi ;;
    install) cat >"$(captured "${!#}")" ;;
    systemctl) [[ -z ${FAIL_START:-} || $2 != start ]] ;;
    *) return 0 ;;
  esac
}
command() { if [[ $1 == -v && $2 == mount.cifs ]]; then return 0; fi; builtin command "$@"; }
'''


def run(tmp_path, body, **env):
    capture = tmp_path / "root"
    capture.mkdir(exist_ok=True)
    environment = {"CAPTURE": str(capture), "COMMANDS": str(tmp_path / "commands"), **env}
    return shell(tmp_path, PRELUDE + body, env=environment), capture


def unit(capture, name):
    return (capture / f"_etc_systemd_system_{name}").read_text()


def test_a_share_with_an_account_mounts_from_boot_and_keeps_its_password_off_every_command_line(tmp_path):
    secret = "s3cret pass;$(no)"
    done, capture = run(tmp_path, '''
nas_mount //10.77.10.21/ai /mnt/owg-nas owg 0 "$(id -un)"
printf 'units=%s\\ncredentials=%s\\n' "$NAS_UNITS" "$NAS_CREDENTIALS"
''', OWG_NAS_PASSWORD=secret)
    assert done.returncode == 0, done.stderr + done.stdout
    assert "units=mnt-owg\\x2dnas.automount,mnt-owg\\x2dnas.mount" in done.stdout
    mount = unit(capture, "mnt-owg\\x2dnas.mount")
    assert "What=//10.77.10.21/ai\n" in mount and "Where=/mnt/owg-nas\n" in mount and "Type=cifs\n" in mount
    options = next(line for line in mount.splitlines() if line.startswith("Options="))
    assert "credentials=/etc/openweightgym/nas-mnt-owg\\x2dnas.credentials" in options
    assert ",ro," in options and ",soft," in options and ",nofail," in options and "guest" not in options
    assert "WantedBy=remote-fs.target" in unit(capture, "mnt-owg\\x2dnas.automount")
    credentials = (capture / "_etc_openweightgym_nas-mnt-owg\\x2dnas.credentials").read_text()
    assert credentials == f"username=owg\npassword={secret}\n"
    commands = (tmp_path / "commands").read_text()
    assert "install -m 600 -o root -g root /dev/stdin" in commands
    assert "enable --now mnt-owg\\x2dnas.automount" in commands
    assert secret not in commands and secret not in (tmp_path / "install.log").read_text()


def test_guest_access_writes_no_credentials_and_the_console_mounts_it_writable(tmp_path):
    done, capture = run(tmp_path, 'nas_mount //nas/ai /mnt/models "" 1 "$(id -un)" && echo "[$NAS_CREDENTIALS]"')
    assert done.returncode == 0, done.stderr + done.stdout
    assert "[]" in done.stdout
    options = next(line for line in unit(capture, "mnt-models.mount").splitlines() if line.startswith("Options="))
    assert options.startswith("Options=guest,rw,")
    assert not list(capture.glob("*credentials*"))


def test_a_mount_that_fails_leaves_no_units_or_credentials_behind(tmp_path):
    done, _ = run(tmp_path, "nas_mount //nas/ai /mnt/owg-nas owg 0 \"$(id -un)\"",
                  OWG_NAS_PASSWORD="pw", FAIL_START="1")
    assert done.returncode != 0
    assert "Could not mount //nas/ai." in done.stdout + done.stderr
    commands = (tmp_path / "commands").read_text()
    assert "rm -f -- /etc/systemd/system/mnt-owg\\x2dnas.mount" in commands
    assert "rm -f -- /etc/systemd/system/mnt-owg\\x2dnas.automount" in commands
    assert "rm -f -- /etc/openweightgym/nas-mnt-owg\\x2dnas.credentials" in commands


def test_a_share_needs_a_password_it_cannot_ask_for_without_a_terminal(tmp_path):
    done, capture = run(tmp_path, "nas_mount //nas/ai /mnt/owg-nas owg 0 \"$(id -un)\"")
    assert done.returncode != 0
    assert "The password for owg is needed" in done.stdout + done.stderr
    assert not list(capture.iterdir())


def test_share_folder_and_account_checks(tmp_path):
    done, _ = run(tmp_path, '''
for share in //10.77.10.21/ai //nas/ai/models '//nas/a b' /nas/ai //nas; do nas_valid_share "$share" >/dev/null && echo "share ok $share" || echo "share no $share"; done
for where in /mnt/owg-nas / /mnt/ relative; do nas_valid_where "$where" >/dev/null && echo "where ok $where" || echo "where no $where"; done
for account in '' owg 'WORK\\owg' 'a b' ; do nas_valid_account "$account" >/dev/null && echo "account ok [$account]" || echo "account no [$account]"; done
''')
    out = done.stdout
    for line in ("share ok //10.77.10.21/ai", "share ok //nas/ai/models", "share no //nas/a b", "share no /nas/ai",
                 "share no //nas", "where ok /mnt/owg-nas", "where no /", "where no /mnt/", "where no relative",
                 "account ok []", "account ok [owg]", "account ok [WORK\\owg]", "account no [a b]"):
        assert line in out, (line, out)


def test_a_node_setting_is_written_to_the_settings_files_env(tmp_path):
    settings = tmp_path / "loadcoach.toml"
    write_settings(settings, 'host = "0.0.0.0"\n# storage_mount = ""\nport = 8442\n\n[engines]\nstorage_mount = "x"\n')
    bare = tmp_path / "bare.toml"
    write_settings(bare, 'host = "0.0.0.0"\n\n[engines]\nllama = "auto"\n')
    done, _ = run(tmp_path, f'''
nas_storage_mount "{settings}" /mnt/owg-nas/models
nas_storage_mount "{bare}" /mnt/owg-nas/models
''')
    assert done.returncode == 0, done.stderr
    first = read_file(settings)  # the TOML with its .env, where storage_mount now lives
    assert first["storage_mount"] == "/mnt/owg-nas/models" and first["engines"]["storage_mount"] == "x"
    assert first["port"] == 8442
    second = read_file(bare)
    assert second["storage_mount"] == "/mnt/owg-nas/models" and second["engines"] == {"llama": "auto"}


def test_the_receipt_records_the_mount_and_forgets_it_when_removed(tmp_path):
    root = tmp_path / "suite"
    root.mkdir()
    (root / ".install-receipt").write_text("version=2\nstate=complete\nmode=user\ntopology=compute\n")
    done, _ = run(tmp_path, f'''
receipt_load "{root}"
receipt_set nas_share=//nas/ai nas_at=/mnt/owg-nas nas_units=a.automount,a.mount
cp "{root}/.install-receipt" "{tmp_path}/with"
receipt_set nas_share= nas_at= nas_units=
''')
    assert done.returncode == 0, done.stderr
    recorded = (tmp_path / "with").read_text()
    assert "nas_share=//nas/ai\n" in recorded and "nas_at=/mnt/owg-nas\n" in recorded and "topology=compute\n" in recorded
    after = (root / ".install-receipt").read_text()
    assert "nas_" not in after and "state=complete\n" in after and "version=2\n" in after


def test_the_installer_refuses_nas_options_it_cannot_use_before_changing_anything(tmp_path):
    for arguments, said in (
        (["--nas", "nas/ai"], "--nas needs a share such as //10.77.10.21/ai."),
        (["--nas-user", "owg"], "--nas-user, --nas-at and --nas-storage also need --nas."),
        (["--nas", "//nas/ai", "--nas-at", "mnt"], "--nas-at needs an absolute folder"),
        (["--topology", "front", "--nas", "//nas/ai", "--nas-storage", "/models"], "--nas-storage is for a GPU node"),
    ):
        done = shell(tmp_path, f'bash "$TEST_REPO/install.sh" --plain --dir "{tmp_path}/x" ' + " ".join(arguments))
        assert done.returncode == 2, (arguments, done.stdout, done.stderr)
        assert said in done.stdout + done.stderr
        assert "Nothing was changed" in done.stdout + done.stderr
    assert not (tmp_path / "x").exists()


def test_the_uninstaller_offers_to_remove_the_mount_and_never_the_shares_files():
    uninstall = (ROOT / "uninstall.sh").read_text()
    assert 'add_item nas "Network model storage mount"' in uninstall
    assert 'nas_unmount "$(receipt_get nas_at)" "$(receipt_get nas_credentials)"' in uninstall
    nas = (ROOT / "scripts/lib/nas.sh").read_text()
    unmount = nas.split("nas_unmount() {", 1)[1].split("\n}\n", 1)[0]
    assert "rm -rf" not in unmount and "rmdir" in unmount
