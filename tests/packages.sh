#!/bin/sh
# Looks into the .deb and .rpm that `npm run tauri build` made: the names, the version, and that the
# licences travel with the app.
set -eu
cd "$(dirname "$0")/.."

version=$(sed -n 's/^version = "\(.*\)"/\1/p' Cargo.toml)
deb=target/release/bundle/deb/halos-desktop_${version}_$(dpkg --print-architecture).deb
rpm=target/release/bundle/rpm/halos-desktop-${version}-1.$(uname -m).rpm
files='/usr/bin/halos-desktop
/usr/share/applications/halos-desktop.desktop
/usr/share/doc/halos-desktop/LICENSE
/usr/share/doc/halos-desktop/hanken-grotesk-OFL.txt'

fail() { echo "$1" >&2; exit 1; }

[ "$(dpkg-deb -f "$deb" Package)" = halos-desktop ] || fail "$deb: wrong package name"
[ "$(dpkg-deb -f "$deb" Version)" = "$version" ] || fail "$deb: wrong version"
[ "$(rpm -qp --qf '%{NAME} %{VERSION}' "$rpm")" = "halos-desktop $version" ] || fail "$rpm: wrong name or version"

in_deb=$(dpkg-deb --fsys-tarfile "$deb" | tar -t | sed 's|^\./|/|; s|^usr|/usr|')
in_rpm=$(rpm -qlp "$rpm")
for file in $files; do
  echo "$in_deb" | grep -qxF "$file" || fail "$deb: $file is missing"
  echo "$in_rpm" | grep -qxF "$file" || fail "$rpm: $file is missing"
done

dpkg-deb --fsys-tarfile "$deb" | tar -xO --wildcards '*halos-desktop.desktop' | grep -qx 'Name=halOS Desktop' ||
  fail "$deb: the menu does not call it halOS Desktop"

echo "The packages look as they should."
