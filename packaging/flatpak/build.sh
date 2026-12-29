#!/usr/bin/env bash
# Makes a Flatpak file from the .deb: build.sh path/to/halos-desktop.deb out.flatpak
# Needs flatpak-builder, and the GNOME runtime and SDK that the manifest names.
set -euo pipefail
deb=$(realpath "$1")
out=$(realpath "$2")
cd "$(dirname "$0")"
work=$(mktemp -d)
trap 'rm -rf deb "$work"' EXIT
rm -rf deb && mkdir deb
dpkg-deb -x "$deb" deb 2>/dev/null || { ar p "$deb" data.tar.gz | tar -xz -C deb; }
flatpak-builder --disable-rofiles-fuse --force-clean --state-dir="$work/state" --repo="$work/repo" \
    "$work/build" io.github.n4berius.halos.yml
# --runtime-repo lets an install fetch the GNOME runtime from Flathub.
flatpak build-bundle --runtime-repo=https://dl.flathub.org/repo/flathub.flatpakrepo \
    "$work/repo" "$out" io.github.n4berius.halos
