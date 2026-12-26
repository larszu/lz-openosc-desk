# OpenOSC Panel

**Your ZOYI ZT703S, ZT702S or ZT706S on OpenOSC firmware, driven from the browser.** Oscilloscope, signal
generator, Bode plotter and multimeter on a big screen, over USB or Wi-Fi, in eight languages. No
drivers, no install, no backend. Your data never leaves your machine.

[![Build](https://img.shields.io/github/actions/workflow/status/Fyfar/openosc-panel/ci.yml?branch=main&label=build)](https://github.com/Fyfar/openosc-panel/actions/workflows/ci.yml)
[![Version](https://img.shields.io/github/package-json/v/Fyfar/openosc-panel?label=version&color=3b82f6)](https://github.com/Fyfar/openosc-panel/blob/main/package.json)
[![License: MIT](https://img.shields.io/badge/license-MIT-22c55e)](./LICENSE)
![Firmware: OpenOSC 0.21.4+ only](https://img.shields.io/badge/firmware-OpenOSC%200.21.4%2B%20only-f59e0b)
![Stack: Vite · React · TypeScript · Tailwind](https://img.shields.io/badge/stack-Vite%20·%20React%2019%20·%20TypeScript%20·%20Tailwind%20v4-3b82f6)

![OpenOSC Panel: oscilloscope, generator, Bode and multimeter for the ZOYI ZT703S on OpenOSC firmware, shown as the multimeter, oscilloscope and generator views](./images/hero.jpg)

### **[Open the app →](https://fyfar.github.io/openosc-panel/)** · [User guide →](https://github.com/Fyfar/openosc-panel/wiki)

> [!IMPORTANT]
> This panel works **only with the [OpenOSC](https://github.com/bve/OpenOSC) firmware**. The
> stock ZOYI firmware has no remote control over USB. Still on stock firmware? See
> [below](#stock-firmware).

## How to run it

Use the **desktop app** (macOS, Windows, Linux) from the
[releases](https://github.com/larszu/lz-openosc-desk/releases/latest), or **Chrome, Edge, Opera or
Firefox 151+** on a desktop (not Safari) for USB. Plug the device in, then pick one:

1. **Open the [live app](https://fyfar.github.io/openosc-panel/).** Nothing to install. Optional:
   install it from the address bar and it gets its own window and icon, works offline, and
   offers updates when you're online.
2. **Download one file:**
   [`openosc-panel.html`](https://github.com/larszu/lz-openosc-desk/releases/latest/download/openosc-panel.html)
   from the latest release and open it in Chrome or Edge. It needs no internet and no server,
   and works from a USB stick too. It doesn't update itself: download it again for a newer
   version.

Then click **Connect device** and choose the meter's serial port.

**Over Wi-Fi** any browser works, Safari and every browser on iPhone and iPad included. You need
the OpenOSC Wireless Module with **Wi-Fi SCPI** on (*Settings → Wireless Module*). Pick
**Wi-Fi** in the panel and it opens the panel your module serves,
[`http://openosc.local/panel/`](http://openosc.local/panel/), which connects over Wi-Fi. One
wireless client at a time; USB takes priority. A dropped connection comes back by itself, and on
OpenOSC 0.23.7 or newer the status bar shows the signal level and warns you when it gets weak.

**Over Bluetooth** use Chrome or Edge and **OpenOSC 0.23.20 or newer** on the meter and the Wireless
Module; older module firmware answers only the first connection after pairing. On iPhone and iPad
open the [live app](https://fyfar.github.io/openosc-panel/) in the free **Bluefy** browser (Safari has no Bluetooth).

> [!NOTE]
> Wireless is slower and less precise than USB because of the protocol's limits. Expect roughly
> 70% of USB's speed, sometimes less, and coarser scope traces and FFT. Bode points are as precise as
> over USB from OpenOSC 0.23.30. USB still gives the full speed and accuracy the hardware has.

## Features

### Multimeter

- **Status poller** (Generator, Arbitrary workspace): a hex telegram becomes a repeating UART table at the chosen baud and frame; for status inquiries only.
- **Custom protocols** (Unknown protocol workbench): "Save as protocol" turns the largest telegram group into a versioned JSON definition (sync, fixed length, fields with value names, checksum), kept in localStorage, importable and exportable, and decodes with it.
- **Agent access (MCP)** is also in the offline view, which marks the tools that need a device.
- **B4 lens link (Fujinon L10)** is a Protocol panel decoder: iris, zoom and focus control and positions in %, lens name, F number, focal lengths, extender, switches and Precision Focus, by the function codes of Fujinon's L10 specification 1.40. With both directions captured, each command is paired with the lens's answer and timed against the 10 ms limit. Codes that specification does not list show as unknown with their raw data; it describes the lens's RS-232 port, so on the 12-pin connector take the names as likely, not certain. Not tried on a lens yet.
- **Line check** (Analyses) also grades composite video sync: sync width, line period against 625/50 and 525/60, and sync amplitude, with the bandwidth limits stated.
- **Record tools** (Scope, Analyses): Math traces (sum, difference, product with factor, ratio, invert, integrate, differentiate), up to 4 reference waveforms with RMS deviation and a mask, pass/fail limits on measurements with counters and running statistics.
- **Edge latency** (Serial decode): time from a contact edge on CH1/CH2 (threshold, debounce) to the first matching message (name or hex prefix), with min/median/p95/max, histogram, edges without a message, messages without an edge, and CSV.
- **VISCA shading**: iris, gain, shutter, AE mode, white balance, R/B gain and tally commands and inquiry replies decode in the Protocol panel (raw steps, no model-specific conversion) and fill the camera state table.
- **Sniff** (Serial decode): fetches record after record into one session with dead-time rows, running totals (checksum bad, NAK, errors), an optional hex pattern to stop on, and CSV export.
- **Report**: the Scope toolbar saves one self-contained HTML page (printable to PDF) with the plot, settings, measurement table, multimeter statistics, date, serial and firmware.
- **Check panel**: nominal value with ±% tolerance and a PASS/FAIL badge (optional beep), a part sorter that counts readings into E24/E12 bins with a reject count, and dBV/dBu/dBm (selectable load) for AC volts.
- **Up to a week of continuous logging**, 1.8 million readings, with the whole run on the chart
  and every spike and overload still visible.
- **Your measurements are safe.** After a page reload, a tab or browser crash or a power cut, the
  panel offers to restore the recording and you carry on logging.
- **Start and stop logging on the reading itself**: log only while a current is above or a
  voltage below a value you set, once or every time it happens. No need to watch the meter.
- Trend chart, histogram and statistics describe exactly the readings you logged; one click
  exports them as CSV.
- **Battery capacity and drain tests**: a DC current log counts the charge in mAh / Ah, by the
  same rule as the meter's own counter.
- **Pass/Fail testing of parts**: check resistors, diodes and capacitors against a reference and a
  tolerance, with an optional beep. Each part becomes a row, the batch gets its yield and
  statistics, and the list exports as CSV.
- **Told when the data stops:** if the meter gives no new reading for 10 seconds while logging, or the connection drops, a red
  line says since when, in every view, with **Continue logging** once it is back and a sound if you want one.
- **Logging sessions and laps:** stop and go on in the same recording, mark laps, and hear a trigger start or stop
  (browser, and the Wireless Module's buzzer from OpenOSC 0.23.19).
- **dB readout** in AC V and mV (dBm at 50 or 600 Ω, dBu, dBV or relative to a reading), and a **4-20 mA current
  loop** function with percent and your own scale (OpenOSC 0.23.30 or newer).
- **Thermocouple types B, E, J, N, R, S and T**, besides type K. On OpenOSC 0.22.12 or newer the
  meter converts them itself; on older firmware the panel converts the meter's millivolts
  (NIST ITS-90) with a cold-junction temperature you enter.
- **Safety reminders**: a red warning above 60 V DC or 30 V AC (or at the meter's own thresholds on
  OpenOSC 0.23.7 or newer), and a reminder to move the red lead when you leave the current ranges.

### Oscilloscope

- **Up to 8 readouts of your choice** out of 15 (frequency, Vpp, RMS, duty, pulse widths and more),
  each with min, max, mean and σ. They come from the device's own measurements, and the hardware
  frequency counter runs on each channel.
- **An FFT you can measure on:** peak frequency and level, two markers for differences, and plain
  notes on the panel when a spectrum can't be trusted.
- **Catch glitches and bad pulses** with Pulse width, Runt and Rise/fall triggers: set the
  polarity, the levels and a time limit like `50us` (OpenOSC 0.21.19 or newer).
- **Protocol decoder:** pick the protocol and its settings in the panel's Decoder workspace (UART,
  I²C, SPI, CAN and CAN FD, LIN, RS-232, RS-485/422, DMX512, and from OpenOSC 0.23.7 also 1-Wire,
  Modbus RTU, WS2812, IR and MDIO). Every decoded event lands in a table you can filter (WS2812 LEDs
  show their number and colour), and you can save the meter's own CSV. Needs OpenOSC 0.22.12 or newer; on older firmware you set the decoder up
  on the meter and the panel shows its results. The desktop app's **Decoder** tab also sets the decoder up from presets (Sony 9-pin, VISCA, Pelco, TSL, DMX512).
- **Analyses on the full record:** harmonics with THD, SINAD and ENOB, supply ripple (mean, rms,
  peak-to-peak) and LTC timecode, drop-frame included.
- **Step back through the last 100 frames** while stopped, with readouts and MATH for each, or keep old
  traces fading on screen with persistence, as on the meter.
- **Two reference traces:** freeze the trace on screen, or load a CSV you exported earlier, and
  compare it with the live signal.
- **Live tests** (below the trace) on every capture the panel measures, a few a second:
  - *References*: keep up to four traces, or load a scope CSV. Each has its own colour and name, keeps the volts/div it was
    taken with and stays after a restart. The difference to one of them shows as a trace and as RMS deviation.
  - *Trend*: one measurement over time with min, max, mean and σ, exported as CSV.
  - *Limit test*: limits on measurements (min/max or nominal ± %) and a mask around a reference (± divisions), with
    counters and the failing part marked. On a fail it can stop the scope, beep and save the capture as CSV.
- **Export the full capture record**, not just what's on screen: as CSV, or as a PulseView (.sr)
  session that opens in PulseView and sigrok-cli as is. A PNG of the screen, with the readouts and
  cursor values, is one click too.
- **Peak, HD mean or Auto**, as the meter's *Samples* setting (Acquisition → Samples, OpenOSC 0.23.28 or
  newer): Peak keeps every glitch, HD mean draws a clean, thin trace of a noisy signal, and Auto picks
  between them as the meter does. HD mean is best over USB; over Wi-Fi it updates a few times a second.
- **Guided scope calibration** (More → Scope calibration, OpenOSC 0.23.28 or newer): runs the meter's own
  gain calibration one channel and range at a time, and its hardware zero, with the error before and after
  and what the meter has stored for each range.
- **Smooth fast traces:** when samples are wider apart than a pixel, the trace is drawn with Sinc as
  on the meter, or Spline or Linear if you prefer (Acquisition → Interpolation).
- **XY mode:** plot CH2 against CH1 for Lissajous figures, component curves or vector art. Anything with
  two analog outputs can draw on it, like a clock face from an ESP32 driving its two DACs into CH1 and CH2.
  Dots or lines; needs both channels on and OpenOSC 0.21.9 or newer. Each axis can show CH1, CH2 or MATH,
  and hovering (or tapping) the curve reads its values there.
- **Curve tracer:** one click turns XY into a component tester. With a resistor between CH1 and CH2, the
  generator sweeps a diode, LED or resistor and the panel plots its current against its voltage, with
  V ÷ I at any point. The bare generator is enough (about 0–2.6 V on the ZT703S); an external amplifier is
  optional for larger sweeps. MATH ÷ R also turns CH1−CH2 into a current in Y-T.
- **Keyboard shortcuts**, so your hands can stay on the probes: Space Run/Stop, S Single, ←/→ time/div,
  ↑/↓ volts/div, 1/2 pick the channel the arrows change. The keyboard icon on the scope lists them.

### Bode plot

- **One click sweeps the generator** and re-ranges each channel as the gain changes, so small signals
  in a filter's stopband are still measured properly.
- **The meter measures each point itself** from OpenOSC 0.23.30, from every sample of the capture:
  faster over USB (168 points from 100 Hz to 223 kHz in about 45 s), and as precise over Wi-Fi and
  Bluetooth as over USB.
- **The same results as the device's own Bode:** peak or notch, both −3 dB corners and the
  bandwidth, gain and phase margin, and the roll-off in dB per decade.
  If a notch sweep starts or stops on a slope with no measured passband, the missing corner and
  bandwidth remain unset; the result explains which sweep limit needs extending.
- **Save, load and compare sweeps**, and export the plot as PNG.
- **A and B cursors** that snap to measured points and read frequency, gain and phase at each, plus
  the difference between them. Hover for any point, drag to zoom, export every point as CSV.
- **Impedance analyzer:** with a known resistor in series, the same sweep measures a capacitor, inductor or
  resistor: |Z| and phase, ESR, C with D or L with Q, and the series resonance. It suggests a better resistor
  when yours is far off, and shows low losses as limits rather than made-up values.
- Sets the scope up for the sweep itself, whatever you left it at, and puts your scope and
  generator settings back when it's done, trigger included.

### Generator

- Type frequencies the way you say them: `10k`, `2.5 MHz`, `500 mHz`.
- Keeps running while you work in another view.
- **Arbitrary waveforms (AWG):** build a table from a CSV file, a preset (sinc, exponential decay,
  staircase, noise, a heartbeat and more) or a scope trace, preview it, upload it and set its sample
  rate (OpenOSC 0.22.12 or newer, ZT703S and ZT706S).
- For fun, Heart, Duck and Shark presets draw filled pictures on the scope:

  ![The Duck, Shark and Heart AWG presets drawn on the scope](./images/awg-art.png)

### Serial decoding and broadcast protocols

- **The device's own decoder on a big screen** (UART, RS-232, RS-485, DMX512 and more): status,
  counters, an event table and timeline, with plain hints when the record can't be decoded.
  Export the result as the same CSV the device writes, or save it on the device.
  The Line check also grades RS-232 (one wire vs ground: ±5…±15 V levels, slew, polarity, TTL verdict).
  Open capture also reads a scope capture CSV (the Scope view's CSV export): the channels are decoded as UART lines, baud found from the edges, no device needed.
  The Protocol panel exports the decoded packets as CSV (time_s, line, hex, name, detail, check, error), following the kind filter.
- **Set up the device's decoder from the app** on firmware that takes `DEC:` settings over SCPI
  (bve/OpenOSC a9afd46 and later): protocol, framing, thresholds and presets for Sony 9-pin, VISCA,
  Pelco-D, TSL 3.1, DMX512 and Panasonic PTZ, with the exact commands shown. On 0.21.19 the decoder is set up on
  the instrument (Analyze → Decoder) and the app reads it.
- **RS-422 by name** wherever a line is chosen (decoder setup, serial decode, line check, agent tools).
  The firmware has no RS-422 decoder of its own: RS-422 = differential like RS-485, one pair per
  direction, so the choice sets up the RS-485 decoder on CH1 − CH2; the host decoder reads one pair
  (CH1 − CH2) or both directions with each line against ground.
- **Decode both directions of an RS-422 link at once**: CH1 and CH2 as two lines, or CH1−CH2 as
  a pair, with automatic levels and baud rate, parity, stop bits, breaks and framing errors.
- **Diagnose wiring**: when a line decodes into errors, one click re-decodes the scope record with
  A/B swapped, the measured and neighbouring baud rates and the usual framings, and says what to
  change ("Baud is 38400, not 9600"), with Apply. Saved captures hold bytes, not volts, so they cannot be re-decoded.
- **Read the bytes as studio protocols**: Sony 9-pin, VISCA, Pelco-D, Pelco-P, TSL UMD 3.1/4.0/5.0,
  Probel SW-P-08, Panasonic PTZ (AW-HE/AW-UE, RS-422), Sony LANC (Control-L), ASCII lines (RS-232), MIDI and DMX512/RDM, with named commands, checksum OK/bad and a 512-slot DMX grid that marks changed
  slots; click up to 8 slots (or 16-bit coarse/fine pairs) to plot them over time with spikes, ±1
  jitter and split 16-bit values flagged. Sony 9-pin names the edit controller commands too (in/out points, preview, auto edit, edit preset
  channels, the audio in/out points and speed, remaining-time and record-inhibit senses of later decks) and the playlist and seek commands of
  disk recorders, gives jog, var and shuttle as a multiple of play speed, and reads Status Data replies as deck state (play, record, servo lock, ...);
  reply times and byte gaps are checked against the 9 ms / 10 ms protocol limits. Each reply is
  checked against its command (expected reply type and length, NAK reasons). The timecode the
  deck reports (LTC, VITC, Timer-1) is checked against its transport state at 24, 25, 29.97 DF or
  30 fps: jumps, frozen time in PLAY, time running in STOP, invalid values and DF violations. With
  house LTC on the other channel, the deck's reported time is compared with it (offset, lag, drift,
  freezes and LTC dropouts). The Device Type reply names the deck (Sony, Blackmagic HyperDeck and
  others) with its 525/625 standard and notes the commands that deck does not support
  (for a HyperDeck every unanswered or refused command its manual does not list). VISCA commands
  are paired with their ACK and Completion per camera and socket (also on one shared RS-485
  line), with reply times, missing replies and error replies such as Command buffer full. Pan/tilt
  position commands and inquiry replies fill a per-camera state table. Panasonic PTZ reads both
  command groups of the serial protocol (camera commands in STX … ETX with their ACK, pan/tilt
  `#` commands ending in CR), pairs each reply and ER1/ER2/ER3 error with its command, times the
  replies and flags inquiries left unanswered; a state table per line shows model, power, tally,
  zoom/focus/iris, pan/tilt position and motion, last preset and last error. RDM discovery
  answers (no BREAK) are split off and their UID decoded; collisions show as such. RDM responses
  show their parameter data (DEVICE_INFO, start address, personality, labels, NACK reasons), and a
  responder table lists each fixture's address range with overlaps marked red. RDM timing checks
  each responder's turnaround (E1.20: 176 µs to 2.0 ms), missing responses, slot gaps and the
  controller's spacing, and with a full scope record the response BREAK/MAB. TSL UMD
  traffic builds a bus table, one row per display address with tally lamps, text and recent
  changes highlighted. Pelco-D and Pelco-P traffic fills a per-address table (last command,
  pan/tilt speed, zoom/focus/iris, presets, aux, bad checksums). Probel SW-P-08 router traffic
  (connect, tally, connected, tally dumps, extended forms) fills a crosspoint table per matrix,
  level and destination; a connect without a CONNECTED within 500 ms is flagged. LANC (Control-L)
  frames are cut at the sync gap and read bit-complemented (the bus inverts its data bits): commands
  (zoom tele/wide with speed, focus, iris, REC start/stop, transport) and camera status (tape/record
  state, counter, real-time counter) fill a table with the field rate measured from the frame period
  and a finding for any command held for fewer than 5 frames. ASCII lines (Extron SIS, projector and
  display RS-232) are cut at the terminator found per wire (CR, LF, CRLF, ETX, `#`, `!`, `]`, or one
  you pick), each command is paired with its reply and its reply time, and a command table groups
  them by shape (`1*2!` and `3*4!` are `#*#!`) with unanswered commands in red. MIDI (31250 8N1,
  probed after the receiver's opto-coupler) reads channel messages with running status, MIDI Time
  Code (full frame and quarter frames, assembled with jump/freeze check), MIDI Show Control cues and
  the clock tempo into a per-channel table of program, controllers and notes held. A Pelco-P
  stream opened as Pelco-D gets a hint and a one-click switch. **Identify** scores every decoder
  on the captured bytes and ranks the likely protocols, with a note when the line rate looks wrong.
  Paste hex to try it without a device, or **save a capture** with its byte times and open it
  again later: every timing check runs offline. **Work offline** on the connect screen opens the
  Protocol panel, saved captures and the [`examples/`](examples/) without a device (Sony 9-pin, VISCA, Pelco-D/P, TSL UMD 3.1 and 5.0, DMX512, RDM, Probel, Panasonic PTZ, LANC, MIDI, ASCII, Fujinon L10; `npm run examples` rewrites them)
  (`ascii-switcher.json`: Extron-style ties, a version query and one unanswered command).
- **A workbench for undocumented links:** telegram lengths, a field map per shape, a checksum
  hunter (sums, XOR, CRCs) and request/reply latency, exported as JSON or CSV. An A/B diff of two
  captures shows which telegram a button press adds or changes.
- **Line check for DMX512 and RS-422/485:** E1.11 timing (BREAK, MAB, break-to-break, gaps) and
  differential levels, polarity and idle state from the scope record.

### Files

- **Browse the device's files without Recovery mode** (OpenOSC 0.21.9 or newer, either USB
  profile): screenshots, DMM logs, saved waveforms, decoder results and FRA sweeps. Download,
  unpack `.GZ` captures, delete, and preview: images, a waveform plot, a DMM session's trend,
  a decoder result read as studio protocols.

### Everywhere

- **Remote front panel:** a live mirror of the device screen and its keys (F1–F4, MENU, arrows,
  MODE, HOLD, AUTO, REL) with short and long presses and keyboard shortcuts (`SYST:KEY`,
  OpenOSC 0.21.15 or newer; the mirror works on every supported firmware).
- **Control the device from your computer.** The settings you'd otherwise dig for with the small
  screen and buttons (timebase, volts per division, trigger, meter function and range, generator
  shape and level) are a click away on a big screen, and changes made on the device's own
  buttons show up in the panel too.
- Lock the device's buttons while you work from the computer, and save a picture of the device's
  own screen.
- The panel switches the device between its scope and multimeter modes for you, in about a
  second. Switched with the MODE key on the device instead? The panel reconnects by itself and
  opens the matching view. After you click Disconnect it stays disconnected.
- For advanced users: a console to send the firmware's text commands (SCPI) directly.
- **Update the firmware from the desktop app:** pick an OpenOSC release (or a local `.OSC`), the
  app checks its SHA-256, header CRC and board, then installs it over USB or through the Recovery
  drive and reconnects.
- **No accidental firmware commands.** Outside that dialog the panel refuses firmware upload and
  restart-into-Recovery commands in any spelling, from the console or from a script or AI agent
  driving the panel, so nobody can brick a device by accident.
- Dark and light colour themes, and Dark and Carbon, Datasheet and Front Panel for the desktop app. By default the panel follows your system's setting.
- **Languages:** English, German, Spanish, French, Italian, Russian, Ukrainian and Simplified
  Chinese (globe button next to the theme button; the browser's language is the default). The text
  of commands (SCPI), units, file exports and the device-style readouts stay English. The desktop
  app's own additions (Decoder, Files, Agent access, firmware update, Games) are English only.
- Install it as an app from the browser's address bar: no installer, and it works offline once
  you've opened it online.

## Use with Claude (MCP)

The desktop app can let an agent such as Claude Code or Claude Desktop measure with the instrument.
While the app runs, it serves an [MCP](https://modelcontextprotocol.io) server on
`http://127.0.0.1:4200/mcp` (the next free port up to 4209 if that one is taken). Open
**⋮ → Agent access (MCP)** for the exact URL and the token; the token is made once and kept in the
app's settings folder (`mcp.json`).

Claude Code:

```sh
claude mcp add --transport http lz-openosc-desk http://127.0.0.1:4200/mcp --header "Authorization: Bearer <token>"
```

Claude Desktop (`claude_desktop_config.json`, through the `mcp-remote` bridge):

```json
{
  "mcpServers": {
    "lz-openosc-desk": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "http://127.0.0.1:4200/mcp", "--header", "Authorization:${AUTH_HEADER}"],
      "env": { "AUTH_HEADER": "Bearer <token>" }
    }
  }
}
```

- **The app must be running and connected.** The agent shares its USB connection: what it changes
  shows in the app, and every call (tool, arguments, the exact SCPI sent, the answer) is listed in
  the Agent access panel. The header shows *Agent connected* while an agent is active.
- **This computer only.** The server listens on 127.0.0.1 and refuses requests without the token.
- **Tools:** `identify`, `set_mode`, `dmm_read`, `dmm_configure`, `dmm_log`, `scope_settings`,
  `scope_capture`, `scope_measure`, `screenshot`, `files_list`, `files_get` (read-only),
  `press_key`, `decoder_results`, `decoder_setup`, `interpret`, `generator_set` and `scpi` (raw).
  On the whole scope record, as the app's panels compute them: `fft` (spectrum, peaks in dBV),
  `analyses` (harmonics/THD, ripple, LTC) and `decode_uart` (host serial decode, optionally read
  as a protocol). `open_capture` reads a byte capture `.json` the app saved (no device needed).
  `identify` works without a device and then says so instead of reporting a model.
- **Safety:** **Block agent writes** in the panel makes every changing call fail; reads keep
  working. Switching the generator output on and pressing MODE need the agent's explicit
  `confirm`, a long REL press (power off) is refused, and raw SCPI runs queries freely but needs
  `allow_write` for anything else and never deletes files, enters Recovery, calibrates or resets.
  Every write returns the commands it sent and a readback.

### Without the app: the stdio server

The same tools also run as a standalone MCP server that opens the instrument itself over USB
(`serialport`) and talks to the agent over stdio. Use it when you want the agent without the
desktop app, for example on a headless machine. The USB port is exclusive: **either the app or the
stdio server has the device, not both.** While the app is connected, the stdio server exits with
*The ZT703S is in use*; use the app's HTTP server above then, or close the app.

| | App's HTTP server | stdio server |
| --- | --- | --- |
| Needs | the app running and connected | Node 22.18+ and a clone of this repo |
| You see | every call in the Agent access panel, live views | a log line per call on stderr |
| Block writes | the switch in the Agent access panel | `LZ_OSC_MCP_READONLY=1` |

Build it once from a clone:

```sh
git clone https://github.com/larszu/lz-openosc-desk.git
cd lz-openosc-desk
npm install        # also builds dist-mcp/stdio.mjs (prepare)
npm run mcp:build  # after a pull
```

Claude Code:

```sh
claude mcp add openosc -- node /path/to/lz-openosc-desk/dist-mcp/stdio.mjs
```

Claude Desktop (`claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "openosc": {
      "command": "node",
      "args": ["/path/to/lz-openosc-desk/dist-mcp/stdio.mjs"],
      "env": { "LZ_OSC_MCP_READONLY": "0" }
    }
  }
}
```

Without a clone, npm can fetch and build it from GitHub (the first start takes a while, as it installs
the build tools too): `"command": "npx", "args": ["-y", "github:larszu/lz-openosc-desk"]`, or
`claude mcp add openosc -- npx -y github:larszu/lz-openosc-desk`.

- **Which port:** the first USB device with VID 0483 / PID 572A. Pass `--port /dev/cu.usbmodem1101`
  (macOS), `--port /dev/ttyACM0` (Linux) or `--port COM3` (Windows) to pick one.
- **Read-only:** with `LZ_OSC_MCP_READONLY=1` every changing call fails, as with *Block agent writes*
  in the app; reads keep working. The other safety rules above apply unchanged.
- **Firmware:** below OpenOSC 0.21.4 (or an unreadable version) it does not connect; there is no
  dialog to ask. Features a firmware lacks stay off, as in the app.
- **Errors** go to stderr, which Claude Code and Claude Desktop keep in their MCP logs. Without a
  device, or while the port is busy, it exits at once with the reason. A lost cable or a profile
  switch reconnects by itself.

## Fork notes (lz-openosc-desk) / Hinweise zum Fork

This is a fork of [OpenOSC Panel by Fyfar](https://github.com/Fyfar/openosc-panel) for the OpenOSC firmware by bve. It keeps Fyfar's design and the name OpenOSC Panel. Credit goes to Fyfar (panel) and bve (OpenOSC firmware). Further ideas for the ZT703S live in [docs/MOEGLICHKEITEN.md](docs/MOEGLICHKEITEN.md).

Dies ist ein Fork von OpenOSC Panel (Fyfar) fuer die OpenOSC-Firmware von bve; Design und Name bleiben unveraendert.

**Install / Installation**
- macOS: signed with a Developer ID and notarized by Apple; drag the app to Applications and open it (signiert und notarisiert, normal oeffnen).
- Windows (unsigned / unsigniert): SmartScreen, More info, Run anyway (Weitere Informationen, Trotzdem ausfuehren).
- Linux: add your user to the `dialout` group for the serial port (`sudo usermod -aG dialout $USER`, then log in again).

**App updates (desktop app only)**
- At start the app checks this repository's releases and tells you when a newer version has a package for your system. Switch it off under *Check at start*; **⋮ → Check for app updates…** (also on the connect screen) always works.
- Checking, downloading and installing are three separate steps, each your own click. The download goes to your Downloads folder and is compared with the SHA-256 GitHub lists for the release; a wrong, incomplete or cancelled download is deleted.
- *Install* opens the disk image (macOS), the installer (Windows) or your package manager (`.deb`). For the portable `.exe` and the AppImage it shows the new file, and you replace the old one. Settings stay.
- No install while a Bode sweep, a DMM log, a file transfer, a calibration, an export or the firmware dialog is open.
- The macOS packages are signed and notarized. The Windows and Linux packages are not: there the SHA-256 shows that the file is the released one, not who built it.
- This is separate from **Update firmware…**, which updates the instrument.

**Desktop only:** serial access over USB works in the desktop app and in Chromium browsers with Web Serial; the MCP stdio server and file access to the instrument need the desktop build.

**Safety:** the USB port and both inputs are not isolated (probe ground = computer ground). Run the laptop on battery or via an isolated USB hub. The Protocol panel shows a hookup guide with pinouts per protocol.

## What you need

- A **ZOYI ZT703S** with **OpenOSC 0.21.4 or newer** (tested on 0.21.4 to 0.21.19, 0.22 and
  0.23). Older or unrecognised firmware gets a warning before connecting, and features it lacks
  stay off. The **ZT706S** works too (reported by an owner). Reports
  welcome.
- **Other firmware** that describes itself as [COMMANDS.md](./COMMANDS.md) asks works too, with the instruments it
  reports: switch on *Show all serial ports* on the connect screen (the desktop app then lists every port to pick from),
  or type a WebSocket address on this computer. The desk's OpenOSC-only parts (panel keys, firmware update, Retro-Go,
  files, meter decoder) stay off there, with the reason.
- The one-channel **ZT702S / XE-702S** works with the
  [ZT702S port of OpenOSC](https://github.com/bve/OpenOSC-ZT702S) (0.23.19-702s or newer): one input, a
  square-only generator (0.1 Hz to 5 MHz) at a fixed logic level of about 3 V, no Bode. What it lacks stays
  on screen, greyed out, with a tooltip saying why. Tested by a ZT702S owner; reports welcome.
- **The latest OpenOSC is recommended.** From 0.21.9 the scope updates about three times faster,
  short glitches stay visible on long captures, and the measurements come from the device
  itself. 0.22.12 speeds up the scope again and lets you set up the decoder from the panel.
  0.23.7 adds more decoder protocols and the Wi-Fi signal level. 0.23.28 adds scope calibration and HD
  mean, 0.23.30 faster and more precise Bode sweeps.
- On the device: USB on in *Settings → Files & USB*, and performance profile 200/100 (faster
  profiles switch USB off).
- **USB:** Chrome, Edge, Opera or Firefox 151+ on desktop. Safari and iOS have no Web Serial.
- **Wi-Fi:** the Wireless Module and **OpenOSC 0.22.19 or newer** on both the meter and the
  module. Any browser, phones and tablets included.
- **Bluetooth:** the Wireless Module and **OpenOSC 0.23.20 or newer** on both. Chrome or Edge.

> [!CAUTION]
> **The USB port is not isolated.** Probe ground is tied to your computer's ground. Never
> measure mains while the cable is in.

## Stock firmware?

The stock firmware has no remote control, so the panel can't connect to it. Two options:

- **Keep it and use [Multimeter·Live](https://github.com/Fyfar/multimeter-live)**
  ([open the app](https://fyfar.github.io/multimeter-live/)). It reads the multimeter through
  the meter's serial output over a USB-UART adapter or Bluetooth. Multimeter only: no scope,
  generator or control.
- **Install OpenOSC.** The [OpenOSC README](https://github.com/bve/OpenOSC#installation) and
  [wiki](https://github.com/bve/OpenOSC/wiki/Installation) cover installing it and going back
  to stock. Flashing firmware is at your own risk.

## Update firmware

In the desktop app, **⋮ → Update firmware…** updates an instrument that already runs OpenOSC.
Pick a release from [bve/OpenOSC](https://github.com/bve/OpenOSC/releases) (stable by default,
pre-releases marked and only on request) or open a local `.OSC` file.

Before anything reaches the device, the app checks the file: the SHA-256 from the release
notes (and GitHub's own checksum, both must agree), the image header, its CRC and that the
image is for your model (ZT703S or ZT706S). A local file has no published checksum, so you
confirm that you trust it. Downgrades get a warning. Keep USB power connected.

- **Keyless** (official OpenOSC 0.22.8 and newer, every LZ build: `MMEM:UPL`, upstream since
  bve/OpenOSC PR #148): the app uploads the image over
  USB, the device restarts into Recovery, installs it and starts it. The app reconnects and
  checks the version. A Recovery older than the firmware stops in its menu instead: press
  UPDATE FIRMWARE, pick the file, F3, then START APPLICATION.
- **Recovery drive** (firmware without it, e.g. 0.21.19 and 0.22.7 or older): the app restarts the device into
  Recovery, copies the image to `openosc/UPDATE` on its USB drive, reads it back and ejects the
  drive. At the device: **UPDATE FIRMWARE** → the file → **F3**, then **START APPLICATION**.
  **Reconnect and check** confirms the new version.

The app never writes the Recovery (`.ZTK`) or the factory block: Recovery updates stay on the
documented path in the OpenOSC README. The browser version links to the release page instead.

### Firmware channels

The dialog has two channels, and it remembers your choice. **Official** lists the
[bve/OpenOSC](https://github.com/bve/OpenOSC/releases) releases as described above. **LZ** lists
the builds of the [larszu/OpenOSC](https://github.com/larszu/OpenOSC/releases) fork, tagged
`lz-v<version>-<commit>`, newest first: bve's main branch plus the fork's own patches. Keyless
update is not an LZ-only feature any more: it is upstream (bve/OpenOSC PR #148, official 0.22.8+).
Every LZ build is a pre-release and **not tested on hardware**. The checks are the same as for an
official release. An LZ build reports the same version as the official one, so the app remembers what
it installed on which device and shows it as *Device runs: 0.22.7 (LZ f471b83)*. Keyless updates need
a Recovery that has them (official 0.22.8+ or LZ). On a device without keyless update, both channels
show the steps to install the chosen release's `.ZTK` by hand and link its release page.

## Games (Retro-Go)

A Retro-Go build is OpenOSC with Retro-Go emulators linked in, one OpenOSC version per build. The app
offers the builds of [bve/OpenOSC-RetroGo](https://github.com/bve/OpenOSC-RetroGo/releases) and of
your fork [larszu/OpenOSC-RetroGo](https://github.com/larszu/OpenOSC-RetroGo/releases) (tags
`lz-openosc-v<OpenOSC>-retrogo-v<Retro-Go>`, not tested on hardware) and preselects the one carrying
the OpenOSC version the device runs. It reads the device's firmware version and says whether the
Retro-Go build this app installed still matches it. Installing a build replaces the firmware with its
version until you install a regular release again. In the desktop app, **⋮ → Games (Retro-Go)…** (also on the connect screen and
in the offline view) manages its library on the Recovery USB drive (`openosc/games`):

- Install emulator cores (`.rgc`) from the chosen build; each is checked against the release's
  `SHA256SUMS` and GitHub's checksum before it is copied and read back.
- Add your own ROM and BIOS files. The app checks extensions, names and the exact BIOS sizes; it
  never downloads or links ROMs or BIOS images.
- Back up and restore saves and button mappings.
- **Download and install…** fetches the combined firmware (`openosc-retro-go-<model>.osc`), checks it
  against `SHA256SUMS` and hands it to the firmware dialog; a local copy goes through **Open local .OSC**.

Start games by holding **F4** at power-on (F2 opens Recovery and wins when both are held). SCPI
reports the same version with or without Retro-Go; the app knows only what it installed itself and
the folder on the drive.
Starting a game from the app would need a firmware change: a one-shot boot flag like the
`recovery_request` behind `SYST:REC:INST` (bve/OpenOSC PR #148).

## Good to know

- Scope and multimeter can't run at the same time: they are separate USB profiles on the
  device. The generator keeps running across the switch.
- The multimeter recording is kept until you press **Clear data**. At 1.8 million readings
  logging stops: export the CSV, then clear to start a new one.
- The panel remembers its own view settings between visits: colour theme, scope cursors, trace
  interpolation and open sidebar sections, FFT window/scale/span, the Bode range and points, and the multimeter chart's time
  window and manual Y range. The device's settings stay on the device. The multimeter recording is
  saved too; scope captures and Bode results start fresh.
- Each online launch loads the latest version. If a new one comes out while the panel is open,
  it asks first (**Update** / **Later**) and never reloads on its own, so an unsaved log is safe.
  Web update discovery also works in browsers without service workers; offline caching still requires them.
  Single-file, module and desktop copies do not poll the web deployment.
- One device, one tab: the serial port is exclusive.

Every view, its limits, what to expect from its speed and how to fix common problems are in the
[user guide](https://github.com/Fyfar/openosc-panel/wiki).

> Independent project, not affiliated with ZOYI or ZOTEK, and separate from the OpenOSC
> firmware project. Product names are used only to identify the hardware.

## Development

Needs Node 22.18+.

```sh
git clone https://github.com/Fyfar/openosc-panel.git && cd openosc-panel
npm install
npm run dev
```

Then open [http://localhost:5173](http://localhost:5173).

To host your own copy, run `npm run build` and serve `dist/` from any static host with HTTPS.
On GitHub: fork the repo, set *Settings → Pages → Source* to **GitHub Actions**, then run
*Actions → Deploy to GitHub Pages → Run workflow*.

### Desktop packaging and releases

To package locally without publishing, run `npm ci`, then `npm run dist:mac`,
`npm run dist:win` or `npm run dist:linux` on the matching platform. Packaging changes
are checked on all three platforms by the release workflow on pull requests. A manual
workflow run also builds and validates without publishing, even if a tag is selected.

Only pushing a new `v*` tag can publish. Its version is used for desktop packages,
then one job verifies the complete download set (desktop packages and the standalone
HTML) before publishing one draft. macOS tag builds require Developer ID and notarization;
Windows packages may be unsigned until signing credentials are configured. PR and manual
packaging runs use no signing credentials. An existing release for the tag is never overwritten.

## Contributing

Issues and pull requests are welcome, ZT702S and ZT706S reports most of all. Before sending code, run
`npm run build`, `npm run check` and `npx fallow`.

## Support

OpenOSC Panel is free and will stay free. I build it in my spare time, on my own meter. If it
saved you some time at the bench, or you just want to say thanks, you can chip in. It's entirely
optional and unlocks nothing.

Ko-fi doesn't work in my country, so these are the options that do:

| Method | How |
|---|---|
| PayPal | Send to `github@fyfar.uk` |
| Card, Apple Pay, Google Pay | [Monobank jar](https://send.monobank.ua/jar/3AkjJ2Sdzm). Any Visa or Mastercard from any bank works. The jar is in Ukrainian hryvnia and your bank converts it: 200 UAH is about $5, 400 UAH about $10, 600 UAH about $15 |
| USDT | `TJRxeLnhz9HVtbNYGnABvd7nodz2A7381f` on the TRON network (TRC-20 only; other networks will lose the funds) |

If none of these work for you, that's fine. Money isn't the only way to help:

- Tell me what broke. A bug report with your meter model and firmware version is worth more than a coffee.
- Tell me how it runs on your ZT706S or ZT702S, or on firmware I haven't tested. My bench only has a ZT703S.
- Tell other owners of these meters that it exists.
- Send a small pull request: a typo, a doc fix, anything.

Thanks for using it either way.

## License

[MIT](./LICENSE)
