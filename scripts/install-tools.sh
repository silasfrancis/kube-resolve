#!/usr/bin/env bash
# Installs everything the scripts and the Taskfile need. Safe to re-run.
#
#   bash scripts/install-tools.sh        on the VM : base packages, Docker Engine + Compose,
#                                        kind, kubectl, helm and task (versions come from .env)
#   bash scripts/install-tools.sh --pc   on your PC: base packages and the cloudflared CLI only
#
# Downloaded binaries are checked against the publisher's sha256 file.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

MODE=vm
case "${1:-}" in
  "")   ;;
  --pc) MODE=pc ;;
  *)    die "usage: bash scripts/install-tools.sh [--pc]" ;;
esac

. /etc/os-release
[[ $ID == ubuntu || $ID == debian ]] || die "Ubuntu/Debian only (found: $ID)"

install_base() {
  log "Base packages"
  as_root apt-get update -y
  as_root apt-get install -y jq git curl openssl netcat-openbsd make rsync ca-certificates gnupg python3-yaml python3-jsonschema
}

install_cloudflared() {
  if command -v cloudflared >/dev/null; then
    log "cloudflared already installed: $(cloudflared --version | head -n1)"
    return 0
  fi
  log "Installing cloudflared from Cloudflare's apt repo"
  as_root install -m 0755 -d /usr/share/keyrings
  curl -fsSL https://pkg.cloudflare.com/cloudflare-main.gpg \
    | as_root tee /usr/share/keyrings/cloudflare-main.gpg >/dev/null
  echo 'deb [signed-by=/usr/share/keyrings/cloudflare-main.gpg] https://pkg.cloudflare.com/cloudflared any main' \
    | as_root tee /etc/apt/sources.list.d/cloudflared.list >/dev/null
  as_root apt-get update -y
  as_root apt-get install -y cloudflared
}

install_docker() {
  if command -v docker >/dev/null && docker compose version >/dev/null 2>&1; then
    log "Docker and Compose already installed: $(docker --version)"
  else
    log "Installing Docker Engine from the official repo"
    as_root install -m 0755 -d /etc/apt/keyrings
    curl -fsSL "https://download.docker.com/linux/${ID}/gpg" \
      | as_root gpg --dearmor --yes -o /etc/apt/keyrings/docker.gpg
    as_root chmod a+r /etc/apt/keyrings/docker.gpg
    echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/${ID} ${VERSION_CODENAME} stable" \
      | as_root tee /etc/apt/sources.list.d/docker.list >/dev/null
    as_root apt-get update -y
    as_root apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
  fi

  # Log rotation, so container logs cannot fill the disk.
  if [[ ! -f /etc/docker/daemon.json ]]; then
    log "Writing /etc/docker/daemon.json"
    as_root tee /etc/docker/daemon.json >/dev/null <<'JSON'
{
  "log-driver": "json-file",
  "log-opts": { "max-size": "10m", "max-file": "3" }
}
JSON
    as_root systemctl restart docker
  else
    warn "/etc/docker/daemon.json already exists, leaving it alone"
  fi
  as_root systemctl enable --now docker

  # $USER is not always set (non-interactive shells), so fall back to id.
  local me="${USER:-$(id -un)}"
  if ! id -nG "$me" | grep -qw docker; then
    as_root usermod -aG docker "$me"
    warn "Added $me to the docker group. Log out and back in (or run: newgrp docker) before using docker without sudo."
  fi
}

# Installed from NodeSource's apt repo
install_node() {
  if command -v node >/dev/null && [[ "$(node -v)" == v22.* ]]; then
    log "Node.js already installed: $(node -v)"
    return 0
  fi
  log "Installing Node.js 22 from NodeSource"
  curl -fsSL https://deb.nodesource.com/setup_22.x | as_root bash -
  as_root apt-get install -y nodejs
}
install_kube_tools() {
  load_env
  local v arch tmp
  for v in KIND_VERSION KUBECTL_VERSION HELM_VERSION TASK_VERSION; do require_var "$v"; done
  arch="$(dpkg --print-architecture)"        # amd64 or arm64
  tmp="$(mktemp -d)"
  # Double quotes on purpose: $tmp is expanded now. It is a local variable, so a single-quoted trap
  # would fail with "unbound variable" when it runs at exit, after this function has returned.
  trap "rm -rf '$tmp'" EXIT

  get()    { curl -fsSL --retry 3 --connect-timeout 15 -o "$2" "$1"; }
  verify() { [[ "$(sha256sum "$1" | awk '{print $1}')" == "$2" ]] || die "checksum mismatch for $(basename "$1")"; }
  # has <version> <command...>: is the tool already installed at that version?
  has()    { local want="$1" out; shift; out="$("$@" 2>/dev/null || true)"; [[ $out == *"$want"* ]]; }

  # kind needs cgroup v2; some cloud images still boot with v1.
  if [[ "$(stat -fc %T /sys/fs/cgroup)" != cgroup2fs ]]; then
    warn "This host is on cgroup v1. Enable v2 (systemd.unified_cgroup_hierarchy=1, see /etc/default/grub.d/) and reboot before creating the kind cluster."
  fi

  if has "$KIND_VERSION" kind version; then
    log "kind $KIND_VERSION already installed"
  else
    log "Installing kind $KIND_VERSION"
    local base="https://github.com/kubernetes-sigs/kind/releases/download/${KIND_VERSION}/kind-linux-${arch}"
    get "$base" "$tmp/kind"
    get "$base.sha256sum" "$tmp/kind.sha"
    verify "$tmp/kind" "$(awk 'NR==1 {print $1}' "$tmp/kind.sha")"
    as_root install -m 0755 "$tmp/kind" /usr/local/bin/kind
  fi

  if has "$KUBECTL_VERSION" kubectl version --client; then
    log "kubectl $KUBECTL_VERSION already installed"
  else
    log "Installing kubectl $KUBECTL_VERSION"
    local base="https://dl.k8s.io/release/${KUBECTL_VERSION}/bin/linux/${arch}/kubectl"
    get "$base" "$tmp/kubectl"
    get "$base.sha256" "$tmp/kubectl.sha"
    verify "$tmp/kubectl" "$(awk 'NR==1 {print $1}' "$tmp/kubectl.sha")"
    as_root install -m 0755 "$tmp/kubectl" /usr/local/bin/kubectl
  fi

  if has "$HELM_VERSION" helm version --short; then
    log "helm $HELM_VERSION already installed"
  else
    log "Installing helm $HELM_VERSION"
    local tgz="helm-${HELM_VERSION}-linux-${arch}.tar.gz"
    get "https://get.helm.sh/$tgz" "$tmp/$tgz"
    get "https://get.helm.sh/$tgz.sha256sum" "$tmp/helm.sha"
    verify "$tmp/$tgz" "$(awk 'NR==1 {print $1}' "$tmp/helm.sha")"
    tar -xzf "$tmp/$tgz" -C "$tmp"
    as_root install -m 0755 "$tmp/linux-${arch}/helm" /usr/local/bin/helm
  fi

  if has "$TASK_VERSION" task --version; then
    log "task $TASK_VERSION already installed"
  else
    log "Installing task $TASK_VERSION"
    local tgz="task_linux_${arch}.tar.gz" rel="https://github.com/go-task/task/releases/download/${TASK_VERSION}"
    get "$rel/$tgz" "$tmp/$tgz"
    get "$rel/task_checksums.txt" "$tmp/task.sha"
    verify "$tmp/$tgz" "$(grep " ${tgz}\$" "$tmp/task.sha" | awk '{print $1}')"
    tar -xzf "$tmp/$tgz" -C "$tmp" task
    as_root install -m 0755 "$tmp/task" /usr/local/bin/task
  fi

  # A multi-node kind cluster runs out of inotify watchers on default Ubuntu limits
  # (symptom: pods failing with "too many open files").
  if (( $(cat /proc/sys/fs/inotify/max_user_watches) < 524288 )) || (( $(cat /proc/sys/fs/inotify/max_user_instances) < 512 )); then
    log "Raising inotify limits (/etc/sysctl.d/99-kube-resolve-inotify.conf)"
    as_root tee /etc/sysctl.d/99-kube-resolve-inotify.conf >/dev/null <<'EOF'
fs.inotify.max_user_watches = 524288
fs.inotify.max_user_instances = 512
EOF
    as_root sysctl --system >/dev/null
  fi
}

install_base
if [[ $MODE == pc ]]; then
  install_cloudflared
else
  install_docker
  install_node
  install_kube_tools
fi
log "Done."