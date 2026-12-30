#!/bin/sh
# Looks into the APK that `npm run tauri android build` made: the name, the version, that it is
# signed (Android installs nothing else), and what it may do on the phone.
set -eu
cd "$(dirname "$0")/.."

version=$(sed -n 's/^version = "\(.*\)"/\1/p' Cargo.toml)
tools=$(find "$ANDROID_HOME/build-tools" -mindepth 1 -maxdepth 1 | sort -V | tail -n 1)
apk=$(find src-tauri/gen/android/app/build/outputs/apk -name '*.apk')

fail() { echo "$1" >&2; exit 1; }
if [ "$(echo "$apk" | wc -l)" -ne 1 ] || [ ! -f "$apk" ]; then fail "expected one APK, found: $apk"; fi

"$tools/apksigner" verify "$apk" || fail "$apk: not signed"
about=$("$tools/aapt2" dump badging "$apk")
echo "$about"
echo "$about" | grep -q "^package: name='io.github.n4berius.halos' .*versionName='$version'" ||
  fail "$apk: wrong name or version"
echo "$about" | grep -qx "native-code: 'arm64-v8a'" || fail "$apk: not built for ARM phones"
# A new permission is added here on purpose, with the feature that needs it. ACCESS_LOCAL_NETWORK
# is what Android 17 asks of an app that talks to a machine on your network, CAMERA is for reading
# the pairing code, POST_NOTIFICATIONS shows halOS's alerts, which Android's own job scheduler
# (WorkManager) looks for, with the four permissions that brings. The last one is private to the
# app itself.
wants=$(echo "$about" | sed -n "s/^uses-permission: name='\(.*\)'.*/\1/p" | LC_ALL=C sort)
expected='android.permission.ACCESS_LOCAL_NETWORK
android.permission.ACCESS_NETWORK_STATE
android.permission.CAMERA
android.permission.FOREGROUND_SERVICE
android.permission.INTERNET
android.permission.POST_NOTIFICATIONS
android.permission.RECEIVE_BOOT_COMPLETED
android.permission.WAKE_LOCK
io.github.n4berius.halos.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION'
[ "$wants" = "$expected" ] || fail "$apk: unexpected permissions: $wants"
