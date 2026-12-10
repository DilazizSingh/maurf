---
title: "Arduino, ESP32 and PlatformIO in Maurf"
h1: "Firmware and boards"
description: "Build and upload Arduino, ESP32, ESP8266, PlatformIO and embedded Rust firmware in Maurf, read the Serial Monitor and Plotter, decode ESP crashes and ask the agent."
section: "Workspace"
order: 32
summary: "Pick a board and port, Verify, Upload, read the Serial Monitor and let the agent help with the chip on your desk."
updated: 2026-12-11
---

Maurf builds and uploads firmware for microcontroller boards, with the same agent, approvals and diffs you use for any other code. It works with Arduino boards, ESP32 and ESP8266, anything PlatformIO supports, and embedded Rust projects.

## What you need

Maurf runs the toolchain your project already uses. It never bundles one and installs nothing you didn't ask for.

| Project | Toolchain | How Maurf finds it |
|---|---|---|
| Arduino sketch (`MySketch/MySketch.ino`) | arduino-cli | Your install, or one Maurf downloads when you click **Install Arduino CLI** in **Settings › Embedded** |
| PlatformIO (`platformio.ini`) | PlatformIO Core (`pio`) | Your own install. Maurf finds and runs it. |
| Embedded Rust (Cargo with a microcontroller target or runner) | cargo and your runner (for example probe-rs or espflash) | Your own install |

Already use Arduino IDE 2? arduino-cli reuses its cores, libraries and sketchbook, so your boards work straight away. When Maurf downloads arduino-cli, it takes the official release for your system and checks it against the published SHA-256 before using it.

## Open a project

Open the project folder. Maurf recognises the project type and shows the firmware toolbar above the editor: **board**, **port**, **Verify**, **Upload** and **Serial Monitor**. Want the toolbar for a single `.ino`, `.c` or `.cpp` file outside a project? Turn on **Show embedded toolbar** in **Settings › Embedded**; Maurf then builds a lone C or C++ file for a board in a hidden sketch, without writing anything into your folder.

Starting fresh? Choose **New Sketch** or **New PlatformIO Project** on the welcome screen or in the firmware sidebar, pick a board and start from **Blink**, **Serial hello world**, **WiFi scan** or **Web server**. WiFi templates keep the network name and password in a git-ignored `secrets.h` with placeholder values.

## Pick a board and port

Plug the board in. Maurf lists serial ports with their USB ids and matches boards it knows, including clones with CH340, CP210x and FTDI USB chips. Your choice is remembered per project; a sketch keeps it in `sketch.yaml`, so arduino-cli on its own builds it the same way.

No board showing up? Try a different USB cable first: many only charge. On Windows, and on older macOS versions, boards with a CH340 or CP210x chip need the chip maker's driver; Maurf links the right one.

## Verify, Upload and the Serial Monitor

| Action | macOS | Windows, Linux |
|---|---|---|
| Verify (compile) | <kbd>⌥</kbd>+<kbd>⌘</kbd>+<kbd>R</kbd> | <kbd>Ctrl</kbd>+<kbd>R</kbd> |
| Upload | <kbd>⌥</kbd>+<kbd>⌘</kbd>+<kbd>U</kbd> | <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Enter</kbd> |
| Serial Monitor | <kbd>⇧</kbd>+<kbd>⌥</kbd>+<kbd>⌘</kbd>+<kbd>M</kbd> | <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Alt</kbd>+<kbd>M</kbd> |

Builds run in the background while you keep working. Compiler errors appear in **Problems**, the build reports how much flash and RAM the firmware uses, and upload errors come with a plain-language explanation.

The **Serial Monitor** shows what the board prints, at the baud rate you choose (or a custom one). It reconnects by itself after an upload, a reset or replugging the board. Print numbers, plain or labelled like `temp:22.4`, and the **Serial Plotter** draws each series live. What the board prints is shown on screen and never logged; **Save log** writes it to a file when you click.

### ESP crash decoding

When an ESP32 or ESP8266 crashes, the monitor spots the dump and decodes its addresses into function, file and line, using the board's own toolchain and the firmware from your last build. **Ask AI about this** on the crash sends it, decoded, to the agent.

## Libraries and examples

The firmware sidebar has a **Libraries** tab: search, install, update and remove libraries. Sketches use the Arduino library index; PlatformIO projects use the PlatformIO registry and keep their libraries in `lib_deps` in `platformio.ini`. The **Examples** tab opens any installed example as a new sketch, so the original is never changed.

## The agent and your board

In a firmware project, the agent is told which board, chip, memory and libraries you have, so its code fits the hardware. It can compile, upload, read the Serial Monitor, write to the serial port and install libraries, and it works with the same [modes and approvals](/docs/agent-modes-and-approvals/) as anywhere else. **Uploads, serial writes and library installs wait for your approval** whatever your approval setting, unless you approved that kind of action for the rest of the task. That rule lives in Maurf's Rust core, and the agent cannot approve itself. An upload replaces the program on the board; it never erases the whole chip, writes fuses or burns a bootloader.

Select a line in the Serial Monitor, such as a crash or a strange reading, and choose **Ask AI about this** to send it to the agent with the board context attached. **Debug** mode suits these questions: it reproduces the problem, finds the root cause and makes the smallest fix.

### Your WiFi password stays yours

Sketches often hold WiFi passwords and API tokens. When the agent reads a file or the serial output, Maurf replaces each secret with a marker such as `<REDACTED#1>`, so the model never sees it. When the agent writes the file back, Maurf puts the real value in again, so an edit never replaces your password with its marker.
