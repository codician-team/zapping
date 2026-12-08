#!/usr/bin/env bash
# One-time base setup for the Zapping Lightning server (Ubuntu 24.04).
# Run as root. Safe to run again.
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive

echo "== packages"
apt-get update -q
apt-get -y -q -o Dpkg::Options::="--force-confold" upgrade
apt-get -y -q install build-essential pkg-config libssl-dev curl git ufw unattended-upgrades sqlite3 jq

echo "== automatic security updates"
dpkg-reconfigure -f noninteractive unattended-upgrades

echo "== swap (4 GB), so builds do not run out of memory"
if ! swapon --show | grep -q /swapfile; then
  fallocate -l 4G /swapfile
  chmod 600 /swapfile
  mkswap /swapfile
  swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi
sysctl -w vm.swappiness=10 >/dev/null
grep -q '^vm.swappiness' /etc/sysctl.conf || echo 'vm.swappiness=10' >> /etc/sysctl.conf

echo "== firewall: SSH and the Lightning port only"
ufw default deny incoming
ufw default allow outgoing
ufw allow 22/tcp
ufw allow 9735/tcp
ufw --force enable

echo "== SSH: keys only"
sed -i 's/^#\?PasswordAuthentication.*/PasswordAuthentication no/' /etc/ssh/sshd_config
systemctl reload ssh || systemctl reload sshd || true

echo "== service user"
id zap >/dev/null 2>&1 || useradd --create-home --shell /bin/bash zap

echo "== Rust for the service user"
if [ ! -x /home/zap/.cargo/bin/cargo ]; then
  su - zap -c 'curl -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal --default-toolchain stable'
fi
su - zap -c '. ~/.cargo/env && rustc --version && cargo --version'
echo "== done"
