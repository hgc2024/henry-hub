# Swarm development environment (WSL2)

The agent swarm in [SPEC.md](../SPEC.md) is developed and run from a dedicated WSL2 Ubuntu distro, on
the Linux filesystem. Do not run it from a Windows checkout, and never from a synced folder such as
OneDrive: worktrees, `node_modules` and `.wrangler` state churn far too many files for a sync client
and are several times slower across `/mnt/c`.

## 1. Create the distro (PowerShell)

```powershell
New-Item -ItemType Directory -Force C:\WSL | Out-Null
wsl --install Ubuntu-24.04 --name henry-swarm --location C:\WSL\henry-swarm
```

Ubuntu 24.04 rather than a newer release, so that Playwright's `install-deps` is supported. Pick a
lowercase Linux username at the prompt. The memory and CPU caps in `%USERPROFILE%\.wslconfig` apply
to every distro, for example:

```ini
[wsl2]
memory=16GB
processors=10
```

## 2. Configure the distro (inside it, with sudo)

`/etc/wsl.conf`:

```ini
[boot]
systemd=true

[user]
default=<your-username>

[interop]
appendWindowsPath=false
```

`appendWindowsPath=false` keeps Windows' `node`, `python` and `gh` off the Linux `PATH`, where they
would shadow the Linux ones. Link VS Code back in so `code .` still works:

```bash
sudo ln -sf "/mnt/c/Users/<windows-user>/AppData/Local/Programs/Microsoft VS Code/bin/code" /usr/local/bin/code
```

Then restart the distro from PowerShell: `wsl --terminate henry-swarm`.

## 3. Toolchain

```bash
sudo apt-get update
sudo apt-get install -y build-essential unzip ca-certificates gnupg python3-venv gh

# Node 24, system-wide, so processes the coordinator spawns see it without shell init.
sudo install -d -m 0755 /etc/apt/keyrings
curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key | sudo gpg --dearmor -o /etc/apt/keyrings/nodesource.gpg
echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_24.x nodistro main" | sudo tee /etc/apt/sources.list.d/nodesource.list
sudo apt-get update && sudo apt-get install -y nodejs

# pnpm at the version package.json pins, via corepack.
sudo corepack enable

# gitleaks, which the pre-commit hook runs (lefthook.yml). Ubuntu's own package is too old for
# `gitleaks git --staged`, so install the release binary, checking it against the release checksums.
GITLEAKS_VERSION=8.30.1
cd "$(mktemp -d)"
curl -fsSLO "https://github.com/gitleaks/gitleaks/releases/download/v${GITLEAKS_VERSION}/gitleaks_${GITLEAKS_VERSION}_linux_x64.tar.gz"
curl -fsSLO "https://github.com/gitleaks/gitleaks/releases/download/v${GITLEAKS_VERSION}/gitleaks_${GITLEAKS_VERSION}_checksums.txt"
grep linux_x64.tar.gz "gitleaks_${GITLEAKS_VERSION}_checksums.txt" | sha256sum -c -
tar -xzf "gitleaks_${GITLEAKS_VERSION}_linux_x64.tar.gz" gitleaks
sudo install -m 0755 gitleaks /usr/local/bin/gitleaks
cd - >/dev/null
```

`pnpm install` (section 4) then installs the git hooks in `lefthook.yml`. Before each commit they
scan the staged changes for secrets, refuse secret files such as `.env` and `.dev.vars` by name,
lint the staged files, and check the generated Worker configs. They live in the shared `.git`
folder, so they apply in every worktree, including the swarm's slots.

## 4. GitHub and the clone

```bash
gh auth login        # HTTPS, browser login
gh auth setup-git
git config --global user.name "<name>"
git config --global user.email "<email>"

git clone https://github.com/hgc2024/henry-hub.git ~/code/henry-hub
cd ~/code/henry-hub
git remote add upstream https://github.com/daytrdr/vpos.git
# A permanent fork: upstream is for reading only, so make pushing there fail.
git remote set-url --push upstream DISABLED-permanent-fork-never-push-upstream
pnpm install --frozen-lockfile
```

Open it in VS Code (with the WSL extension installed) with `code ~/code/henry-hub`.

## Measured costs

On a 32 GB / 20-thread laptop with WSL capped at 16 GB / 10 cores:

| Operation | Time | Disk |
|---|---|---|
| Cold `pnpm install` (empty store) | ~40 s | ~1.9 GB |
| Extra `git worktree add` + `pnpm install --offline` | ~7 s | ~170 MB, before builds |
| `pnpm run-local` to serving :8787, empty Vite+ cache | ~5 min | |
| `pnpm swarm slots update`, three new slots with installs | ~23 s | ~175 MB per slot |
| `pnpm swarm slots start <n>`, one slot's stack | ~47 s | |

One running `pnpm run-local` stack, settled, holds about 8.5 GB of memory, most of it in its
rebuild-on-change watchers. A slot's stack runs without them (`--no-watch`) and holds about 2.7 GB,
peaking near 4.8 GB while starting; three run at once within WSL's 16 GB. See SPEC.md's Phase 0
and Phase 1 findings.

Slot stacks run as systemd user services (`swarm-slot-<n>.service`), which needs systemd enabled in
the distro, as section 2 sets up. `systemctl --user status swarm-slot-1` shows one.

pnpm hardlinks every worktree's packages from one store, so a plain install per worktree is cheap.
Symlinking one shared `node_modules` into every worktree, as an early draft of the spec proposed,
is unnecessary and wrong for this workspace: each package's `node_modules` links to its sibling
workspace packages, so every worktree would run one worktree's code.

## Reclaiming disk space

A WSL disk (`ext4.vhdx`) grows but never shrinks on its own, and WSL 2.7 disables sparse disks
because of data-corruption reports: do not force them with `--allow-unsafe`. After deleting
worktrees or caches, compact by hand:

1. In the distro: `sudo fstrim -av`
2. In PowerShell: `wsl --terminate henry-swarm`
3. In an administrator PowerShell, `diskpart`, then:

   ```
   select vdisk file="C:\WSL\henry-swarm\ext4.vhdx"
   attach vdisk readonly
   compact vdisk
   detach vdisk
   exit
   ```
