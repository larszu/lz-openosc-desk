# OpenOSC Panel device commands

What a device's firmware must answer to work with [OpenOSC Panel](https://fyfar.github.io/openosc-panel/).
Only [Core](#core) is required. Each other block is optional, switched on by its `SYST:CAP?` field: implement the
blocks you want, nothing else is sent to your device.

**Draft.** Fields, commands and formats may still change. Questions and proposals:
[Discussions #107](https://github.com/Fyfar/openosc-panel/discussions/107). Changes are listed [at the end](#changes).

| Block | `SYST:CAP?` field |
|---|---|
| [Core](#core) | required |
| [Oscilloscope](#oscilloscope) | `CHAN` |
| [Multimeter](#multimeter) | `DMMF` |
| [Signal generator](#signal-generator) | `GENF` |
| [Remote mode](#remote-mode) | `REM` |
| [Protocol decoders](#protocol-decoders) | not in this version |

## Conventions

- **Transport:** USB CDC serial, Bluetooth LE (Nordic UART Service `6e400001-b5a3-f393-e0a9-e50e24dcca9e`: the
  panel writes RX `…0002` with response, the device notifies on TX `…0003`) or a WebSocket. The panel doesn't use
  DTR or RTS. Every line, both ways, ends with LF and contains no CR. A line may arrive split across writes,
  frames or notifications; a WebSocket frame from the panel is at most 1024 bytes.
- **Commands:** the panel sends one command or query per line, in exactly the forms written here. The device must
  accept those forms; accepting other forms (case, short and long names) is up to you.
- **Replies:** only a query (a line with `?`) gets a reply, one line or one block, in the order the queries
  came. The device must accept 4 further lines while a reply is pending.
- **Values:** numbers in any decimal or `E` notation (`1`, `0.5`, `2.0e+00`). On/off queries answer `1` or `0`.
- **Unknown or failed:** a query the device doesn't know or can't answer replies `NAN`. A command that fails
  changes nothing. Either way, an error goes in the queue that `SYST:ERR?` reads.
- **Blocks:** `#<d><length><bytes>` then one LF: `<d>` is the number of digits of `<length>` (1 to 9), and
  `<length>` counts `<bytes>` only.
- **Values outside the lists:** a setting changed on the device's own keys may answer a value this file doesn't
  list (another slope or shape). The panel shows it as the device sends it and never sends it back.
- **Timing:** a reply starts within 1 s of its query, except where a block below gives a longer time. Queries the
  panel polls (settings, status, readings) answer at once from stored values: never wait for a measurement or a
  capture.
- **Link speed:** over Wi-Fi and Bluetooth the panel counts on about 70 kB/s, 10 to 15 ms a round trip and
  stalls of 2 to 6 s, so it asks for fewer points there ([How the panel reads captures](#how-the-panel-reads-captures)).
  A reply larger than 64 kB is asked for only when the user starts it (screenshot, export). A WebSocket address
  other than this computer's counts as Wi-Fi.

## Core

| Command | Reply |
|---|---|
| `*IDN?` | `<maker>,<model>,<serial>,<version>` |
| `*ESE <n>` | stores `n`, 1 to 255 |
| `*ESE?` | `n`, the stored number |
| `*CLS` | clears the error queue |
| `SYST:ERR?` | the oldest error and removes it: `<code>,"<text>"`, with `<code>` negative, or `0,"No error"` |
| `SYST:CAP?` | the capability line below |

After a timeout the panel sends `*IDN?`, then `*ESE <n>` and `*ESE?`, and drops every reply until `n` comes back.
These must answer within 1 s at any time.

**Example:** `*IDN?` answers `ACME,SC2,1234,1.0.3`.

### `SYST:CAP?`

`KEY=value` fields separated by `,`. A list has `;` between its items. `a..b` in a list of time bases or V/div
means the 1-2-5 steps from `a` to `b`, inclusive. Unknown keys and values are ignored, so you may report more.

```
MODEL=SC2,CHAN=2,TIMEBASE=5e-9..50,VDIV=0.01..10,PROBE=1;10;100,COUP=DC;AC,DATA=WIN;MEAS,
DMMF=VDC;VAC;RES;CONT;DIOD,DMMX=HOLD;REL,GENF=SQU:1..1e6,DUTY=1..99:1
```

`MODEL` is the name shown in the panel (default: the `*IDN?` model). The other fields belong to their block below.

## Oscilloscope

On when `CHAN` is present. `CHAN`, `TIMEBASE` and `VDIV` are then required, and `DATA` must list `WIN`: the panel
reads only the part of a record the screen shows, at the point count the link allows.

| Field | Value | Turns on |
|---|---|---|
| `CHAN` | `1` or `2` | the inputs |
| `TIMEBASE` | list, s/div | time/div choices |
| `VDIV` | list, V/div with a 1X probe | V/div choices |
| `PROBE` | list of ratios | probe choices; without it, 1X only and `CHAN<n>:PROB` is never sent |
| `COUP` | list of `DC`, `AC`, `GND` | coupling choices; without it, DC only and `CHAN<n>:COUP` is never sent |
| `DEPTH` | list of samples per record | memory depth |
| `ROLL` | s/div | Roll at that time base and slower |
| `SLOPE` | list of `POS`, `NEG`, `RFAL` | slope choices; without it, `POS` and `NEG` |
| `TRIG` | list of `NREJ`, `FORCE`, `PULS`, `RUNT`, `SLOP` | trigger extras |
| `DATA` | list of `WIN` (required), `MEAS`, `SHOT` | capture extras |
| `SCOPE` | list of `AUTO`, `HPOS`, `HOFF`, `FCNT` | other extras |

### Settings

Each setting has a command and the same header with `?` that answers the value.

| Command | Value |
|---|---|
| `CHAN<n>:DISP ON` / `OFF` | input on or off |
| `CHAN<n>:SCAL <V>` | V/div at the probe tip: a `VDIV` value × the probe ratio |
| `CHAN<n>:OFFS <V>` | added to the signal on screen, at the probe tip; positive moves the trace up |
| `TIM:SCAL <s>` | s/div, a `TIMEBASE` value |
| `TRIG:EDGE:SOUR CHAN<n>` | trigger source |
| `TRIG:EDGE:SLOP POS` / `NEG` | trigger slope; `RFAL` (both edges) when `SLOPE` lists it |
| `TRIG:EDGE:LEV <V>` | trigger level, at the probe tip |
| `TRIG:SWE AUTO` / `NORM` | sweep; the query may also answer `SING` |
| `CHAN<n>:PROB <ratio>` | with `PROBE` |
| `CHAN<n>:COUP DC` / `AC` / `GND` | with `COUP` |

| Command | |
|---|---|
| `RUN` | run |
| `STOP` | stop and keep the last capture |
| `SING` | one capture, then stop |
| `TRIG:STAT?` | `RUN` running, `WAIT` waiting for a trigger, `TD` triggered, `AUTO` running without a trigger, `STOP` stopped |

The panel reads the status (`TRIG:STAT?`, `TRIG:SWE?`, and with their fields `CHAN<n>:FCNT?`, `SYST:REM?`) every
500 ms, and every settings query every 500 ms over USB and every 2 s over Wi-Fi and Bluetooth, so a change made on
the device's keys shows up in the panel: up to 30 queries in one batch. Answer each at once.

### Capture: `WAV:FRAM?`

Answers a block with every input that is on, all from one capture, cut to the window that `WIN` sets:

```
<sequence>,<inputs>,<samples>,<interval>,<record>LF
CHAN<n>,<preamble>LF          one line per input that is on, CHAN1 first
<points of the first input><points of the next input>
```

| Header field | |
|---|---|
| `sequence` | an integer that increases by 1 with each new capture, the same for every input in one reply |
| `inputs` | the number of `CHAN<n>` lines that follow |
| `samples` | samples per input the capture holds: so far, while it is still being taken |
| `interval` | seconds between two samples of the capture |
| `record` | samples per input the capture has when complete; equal to `samples` once it is |

`<preamble>` is `<format>,<type>,<points>,<count>,<xinc>,<xorigin>,<xref>,<yinc>,<yorigin>,<yref>`. The panel
ignores `format`, `count` and `xref`: send `0`, `1`, `0` or anything else.

| Field | |
|---|---|
| `type` | `0`: one unsigned byte per point. `1`: two unsigned bytes per point, the minimum then the maximum of the samples it covers |
| `points` | points of this input, up to 65536; the panel reads a longer capture in several windows |
| `xinc` | seconds between points: `interval` × the samples a point covers |
| `xorigin` | seconds from the trigger to the window's first sample: negative when the window starts before the trigger, positive when the trigger is before it, even before the capture's first sample (`TIM:OFFS` far left). Not triggered (Auto without a trigger, Roll): seconds from the capture's first sample, `(WAV:STAR − 1) × interval`. A trigger on the capture's first sample counts as no trigger |
| `yinc`, `yorigin`, `yref` | a byte `b` is `(b − yref − yorigin) × yinc` volts at the probe tip |

- `sequence` doesn't change while the device is stopped.
- A capture may be sent while it is still being taken (Roll, slow time bases). Each part keeps the capture's
  sequence and has more `samples` than the one before; a new sequence starts a new capture. A Roll record that is
  full and only moves on is new data: from then on each reply has a new sequence, with `samples` = `record`.
- While running, `WAV:FRAM?` starts its reply within 1 s: a capture not sent before, or a part of the one being
  taken with more `samples` than the last reply, even when none of the new samples fall inside the window (the
  header tells the panel to move it). With neither, it answers `NAN`. This `NAN` is not an error: nothing goes in
  the `SYST:ERR?` queue, and the panel asks again without showing one.
- While stopped, it answers the last capture again, cut to the window.
- With no input on, or with `WAV:STAR` beyond the samples taken so far, it answers `NAN`, also without an error.

**Example:** two inputs, 4 points each from a 4-sample capture, triggered at the second sample, 1 µs apart, 25
codes a division at 1 V/div:

```
#298
17,2,4,1e-6,4
CHAN1,0,0,4,1,1e-6,-1e-6,0,0.04,0,128
CHAN2,0,0,4,1,1e-6,-1e-6,0,0.04,0,128
<4 bytes><4 bytes>
```

### How the panel reads captures

1. **First read**, after connecting and after a change of time base, depth, inputs or Roll: `WAV:STAR 1`,
   `WAV:STOP 16777216`, `WAV:POIN <n>`, `WAV:POIN:MODE PEAK`, `WAV:FRAM?`. That is the whole capture in `n` points.
   Its header gives `samples`, `interval` and `record`.
2. **Each next read** sets the window to the part of the capture the screen shows and asks `WAV:FRAM?`. The
   panel places the window from the last reply: in Roll the newest samples. With a trigger, the trigger's sample
   comes from `xorigin`, and the screen's centre is that sample plus `TIM:OFFS / interval` with `HOFF`; with `HPOS`
   the trigger sits at `TRIG:POS` of the screen instead of its centre. The firmware may keep its trigger anywhere
   in the capture, even before its first sample. Without a trigger, around sample
   `floor((record − 1) × TRIG:POS / 100) + 1` with `HPOS`, `floor((record − 1) / 2) + 1` without it.
3. Points an input, `n`:
   - running trace: 1024 over USB, 320 over Wi-Fi, 512 over Bluetooth (`PEAK`, `STR` when the window has no more
     samples than `n`); stopped: 1024 on every link, read again about 4 times a second;
   - X-Y and MATH: 8192 single samples (`STR`), 1024 while running over Wi-Fi or Bluetooth;
   - FFT on: `WAV:POIN 0` over a window of up to 65536 samples, 8192 while running over Wi-Fi or Bluetooth, every
     500 ms;
   - Bode: `WAV:POIN 0` over USB, 2048 (`STR`) over Wi-Fi or Bluetooth; export: `WAV:POIN 0`.

   The panel never sends `WAV:POIN` 1 to 319.
4. Over Wi-Fi and Bluetooth, while captures arrive (`TD`, `AUTO`), up to 3 `WAV:FRAM?` go in one batch with no
   window change between them, so a command sent meanwhile may wait up to 3 s.

### Capture extras (`DATA`)

**`WIN`: window and points.** Required. The panel sets all four before `WAV:FRAM?`, sending only the ones that
changed since the last read. Keep each value as sent until the port closes: a new capture, a setting change,
`*IDN?` or `*ESE` doesn't reset it, and a value beyond the capture is clamped only when cutting a reply.

| Command | |
|---|---|
| `WAV:STAR <n>` | first sample of the window, from 1 |
| `WAV:STOP <n>` | last sample, inclusive, up to 16777216; beyond the capture it ends at the capture's end |
| `WAV:POIN <n>` | `0`: every sample, type 0. Otherwise buckets of `ceil(window samples / n)` samples, the last one shorter. A device may refuse 1 to 99 |
| `WAV:POIN:MODE STR` / `PEAK` | `STR`: the first sample of each bucket, type 0. `PEAK`: each bucket's minimum and maximum, type 1 |

**`MEAS`: device readouts.** `WAV:SOUR CHAN<n>`, then `WAV:MEAS? SCR` answers 17 fields for that input, measured over
the capture and window the last `WAV:FRAM?` answered, `NAN` for one not measured. The panel asks it every 300 ms
(500 ms over Wi-Fi and Bluetooth):

```
<Hz>,<Vpp>,<V rms>,<period s>,<V mean>,<V min>,<V max>,<V ac rms>,<duty %>,<rising edges>,<unused>,
<counter Hz>,<V amplitude>,<V top>,<V base>,<clipped 0|1>,<frequency source>
```

**`SHOT`: screenshot.** `DISP:DATA?` answers a block holding a BMP image of the screen. It starts within 10 s,
and the panel waits while bytes keep coming. Keep it under 300 kB: over Wi-Fi that already takes about 4 s.

### Other extras

| Field | Word | Commands |
|---|---|---|
| `DEPTH` | | `ACQ:MDEP <n>`, `ACQ:MDEP?`: samples per record, one of the list |
| `ROLL` | | `ACQ:ROLL ON` / `OFF`, `ACQ:ROLL?` |
| `TRIG` | `NREJ` | `TRIG:EDGE:NREJ ON` / `OFF`, `TRIG:EDGE:NREJ?`: trigger noise reject |
| | `FORCE` | `TFORce`: trigger now |
| | `PULS`, `RUNT`, `SLOP` | `TRIG:MODE EDGE` / `PULS` / `RUNT` / `SLOP` and `TRIG:WHEN`, `TRIG:TIME:LOW`, `TRIG:TIME:UPP`, `TRIG:LEV:LOW`, `TRIG:LEV:HIGH`, each with its query |
| `SCOPE` | `AUTO` | `AUToscale`, then `*OPC?` answers `1` when done, within 60 s |
| | `HPOS` | `TRIG:POS <percent>`, `TRIG:POS?`: where the trigger sits in the record, 0 to 100 |
| | `HOFF` | `TIM:OFFS <s>`, `TIM:OFFS?`: the time at the screen centre from the trigger; positive moves the trigger left. The device may keep its trigger anywhere in the capture; `xorigin` stays counted from the trigger |
| | `FCNT` | `CHAN<n>:FCNT?`: the input's last counted frequency in Hz, at once; `NAN` before the first |

## Multimeter

On when `DMMF` is present.

| Field | Value |
|---|---|
| `DMMF` | list of functions below |
| `DMMX` | list of `RANG`, `HOLD`, `REL` |

| Function | Command | Code |
|---|---|---|
| `VDC` | `CONF:VOLT:DC` | 0 |
| `VAC` | `CONF:VOLT:AC` | 1 |
| `RES` | `CONF:RES` | 2 |
| `CONT` | `CONF:CONT` | 3 |
| `DIOD` | `CONF:DIOD` | 4 |
| `CAP` | `CONF:CAP` | 5 |
| `ADC` | `CONF:CURR:DC` | 6 |
| `AAC` | `CONF:CURR:AC` | 7 |
| `MVDC` | `CONF:MVOL:DC` | 8 |
| `MVAC` | `CONF:MVOL:AC` | 9 |
| `MADC` | `CONF:MCUR:DC` | 10 |
| `MAAC` | `CONF:MCUR:AC` | 11 |
| `TEMP` | `CONF:TEMP` | 12 |

`SYST:DMM:RES?` answers the latest reading at once, without waiting for a new one (the panel asks about 10 times a
second):

```
<code>,<value>,<status>,<unused>,<unused>,<range>,<auto>,<hold>,<rel>,<sequence>
```

| Field | |
|---|---|
| `code` | the function, from the table; `13` unknown |
| `value` | in V, A, Ω, F or °C |
| `status` | `0` valid, `6` overload |
| `range` | the range's place in `SYST:DMM:RANG:LIST?`, from 1; `0` unknown |
| `auto` | `1` auto range, `0` manual, `-1` unknown |
| `hold`, `rel` | `1` or `0` |
| `sequence` | integer, increases with each new reading |

More fields after these are ignored.

**Example:** `0,1.2345,0,0,0,2,1,0,0,812` is 1.2345 V DC, auto range, the second range.

| Word in `DMMX` | Commands |
|---|---|
| `RANG` | `SYST:DMM:RANG:LIST?` answers `<count>,<top of range 1>,<top of range 2>,…` in the function's unit; `AUTO ON` / `OFF`, `AUTO?`; `RANGe <n>`, from 1 |
| `HOLD` | `SYST:DMM:HOLD ON` / `OFF`, `SYST:DMM:HOLD?` |
| `REL` | `SYST:DMM:REL ON` / `OFF`, `SYST:DMM:REL?` |

After `CONF:`, `AUTO` or `RANGe`, the next reply may take up to 8 s while the meter switches.

If the device answers the multimeter and the oscilloscope only one at a time, report `MODE=1`. The panel then
sends `SYST:MODE DMM` or `SYST:MODE SCOP` when the user opens that instrument in the panel. `SYST:MODE?` answers
`DMM`, `SCOP`, or another word when the device shows something else (`GEN`): the panel shows that and doesn't switch
back by itself.

## Signal generator

On when `GENF` is present. Its commands must work whichever instrument is shown.

| Field | Value |
|---|---|
| `GENF` | list of `<shape>:<min Hz>..<max Hz>`, shapes `SIN`, `SQU`, `TRI`, `RAMP` |
| `DUTY` | `<min>..<max>:<step>` %, the square's duty cycle |
| `GENLEV` | `<min>..<max>:<step>` V peak-to-peak; without it the level is fixed |
| `GENOFF` | `<min>..<max>:<step>` V DC offset; without it no offset |

| Command | |
|---|---|
| `SOUR:FUNC SINusoid` / `SQUare` / `TRIangle` / `RAMP` | the shape; the query answers `SIN`, `SQU`, `TRI` or `RAMP` |
| `SOUR:FREQ <Hz>` | within the shape's range |
| `OUTP ON` / `OFF` | the output |
| `SOUR:PULS:DCYC <%>` | with `DUTY` |
| `SOUR:VOLT <V>` | with `GENLEV`: peak to peak |
| `SOUR:VOLT:OFFS <V>` | with `GENOFF` |

Each has its query. `GENF=SQU:1..1e6,DUTY=0..100:1` is a square from 1 Hz to 1 MHz with whole-percent duty.

## Remote mode

On when `REM=1`.

| Command | |
|---|---|
| `SYST:REM ON` / `OFF` | locks or unlocks the device's keys |
| `SYST:REM?` | `1` or `0` |

While it is on, the device may stop drawing traces on its own screen. A key the device keeps for ending it may turn
it off; the panel reads `SYST:REM?` with the status and shows it, without turning it back on. Closing the port
doesn't have to end it: the panel turns off a lock it set itself, and leaves one set on the device's keys.

Before a screenshot (`DISP:DATA?`) the panel sends `SYST:REM OFF` and then `DISP:DATA?` at once, without waiting:
the picture must already show the newest capture, without a remote-mode message. After it the panel sends `SYST:REM ON` again
if remote mode was on.

## Protocol decoders

Not in this version.

## Changes

- **2026-12-22:** the panel places a triggered window from `xorigin` plus `TIM:OFFS`, so a firmware may keep its
  trigger anywhere in the capture; `TIM:OFFS` no longer has to move the trigger within it.
- **2026-12-21:** `WIN` required; the `WAV:FRAM?` header adds `samples`, `interval` and `record`; `xorigin` without a
  trigger counts from the capture's first sample; preamble `format`, `count`, `xref` ignored; `WAV:FRAM?` answers
  within 1 s, more `samples` even outside the window, else `NAN` with no error; header adds `record`; a full Roll
  record takes a new sequence each reply; a trigger on the first sample counts as none; where a trigger sits
  without `HPOS`; window values kept until the port closes; `WAV:POIN` 1 to 99 may be refused, `WAV:STOP` up to
  16777216; how the panel reads captures; Bluetooth LE transport, link speeds, polled queries answer at once;
  `WAV:MEAS?` measures the last `WAV:FRAM?`; screenshot size and timing, screenshot under remote mode; settings read
  every 2 s over wireless; a WebSocket off this computer counts as Wi-Fi; `TIM:OFFS` moves the trigger within the
  capture; 8 s, not 10 s, after a multimeter `CONF:`, `AUTO`, `RANGe`. Later: the panel places the window by
  `record`, `TRIG:POS` and Roll, not by `xorigin`, which may be positive with the trigger before the capture; the
  panel turns off only a remote lock it set.
- **2026-12-20:** a capture may grow under one sequence; `xorigin` `0` also in Roll and Auto without a trigger;
  values outside the lists allowed; 10 s after a multimeter `CONF:`, `AUTO`, `RANGe`; `SYST:MODE?` may answer
  another word; new `SLOPE`, `HOFF`, `GENOFF`, `REM`.
- **2026-12-19:** first draft.
