# Was der ZT703S mit OpenOSC kann – und wo Schluss ist

Stand 29.11.2026, Firmware am Testgerät: OpenOSC 0.21.19. Quellen: bve/OpenOSC (README, docs/, src/), Teardowns und Messberichte (unten verlinkt).

## Hardware

| Teil | Wert | Folge |
| --- | --- | --- |
| MCU | STM32H7B0, 200/280/360 MHz | USB-Daten nur im Profil 200/100 |
| ADC | 8 Bit, 2 Kanäle, 100 MS/s je Kanal (CH1 interleaved bis 280 MS/s, experimentell) | ~0,6 mV/Code bei 20 mV/div; Dynamik ~45–50 dB |
| Bandbreite | 50 MHz angegeben, ~30 MHz gemessen ([Elektor](https://elektormagazine.com/review/zoyi-zt-703s)) | Flanken unter ~50 ns verschmieren |
| Eingang | 20 mV/div – 10 V/div, 1 MΩ, **nicht isoliert** (CH1, CH2, USB gemeinsame Masse) | Differenziell nur als CH1 − CH2 |
| Generator | 12-Bit-DAC, unipolar 0…3,3 V, Sinus bis 344 kHz, PWM-Rechteck bis 1 MHz | Kein Burst, kein One-Shot |
| AWG (ab 0.22.x) | 2–1024 Punkte, 1 S/s – 6,25 MS/s | Tabelle läuft endlos |
| Funk (optional) | ESP32-C3 SuperMini an PA13/PA14 (SWD-Pads), Firmware ≥ 0.22.5 | SCPI über TCP 5025, WebSocket 5026, BLE (Nordic UART) |

Teardown: [Kerry Wong](http://www.kerrywong.com/2024/05/11/teardown-pictures-of-a-zotek-zt-703s-handheld-oscilloscope/), Review: [EEVblog 1597](https://youtubersblog.com/eevblog-1597-zoyi-zt-703s-dollar-80-2ch-50mhz-oscilloscopemultimeter-review/).

## Studio- und AV-Anwendungen

| Anwendung | Geht? | Wie |
| --- | --- | --- |
| DMX512 empfangen | ja | Firmware-Decoder (E1.11-Timing, START-Code, Slots), CH1 = Data+, CH2 = Data− |
| DMX512 senden | begrenzt | AWG bei 250 kS/s = 1 Punkt pro Bit → Break, MAB, Start und **~89 Kanäle**, dazu ein RS-485-Treiber (MAX3485) |
| RS-422 / RS-485, eine Richtung | ja | Decoder „RS-485“, CH1 − CH2, Parität einstellbar |
| RS-422, beide Richtungen | ja (App) | je eine Leitung pro Richtung gegen Signalmasse, Dekodierung in der App aus den Rohdaten |
| Sony 9-Pin, VISCA, TSL UMD, Pelco-D, Pelco-P, Probel SW-P-08, Panasonic PTZ (AW-HE/AW-UE), Sony LANC (Control-L) | ja (App) | Protokollschicht auf den UART-Bytes; LANC bei 9600 8N1, normale Polarität, die App invertiert die Bytes |
| MIDI (Kanalnachrichten, MTC, MSC, Clock-Tempo) | ja (App) | UART 31250 8N1 hinter dem Optokoppler des Empfängers (TTL, Ruhepegel high); nie die DIN-Stromschleife gegen Masse messen |
| Verdrahtung prüfen (A/B vertauscht, falsche Baudrate oder Parität) | ja (App) | „Diagnose wiring“ dekodiert den Scope-Record neu und nennt die Einstellung, die sauber dekodiert; auch in `decode_uart` |
| ASCII-Zeilen (Extron SIS, Projektor/Display RS-232) | ja (App) | Terminator automatisch (CR, LF, CRLF, ETX, #, !, ]), Befehl/Antwort-Paare mit Antwortzeit, Befehlstabelle; CH1 = TX der Steuerung, CH2 = TX des Geräts, gemeinsame Masse |
| Befehle senden (9-Pin, VISCA) | begrenzt | AWG + Treiber, nur als Endlosschleife: gut für Status-Polling, nicht für Einzelbefehle |
| LTC-Timecode | ja (App) | Biphase-Mark bei 1–2,4 kHz, Dekodierung in der App |
| Black Burst / Tri-Level | grob | Pulsbreite und Pegel ja; Tri-Level-Flanke, Burst-Phase, SCH und Jitter **nein** (zu langsam) |
| Bode / Frequenzgang Audio | ja | eingebaut; Koppelkondensator am unipolaren Ausgang |
| THD / Rauschen Audio | nur grob | 8 Bit begrenzen auf ~45–50 dB |
| Netzteil-Ripple | ja | ab ~5 mV; Spikes unter 10 ns unsichtbar |
| Strom loggen | ja | DMM ~3 Werte/s, Ah-Zähler, Session-Log |

## Fremdsoftware

- Agenten (Claude Code, Claude Desktop) über den MCP-Server der Desktop-App: 127.0.0.1:4200, Token, Schreibsperre; Werkzeuge siehe README „Use with Claude (MCP)“.
- Ohne App: derselbe Werkzeugsatz als stdio-Server (`dist-mcp/stdio.mjs`, öffnet den USB-Port selbst, `LZ_OSC_MCP_READONLY=1` als Schreibsperre). App und stdio-Server schließen sich aus: der Port ist exklusiv.
- ngscopeclient über die Rigol-DS1052-Emulation (verifiziert seit 0.20.2). HKJ TestController (OWON XDM1041) und sigrok `rigol-ds` denkbar, ungetestet.
- Kein sigrok-Treiber für den ZT703S.

## Grenzen der Firmware, die die App umgeht

- Decoder auf 0.21.19 per SCPI nur **lesend** (`DEC:*`), Einrichtung am Gerät. Firmware mit `DEC:`-Setzbefehlen (bve/OpenOSC a9afd46) richtet die App selbst ein (Decoder-Tab, MCP `decoder_setup`).
- Der Firmware-Decoder dekodiert eine Leitung bzw. ein Paar. Zwei Richtungen dekodiert die App selbst.
