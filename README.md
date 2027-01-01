<p align="center"><img src="docs/images/icon.svg" alt="" width="88"></p>
<h1 align="center">halOS Desktop</h1>

The app for [halOS](https://github.com/n4berius/halOS), the operating system that turns an AMD Strix Halo machine into an LLM server.

<p align="center">
  <a href="https://n4berius.github.io/halOS/">Website</a> ·
  <a href="https://github.com/n4berius/halOS">halOS, the server</a> ·
  <b>Apps for computer and phone</b> ·
  <a href="https://github.com/n4berius/halOS-nexus">halOS Nexus, for several machines</a>
</p>

> [!WARNING]
> **Early days.** There are no downloads yet. You need halOS 0.2.7 or newer for chat, and 0.3.2 or newer for projects.

![A chat in the app on a computer](docs/images/chat.webp)

<sub>The app's own pages with sample data, here and below.</sub>

## What it does

- **Pairs with your halOS** by a one-time code from its web page: **Connect an app**, **halOS app**, **Pair an app**. The connection is encrypted, without setting up HTTPS.
- **Chats** with the model that runs there. Your chats are kept on halOS, so they are the same as on its web page.
- **Charts and tables** in replies. Ask for a chart and the model writes its numbers, which the app draws. halOS's web page shows them as text.

- **Code Mode**, on a computer: the model works with the files of a folder you pick, and asks before it changes anything.

Still to come: changing the model and engine from the app (for admins) and attaching files.

The token that keeps you signed in goes into your system's key store. Where there is none, as on some small Linux desktops, it goes into a file that only your user can read.

## Pictures

| Projects | Code Mode |
|---|---|
| ![A project with its instructions, files and tools](docs/images/project.webp) | ![The app changing a file in a folder](docs/images/code.webp) |

On a phone:

<img src="docs/images/phone-chat.webp" alt="A chat on a phone" width="240"> <img src="docs/images/phone-chats.webp" alt="The list of chats on a phone" width="240"> <img src="docs/images/phone-project.webp" alt="A project on a phone" width="240">

## Platforms

All of these are planned. Today only the checks of each change build the `.deb`, `.rpm`, Flatpak and `.apk` for x86-64 Linux and ARM phones.

| System | Planned |
|---|---|
| Linux, Intel or AMD (x86-64) | `.deb` and `.rpm` |
| Linux, ARM | `.deb` and `.rpm` |
| Linux, both | AppImage, and Flatpak installed from a file (not from Flathub for now) |
| Windows, x86-64 and ARM | Not signed, so Windows will warn you before it runs |
| macOS | |
| Android | An APK that you install yourself, not from Google Play |

The checks of each change build the `.deb`, `.rpm`, Flatpak and `.apk`, and open the program on a virtual screen. Nobody has installed them on a real computer or phone yet, and none are published.

## Install the Flatpak

For Fedora Silverblue and other Linux systems with Flatpak. With the file you got:

```
flatpak remote-add --user --if-not-exists flathub https://dl.flathub.org/repo/flathub.flatpakrepo
flatpak install --user ./halos-desktop-0.0.1-x86_64.flatpak
```

The first line lets Flatpak fetch what the app runs on. The app is then in your list of apps as **halOS Desktop**. It doesn't update itself. So that Code Mode and tool server programs can work, the Flatpak may run programs on your computer and reach the files in your home folder: its sandbox does not hold it back. To stop it running programs, remove `org.freedesktop.Flatpak` under Session Bus, Talks in Flatseal; commands and program tools then stop working.

## Projects

A project keeps instructions and text files that go with each chat in it. halOS stores them, so your computer and phone show the same ones. You need halOS 0.3.2 or newer; with an older one the app shows no projects.

A project can switch on tool servers (MCP) and skills that you add. A server is an address, or on a computer a program that the app runs for you, after it asked. A skill is a text file of instructions, such as a `SKILL.md`, that the model reads when it needs it; scripts beside it are not run. All of this stays on the device where you added it, and the model asks before it uses one.

## Code Mode

On a computer you can open a folder and ask about its files, or ask for changes. The model lists, searches and reads files in that folder by itself. Before it changes a file or runs a command, the app shows you the change or the command and waits for your yes. **Undo changes** puts back the files the model changed in that chat; what a command did stays done. A command is not held inside the folder: it can do anything that you can, so read it before you say yes. These chats stay on the computer, and what the model reads is sent to your halOS. A phone has no Code Mode.

## Notifications

On a computer the app shows halOS's alerts as notifications while it is open. You need halOS 0.2.9 or newer, an admin account, and **Manage halOS** switched on for the app under **Connect an app** on the halOS web page.

## Build it yourself

[CONTRIBUTING.md](CONTRIBUTING.md) has the steps.

`node tests/pictures.mjs` retakes the pictures above. Run it after a change that shows.

## Licence

[Apache License 2.0](LICENSE), like halOS. The font in the app, Hanken Grotesk, comes under the SIL Open Font License.
