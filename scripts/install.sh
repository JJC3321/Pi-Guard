#!/bin/sh
# PiGuard installer for Raspberry Pi 3 (run via Pi Connect remote shell).
set -eu
cd "$(dirname "$0")/.."

need_node() {
  command -v node >/dev/null 2>&1 || return 0
  node -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a>22||(a===22&&b>=13)?1:0)'
}
if need_node; then
  case "$(uname -m)" in
    armv7l) arch=armv7l ;;
    aarch64) arch=arm64 ;;
    x86_64) arch=x64 ;;
    *) echo "unsupported arch $(uname -m)"; exit 1 ;;
  esac
  base=https://nodejs.org/dist/latest-v22.x
  tmp=$(mktemp -d)
  curl -fsSL "$base/SHASUMS256.txt" -o "$tmp/SHASUMS256.txt"
  file=$(awk -v a="linux-$arch.tar.xz" '$2 ~ a"$" {print $2}' "$tmp/SHASUMS256.txt")
  echo "Installing $file"
  curl -fsSL "$base/$file" -o "$tmp/$file"
  (cd "$tmp" && grep " $file\$" SHASUMS256.txt | sha256sum -c -)
  sudo rm -rf /opt/node
  sudo mkdir -p /opt/node
  sudo tar -xJf "$tmp/$file" -C /opt/node --strip-components=1
  sudo ln -sf /opt/node/bin/node /opt/node/bin/npm /opt/node/bin/npx /usr/local/bin/
  rm -rf "$tmp"
fi
echo "node $(node -v)"

npm ci
npm run build
npm prune --omit=dev

# systemd unit
sed -e "s|@DIR@|$(pwd)|" -e "s|@USER@|$(id -un)|" systemd/piguard.service | sudo tee /etc/systemd/system/piguard.service >/dev/null
sudo systemctl daemon-reload
sudo systemctl enable piguard.service

# env file (mode 600) - user adds MODEL_API_KEY etc.
if [ ! -f /etc/piguard.env ]; then
  sudo sh -c 'printf "%s\n" "# PiGuard env - add your keys" "MODEL_API_KEY=" "PIGUARD_BUDGET_CAP=9.00" "PIHOLE_URL=http://127.0.0.1:8081" "PIHOLE_PASSWORD=" > /etc/piguard.env'
  sudo chmod 600 /etc/piguard.env
fi

echo "Installed. Edit /etc/piguard.env with your API key, then:"
echo "  sudo systemctl start piguard"
echo "  journalctl -u piguard -f"
