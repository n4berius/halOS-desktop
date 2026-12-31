# Contributing

Bug reports, ideas and pull requests are welcome. Please follow the [code of conduct](CODE_OF_CONDUCT.md). Report a security problem [privately](SECURITY.md), not in an issue or a pull request.

This repository is the app. The server it talks to is [halOS](https://github.com/n4berius/halOS).

## Pull requests

1. Open an issue before anything bigger than a fix, so that nobody builds what won't be taken.
2. Fork the repository, make a branch, and open a pull request against `main`.
3. The **Checks** workflow runs for it. It needs no key or secret. The maintainer may have to press a button before it runs for your first pull request.
4. The maintainer decides what is merged.

What you contribute comes under the [Apache License 2.0](LICENSE), like the rest of the app, as its section 5 says. There is nothing to sign. Code, pictures or fonts from elsewhere need a licence that fits, and say where they are from.

## Build and try

On Ubuntu 24.04 or Debian you need these, and for other systems see [what Tauri needs](https://v2.tauri.app/start/prerequisites/):

```
sudo apt-get install build-essential curl wget file libwebkit2gtk-4.1-dev libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev
```

You also need [Rust](https://rustup.rs) and [Node.js](https://nodejs.org) 22.12 or newer. `rust-toolchain.toml` picks the Rust version by itself.

```
npm ci --ignore-scripts
npm run tauri dev       # the app, which reloads as you edit
npm run tauri build     # the .deb and .rpm, in target/release/bundle/
packaging/flatpak/build.sh target/release/bundle/deb/*.deb halos-desktop.flatpak
```

The last line needs `flatpak-builder`, and `org.gnome.Platform` and `org.gnome.Sdk` 50 from Flathub.

## Android

You need the Android SDK and NDK, and a JDK, as [Tauri's list](https://v2.tauri.app/start/prerequisites/#android) says, and then:

```
rustup target add aarch64-linux-android
npm run tauri -- android init
npm run tauri -- android build --debug --apk --target aarch64
```

To try the app on a phone without building it, run the **Android test build** workflow: it keeps an APK for two weeks. It is not a release.

`android init` makes the Android project in `src-tauri/gen/android/`, which is not in the repository. A debug APK is signed with a key of your own computer, so Android won't install it over one built elsewhere: remove that one first.

## Commits

Commit messages follow [Conventional Commits 1.0.0](https://www.conventionalcommits.org/en/v1.0.0/): `<type>[(scope)][!]: <description>`.

- **Types:** `feat` for something new, `fix` for a bug, and otherwise `docs`, `test`, `ci`, `build`, `refactor`, `perf`, `style` or `chore`.
- **Breaking changes** have a `!` before the colon, or a `BREAKING CHANGE:` footer that says what to do.
- Merge commits too, for example `chore: merge main`.

## Checks

The **Checks** workflow runs for every pull request and for every change on `main`. To run the same on your computer, after `npm ci --ignore-scripts`:

```
npm run build && node --test tests/pair.mjs tests/chart.mjs
cargo fmt --all --check
cargo clippy --locked --workspace --all-targets -- -D warnings
cargo test --locked --workspace
npm run tauri -- build -- --locked
shellcheck tests/packages.sh
tests/packages.sh
xvfb-run -a node tests/window.mjs
```

The **Checks** workflow also builds the APK above and looks into it with `tests/apk.sh`.

The last three need a few more things: `sudo apt-get install shellcheck rpm xvfb xauth webkit2gtk-driver` and `cargo install tauri-driver --locked --version 2.2.0`.

`tests/halos.mjs` pairs the app with a real halOS and chats with it, on stand-ins or a machine. Checks has no halOS, so run it when you change the connection; its top says how.

`tests/window.mjs` opens the app and looks at it at its normal size, at the width of a phone, and in the dark look, and checks that the window can't be sent to a web page. The pictures are kept in `test-output/`. When you add a screen, add it there.

`tests/android.mjs` does the same on an Android emulator, and also opens the scanner and starts the app again. The **Android emulator** workflow runs it on pull requests that change the app. It is extra: **All checks passed** doesn't wait for it.

The workflow also asks `cargo audit` and `npm audit` whether a package has a known problem, and does so once a week as well.

## Versions

The app has one version number, in the root `Cargo.toml`. It is not tied to halOS's. `src-tauri/tauri.conf.json` repeats it, because an Android build reads it only there; a test keeps the two the same.

## Icons

The icons in `src-tauri/icons/` are made from `docs/images/icon.svg`, halOS's logo:

```
npm run tauri icon docs/images/icon.svg -- --output /tmp/icons
```

Copy over only the files that are already in `src-tauri/icons/`.
