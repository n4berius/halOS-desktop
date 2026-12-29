<p align="center"><img src="docs/images/icon.svg" alt="" width="88"></p>
<h1 align="center">halOS Desktop</h1>

The app for [halOS](https://github.com/n4berius/halOS), the operating system that turns an AMD Strix Halo machine into an LLM server.

> [!WARNING]
> **There is nothing to use yet.** The app opens a window with no features, and there are no downloads. Work on its features starts after halOS 0.2.0 is out.

## What it is meant to be

An app for your own computer or phone that connects to the halOS machine on your network. You would chat with its models there, and on a computer let an agent work with your files. None of this is built yet.

## Platforms

All of these are planned. Only the first and the last are built today, and only to check that they build.

| System | Planned |
|---|---|
| Linux, Intel or AMD (x86-64) | `.deb` and `.rpm` |
| Linux, ARM | `.deb` and `.rpm` |
| Linux, both | AppImage, and Flatpak installed from a file (not from Flathub for now) |
| Windows, x86-64 and ARM | Not signed, so Windows will warn you before it runs |
| macOS | |
| Android | An APK that you install yourself, not from Google Play |

The checks of each change build the `.deb`, `.rpm` and `.apk`, and open the program on a virtual screen. Nobody has installed them on a real computer or phone yet, and none are published.

## Build it yourself

[CONTRIBUTING.md](CONTRIBUTING.md) has the steps.

## Licence

[Apache License 2.0](LICENSE), like halOS. The font in the app, Hanken Grotesk, comes under the SIL Open Font License.
