// Self-check for the pure logic: typed frequency, DMM scaling, Bode maths/plan/restore,
// scope measurements and generator command order. Run: `npm run check`.
import { assert, near, passed } from './assert.mts';
import { readdirSync, readFileSync } from 'node:fs';
import { angleWidth, servoDuty, servoWidth, widthAngle, genHalvesScope, bodeEta, bodePlan, nextSignal, rssiOf, signalText, signalWarning, SIGNAL_NONE, bodeRangeError, bodeSlow, bodeSweepPlan, bodeMaxHz, decidesHigh, dmmFormatter, dmmLimits, dmmScale, hazard, interleaveBlockers, scaleFor, shownWorkspace, TIMEBASES, VDIV_MV, WORKSPACES, SHAPES, type TrigType } from '../src/device.ts';
import { decDiff, parseDecCsv, parseDecRes } from '../src/io/decoder.ts';
import { DEC_DEFAULTS, DEC_FIELDS, DEC_PROTOCOLS, decArg, decFields, decMatch, decOptions, decProtocols, decReadFields, decRefusal, decValue, sbusChannels, ws2812Led } from '../src/decoder.ts';
import { dbLevel, dmmRangeText, dmmValueText, fmtCharge, fmtDuration, fmtStable, fmtTime, type DmmFormat, parseHz, parseSI, startsFreqEntry } from '../src/format.ts';
import { addMeas, approxFreq, hasMarks, measure, measureWithMarks, phaseDelay, type MeasStat } from '../src/meas.ts';
import { addStat, emptyStats, fitLevels, histogram, spanAtLeast, stdDev, windowExtent, heldIdx, fitTrendZoom, stepTrendZoom } from '../src/stats.ts';
import { harmonics, FFT_WINDOWS, fftNotes, fftSpanHz, findPeak, peakIn, peakNear, spectrum, spectrumOf, type FftWindow, type Thd } from '../src/fft.ts';
import { AutoChoice, autoInputs, shownAs, pointTime, triggered, mathFrame, mathScaleNear, MATH_SCALES, mathUnit, interpAt, trigShift, INTERPS, xyAxis, xyPair, xySource, meanNear, xyRatio, type Frame } from '../src/frame.ts';
import { bodeResults, impedance, normalise, rHint, zResonance, bodeTone, unwrapPhase, wrap180, type ZPt } from '../src/bodeMath.ts';
import { NO_SAVED, parseSaved, refFromCsv, savedJson, type BodeSaved } from '../src/bodeRefs.ts';
import { clearBodeRef, keepBodeRef, loadBodeSaved, restoreLast } from '../src/bodeSaved.ts';
import { refsFromCsv, scopeCsv } from '../src/scopeCsv.ts';
import { loadRefCsv, scopeData } from '../src/io/scopeData.ts';
import { parseFrame, parseMeas } from '../src/io/scope.ts';
import { scopeDiff, trigDiff } from '../src/io/scopeSettings.ts';
import { screenWindow } from '../src/io/scopeZoom.ts';
import { genRestore, parseTone, pointCmds, frameSpan, rerange, scopeRestore, sweepScope, toneSpans } from '../src/io/bode.ts';
import { dmmDiff } from '../src/io/dmm.ts';
import { endpointTenths, loopValue, mappedText, parseLoopSet, parseOptions, percentShown, percentText, type LoopSet } from '../src/loop.ts';
import { curveTracePlan, genDiff, parseGen } from '../src/io/gen.ts';
import { arbBlock, codesOf, fromTrace, parseArbCsv, PRESETS, presetTable, rateError } from '../src/arb.ts';
import { initialTheme, mathBlocker, MEAS_MAX, MEAS_PICKS, resolveTheme, THEMES, unsavedData, useDev } from '../src/store.ts';
import { loadPrefs, parsePrefs } from '../src/prefs.ts';
import { setSound, setTestRef } from '../src/dmmtest.ts';
import { decimate, flushPlan, Recording, REC_MAX } from '../src/recording.ts';
import { csvBaud, decodeStreams, eventBytes, lineRoles, parseDecodeCsv, parseDecodeResult, saveState } from '../src/decode/devcsv.ts';
import { dmxBreaks, dmxTiming, pairLevels, phyCheck, phyValue, serialLine, type PhyRow } from '../src/decode/phy.ts';
import { autoBaud, autoLevels, decodeLine, decodeUart, differential, fmtByte, LINE_CHOICES, lineChoice, lineMode, levels, lineSources, samplesPerBit, slowNote, type UartCfg } from '../src/decode/uart.ts';
import { diagnoseWiring, fixText, needsDiagnosis } from '../src/decode/diagnose.ts';
import type { SerialByte } from '../src/decode/bytes.ts';
import type { Packet, PacketKind, ProtoId } from '../src/protocol/types.ts';
import { HOOKUPS, HOOKUP_WARNING } from '../src/hookup.ts';
import { addPart, dBm, dBu, dBV, emptyBins, inLimits, parseSi, sortPart, tolLimits } from '../src/dmmcheck.ts';
import { buildReport, esc } from '../src/report.ts';
import { addSessionRecord, emptySession, patternBytes, totalsText } from '../src/protocol/session.ts';
import { detectEdges, edgeLatency, latencyCsv, latencyHistogram } from '../src/analysis/edgelatency.ts';
import { mathTrace, traceStats } from '../src/analysis/mathtrace.ts';
import { alignRef, checkLimits, diffTrace, maskCheck, runAdd, runEmpty, runSigma, tallyAdd } from '../src/analysis/reference.ts';
import { B4LENS_LIMITS, parseB4Lens, percent16 } from '../src/protocol/b4lens.ts';
import { CUSTOM_FORMAT, draftFromCluster, parseCustom, validateDef, type CustomDef } from '../src/protocol/custom.ts';
import { pollerTable, uartBits } from '../src/protocol/poller.ts';
import { packetsCsv } from '../src/protocol/packetsCsv.ts';
import { dmxSlots, parseDmx } from '../src/protocol/dmx.ts';
import { dmxGlitches, dmxWatch, WATCH_MAX } from '../src/protocol/dmxwatch.ts';
import { gapS, hexOf, hx, telegrams } from '../src/protocol/frame.ts';
import { ALGOS, analyze, clusters, csvField, diffCaptures, diffEmpty, exportCsv, exportJson, fieldMap, firstByteStats, huntChecksum, latencyStats, lengthHistogram, lineCount, pairReplies, splitTelegrams } from '../src/protocol/explore.ts';
import { parseHex, PASTE_LINE } from '../src/protocol/hex.ts';
import { CAPTURE_FORMAT, CAPTURE_VERSION, captureLines, fromCapture, openCapture, toCapture } from '../src/protocol/capture.ts';
import { matches, noPortText } from '../src/link.ts';
import { BUSY_TEXT, busyMessage, findZt703s, nodePort, nodeSerial, portArg, type NodePort, type NodeSerial } from '../src/mcp/nodeport.ts';
import { bmpPixels, bmpToPngBytes, pngFile, pngScanlines } from '../src/mcp/png.ts';
import { stdioTools } from '../src/mcp/stdio.ts';
import { EventEmitter } from 'node:events';
import { deflateSync, inflateSync } from 'node:zlib';
import { CATALOG, generatorGate, needsDevice, isWrite, logArgs, pressKeyGate, scpiAllowed, scpiParts, validate, validateCall, writesBlocked } from '../src/mcp/tools.ts';
import {
  captureView, diagnosisView, downsample, fftView, frameSummary, harmonicsView, identifyResult, lineLevel, lineView, logDone, logStats, ltcView, packetsView,
  rangeIndex, rippleView, scopeEdit, scopeView, spectrumColumns, toBase64, topPeaks, uartBaud, uartCfgFromArgs,
} from '../src/mcp/shape.ts';
import { agentActive, LOG_MAX, SEEN_MS, withEntry, type AgentLogEntry } from '../src/mcp/state.ts';
import { xZoomed } from '../src/zoom.ts';
import { captureFirmware, hexBaud, offlineTabs, shellFor } from '../src/offline.ts';
import { holdMs, keyCommand, keyForEvent, keyTimeout, mirrorDelay, needsConfirm, PANEL_KEYS } from '../src/panel.ts';
import { interpret, PROTOCOLS } from '../src/protocol/index.ts';
import { parsePelcoD } from '../src/protocol/pelcod.ts';
import { parsePelcoP } from '../src/protocol/pelcop.ts';
import { parseProbel, probelFrame, probelPacketData } from '../src/protocol/probel.ts';
import { PROBEL_CONFIRM_S, probelState, type ProbelRow } from '../src/protocol/probelstate.ts';
import { identifyProtocol } from '../src/protocol/identify.ts';
import { ASCII_REPLY_S, asciiCommandTable, asciiPairing, asciiPlausible, collapseDigits, controllerLine, detectTerminator, parseAscii, parseReplyMs, REPLIES_MAX, showBytes } from '../src/protocol/asciiline.ts';
import { LANC_REPEAT, LANC_SHORT_NOTE, lancCommand, lancData, lancRows, lancState, parseLanc } from '../src/protocol/lanc.ts';
import { MIDI_LINE, mscOf, parseMidi, pitchBend } from '../src/protocol/midi.ts';
import { midiRows, midiState } from '../src/protocol/midistate.ts';
import { parseSony9, sonySpeed, sonyTimeOf } from '../src/protocol/sony9.ts';
import { SONY9_DEVICES, sonyDeckOf, sonyDeviceName, unsupportedNotes } from '../src/protocol/sony9devices.ts';
import { sonyTiming, timingLine } from '../src/protocol/sony9timing.ts';
import { replyCheckLine, sonyReplyCheck } from '../src/protocol/sony9reply.ts';
import { tcLine, timecodeTrack } from '../src/protocol/sony9tc.ts';
import { inSerialTime, ltcMismatches, sonyLtcBad, sonyLtcLine, sonyVsLtc, type LtcRef } from '../src/protocol/sony9ltc.ts';
import { parseTsl, parseTsl5, tallyText, TSL_RECENT, tslState } from '../src/protocol/tsl.ts';
import { parseVisca, s16 } from '../src/protocol/visca.ts';
import { viscaState } from '../src/protocol/viscastate.ts';
import { pelcoState, type PelcoAddrState } from '../src/protocol/pelcostate.ts';
import { rdmParam, rdmResponders } from '../src/protocol/rdmparam.ts';
import { viscaTiming, viscaTimingBad, viscaTimingLine } from '../src/protocol/viscatiming.ts';
import { dubAnswer, h2, rdmMessage, uidBytes } from './rdm-frames.mts';
import { rdmTiming, rdmTimingBad, rdmTimingLine, RDM_TIMEOUT_S, type RdmTiming } from '../src/protocol/rdmtiming.ts';
import { PANAPTZ_LINE, parsePanaPtz } from '../src/protocol/panaptz.ts';
import { panaPtzState } from '../src/protocol/panaptzstate.ts';
import { PANAPTZ_REPLY_S, panaPtzTiming, panaTimingBad, panaTimingLine } from '../src/protocol/panaptztiming.ts';
import { HARMONIC_NOTE, harmonicTable, minPeriods } from '../src/analysis/harmonics.ts';
import { decodeLtc, LTC_NOTE } from '../src/analysis/ltc.ts';
import { ripple, RIPPLE_AC_HINT } from '../src/analysis/ripple.ts';
import { assess, BOARD_IDS, crc32, defaultRelease, deviceName, errCode, expectedSha, parseImage, parseShaBlock, parseUplEnd, pickAsset, runsImage, sha256Hex, updatePath, uploadLine, uploadPlan, uplError, type Release } from '../src/firmware/image.ts';
import { CHANNEL_KEY, CHANNELS, channelReleases, defaultFor, installedBuild, installRecord, KEYLESS_SINCE, keylessRelease, loadChannel, loadInstall, parseLzTag, recoveryAsset, saveChannel, saveInstall } from '../src/firmware/channels.ts';
import { allowedUrl, REPOS, repoOf, RETROGO_REPOS, retroGoRepoOf } from '../electron/firmware-repos.cjs';
import { autoPort, chooser } from '../electron/serial.cjs';
import { catQuery, dataQuery, delCmd, fileKind, fmtBytes, nextStart, parseCatalog, parseDeviceScopeCsv, parseSessionCsv, skippedName, type Catalog } from '../src/files.ts';
import { BIOS, biosCheck, CORE_MAX, CORES, coresFor, destPath, expectedCoreSha, libraryStatus, parseShaSums, retroGoImageName, romFiles, romProblems, ROM_MAX, safeGameName, loadRetroGo, parseRetroGoTag, pickBuild, retroGoBuilds, retroGoState, saveRetroGo } from '../src/games/library.ts';
import { argText, asProtocol, choiceEdits, choiceOf, choiceProtocol, DEC_CHOICES, SETUP_DEFAULTS, FIELDS, RS422_HINT, parseFieldInput, parseSetupReplies, SETUP_PRESETS, presetEdits, presetForProtocol, probeSupports, SETUP_ARGS, setupCommands, setupError, setupFromArgs, setupQueries, shownFields, validateSetup, type DecSettings } from '../src/decode/setup.ts';
import { junctionWindow, tcCelsius, tcEmf, tcOf } from '../src/thermocouple.ts';
import { chartKey, measuredAs } from '../src/dmmlog.ts';
import { addRecord, clearPersistence, colourize, newPersistence, PERSIST_COLS, PERSIST_ROWS } from '../src/persist.ts';
import { dragPatch, plotHandles } from '../src/views/plotHandles.ts';
import { wrap } from '../src/views/png.ts';
import { cellText, sweepCells, sweepCsv, zCells, zCsv } from '../src/views/bodeText.ts';
import { shownMeasPicks, stepAt, timebaseSteps, toggleMeasPick } from '../src/views/screens.ts';
import { capsModel, fwAtLeast, fwHas, genMaxHz, MODELS, ONE_INPUT, openoscCaps, probesFor, SQUARE_ONLY } from '../src/caps/openosc.ts';
// A board's record with no firmware level read: the uncapped limits (genMaxHz without dacCap).
const C = (m: 'ZT702S' | 'ZT703S' | 'ZT706S') => openoscCaps(m, undefined), G = (m: 'ZT702S' | 'ZT703S' | 'ZT706S') => C(m).gen;

// --- parseHz: k/K kilo, m milli, M mega; junk is null --------------------------------------
for (const [text, hz] of [
  ['10k', 1e4], ['10K', 1e4], ['10 kHz', 1e4], ['2.5MHz', 2.5e6], ['500 mHz', 0.5], ['1e3', 1e3],
  ['1.0000 kHz', 1e3], ['.5k', 500], ['50', 50], ['1.2.3', null], ['abc', null], ['', null], ['0', null], ['-5', null],
] as const) {
  assert.equal(parseHz(text), hz, `parseHz("${text}")`);
}

// --- parseSI: the one notation for typed numbers; unit optional, any case; m milli, M mega -----
for (const [text, unit, v] of [
  ['50us', 's', 50e-6], ['50 µs', 's', 50e-6], ['50 μs', 's', 50e-6], ['1.2ms', 's', 0.0012], ['2e-6', 's', 2e-6],
  ['1 S', 's', 1], ['5 m', 's', 0.005], ['3Ms', 's', 3e6], ['-1.5 V', 'V', -1.5], ['1G', 'Hz', 1e9], ['7 ns', 's', 7e-9],
  ['38.4k', '', 38400], ['2M', '', 2e6], ['5 Hz', 's', null], ['5 ss', 's', null], ['5 x', 's', null], ['us', 's', null], ['1e', 's', null], ['5 constructor', 's', null],
] as const) {
  assert.equal(parseSI(text, unit), v, `parseSI("${text}", ${unit})`);
}

// --- startsFreqEntry: a digit or "." typed on the Generator view goes to the frequency field;
// shortcuts (Cmd/Ctrl+1 switches browser tabs) and every other key stay where they are ------
for (const [key, mods, starts] of [
  ['0', {}, true], ['7', {}, true], ['.', {}, true],
  ['k', {}, false], ['-', {}, false], [' ', {}, false], ['Enter', {}, false], ['Tab', {}, false], ['F1', {}, false],
  ['1', { ctrlKey: true }, false], ['1', { metaKey: true }, false], ['1', { altKey: true }, false],
] as const) {
  assert.equal(startsFreqEntry({ key, ctrlKey: false, metaKey: false, altKey: false, ...mods }), starts, `startsFreqEntry("${key}", ${JSON.stringify(mods)})`);
}

// --- scaleFor: every range of the meter, unit and decimals as its screen shows them (OpenOSC
// dmm/ranges.cpp, both models) -------------------------------------------------------------
for (const [base, ranges] of [
  ['V', [[2.5, 'V', 4], [25, 'V', 3], [250, 'V', 2], [1000, 'V', 1], [750, 'V', 1], [6.6, 'V', 4], [66, 'V', 3], [660, 'V', 2]]],
  ['V', [[0.025, 'mV', 3], [0.25, 'mV', 2], [0.066, 'mV', 3], [0.66, 'mV', 2]]],
  ['A', [[2.5, 'A', 4], [10, 'A', 3], [6.6, 'A', 4], [0.025, 'mA', 3], [0.25, 'mA', 2], [0.066, 'mA', 3], [0.66, 'mA', 2]]],
  ['Ω', [[250, 'Ω', 2], [2500, 'kΩ', 4], [25e3, 'kΩ', 3], [250e3, 'kΩ', 2], [2.5e6, 'MΩ', 4], [25e6, 'MΩ', 3], [250e6, 'MΩ', 1]]],
  ['Ω', [[660, 'Ω', 2], [6600, 'kΩ', 4], [66e3, 'kΩ', 3], [660e3, 'kΩ', 2], [6.6e6, 'MΩ', 4], [66e6, 'MΩ', 3]]],
  ['F', [[9.999e-9, 'nF', 3], [99.99e-9, 'nF', 2], [999.9e-9, 'nF', 1], [9.999e-6, 'µF', 3], [99.99e-6, 'µF', 2], [999.9e-6, 'µF', 1], [9.999e-3, 'mF', 3], [99.99e-3, 'mF', 2]]],
  ['V', [[1, 'V', 4]]], // dmmScale's fallback before the ranges arrive
] as const) {
  for (const [ref, unit, dp] of ranges) {
    const s = scaleFor(ref, base);
    assert.deepEqual([s.unit, s.dp], [unit, dp], `scaleFor(${ref}, ${base})`);
    near(s.lsd, s.div * 10 ** -dp, 1e-18, `scaleFor(${ref}, ${base}).lsd`);
  }
}

// --- dmmScale: no range list (continuity, diode, Type K) → one layout, as on the meter -------
for (const [func, rangeMax, unit, dp] of [
  ['CONT', undefined, 'Ω', 2], ['DIOD', undefined, 'V', 3], ['TEMP', undefined, '°C', 1],
  ['RES', 2500, 'kΩ', 4], ['VDC', 1000, 'V', 1], ['VDC', undefined, 'V', 4],
] as const) {
  const s = dmmScale(func, rangeMax);
  assert.deepEqual([s.unit, s.dp], [unit, dp], `dmmScale(${func}, ${rangeMax})`);
  near(s.lsd, s.div * 10 ** -dp, 1e-18, `dmmScale(${func}, ${rangeMax}).lsd`);
}

assert.deepEqual([dmmScale('TEMP', undefined, true).unit, dmmScale('DIOD', undefined, true).unit], ['°F', 'V'], 'only temperature follows °F');

// --- DMM running stats: match a full rescan, counts keyed by display count -----------------
{
  const vals = [1.2344, 1.2345, 1.2345, 1.2346, 1.2345, 1.2391], lsd = 1e-4;
  let st = emptyStats();
  for (const v of vals) st = addStat(st, v, lsd);
  const mean = vals.reduce((a, b) => a + b) / vals.length;
  near(st.mean, mean, 1e-12, 'stats mean');
  near(stdDev(st), Math.sqrt(vals.reduce((a, v) => a + (v - mean) ** 2, 0) / vals.length), 1e-12, 'stats σ (population)');
  assert.deepEqual([st.n, st.min, st.max, st.counts.size], [6, 1.2344, 1.2391, 4], 'stats n/min/max/distinct');
  // 1.2345 ×3 is the centre, ±10 bins shown; 1.2391 is 46 counts out, still inside ±100.
  const bins = histogram(st.counts, lsd);
  const at = (v: number) => bins.find((b) => Math.round(b.value / lsd) === Math.round(v / lsd));
  assert.deepEqual([at(1.2345)?.count, at(1.2391)?.count, bins.reduce((a, b) => a + b.count, 0)], [3, 1, 6], 'histogram counts');
  near(bins[0].value, 1.2335, 1e-9, 'histogram left edge = centre − 10 counts');
  st = addStat(st, 1.3, lsd); // 655 counts out: an over-range edge bin, the window doesn't stretch
  const wide = histogram(st.counts, lsd);
  assert.deepEqual([wide.at(-1)?.kind, wide.at(-1)?.count, wide.length], ['over', 1, bins.length + 1], 'histogram over-range bin');
  near(wide.at(-1)!.value - wide.at(-2)!.value, lsd, 1e-12, 'over bin sits one step past the window (unique ordinal x)');
  assert.equal(histogram(new Map(), lsd, 5).length, 21, 'empty histogram frames the live value');
}

// --- dmmDiff: the 4-20 mA loop is a function of its own (CONF:LOOP, firmware 0.23.30)
{
  const base = useDev.getState().dmm;
  assert.deepEqual(dmmDiff({ ...base, func: 'MADC' }, { ...base, func: 'LOOP' }), ['CONF:LOOP']);
}

// --- 4-20 mA loop (firmware 0.23.30 current_loop.cpp; numbers from its docs/DMM_CURRENT_LOOP.md)
{
  const def: LoopSet = { preset: 1, low: 0, high: 1000, unit: 0, whole: false, zeroBased: false, sqrt: false, namur: false, scaled: false };
  const units = ['Auto', '%', '°F', '°C', 'psi', 'bar', 'Pa', 'kPa', '"WC', 'CFM', 'GPM', 'ppm', '%RH', 'Hz', 'A', 'kW'];
  const at = (ma: number | null, s: Partial<LoopSet> = {}) => loopValue(ma === null ? null : ma / 1000, { ...def, ...s });
  const pct = (ma: number, s: Partial<LoopSet> = {}) => percentText(at(ma, s).percent);
  const mapped = (ma: number, s: Partial<LoopSet> = {}) => mappedText(at(ma, s).mapped, { ...def, ...s }, units);
  const tag = (ma: number | null, s: Partial<LoopSet> = {}) => at(ma, s).tag;
  // values
  assert.equal(mapped(12), '50.0%', 'default span: 12 mA is 50.0%');
  assert.equal(pct(3.5), '-3.1%');
  assert.equal(pct(21), '106.3%');
  assert.equal(mapped(12, { low: 320, high: 2120, unit: 2 }), '122.0 °F');
  assert.equal(pct(12, { low: 320, high: 2120, unit: 2 }), '50.0%');
  assert.equal(pct(8, { sqrt: true }), '50.0%', 'square root: 8 mA is 50% flow');
  assert.equal(pct(2, { sqrt: true }), '0.0%', 'square root saturates below the span');
  assert.equal(mapped(8, { low: 1000, high: 0 }), '75.0', 'inverse loop, no unit off 0..100');
  assert.equal(mapped(12, { low: 0, high: 200000, unit: 9, whole: true }), '10000 CFM');
  assert.equal(mapped(12, { low: -400, high: 1000, unit: 3 }), '30.0 °C');
  assert.equal(mapped(12, { high: 2500 }), '125.0', 'Auto on another span: no unit');
  assert.equal(mapped(12, { high: 2000, unit: 1 }), '100.0%');
  assert.equal(mapped(12, { high: 1000, unit: 12 }), '50.0%RH', '%RH attaches like %');
  assert.equal(pct(3.995), '0.0%', 'never -0.0');
  assert.equal(mapped(3.9999, { high: 200000, unit: 9, whole: true }), '0 CFM', 'never -0');
  assert.equal(pct(0.4, { zeroBased: true }), '2.0%', '0-20 mA input');
  assert.equal(percentShown(def), false, 'Auto on 0..100: the percentage once');
  assert.equal(percentShown({ ...def, high: 2000, unit: 1 }), false, 'unit %: once');
  assert.equal(percentShown({ ...def, low: 320, high: 2120, unit: 2 }), true);
  // tags, in classify's order, bounds with its epsilon
  assert.equal(tag(12), null);
  assert.equal(tag(0.4), 'OPEN');
  assert.equal(at(0.4).percent, null, 'OPEN: no values');
  assert.equal(tag(-0.5), 'OPEN');
  assert.equal(tag(1), 'LOW', '1.0 mA is not OPEN');
  assert.equal(tag(3.8), 'LOW');
  assert.equal(tag(4), null);
  assert.equal(tag(20), null);
  assert.equal(tag(20.5), 'HIGH');
  const namur = { namur: true };
  assert.equal(tag(3, namur), 'FAULT LO');
  assert.equal(tag(3.6, namur), 'FAULT LO');
  assert.equal(tag(3.8, namur), 'LOW');
  assert.equal(tag(21, namur), 'FAULT HI');
  assert.equal(tag(21.5, namur), 'FAULT HI');
  assert.equal(tag(20.5, namur), 'HIGH');
  assert.equal(tag(-1.5, namur), 'LOW', 'reverse current is LOW before NAMUR');
  // within the meter's 1 nA tolerance a bound still counts as its own side
  assert.equal(tag(3.9999995), null);
  assert.equal(tag(20.0000005), null);
  assert.equal(tag(0.9999995), 'LOW');
  assert.equal(tag(3.6000005, namur), 'FAULT LO');
  assert.equal(tag(20.9999995, namur), 'FAULT HI');
  assert.equal(tag(0.4, { zeroBased: true, namur: true }), null, '0-20 mA skips OPEN and NAMUR');
  assert.equal(tag(null), null, 'OL / REL: no tag');
  assert.equal(at(null).mapped, null);
  // endpoints typed in units → tenths on the step, half away from zero
  assert.equal(endpointTenths(12.5, true), 130);
  assert.equal(endpointTenths(-12.5, true), -130);
  assert.equal(endpointTenths(12.35, false), 124);
  assert.equal(endpointTenths(-0.04, false), 0);
  assert.equal(endpointTenths(100000, false), 1000000);
  assert.equal(endpointTenths(200000, false), null);
  assert.equal(endpointTenths(NaN, false), null);
  // replies
  const rows = ['3,"-40..100 °C"', '-400', '1000', '3,"°C"', '0,"0.1"', '0,"4-20 mA"', '1,"Square root"', '1,"On"', '1,"Scaled"'];
  assert.deepEqual(parseLoopSet(rows), { preset: 3, low: -400, high: 1000, unit: 3, whole: false, zeroBased: false, sqrt: true, namur: true, scaled: true });
  assert.equal(parseLoopSet(rows.map((r, i) => (i === 1 ? '-113,"Undefined header"' : r))), null, 'an error is not a number');
  assert.equal(parseLoopSet(rows.map((r, i) => (i === 3 ? '-113,"Undefined header"' : r))), null, 'nor a choice');
  assert.equal(parseLoopSet(rows.slice(1)), null);
  assert.deepEqual(parseOptions(`12,2,"Custom","0..5 'WC"`), { total: 12, names: ['Custom', '0..5 "WC'] });
  assert.equal(parseOptions('-113,"Undefined header"'), null);
}

// --- dmmDiff cold junction: a value selects Manual on the meter; NONE (back to DC mV) is never sent
{
  const base = useDev.getState().dmm;
  assert.deepEqual(dmmDiff({ ...base, func: 'TEMP', cj: null }, { ...base, func: 'TEMP', cj: 21.5 }), ['SYST:DMM:TEMP:CJUN 21.5'], 'cj set');
  assert.deepEqual(dmmDiff({ ...base, func: 'TEMP', cj: 21.5 }, { ...base, func: 'TEMP', cj: null }), [], 'cj cleared sends nothing');
}

// --- 0.22 level thermocouple type: before CONF:TEMP (the first reading is of that type), never below the level
{
  const base = { ...useDev.getState().dmm, func: 'VDC' as const, tcType: null };
  assert.deepEqual(dmmDiff(base, { ...base, func: 'TEMP', tcType: 'J' }, true), ['SYST:DMM:TEMP:TYPE J', 'CONF:TEMP'], 'type, then CONF');
  assert.deepEqual(dmmDiff({ ...base, func: 'TEMP', tcType: 'J' }, { ...base, func: 'TEMP', tcType: null }, true), ['SYST:DMM:TEMP:TYPE K'], 'back to K, no CONF');
  assert.deepEqual(dmmDiff(base, { ...base, func: 'TEMP', tcType: 'J' }, false), ['CONF:TEMP'], 'below the level: never TYPE');
  assert.deepEqual(['K', 'j', ' N\n', 'X', 'NAN', undefined].map(tcOf), [null, 'J', 'N', undefined, undefined, undefined], 'TYPE? replies');
  assert.deepEqual((['K', 'B', 'J', 'T'] as const).map(junctionWindow), [null, [0, 100], [-40, 100], [-40, 100]], 'junction windows (SCPI_DESKTOP.md)');
}

// --- DMM value text: release firmware keeps the range's prefix; the 0.22 level gives each R/C value its own
// prefix as the meter's screen (display_prefix.hpp examples); dmmFormatter picks per firmware and function
{
  const t = (f: DmmFormat, v: number, sc: ReturnType<typeof scaleFor>, extra = 0) => Object.values(f(v, sc, extra)).join(' ');
  const mohm = scaleFor(6e6, 'Ω'), kohm = scaleFor(6e4, 'Ω'), mf = scaleFor(0.06, 'F'), volt = scaleFor(6, 'V');
  assert.deepEqual([t(dmmRangeText, 670000, mohm), t(dmmRangeText, 0.022, mf)], ['0.6700 MΩ', '22.00 mF'], 'release firmware: as before');
  assert.equal(t(dmmValueText, 670000, mohm), '670.0 kΩ', '0.6700 MΩ → 670.0 kΩ');
  assert.equal(t(dmmValueText, 0.022, mf), '22000 µF', 'µF is the largest');
  assert.equal(t(dmmValueText, 900, mohm), '900 Ω', 'a 100 Ω digit pads whole zeros');
  assert.equal(t(dmmValueText, 0, mohm), '0 Ω', 'zero in the digit\'s unit');
  assert.deepEqual([t(dmmValueText, -670000, mohm), t(dmmValueText, -20, mohm)], ['-670.0 kΩ', '0 Ω'], 'REL: sign by magnitude, never -0');
  assert.deepEqual([t(dmmValueText, 950, kohm), t(dmmValueText, 1020, kohm)], ['950 Ω', '1.020 kΩ'], 'statistics on one 1 Ω digit');
  assert.equal(t(dmmValueText, 9e-11, scaleFor(9.999e-9, 'F')), '90 pF', 'capacitance down to pF (1 pF digit)');
  assert.equal(t(dmmValueText, 1.2345, volt), '1.2345 V', 'not R or C: the range format');
  assert.equal(t(dmmValueText, 670000, mohm, 2), '670.000 kΩ', 'statistics extra decimals');
  assert.deepEqual(
    [dmmFormatter(true, 'RES'), dmmFormatter(true, 'CAP'), dmmFormatter(true, 'CONT'), dmmFormatter(false, 'RES'), dmmFormatter(false, 'CAP')],
    [dmmValueText, dmmValueText, dmmRangeText, dmmRangeText, dmmRangeText], 'per value only for R and C, where the device has it');
}

// --- measuredAs: the panel's type other than K is DC mV below the 0.22 level, the meter's TEMP on it; the
// other function never carries it (below the level the meter's own TEMP is type K, not the panel's J)
assert.deepEqual(
  [measuredAs('MVDC', 'J', false), measuredAs('TEMP', 'J', false), measuredAs('TEMP', 'J', true), measuredAs('MVDC', 'J', true), measuredAs('TEMP', null, true)],
  [{ func: 'TEMP', tc: 'J' }, { func: 'TEMP', tc: null }, { func: 'TEMP', tc: 'J' }, { func: 'MVDC', tc: null }, { func: 'TEMP', tc: null }],
);

// --- dB rel reference: kept on AC V <-> AC mV (both volts), cleared on any other function ---------
{
  const st = useDev.getState(), dmm = st.dmm, func = (f: typeof dmm.func) => st.set({ dmm: { ...useDev.getState().dmm, func: f } });
  func('VAC'); st.set({ dmmDbRef: 1 });
  func('MVAC');
  assert.equal(useDev.getState().dmmDbRef, 1, 'AC V to AC mV keeps the reference');
  func('VDC');
  assert.equal(useDev.getState().dmmDbRef, null, 'DC V clears the reference');
  func('VAC');
  assert.equal(useDev.getState().dmmDbRef, null, 'and it stays cleared back on AC V');
  st.set({ dmm });
}

// --- heldIdx: the point a stepped line draws under the cursor, not the nearest one ---------------
{
  const t = [0, 10, 20, 20, 30]; // 20 twice: where a gap starts (value repeated, then null)
  assert.equal(heldIdx(t, 1, 9), 0, 'just before a step: still the earlier reading');
  assert.equal(heldIdx(t, 1, 14), 1, 'after it');
  assert.equal(heldIdx(t, 2, 21), 3, 'inside a gap: its null, whichever duplicate is nearest');
  assert.equal(heldIdx(t, 3, 19), 1, 'before a gap');
  assert.equal(heldIdx(t, 4, 30), 4, 'on the last point');
  assert.equal(heldIdx(t, 0, -1), null, 'before the line starts');
  assert.equal(heldIdx(t, 4, 31), null, 'past its end');
}

// --- DMM trend zoom: inside the recording, at least 1 s, never wider than the recording -----------
{
  const first = 0, last = 100;
  assert.deepEqual(stepTrendZoom([0, 100], 'in', first, last), [25, 75], '+ halves around the centre');
  assert.deepEqual(stepTrendZoom([25, 75], 'out', first, last), [0, 100], '- doubles around the centre');
  assert.deepEqual(stepTrendZoom([0, 100], 'out', first, last), [0, 100], '- stops at the whole recording');
  assert.deepEqual(stepTrendZoom([40, 60], 'right', first, last), [50, 70], '> moves half a span later');
  assert.deepEqual(stepTrendZoom([80, 100], 'right', first, last), [80, 100], '> stops at the last reading');
  assert.deepEqual(stepTrendZoom([10, 30], 'left', first, last), [0, 20], '< stops at the first reading');
  assert.deepEqual(stepTrendZoom([50, 51], 'in', first, last), [50, 51], '+ stops at 1 s');
  assert.deepEqual(fitTrendZoom([50.4, 50.6], first, last), [50, 51], 'a 0.2 s drag widens to 1 s around its centre');
  assert.deepEqual(fitTrendZoom([99.9, 100], first, last), [99, 100], 'widened at the end: stays inside');
  assert.deepEqual(fitTrendZoom([0, 0.2], 0, 0.5), [0, 1], 'a recording under 1 s: 1 s from its first reading');
}

// --- windowExtent: what a stepped trend draws inside the window, including the value held into it ---
{
  const t = [0, 1, 2, 3], v = [5, 1, 9, 2];
  assert.deepEqual(windowExtent(t, v, 1.5, 2.5), [1, 9], 'inside, plus the one held at the left edge');
  assert.deepEqual(windowExtent(t, v, 10, 20), [2, 2], 'only a value held from before the window');
  assert.deepEqual(windowExtent(t, v, -5, 0.5), [5, 5], 'later readings are outside');
  assert.deepEqual(windowExtent([0, 1, 1], [5, 5, null], 10, 20), [Infinity, -Infinity], 'a gap holds nothing');
  assert.deepEqual(windowExtent([], [], 0, 1), [Infinity, -Infinity], 'no data');
}

// --- chartKey: the identity of readings, thermocouple type included ---
assert.equal(chartKey('TEMP', false, 'J'), chartKey('TEMP', false, 'J'), 'the same function, unit and type');
assert.notEqual(chartKey('TEMP', false, 'J'), chartKey('TEMP', false, null), 'another thermocouple type');
assert.notEqual(chartKey('TEMP', false, null), chartKey('TEMP', true, null), 'another temperature unit');

// --- fitLevels: the trend's Y span for the trigger levels with the readings ---
{
  const none: [number, number] = [Infinity, -Infinity];
  assert.equal(fitLevels([0, 1], 0.5, [], 0.01), null, 'no levels: Auto Y');
  assert.deepEqual(fitLevels(none, 0, [1], 0.01), [0, 1], 'open probes at 0 V and Start at 1 V: both');
  assert.deepEqual(fitLevels([0.2, 0.4], 0, [1, 5], 0.01), [0.2, 5], 'Stop above Start: up to the higher');
  assert.deepEqual(fitLevels([3, 4], 3.5, [2.5], 0.01), [2.5, 4], 'a level below the readings');
  assert.deepEqual(fitLevels(none, 3.3, [3.3], 0.04), [3.28, 3.32], 'a level at the reading: at least the span');
  assert.deepEqual(fitLevels(none, null, [1], 0.04), [0.98, 1.02], 'no readings at all: the level');
}

// --- bodePlan: log-spaced, both ends included ---------------------------------------------
{
  const p = bodePlan(10, 100_000, 10);
  assert.equal(p.length, 41);
  near(p[0], 10, 1e-9, 'plan start');
  near(p.at(-1)!, 100_000, 1e-6, 'plan stop');
  near(p[10], 100, 1e-9, 'plan one decade in');
}

// --- bodeRangeError: from 1 Hz, Start under Stop, Stop at least 1 % above ------------------
{
  assert.equal(bodeRangeError(25, 150_000), null, 'a typical custom range');
  assert.equal(bodeRangeError(39_000, 42_000), null, 'a narrow span around a resonance');
  assert.equal(bodeRangeError(1, 1.01), null, 'exactly 1 % from the floor');
  assert.match(bodeRangeError(0.5, 1000)!, /below 1/, 'under 1 Hz');
  assert.match(bodeRangeError(5000, 1000)!, /must be below Stop/, 'Start above Stop');
  assert.match(bodeRangeError(1000, 1000)!, /must be below Stop/, 'Start equal to Stop');
  assert.match(bodeRangeError(40_000, 40_300)!, /1 % above Start: 40\.400 kHz/, 'under 1 %');
}

// --- WAV:TONE? (bve#614): the meter's reply, its gate and the range it asks for -----------------------
{
  // replies from a ZT703S on 0.23.31 (RC band-pass, owner bench 0.50.0)
  const ok = parseTone('17356,-2.36807156e+1,-7.99584427e+1,3.77423239e+0,0,4.42587398e+1,2.20449941e+1')!;
  assert.deepEqual([ok.seq, +ok.db.toFixed(3), +ok.ph.toFixed(3), ok.flags], [17356, -23.681, -79.958, 0]);
  const weak = parseTone('17278,-5.45240517e+1,NAN,3.74683881e+0,8,4.5787028e+1,2.70682424e+1')!;
  assert.ok(weak.flags === 8 && Number.isNaN(weak.ph) && Number.isFinite(weak.db), 'flag 8: gain kept, phase NAN');
  assert.equal(parseTone('NAN'), null, 'no record in time: not a reply');
  // 25 codes a division at 1 V/div: 12.5 codes peak = 1 div p-p, under 1.5 → one range finer; flag 2 → coarser
  const tone = { seq: 1, db: -6, ph: -45, flags: 0, peaks: [50, 12.5] };
  assert.deepEqual(rerange(toneSpans(tone, [1, 1], 25), [1, 1], [1, 1]), [1, 0.5]);
  assert.deepEqual(rerange(toneSpans({ ...tone, flags: 2, peaks: [50, 125] }, [1, 1], 25), [1, 1], [1, 1]), [1, 2], 'CH2 clip flag');
  assert.deepEqual(rerange(toneSpans({ ...tone, peaks: [NaN, NaN] }, [1, 1], 25), [1, 1], [1, 1]), [1, 1], 'no peaks: no range change');
  // the tone estimate follows the bench (USB 1 Hz 17.7 s, 13 Hz 1.72 s) and is shorter than the record reads'
  near(bodeEta([1], { ...C('ZT703S'), tone: true }, 'usb'), 17.7, 0.5, '1 Hz tone point');
  near(bodeEta([13], { ...C('ZT703S'), tone: true }, 'usb'), 1.72, 0.1, '13 Hz tone point');
  const low = bodePlan(1, 100_000, 10);
  assert.ok(bodeEta(low, { ...C('ZT703S'), tone: true }, 'usb') < bodeEta(low, C('ZT703S')), 'tone sweep estimated faster than records');
  near(bodeEta(bodePlan(100, 223_214, 50), { ...C('ZT703S'), tone: true }, 'usb'), 45, 45 * 0.3, 'owner bench: 100 Hz–223 kHz at 50 a decade took ~45 s');
}

// --- bodeSweepPlan: Custom spreads a total, Presets keep points a decade, Stop capped -------
{
  const b = { start: 38_000, stop: 76_000, custom: false, ppd: 50, count: 100 };
  assert.equal(bodeSweepPlan(b, 223_214).length, 16, '38–76 kHz at 50 a decade: the 16 points reported');
  const c = bodeSweepPlan({ ...b, custom: true }, 223_214);
  assert.equal(c.length, 100, 'Custom: the total asked for');
  near(c[0], 38_000, 1e-9, 'custom start');
  near(c.at(-1)!, 76_000, 1e-6, 'custom stop');
  near(bodeSweepPlan({ ...b, custom: true }, 50_000).at(-1)!, 50_000, 1e-6, 'Stop capped at the ceiling');
}

const frame = (ch: 0 | 1, n: number, xinc: number, fn: (t: number) => number): Frame =>
  ({ ch, seq: 1, xinc, xorig: -n * xinc * 0.3, volts: Float32Array.from({ length: n }, (_, i) => fn(-n * xinc * 0.3 + i * xinc)) });

// --- bodeEta: from each point's record, so slow points dominate --------------------------
{
  const low = bodePlan(1, 100_000, 10), eta = bodeEta(low, C('ZT703S')), slow = bodeEta(low.filter((f) => f < 10), C('ZT703S'));
  assert.ok(slow > eta / 2, `points below 10 Hz dominate: ${slow} of ${eta} s`);
  assert.ok(bodeEta(bodePlan(1000, 100_000, 10), C('ZT703S')) < 120, 'a 1 kHz–100 kHz sweep stays under 2 min');
  assert.ok(bodeEta([1000], C('ZT706S')) > bodeEta([1000], C('ZT703S')), 'ZT706S waits for its module');
  // Wi-Fi, 0.22.20, ZT703S (2048-sample points): measured sweeps within 15 %.
  const wifi = (plan: number[], s: number, what: string) => near(bodeEta(plan, C('ZT703S'), 'wifi') / s, 1, 0.15, `Wi-Fi ETA, ${what} (${s} s)`);
  wifi(bodeSweepPlan({ start: 100, stop: 223_214, custom: false, ppd: 50, count: 0 }, 223_214), 49, '100 Hz–223 kHz, 50 a decade');
  wifi(bodeSweepPlan({ start: 10, stop: 223_214, custom: false, ppd: 10, count: 0 }, 223_214), 19.2, '10 Hz–223 kHz, 10 a decade');
  wifi([1, 2, 4, 8], 34.4, '1, 2, 4, 8 Hz');
  wifi(bodeSweepPlan({ start: 30_000, stop: 66_000, custom: true, ppd: 10, count: 50 }, 223_214), 14.8, '30–66 kHz, 50 points');
  assert.equal(bodeEta([1000], C('ZT703S'), 'ble'), bodeEta([1000], C('ZT703S'), 'wifi'), 'Bluetooth as Wi-Fi');
}

// --- bodeSlow: the plan's 10 Hz point is slow, the next ones up aren't -------------------
{
  const p10 = bodePlan(1, 100_000, 10), p50 = bodePlan(1, 100_000, 50);
  assert.ok(p10[10] > 10 && bodeSlow(p10[10]), `the 10 Hz point (${p10[10]}) is slow`);
  assert.ok(!bodeSlow(p10[11]) && !bodeSlow(p50[51]), `${p10[11]} and ${p50[51]} Hz are not slow`);
  assert.ok(bodeSlow(1), '1 Hz is slow');
}

// --- bodeResults: the meter's rules, on responses whose answers are known in closed form ----
{
  const wrap = (d: number) => d - 360 * Math.ceil((d - 180) / 360);
  // Points as the sweep stores them: phase wrapped to (-180, 180].
  const sweep = (fs: number[], db: (f: number) => number, ph: (f: number) => number) => fs.map((f) => ({ f, db: db(f), ph: wrap(ph(f)) }));
  const deg = (r: number) => (r * 180) / Math.PI;
  const p10 = bodePlan(10, 100_000, 10);
  const lp = (fc: number, k = 0) => sweep(p10, (f) => k - 10 * Math.log10(1 + (f / fc) ** 2), (f) => -deg(Math.atan(f / fc)));
  const off = (want: number) => (got: number | null) => Math.abs((got ?? NaN) / want - 1);
  const rcDb0 = (f: number) => -10 * Math.log10(1 + (f / 1000) ** 2);

  const rc = bodeResults(lp(1000));
  assert.equal(rc.centre?.f, 10, 'low-pass: the peak is the first point');
  assert.ok(off(1000)(rc.f2) < 0.02, `low-pass f2 ${rc.f2}`);
  assert.ok(rc.f1 === null && rc.bw === null && rc.gm === null && rc.pm === null, 'low-pass: no f1, bandwidth or margins');

  const gain = bodeResults(lp(1000, 20));
  assert.ok(off(1000)(gain.f2) < 0.02, `+20 dB low-pass: f2 at +17 dB, got ${gain.f2}`);

  const hp = bodeResults(sweep(p10, (f) => 10 * Math.log10((f / 1000) ** 2 / (1 + (f / 1000) ** 2)), (f) => 90 - deg(Math.atan(f / 1000))));
  assert.ok(off(1000)(hp.f1) < 0.02 && hp.f2 === null && hp.bw === null, `high-pass f1 ${hp.f1}, f2 ${hp.f2}`);

  // Second order, Q = 1 at 1 kHz: the band-pass's 3 dB points and the notch's are the same pair.
  const x = (f: number) => f / 1000, edge = Math.sqrt(1.25);
  const bp = bodeResults(sweep(p10, (f) => 6 - 10 * Math.log10(1 + ((1 - x(f) ** 2) / x(f)) ** 2), (f) => 90 - deg(Math.atan2(x(f), 1 - x(f) ** 2))));
  assert.ok(off(1000 * (edge - 0.5))(bp.f1) < 0.03 && off(1000 * (edge + 0.5))(bp.f2) < 0.03, `band-pass f1 ${bp.f1}, f2 ${bp.f2}`);
  assert.ok(bp.centre?.notch === false && off(1000)(bp.bw) < 0.03, `band-pass bandwidth ${bp.bw}`);

  const nx = (f: number) => f / 1100; // off the plan's grid, so no point sits in the null
  const notch = bodeResults(sweep(p10, (f) => 20 * Math.log10(Math.abs(1 - nx(f) ** 2) / Math.hypot(1 - nx(f) ** 2, nx(f))), () => 0));
  assert.ok(notch.centre?.notch && off(1100 * (edge - 0.5))(notch.f1) < 0.03 && off(1100 * (edge + 0.5))(notch.f2) < 0.03, `notch ${JSON.stringify(notch)}`);

  // Swept from inside the skirts (bench CSV, 15–40 kHz): neither end is a passband, so no f1/f2 under them.
  const skirts = bodeResults(sweep(bodePlan(15_000, 40_000, 115), (f) => 20 * Math.log10(Math.abs(1 - (f / 27_000) ** 2) / Math.hypot(1 - (f / 27_000) ** 2, f / 27_000 / 2)), () => 0));
  assert.ok(skirts.centre?.notch && skirts.f1 === null && skirts.f2 === null && skirts.ref.join() === 'start,stop', `notch inside its skirts ${JSON.stringify(skirts)}`);
  const inside = bodeResults(sweep(p10, (f) => 20 * Math.log10(Math.abs(1 - nx(f) ** 2) / Math.hypot(1 - nx(f) ** 2, nx(f))), () => 0).filter((p) => p.f > 700));
  assert.ok(inside.ref.join() === 'start,notch' && inside.f1 === null && off(1100 * (edge + 0.5))(inside.f2) < 0.03, `notch swept from its slope ${JSON.stringify(inside)}`);

  const dip = bodeResults([0, 0, -4, 0, 0].map((db, i) => ({ f: 10 ** (i + 1), db, ph: 0 })));
  assert.ok(dip.centre && !dip.centre.notch && dip.centre.f === 10, 'a 4 dB dip in a passband is not a notch');

  const above = lp(1000).filter((p) => p.f > 2000), part = bodeResults(above);
  assert.ok(part.centre?.f === above[0].f && part.f1 === null, 'partial sweep above the corner: peak at its first point, no f1');
  // Started on the slope, the highest point is no passband: 3 dB under it would be the −6 dB point (1.72 kHz here).
  for (const start of [300, 1000, 2000]) {
    const r = bodeResults(sweep(bodePlan(start, 100_000, 10), rcDb0, () => 0));
    assert.ok(r.ref[0] === 'start' && r.f2 === null && r.bw === null, `low-pass swept from ${start} Hz: no f2, got ${JSON.stringify(r)}`);
  }
  assert.equal(bodeResults(sweep(bodePlan(100, 100_000, 10), rcDb0, () => 0)).ref[0], 'passband', 'a decade under the corner is flat enough');
  const hpLate = bodeResults(sweep(bodePlan(10, 1000, 10), (f) => 10 * Math.log10((f / 1000) ** 2 / (1 + (f / 1000) ** 2)), () => 0));
  assert.ok(hpLate.ref[0] === 'stop' && hpLate.f1 === null, `high-pass swept up to its corner: no f1, got ${JSON.stringify(hpLate)}`);

  // 4 / (1 + j f/100)^3: phase −180° at √3·100 Hz with |H| = 0.5 (GM 6.02 dB); 0 dB at x = √(4^(2/3) − 1).
  const p20 = bodePlan(10, 100_000, 20), xg = Math.sqrt(4 ** (2 / 3) - 1);
  const ol = bodeResults(sweep(p20, (f) => 20 * Math.log10(4) - 30 * Math.log10(1 + (f / 100) ** 2), (f) => -3 * deg(Math.atan(f / 100))));
  near(ol.gm!.v, 20 * Math.log10(2), 0.5, 'open loop gain margin');
  assert.ok(off(100 * Math.sqrt(3))(ol.gm!.f) < 0.03, `gain margin at ${ol.gm!.f}`);
  near(ol.pm!.v, 180 - 3 * deg(Math.atan(xg)), 1, 'open loop phase margin');
  assert.ok(off(100 * xg)(ol.pm!.f) < 0.03, `phase margin at ${ol.pm!.f}`);

  // Q = 2 at 1 kHz, peaking 6 dB: the −3 dB point is under the passband (DC) gain, where
  // x⁴ + (1/Q² − 2)x² − 1 = 0, not under the peak (which the meter uses: 22 % low).
  const q2 = (f: number) => 1 - (f / 1000) ** 2, s2 = (f: number) => f / 2000, bq = 1 / 4 - 2;
  const xc = Math.sqrt((-bq + Math.sqrt(bq * bq + 4)) / 2);
  const plp = bodeResults(sweep(p10, (f) => -10 * Math.log10(q2(f) ** 2 + s2(f) ** 2), (f) => -deg(Math.atan2(s2(f), q2(f)))));
  assert.ok(plp.ref[0] === 'passband' && off(1000 * xc)(plp.f2) < 0.02 && plp.f1 === null && plp.bw === null, `peaked low-pass ${JSON.stringify(plp)}`);
  const php = bodeResults(sweep(p10, (f) => 40 * Math.log10(f / 1000) - 10 * Math.log10(q2(f) ** 2 + s2(f) ** 2), (f) => 180 - deg(Math.atan2(s2(f), q2(f)))));
  assert.ok(off(1000 / xc)(php.f1) < 0.02 && php.f2 === null, `peaked high-pass f1 ${php.f1}`);

  // A stopband flattening into the noise floor is no passband: deeper than 20 dB under the peak.
  const floor = (pts: { f: number; db: number; ph: number }[]) => pts.map((p) => ({ ...p, db: Math.max(p.db, -50) }));
  const lpFloor = bodeResults(floor(sweep(bodePlan(10, 1e6, 10), (f) => -10 * Math.log10(1 + (f / 1000) ** 2), () => 0)));
  assert.ok(lpFloor.ref[0] === 'passband' && off(1000)(lpFloor.f2) < 0.02, `low-pass into the floor: f2 ${lpFloor.f2}`);
  const bpFloor = bodeResults(floor(sweep(bodePlan(0.01, 1e8, 10), (f) => -10 * Math.log10(1 + ((1 - x(f) ** 2) / x(f)) ** 2), () => 0)));
  assert.ok(bpFloor.ref[0] === 'peak' && off(1000 * (edge - 0.5))(bpFloor.f1) < 0.03 && off(1000 * (edge + 0.5))(bpFloor.f2) < 0.03, `band-pass into the floor ${JSON.stringify(bpFloor)}`);

  // Roll-off: the slope over the last decade swept, not over the last few points.
  const rcDb = (f: number) => -10 * Math.log10(1 + (f / 1000) ** 2);
  near(bodeResults(lp(1000)).slope!, rcDb(100_000) - rcDb(10_000), 0.05, 'roll-off to 100 kHz');
  near(bodeResults(sweep(bodePlan(10, 2000, 10), rcDb, () => 0)).slope!, rcDb(2000) - rcDb(200), 0.05, 'roll-off ending at 2 kHz');
}

// --- impedance: Z = R·H/(1 − H) recovers a known part; series model, the reliable range, the resonance -----
{
  // The point the sweep would store for part Z (re + j·im) behind R: H = Z / (R + Z).
  const pt = (f: number, re: number, im: number, r: number) => {
    const dr = r + re, d2 = dr * dr + im * im, hr = (re * dr + im * im) / d2, hi = (im * dr - re * im) / d2;
    return { f, db: 20 * Math.log10(Math.hypot(hr, hi)), ph: (Math.atan2(hi, hr) * 180) / Math.PI };
  };
  const w = (f: number) => 2 * Math.PI * f;
  const c1 = impedance(pt(1592, 0, -1 / (w(1592) * 1e-6), 100), 100);
  near(c1.z, 100, 0.1, '1 µF at 1592 Hz: |Z|');
  near(c1.th, -90, 0.01, '1 µF: phase');
  near(c1.c, 1e-6, 1e-9, '1 µF: C');
  assert.ok(Number.isNaN(c1.l) && c1.ok, '1 µF: no L, reliable');
  const esr = impedance(pt(1592, 0.5, -100, 100), 100);
  near(esr.rs, 0.5, 1e-6, 'ESR 0.5 Ω');
  near(1 / esr.q, 0.005, 1e-6, 'D 0.005');
  const ind = impedance(pt(10_000, 2, w(10_000) * 1e-3, 10), 10);
  near(ind.l, 1e-3, 1e-7, '1 mH at 10 kHz: L');
  near(ind.q, (w(10_000) * 1e-3) / 2, 0.01, '1 mH + 2 Ω: Q');
  assert.ok(Number.isNaN(ind.c), 'inductive: no C');
  const res = impedance(pt(1000, 100, 0, 100), 100);
  assert.ok(Math.abs(res.z - 100) < 1e-6 && Math.abs(res.th) < 1e-6, `100 Ω behind 100 Ω: ${res.z} Ω ${res.th}°`);
  assert.equal(impedance(pt(1000, 10_000, 0, 10), 10).ok, false, '10 kΩ behind 10 Ω: over 10 R, unreliable');
  assert.equal(impedance({ f: 1000, db: -45, ph: 0 }, 100).ok, false, 'a −45 dB point is unreliable');
  // Series RLC: 1 µF, 1 mH, 0.3 Ω → 5033 Hz, |Z| = 0.3 Ω there.
  const fs = bodePlan(100, 100_000, 50), zs = fs.map((f) => impedance(pt(f, 0.3, w(f) * 1e-3 - 1 / (w(f) * 1e-6), 10), 10));
  const sr = zResonance(zs), f0 = 1 / (2 * Math.PI * Math.sqrt(1e-9));
  assert.ok(sr && Math.abs(sr.f / f0 - 1) < 0.01, `series RLC resonance ${sr?.f} vs ${f0}`);
  assert.ok(sr && Math.abs(sr.z - 0.3) < 1e-3, `|Z| at resonance is R (${sr?.z})`);
  assert.equal(zResonance(fs.map((f) => impedance(pt(f, 0.1, -1 / (w(f) * 1e-6), 100), 100))), null, 'a capacitor alone: no crossing');
  const at = (f: number, x: number) => ({ f, x, rs: 2 }) as ZPt;
  assert.deepEqual(zResonance([at(1e3, -1), at(2e3, 0)]), { f: 2e3, z: 2 }, 'X = 0 on the last point is the resonance');

  // Loss floor |x|·(tan 1° + 2 %·|x|/r): good L, unresolvable ESR, a point still `ok`.
  const coil = impedance(pt(10_000, -1, 371, 371), 371);
  assert.ok(coil.ok && !coil.lossOk, 'coil behind 371 Ω: reliable |Z|, loss under the floor');
  near(coil.floor, 13.9, 0.05, 'coil behind 371 Ω: floor');
  const far = impedance(pt(10_000, 40, 371, 10), 10);
  assert.ok(!far.lossOk, '40 Ω ESR read behind 10 Ω: under the floor');
  near(far.floor, 282, 0.5, 'coil behind 10 Ω: floor');
  const cap = impedance(pt(1592, 5, -100, 100), 100);
  assert.ok(cap.lossOk, '5 − j100 behind 100 Ω: loss resolved');
  near(cap.floor, 3.75, 0.01, '5 − j100 behind 100 Ω: floor');
  // The bound holds inside the window: at 5 R, CH2 0.16 dB low and 1° late move a 2 Ω ESR by less than the floor
  // (at the 10 R edge, both errors at their worst, it is ~at the floor: an "about", not a guarantee).
  const p0 = pt(10_000, 2, 500, 100), skewed = impedance({ ...p0, db: p0.db - 0.16, ph: p0.ph - 1 }, 100);
  assert.ok(skewed.ok && Math.abs(skewed.rs - 2) > 10 && Math.abs(skewed.rs - 2) < skewed.floor, `5 R, 0.16 dB + 1°: rs ${skewed.rs} within floor ${skewed.floor}`);
  // Past the window the floor fails (2 % low at 37 R: ESR 2 → ~174 Ω, floor ~113 Ω), so the point claims no loss.
  const p1 = pt(10_000, 2, 371, 10), past = impedance({ ...p1, db: p1.db + 20 * Math.log10(0.98) }, 10);
  assert.ok(past.rs > past.floor && !past.lossOk, `37 R: rs ${past.rs} over floor ${past.floor}, yet no loss claimed`);

  // rHint: split past the 1000× window, else the median moved so every point is ok, only when r is off.
  const zl = (...z: number[]) => z.map((v) => ({ z: v }) as ZPt);
  assert.deepEqual(rHint([impedance(pt(1000, 10_000, 0, 10), 10)], 10), { r: 10_000 }, '10 kΩ behind 10 Ω: try 10 kΩ');
  assert.deepEqual(rHint(zl(10, 1e3, 1e5), 100), { split: true }, '10 Ω…100 kΩ: split');
  assert.deepEqual(rHint(zl(10, 180, 3200), 10), { r: 320 }, 'median 180 moved up to 3.2k/10');
  assert.deepEqual(rHint(zl(240, 240, 240), 30), { r: 240 }, 'all ok at 8 R: try 240 Ω');
  assert.equal(rHint(zl(50, 120, 300), 100), null, 'R near |Z|: no hint');
  assert.equal(rHint([], 100), null, 'nothing swept: no hint');
}

// --- bodeTone: −6 dB / −45° with DC, non-whole periods, generator 0.1 % off the request ----
{
  const req = 37, f = req * 1.001, w = 2 * Math.PI * f, n = 20_000, xinc = 2.5e-5; // 18.5 periods
  const inp = frame(0, n, xinc, (t) => 1.0 * Math.cos(w * t) + 0.2);
  const out = frame(1, n, xinc, (t) => 0.5 * Math.cos(w * t - Math.PI / 4) - 0.1);
  const r = bodeTone(inp, out, req);
  near(r.db, 20 * Math.log10(0.5), 0.05, 'tone gain dB');
  near(r.ph, -45, 0.2, 'tone phase deg');
  near(r.f, f, f * 1e-4, 'tone frequency is the played one');
  near(bodeTone(out, inp, req).ph, 45, 0.2, 'tone phase sign flips');
  // 8-bit samples (25 codes/div at 1 V/div) with ±0.5 code of noise before rounding.
  let seed = 1;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31) - 0.5;
  const q = (x: number) => Math.round(x / 0.04 + rnd()) * 0.04;
  const qi = frame(0, n, xinc, (t) => q(1.0 * Math.cos(w * t) + 0.2)), qo = frame(1, n, xinc, (t) => q(0.5 * Math.cos(w * t - Math.PI / 4) - 0.1));
  const rq = bodeTone(qi, qo, req);
  near(rq.db, 20 * Math.log10(0.5), 0.1, 'quantised tone gain dB');
  near(rq.ph, -45, 0.5, 'quantised tone phase deg');
}

// --- unwrapPhase: no step over 180° between neighbours ------------------------------------
assert.deepEqual(unwrapPhase([-170, 175, 160]), [-170, -185, -200]);
assert.deepEqual(unwrapPhase([10, -20, -90, -150]), [10, -20, -90, -150]);
assert.deepEqual(unwrapPhase([170, -170]), [170, 190]);
assert.deepEqual(unwrapPhase([]), []);
assert.deepEqual(unwrapPhase([42]), [42]);

// --- spanAtLeast: Bode and DMM axes never magnify noise, never cut data --------------------------
{
  const [lo, hi] = spanAtLeast(-0.12, -0.03, 6);
  assert.ok(hi - lo >= 6 - 1e-9 && lo <= -0.12 && hi >= -0.03, `flat gain axis ${lo}…${hi}`);
  assert.deepEqual(spanAtLeast(-40, 0, 6), [-40, 0]);
  assert.deepEqual(spanAtLeast(Number.NaN, Number.NaN, 90), [-45, 45]);
}

// --- measure: 1 kHz square, 30 % duty, 0…3.3 V --------------------------------------------
{
  const sq = frame(0, 4096, 1e-6, (t) => (((t * 1000) % 1 + 1) % 1 < 0.3 ? 3.3 : 0));
  const m = measure(sq);
  near(m.freq, 1000, 10, 'square freq');
  near(m.duty, 30, 1, 'square duty');
  near(m.vpp, 3.3, 1e-6, 'square vpp');
  near(m.mean, 0.99, 0.05, 'square mean');
  near(m.max, 3.3, 1e-6, 'square max');
  near(m.acRms, 3.3 * Math.sqrt(0.3 * 0.7), 0.05, 'square AC RMS');
  near(m.edges, 4, 0, 'square rising edges (4 periods)');

  // A 4-sample ramp off the sample grid: 10–90 % is 3.2 samples. Whole samples read 5.
  const ramp = frame(0, 400, 1, (t) => Math.min(1, Math.max(0, (t - 0.5) / 4)));
  near(measure(ramp).rise, 3.2, 0.25, 'rise time interpolated between samples');
}

// --- measure: pulse widths at 50 %, interpolated, complete pulses only, noise is not a pulse --------
{
  const at = (vals: number[], yinc?: number): Frame =>
    ({ ch: 0, seq: 1, xinc: 1e-6, xorig: 0, volts: Float32Array.from(vals), ...(yinc ? { scale: { yinc, zero: 0, yref: 128 } } : {}) });
  const clamp = (x: number) => Math.min(1, Math.max(0, x));
  const len = (n: number, fn: (i: number) => number) => Array.from({ length: n }, (_, i) => fn(i));
  // 4-sample ramps off the grid: 50 % at 50.3 and 120.7, so 70.4 samples high.
  const pulse = len(200, (i) => clamp((i - 48.3) / 4) - clamp((i - 118.7) / 4));
  let m = measure(at(pulse));
  near(m.pwid / 1e-6, 70.4, 0.01, '+Width of one pulse, crossings interpolated');
  near(m.pt, 1e-6, 0, 'time per point of the measured frame, for the "≈" mark');
  assert.ok(Number.isNaN(m.nwid), `−Width with no complete low pulse: ${m.nwid}`);
  m = measure(at(pulse.map((v) => 1 - v)));
  near(m.nwid / 1e-6, 70.4, 0.01, '−Width of one low pulse');
  assert.ok(Number.isNaN(m.pwid), `+Width with no complete high pulse: ${m.pwid}`);
  // Cut by the screen edge: high from the start, or still high at the end.
  for (const cut of [len(200, (i) => (i < 60 ? 1 : 0)), len(200, (i) => (i >= 150 ? 1 : 0))]) {
    m = measure(at(cut));
    assert.ok(Number.isNaN(m.pwid) && Number.isNaN(m.nwid), `a cut pulse is not measured: ${m.pwid}, ${m.nwid}`);
  }
  // PWM, high 20, 30, 40 samples, low 30 between: means 30 and 30.
  const highs = [[20, 40], [70, 100], [130, 170]];
  m = measure(at(len(200, (i) => (highs.some(([r, f]) => i >= r && i < f) ? 1 : 0))));
  near(m.pwid / 1e-6, 30, 0.01, '+Width mean over three pulses');
  near(m.nwid / 1e-6, 30, 0.01, '−Width mean over the two complete low pulses');
  m = measure(at(len(200, () => 0.5)));
  assert.ok(Number.isNaN(m.pwid) && Number.isNaN(m.nwid), 'flat trace has no widths');
  // ±3 counts of noise (yinc 10 mV) spans 6 counts: under the 12-count guard. A 32-count (1 div) pulse with
  // the same noise is measured.
  const noise = (i: number) => (((i * 7919) % 7) - 3) * 0.01;
  m = measure(at(len(200, (i) => 0.5 + noise(i)), 0.01));
  assert.ok(Number.isNaN(m.pwid) && Number.isNaN(m.nwid), `noise read as pulses: ${m.pwid}, ${m.nwid}`);
  m = measure(at(len(200, (i) => (i >= 50 && i < 100 ? 0.32 : 0) + noise(i)), 0.01));
  near(m.pwid / 1e-6, 50, 1, '+Width of a 1-div pulse in noise');
  // PEAK columns: one holding an edge reads 50 % of the real envelope wherever the edge is. A pulse inside
  // two columns (no column wholly high) is narrower than the trace can show: "—", not two columns (bench:
  // 93.5 µs read ≈ 417 µs at 10 ms/div). One with whole high columns is still measured.
  const peakAt = (cols: (0 | 0.5 | 1)[]): Frame => {
    const lo = Float32Array.from(cols, (c) => (c === 1 ? 3.1 : -0.2)), hi = Float32Array.from(cols, (c) => (c ? 3.1 : -0.2));
    return { ch: 0, seq: 1, xinc: 1e-6, xorig: 0, volts: lo.map((l, i) => (l + hi[i]) / 2), lo, hi, scale: { yinc: 0.0375, zero: 0, yref: 128 } };
  };
  const cols = (edge: number[], full: number[]) => len(100, (i) => (full.includes(i) ? 1 : edge.includes(i) ? 0.5 : 0));
  m = measure(peakAt(cols([50, 51], [])));
  assert.ok(Number.isNaN(m.pwid), `a pulse narrower than a column is not measured: ${m.pwid}`);
  m = measure(peakAt(cols([39, 61], len(21, (i) => 40 + i))));
  near(m.pwid / 1e-6, 22, 1, '+Width of a PEAK pulse with whole high columns');
}

// --- measureWithMarks: markers where the readout was measured, on the frame's time axis ------------------
{
  // Rise: a 4-sample ramp from sample 10, xorig 5 s: 10 % at 10.4, 90 % at 13.6; the markers' distance is the readout.
  const ramp: Frame = { ch: 0, seq: 1, xinc: 1, xorig: 5, volts: Float32Array.from({ length: 400 }, (_, i) => Math.min(1, Math.max(0, (i - 10) / 4))) };
  const { meas, marks } = measureWithMarks(ramp), r = marks.rise!;
  near(r.t1 - r.t0, meas.rise, 1e-9, 'rise markers span the rise time');
  near(r.t0, 5 + 10.4, 1e-6, "10 % crossing on the frame's time axis");
  assert.deepEqual([+r.v0.toFixed(6), +r.v1.toFixed(6)], [0.1, 0.9], 'rise marker levels 10/90 %');
  // Widths: a pulse cut by the left edge, then high 20, 30, 40 samples: the markers bracket the first complete one.
  const highs = [[0, 10], [40, 60], [90, 120], [150, 190]];
  const pwm: Frame = { ch: 0, seq: 1, xinc: 1e-6, xorig: 0, volts: Float32Array.from({ length: 200 }, (_, i) => (highs.some(([a, b]) => i >= a && i < b) ? 1 : 0)) };
  const w = measureWithMarks(pwm).marks;
  near(w.pwid!.t0 / 1e-6, 39.5, 1e-6, '+Width markers start at the first complete pulse, not the cut one');
  near((w.pwid!.t1 - w.pwid!.t0) / 1e-6, 20, 1e-6, '+Width markers span that one pulse');
  near(w.nwid!.t0 / 1e-6, 9.5, 1e-6, '−Width markers at the first complete low pulse');
  near(w.pwid!.v0, 0.5, 1e-6, 'width markers at 50 %');
  const flat = measureWithMarks({ ch: 0, seq: 1, xinc: 1, xorig: 0, volts: new Float32Array(100).fill(0.5) }).marks;
  assert.deepEqual(flat, { rise: null, pwid: null, nwid: null }, 'a flat trace has no markers');
  // PEAK: the markers come from the same midpoints the width does.
  const cols = Array.from({ length: 100 }, (_, i) => (i > 39 && i < 61 ? 1 : i === 39 || i === 61 ? 0.5 : 0));
  const lo = Float32Array.from(cols, (c) => (c === 1 ? 3.1 : -0.2)), hi = Float32Array.from(cols, (c) => (c ? 3.1 : -0.2));
  const peak = measureWithMarks({ ch: 0, seq: 1, xinc: 1e-6, xorig: 0, volts: lo.map((l, i) => (l + hi[i]) / 2), lo, hi, scale: { yinc: 0.0375, zero: 0, yref: 128 } });
  near(peak.marks.pwid!.t1 - peak.marks.pwid!.t0, peak.meas.pwid, 1e-12, 'PEAK: one pulse, markers span the readout');
  assert.deepEqual(['rise', 'vpp', 'amp', 'mean', 'freq', 'period', 'duty', 'acRms', 'edges', 'phase'].map(hasMarks), [true, true, true, true, false, false, false, false, false, false], 'readouts with markers');
}

// --- scopeMark: the focused readout is dropped when its readout or its trace goes, and stays dropped -------
{
  const st0 = useDev.getState(), on = (c: boolean) => st0.scope.ch.map((ch, i) => (i ? ch : { ...ch, on: c }));
  const ch = (c: boolean) => useDev.setState({ scope: { ...useDev.getState().scope, ch: on(c) as typeof st0.scope.ch } });
  ch(true);
  useDev.setState({ scopeMeas: ['0:rise', '0:vpp'], scopeMark: '0:rise' });
  assert.equal(useDev.getState().scopeMark, '0:rise', 'a chosen readout of a shown channel stays focused');
  useDev.setState({ scopeMeas: ['0:vpp'] });
  assert.equal(useDev.getState().scopeMark, null, 'removed in Measure: focus dropped');
  useDev.setState({ scopeMeas: ['0:rise', '0:vpp'] });
  assert.equal(useDev.getState().scopeMark, null, 'chosen again: the markers do not come back unasked');
  useDev.setState({ scopeMark: '0:vpp' });
  ch(false);
  assert.equal(useDev.getState().scopeMark, null, 'channel off: focus dropped');
  useDev.setState({ scopeMeas: ['2:vpp'], scopeMark: '2:vpp', math: { ...st0.math, op: 'OFF' } });
  assert.equal(useDev.getState().scopeMark, null, 'MATH not shown: focus dropped');
  useDev.setState({ scope: st0.scope, scopeMeas: st0.scopeMeas, math: st0.math, scopeMark: null });
}

// --- phaseDelay: CH2 vs CH1 at rising 50 % crossings; phase as Bode (lag negative), delay in time order ------
{
  const T = 1e-3, sine = (deg: number) => (t: number) => Math.sin(2 * Math.PI * (t / T) + (deg * Math.PI) / 180);
  const pair = (deg: number) => phaseDelay(frame(0, 4096, 1e-6, sine(0)), frame(1, 4096, 1e-6, sine(deg)));
  let r = pair(-45);
  near(r.phase, -45, 0.5, 'CH2 lagging 45°: phase −45 (as Bode)');
  near(r.delay / T, 1 / 8, 0.002, 'CH2 lagging 45°: delay +T/8');
  r = pair(30);
  near(r.phase, 30, 0.5, 'CH2 leading 30°: phase +30');
  near(r.delay / T, -1 / 12, 0.002, 'CH2 leading 30°: delay −T/12');
  near(pair(-270).phase, 90, 0.5, 'a 270° lag reads +90°');
  r = phaseDelay(frame(0, 4096, 1e-6, sine(0)), { ...frame(1, 4096, 1e-6, sine(-45)), seq: 2 });
  assert.ok(Number.isNaN(r.phase) && Number.isNaN(r.delay), `two records are never compared: ${r.phase}, ${r.delay}`);
  // Near ±180° the per-edge delays straddle ±T/2: averaged as one cluster, never cancelling to 0.
  near(Math.abs(pair(179).phase), 179, 1, 'phase near 180° does not average to 0');
  // One edge each, 30 samples (30 ns) apart: a delay, no period, so no phase.
  const step = (at: number): Frame => ({ ch: 0, seq: 1, xinc: 1e-9, xorig: 0, volts: Float32Array.from({ length: 400 }, (_, i) => Math.min(1, Math.max(0, (i - at) / 4))) });
  r = phaseDelay(step(100), { ...step(130), ch: 1 });
  near(r.delay, 30e-9, 1e-11, 'one edge pair: delay 30 ns');
  assert.ok(Number.isNaN(r.phase), `one CH1 edge has no period: phase ${r.phase}`);
  // A flat CH2 (±3 counts of noise at 10 mV a count) has no edge to measure.
  const flat: Frame = { ch: 1, seq: 1, xinc: 1e-6, xorig: 0, volts: Float32Array.from({ length: 4096 }, (_, i) => (((i * 7919) % 7) - 3) * 0.01), scale: { yinc: 0.01, zero: 0, yref: 128 } };
  r = phaseDelay(frame(0, 4096, 1e-6, sine(0)), flat);
  assert.ok(Number.isNaN(r.phase) && Number.isNaN(r.delay), `flat CH2: ${r.phase}, ${r.delay}`);
  // The 45° lag as 1024 PEAK columns of a 65 536-sample record (about 4 periods): within ±2°.
  const peak = (ch: 0 | 1, deg: number): Frame => {
    const n = 65536, k = 64, xinc = (4 * T) / n, f = sine(deg), lo = new Float32Array(n / k), hi = new Float32Array(n / k);
    for (let b = 0; b < n / k; b++) {
      lo[b] = Infinity; hi[b] = -Infinity;
      for (let i = b * k; i < (b + 1) * k; i++) { const v = f(i * xinc); lo[b] = Math.min(lo[b], v); hi[b] = Math.max(hi[b], v); }
    }
    return { ch, seq: 1, xinc: xinc * k, xorig: 0, lo, hi, volts: lo.map((l, i) => (l + hi[i]) / 2) };
  };
  near(phaseDelay(peak(0, 0), peak(1, -45)).phase, -45, 2, 'PEAK columns: 45° lag within ±2°');
  // Unevenly spaced pulses, CH2 3 samples later: each CH1 rise pairs with its own CH2 rise, not one a period away.
  const rises = Array.from({ length: 400 }, (_, k) => 40 * k + ((k * 7) % 23));
  const train = (ch: 0 | 1, shift: number): Frame => {
    const volts = new Float32Array(40 * 400 + 40);
    for (const at of rises) volts.fill(1, at + shift, at + shift + 10);
    return { ch, seq: 1, xinc: 1e-6, xorig: 0, volts };
  };
  near(phaseDelay(train(0, 0), train(1, 3)).delay, 3e-6, 1e-12, 'uneven pulses: delay 3 samples');
}

// --- MATH: sample by sample from one acquisition's pair; its own 1-2-5 scale -------------------------
{
  const a = frame(0, 8, 1e-6, (t) => 2 + t * 1e6), b = { ...frame(1, 8, 1e-6, () => 0.5), win: { first: 3, end: 11, interval: 1e-6, start: 3, len: 8 } };
  const at = (op: 'ADD' | 'SUB' | 'MUL', i: number) => mathFrame(a, b, op).volts[i];
  assert.deepEqual([at('ADD', 7), at('SUB', 7), at('MUL', 7)], [a.volts[7] + 0.5, a.volts[7] - 0.5, a.volts[7] * 0.5], 'ADD, SUB, MUL per sample');
  const m = mathFrame(a, b, 'SUB');
  assert.deepEqual([m.xorig, m.xinc, m.seq, m.volts.length, m.lo], [a.xorig, a.xinc, a.seq, 8, undefined], 'the pair\'s time axis, samples only');
  // The same square wave on both probes: CH1−CH2 is flat, not a band as wide as the edges.
  const sq = frame(0, 4096, 1e-6, (t) => (((t * 1000) % 1 + 1) % 1 < 0.5 ? 3.3 : 0));
  near(measure(mathFrame(sq, { ...sq, ch: 1 }, 'SUB')).vpp, 0, 0, 'common-mode square: CH1−CH2 flat');
  assert.deepEqual([mathScaleNear(1 * 0.5), mathScaleNear(0.7), mathScaleNear(3.3), mathScaleNear(1e6), mathScaleNear(1e-9)], [0.5, 0.5, 5, 1000, 1e-6], '1-2-5 steps, nearest on a log scale, clamped');
  assert.deepEqual([MATH_SCALES[0], MATH_SCALES.length, mathScaleNear(1 / 1e6), mathScaleNear(1 / 100)], [1e-6, 28, 1e-6, 0.01], '1 µ … 1 k a division: 1 V ÷ 1 MΩ and ÷ 100 Ω fit');
  // ÷ R: CH1−CH2 over a series resistor is its current; CH1×CH2 ÷ R a power.
  const v = (x: number) => frame(0, 4, 1e-6, () => x), cur = mathFrame(v(1.3), { ...v(1), ch: 1 }, 'SUB', 100).volts[2];
  near(cur, 3e-3, 1e-9, 'SUB 0.3 V ÷ 100 Ω = 3 mA');
  near(mathFrame(v(2), { ...v(3), ch: 1 }, 'MUL', 10).volts[0], 0.6, 1e-6, 'MUL 2 V × 3 V ÷ 10 Ω = 0.6 W');
  // X-Y sources: channels with their own scale/offset; MATH from the same pair, on its scale; MATH off → null.
  const pair: [Frame, Frame] = [v(1.3), { ...v(1), ch: 1 }], chs = [{ scale: 0.5, offsetDiv: 1 }, { scale: 0.2, offsetDiv: -2 }];
  const mx = { op: 'SUB' as const, scale: 0.01, offsetDiv: 0.5, r: 100 };
  const y = xySource(pair, 'MATH', chs, mx)!, x = xySource(pair, 'CH2', chs, mx)!;
  near(y.v[1], 3e-3, 1e-9, 'MATH axis: (CH1 − CH2) ÷ R of the same pair');
  assert.deepEqual([y.scale, y.offsetDiv, x.v[0], x.scale, x.offsetDiv], [0.01, 0.5, 1, 0.2, -2], 'each axis keeps its own scale and offset');
  assert.equal(xySource(pair, 'MATH', chs, null), null, 'MATH not shown: no axis');
  // Redraws of one held pair reuse its MATH; another R or pair computes it again.
  assert.equal(xySource(pair, 'MATH', chs, mx)!.v, y.v, 'same pair and MATH: the same samples, not recomputed');
  const r10 = xySource(pair, 'MATH', chs, { ...mx, r: 10 })!.v;
  assert.ok(r10 !== y.v, 'another R: computed again');
  near(r10[1], 0.03, 1e-8, 'another R: (CH1 − CH2) ÷ 10 Ω');
  near(xySource([v(2), { ...v(1), ch: 1 }], 'MATH', chs, { ...mx, r: 10 })!.v[0], 0.1, 1e-7, 'another pair: computed again');
  // The samples near the pointer, averaged, in pixels on a 100 × 80 canvas (1 V a division, 0 V at the centre).
  const ax = xyAxis(1, 0, 100, 10), ay = xyAxis(1, 0, 80, 8), px = [0, 2, 2.2, -3], py = [0, 1, 0.8, -2];
  assert.deepEqual([meanNear(px, py, ax, ay, 80, 50, 40, 5, 0), meanNear(px, py, ax, ay, 80, 21, 61, 5, 0), meanNear(px, py, ax, ay, 80, 95, 5, 5)],
    [{ x: 0, y: 0, n: 1 }, { x: -3, y: -2, n: 1 }, null], 'k = 0: the nearest sample itself; none within 5 px → null');
  const two = meanNear(px, py, ax, ay, 80, 71, 30, 5, 1)!;
  assert.deepEqual([two.n, +two.x.toFixed(2), +two.y.toFixed(2)], [3, 1.4, 0.6], 'k = 1: the nearest (index 1) and its neighbours 0 and 2');
  // A flat curve with ±2-code flicker (owner bench: diode off, ±0.38 mA): the pointer on the band's top edge must
  // still read about 0, not the top samples' +2 codes.
  // At 10 px a volt one code is 0.2 V = 2 px: the band is ±4 px, the radius 5 px, as on the bench (±5 px, 12 px).
  const n = 400, code = 0.2, bx = Array.from({ length: n }, (_, i) => -4 + (i / n) * 8), by = Array.from({ length: n }, (_, i) => [2, -2, 0, 1, -1][i % 5] * code);
  const edge = meanNear(bx, by, ax, ay, 80, 50, 40 - 2 * code * 10, 5)!;
  assert.ok(Math.abs(edge.y) < code / 4, `pointer on the band's top edge: mean ${edge.y.toFixed(3)} V, a code is ${code}`);
  assert.deepEqual([xyRatio(0.62, 4.8e-3, 1e-4).toFixed(1), Number.isNaN(xyRatio(0.2, 5e-5, 1e-4))], ['129.2', true], 'V ÷ A; under one ADC step of current: NaN');
  assert.deepEqual([mathUnit('SUB', false), mathUnit('MUL', false), mathUnit('SUB', true), mathUnit('MUL', true), mathUnit('ADD', true)], ['V', 'V²', 'A', 'W', 'A'], 'units with and without ÷ R');
}

// --- Curve trace plan: both channels DC on one V/div and probe sized for the sweep, a triangle at 20 Hz, ~4 periods
{
  const st = useDev.getState(), ch = [{ ...st.scope.ch[0], coup: 'AC' as const, vdivMv: 1000, probe: 1 }, { ...st.scope.ch[1], coup: 'DC' as const, vdivMv: 200, probe: 10 }] as typeof st.scope.ch;
  const p3 = curveTracePlan({ caps: openoscCaps('ZT703S', undefined), scope: { ...st.scope, ch }, gen: st.gen, mathR: 100 });
  assert.deepEqual(p3.scope.ch.map((c) => [c.coup, c.vdivMv, c.probe, c.offsetDiv]), [['DC', 500, 1, -3], ['DC', 500, 1, -3]], 'ZT703S: 2.6 V in 7 div at ×1 → 500 mV/div, both alike');
  assert.deepEqual([p3.gen, p3.scope.tb, p3.math.scale, p3.xyAxes], [{ shape: 'TRI', freq: 20, prof: 'CUST', low: 0, high: 4095 }, 20e-3, 5e-3, { x: 'CH2', y: 'MATH' }], 'full DAC range, 20 ms/div, 0.5 V ÷ 100 Ω = 5 mA/div');
  const p6 = curveTracePlan({ caps: openoscCaps('ZT706S', undefined), scope: { ...st.scope, ch }, gen: { ...st.gen, amp: 5 }, mathR: 10 });
  assert.deepEqual([p6.scope.ch[0].vdivMv, p6.gen, p6.math.scale], [1000, { shape: 'TRI', freq: 20 }, 0.1], 'ZT706S: 5 V amplitude → 1 V/div, amplitude left alone');
}

// --- addMeas: Welford per channel and readout; a clipped level and a missing value are left out and
// counted, time readouts stand through a clip ----------------------------------------------------
{
  const base = measure(frame(0, 4096, 1e-6, (t) => (((t * 1000) % 1 + 1) % 1 < 0.3 ? 3.3 : 0)));
  const stats = new Map<string, MeasStat>();
  for (const vpp of [1, 2, 3, 4]) addMeas(stats, 1, { ...base, vpp });
  const r = stats.get('1:vpp')!.run;
  assert.deepEqual([r.n, r.mean, r.min, r.max], [4, 2.5, 1, 4], 'n, mean, min, max of 1…4');
  near(stdDev(r), Math.sqrt(1.25), 1e-12, 'population σ of 1…4');
  addMeas(stats, 1, { ...base, vpp: 9, clipped: true });
  addMeas(stats, 1, { ...base, freq: NaN });
  assert.deepEqual([stats.get('1:vpp')!.run.max, stats.get('1:vpp')!.skipped], [4, 1], 'a clipped Vpp is left out, counted');
  assert.deepEqual([stats.get('1:freq')!.run.n, stats.get('1:freq')!.skipped], [5, 1], 'a clip keeps the frequency; NaN is left out, counted');
  assert.equal(stats.get('0:vpp'), undefined, 'channels apart');
}

// --- spectrum: every sample, mean removed; a bin-centred 1.5 V sine on 2 V reads 1.5 V ------
{
  const L = 3000, N = 4096, bin = 256, phase = (i: number) => (2 * Math.PI * bin * i) / N;
  const v = Float32Array.from({ length: L }, (_, i) => 1.5 * Math.sin(phase(i)) + 2);
  for (const w of FFT_WINDOWS) {
    const amp = spectrum(v, w);
    assert.equal(amp.length, N / 2, `${w}: ${L} samples padded to ${N}`);
    near(amp[bin], 1.5, 0.03, `${w} sine amplitude within 2 %`);
    near(amp[0], 0, 0.02, `${w} DC removed`);
  }
  const tail = Float32Array.from({ length: L }, (_, i) => (i < 2048 ? 0 : Math.sin(phase(i))));
  assert.ok(spectrum(tail, 'RECT')[bin] > 0.2, 'samples past the last power of two contribute');

  const dt = 1 / 6.25e6;
  const amp = spectrum(Float32Array.from({ length: 62_500 }, (_, i) => Math.sin(2 * Math.PI * 150e3 * i * dt)), 'HANN');
  let top = 1;
  for (let k = 2; k < amp.length; k++) if (amp[k] > amp[top]) top = k;
  near(top / (2 * amp.length * dt), 150e3, 48, '150 kHz at 6.25 MSa/s peaks at 150 kHz');
}

// --- findPeak: interpolated between bins; withheld or ≈ where it can't be trusted -----------
const wave = (L: number, fn: (i: number) => number): Frame =>
  ({ ch: 0, seq: 1, xinc: 1e-6, xorig: 0, volts: Float32Array.from({ length: L }, (_, i) => fn(i)) });
// 1 V sine with `periods` periods in L samples, so its frequency is `periods` resolutions.
const tonePk = (L: number, periods: number, win: FftWindow, phase = 0) => {
  const s = spectrumOf(wave(L, (i) => Math.sin((2 * Math.PI * periods * i) / L + phase) + 0.5), win);
  return { s, p: findPeak(s, 1, win) };
};
{
  for (const [win, tol] of [['HANN', 0.05], ['BLACK', 0.05], ['HAMM', 0.06]] as const) {
    let worstHz = 0, worstLevel = 0;
    for (const L of [1000, 600]) { // barely and heavily zero-padded
      for (let periods = 5; periods < L / 2 - 2.1; periods += 0.37) {
        for (const phase of [0, 1, 2]) {
          const { s, p } = tonePk(L, periods, win, phase);
          assert.deepEqual([p.withheld, p.approxHz], [null, false], `${win} L=${L} ${periods} periods`);
          if (periods >= 5.1) assert.equal(p.approxLevel, false, `${win} L=${L} ${periods} periods is exact`); // boundary ± the error
          worstHz = Math.max(worstHz, Math.abs(p.hz / s.resHz - periods));
          worstLevel = Math.max(worstLevel, Math.abs(p.amp - 1));
        }
      }
    }
    near(worstHz, 0, 0.1, `${win} worst frequency error in resolutions`);
    near(worstLevel, 0, tol, `${win} worst level error`);
  }
  for (const phase of [0, 1, 2, 3]) assert.equal(tonePk(1000, 1.5, 'HANN', phase).p.withheld, 'low', `1.5 periods, phase ${phase}`);
  const few = tonePk(1000, 3, 'HANN').p;
  assert.deepEqual([few.withheld, few.approxHz, few.approxLevel, few.fewPeriods], [null, false, true, true], '3 periods');
  assert.equal(tonePk(1000, 499, 'HANN').p.withheld, 'limit', '1 resolution below half rate');
  const rect = tonePk(1000, 20.5, 'RECT').p;
  assert.deepEqual([rect.withheld, rect.approxHz, rect.approxLevel, rect.fewPeriods], [null, true, true, false], 'Rect is approximate');
  const noise = spectrumOf(wave(1000, (i) => 0.01 * Math.sin(i * i * 12.9898)), 'HANN');
  assert.equal(findPeak(noise, 1, 'HANN').withheld, 'none', 'noise far below vdiv/50');

  const { s } = tonePk(1000, 20.3, 'HANN'), at = (20.3 * s.resHz) / s.binHz;
  near(peakIn(s.amp, 14, 22)!.bin, at, 0.1, 'a range holding the peak off-centre finds it');
  assert.equal(peakIn(s.amp, 14, 18)!.bin, 18, 'a range on the slope gives its highest bin, not an extrapolation');
  assert.equal(peakIn(Float32Array.of(9, 1, 2, 1), 0, 3)!.bin, 2, 'never bin 0');
  assert.equal(peakIn(s.amp, s.amp.length, s.amp.length + 5), null, 'a range past the end is empty');
}

// --- fftNotes: one id per condition, in the order the panel lists them -----------------------
{
  const peak = tonePk(1000, 20.5, 'HANN').p; // 20.5 kHz
  const fine = { samples: 1000, screen: 1000, clipped: false, swing: 4, vdiv: 1, peak, spanHz: 1e5, wireless: false, thd: null };
  const thd = (why: Thd['why']): Thd => ({ hz: 1e3, rms: 1, top: 10, rel: [], pct: 1, why });
  assert.deepEqual(fftNotes(fine), [], 'nothing wrong, no notes');
  for (const [change, ids] of [
    [{ screen: 2000 }, ['partial']],
    [{ screen: 2000, wireless: true }, ['partialLink']],
    [{ wireless: true }, []],
    [{ clipped: true }, ['clipped']],
    [{ swing: 0.25 }, ['small']],
    [{ samples: 63, screen: 63, peak: null }, ['few']],
    [{ peak: { ...peak, withheld: 'low', fewPeriods: true } }, ['low']],
    [{ peak: { ...peak, withheld: 'limit' } }, ['limit']],
    [{ peak: { ...peak, fewPeriods: true } }, ['periods']],
    [{ peak: { ...peak, approxHz: true } }, ['rect']],
    [{ spanHz: 1e4 }, ['beyond']],
    [{ thd: thd('small') }, ['thdSmall']],
    [{ thd: thd('limit') }, ['thdLimit']],
    [{ thd: thd('aperiodic') }, []],
    [{ thd: thd(null) }, []],
    [{ spanHz: 1e4, peak: { ...peak, withheld: 'none' } }, []],
    [{ spanHz: 1e4, screen: 2000, clipped: true, peak: { ...peak, fewPeriods: true, approxHz: true } }, ['partial', 'clipped', 'periods', 'rect', 'beyond']],
  ] as const) {
    assert.deepEqual(fftNotes({ ...fine, ...change }), ids, ids.join() || 'no signal is not "beyond the view"');
  }
  // The Wi-Fi case at 2 ms/div: the middle 8 192 of 64 516 samples at 3.2258 MS/s, as the note words its times.
  const xinc = 1 / 3.2258e6;
  assert.deepEqual([fmtTime(8192 * xinc), fmtTime(64516 * xinc)], ['2.54 ms', '20 ms']);
}

// --- harmonics: THD by fit, on 8-bit codes with ~1 code of noise --------------------------------
{
  let seed = 7;
  const noise = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 - 0.5; }; // ±0.5, σ ≈ 0.29
  // n codes around 128: a sine of amplitude A codes with `periods` periods, plus harmonics {h: share of A}.
  const sig = (n: number, periods: number, A: number, hs: Record<number, number>, xinc = 1e-6, extra = (_t: number) => 0): Frame => {
    const volts = new Float32Array(n);
    let clipped = false;
    for (let i = 0; i < n; i++) {
      const t = (2 * Math.PI * periods * i) / n;
      let y = A * Math.sin(t + 0.3) + extra(t);
      for (const [h, r] of Object.entries(hs)) y += A * r * Math.sin(Number(h) * t + Number(h));
      const c = Math.min(255, Math.max(0, Math.round(128 + y + 3 * noise())));
      clipped ||= c === 0 || c === 255;
      volts[i] = c - 128;
    }
    return { ch: 0, seq: 1, xinc, xorig: 0, volts, scale: { yinc: 1, zero: 0, yref: 128 }, clipped };
  };
  // The spectrum's guess, 0.3 resolution off (its peak is within 0.1).
const thdOf = (f: Frame, periods: number) => harmonics(f, (periods + 0.3) / (f.volts.length * f.xinc));
  const want = 100 * Math.hypot(0.01, 0.005);
  for (const [n, periods, tol] of [[65536, 20.37, 0.05], [65536, 2.5, 0.1], [8192, 20.37, 0.05], [4000, 2.53, 0.1]] as const) {
    const t = thdOf(sig(n, periods, 100, { 3: 0.01, 5: 0.005 }), periods);
    near(t.pct, want, tol, `1 % H3 + 0.5 % H5, ${n} samples, ${periods} periods`);
    near(t.rel[3], 0.01, 0.0005, `H3 alone, ${n} samples, ${periods} periods`);
    assert.equal(t.why, null);
    near(t.hz * n * 1e-6, periods, 0.001, 'the fundamental, refined from the guess');
  }
  // 300 periods in 65 536: averaged in blocks of 8, H10 at 0.37 cycles per block (gain 0.80, divided out).
  near(thdOf(sig(65536, 300, 100, { 10: 0.01 }), 300).rel[10], 0.01, 0.0005, 'block averaging is corrected at H10');
  // A square's odd harmonics to H9 (1/h): 42.9 %, the rest (~22 % of H1) left over but periodic.
  const square = thdOf(sig(65536, 20.37, 90, {}, 1e-6, (t) => 90 * ((Math.PI / 4) * Math.sign(Math.sin(t + 0.3)) - Math.sin(t + 0.3))), 20.37);
  near(square.pct, 100 * Math.hypot(1 / 3, 1 / 5, 1 / 7, 1 / 9), 1.5, 'square wave');
  assert.equal(square.why, null, 'a square is one periodic signal');
  assert.equal(thdOf(sig(65536, 20.37, 55, {}, 1e-6, (t) => 55 * Math.sin(1.37 * t)), 20.37).why, 'aperiodic', 'two unrelated equal tones');
  assert.equal(thdOf(sig(65536, 20.37, 140, {}), 20.37).why, 'clipped', 'a sine past the ADC rails');
  assert.equal(thdOf(sig(65536, 20.37, 20, {}), 20.37).why, 'small', '40 codes peak-to-peak');
  assert.equal(thdOf(sig(65536, 20.37, 40, {}), 20.37).why, null, '80 codes peak-to-peak is enough');
  assert.equal(thdOf(sig(4000, 1.5, 100, {}), 1.5).why, 'periods', '1.5 periods');
  // 15 kHz at 250 kSa/s: half the rate 125 kHz, 0.9 of it 112.5 kHz → H7 is the last counted.
  const fast = thdOf(sig(8000, 480, 100, { 3: 0.01 }, 4e-6), 480);
  assert.deepEqual([fast.top, fast.why, Number.isNaN(fast.rel[8])], [7, null, true], '15 kHz at 250 kSa/s');
  assert.equal(thdOf(sig(8000, 1900, 100, {}, 4e-6), 1900).why, 'limit', '59.4 kHz: H2 past 0.9 × half the rate');
}

// --- fftSpanHz: Auto shows 1000 resolution steps, never past half the sample rate ------------
{
  const at = (samples: number, xinc: number) => spectrumOf({ ch: 0, seq: 1, xinc, xorig: 0, volts: new Float32Array(samples) }, 'HANN');
  const slow = at(62_500, 1 / 6.25e6); // 1 ms/div: 10 ms on screen
  near(fftSpanHz(slow, 'AUTO'), 100_000, 1e-6, 'Auto span for 10 ms at 6.25 MSa/s');
  near(fftSpanHz(slow, 'FULL'), 3.125e6, 1e-6, 'Full span is half the sample rate');
  near(fftSpanHz(at(1000, 1e-6), 'AUTO'), 500_000, 1e-6, 'Auto stops at half the sample rate');
}

// --- peakNear: what a marker reads; nothing above half the sample rate -----------------------
{
  const { s } = tonePk(1000, 20.3, 'HANN'); // 20.3 kHz, resolution 1 kHz
  const on = peakNear(s, 19_500, 1000)!;
  near(on.hz, 20_300, 100, 'a marker next to a peak reads the peak');
  near(on.amp, 1, 0.05, 'and its level');
  assert.equal(peakNear(s, 600_000, 1000), null, 'above half the sample rate there is no value');
  assert.equal(peakNear(s, NaN, 1000), null, 'an unplaced marker reads nothing');
  const square = spectrumOf(wave(2000, (i) => ((i % 100) < 50 ? 1 : -1)), 'HANN'); // 10 kHz
  const a = peakNear(square, 10_000, 500)!, b = peakNear(square, 30_000, 500)!;
  near(b.hz - a.hz, 20_000, 50, 'ΔF from the fundamental to the third harmonic');
  near(20 * Math.log10(b.amp / a.amp), -9.5, 0.3, 'their level difference in dB');
}

// --- fmtStable: a reading hovering at a prefix edge keeps its unit and its width --------------
{
  const seq = (vals: number[], unit: string, digits: number) => {
    let exp: number | undefined;
    return vals.map((v) => { const r = fmtStable(v, unit, digits, exp); exp = r.exp; return r.text; });
  };
  assert.deepEqual(seq([1000.2, 999.8, 1000, 951, 940, 1000.1], 'Hz', 5),
    ['1.0002 kHz', '0.9998 kHz', '1.0000 kHz', '0.9510 kHz', '940.00 Hz', '1.0001 kHz']);
  assert.deepEqual(seq([0.1, 0.10004, 1.2, 0, -0.05], 'V', 4), ['100.0 mV', '100.0 mV', '1.200 V', '0.000 V', '-50.00 mV']);
  assert.equal(fmtStable(999.996, 'Hz', 5).text, '1.0000 kHz', 'rounding up to 1000 moves the prefix');
  assert.equal(fmtStable(NaN, 'V', 4, -3).text, '—');
  assert.equal(fmtStable(0, 'V', 4).text, '0.000 V', 'zero on the first call (grounded input, cursors together)');
  assert.equal(fmtStable(2e-7, 's', 4).text, '200.0 ns');
}

// --- firmware gating: version compare and the ZT703S DAC limit from 0.21.8 -------------------
for (const [fw, min, want] of [
  ['0.21.9', '0.21.9', true], ['0.21.10', '0.21.9', true], ['0.21.8', '0.21.9', false], ['0.22.0', '0.21.9', true],
  ['0.21.9-dirty', '0.21.9', true], ['', '0.21.9', false], [undefined, '0.21.8', false],
] as const) {
  assert.equal(fwAtLeast(fw, min), want, `fwAtLeast(${fw}, ${min})`);
}
assert.equal(genMaxHz('ZT703S', '0.21.8').SIN, 223_214);
assert.equal(genMaxHz('ZT703S', '0.21.8').POS, 223_214);
assert.equal(genMaxHz('ZT703S', '0.21.8').HALF, 129_000);
assert.equal(genMaxHz('ZT703S', '0.21.7').SIN, 343_999);
assert.equal(genMaxHz('ZT706S', '0.21.9').SIN, 10_000_000);
assert.equal(genMaxHz('ZT703S', undefined).SIN, 343_999, 'unknown firmware keeps the old ceiling');
// fwHas: each feature from its version; below the minimum or unreadable, none.
for (const [fw, f, want] of [
  ['0.21.19', 'qualTrig', true], ['0.22.4', 'qualTrig', true], ['0.21.14', 'qualTrig', false],
  ['0.21.14', 'desktop', true], ['0.21.7', 'desktop', false], ['0.21.4', 'min', true],
  ['0.21.3', 'min', false], ['0.20.9', 'min', false], ['garbage', 'min', false], [undefined, 'desktop', false],
  ['0.22.12', 'v022', true], ['0.22.15', 'v022', true], ['0.23.0', 'v022', true], ['0.22.11', 'v022', false],
  ['0.21.19', 'v022', false], [undefined, 'v022', false],
  ['0.23.7', 'v023', true], ['0.23.10', 'v023', true], ['0.23.6', 'v023', false], ['0.22.20', 'v023', false],
  ['0.23.30', 'loop', true], ['0.23.32', 'loop', true], ['0.23.29', 'loop', false],
] as const) {
  assert.equal(fwHas(fw, f), want, `fwHas(${fw}, ${f})`);
}
// SYST:CAP? (0.23 level): the board from MODEL=, nothing for a reply without a model this panel knows.
const CAP_0_23_10 = 'MODEL=ZT703S,FW=0.23.10,CHAN=2,REC=524288,GEN=DAC,DMM=25000,INTL=SEL,PAR=1,UPL=1,INST=1,DATA=WAVE;ENV;VIEW;MEAS;SPEC;BODE;DEC;CONT;MENU;LOOKS;BODECTL,CAL=ZERO;GAIN;INT';
assert.equal(capsModel(CAP_0_23_10), 'ZT703S');
assert.equal(capsModel('FW=0.23.10,MODEL=ZT706S,CHAN=2'), 'ZT706S');
assert.equal(capsModel('FW=0.23.10,CHAN=2'), null, 'no MODEL field');
assert.equal(capsModel('MODEL=ZT708X,FW=0.24.0'), null, 'unknown board');
assert.equal(capsModel('NAN'), null, 'a stale or refused reply');
// ZT702S (its port's SYST:CAP?): one input, a square-only generator, no Bode.
assert.equal(capsModel('MODEL=ZT702S,FW=0.23.19-702s-dev.20261207.4,CHAN=1,REC=32768,GEN=PIN,DMM=9999,INTL=NONE,PAR=1,UPL=1,INST=1,DATA=WAVE;ENV;VIEW;MEAS;SPEC;DEC;CONT;MENU;LOOKS,CAL=ZERO;GAIN'), 'ZT702S');
assert.deepEqual((['ZT702S', 'ZT703S', 'ZT706S'] as const).map((m) => MODELS[m].channels === 1), [true, false, false]);
assert.deepEqual(SHAPES.filter((s) => MODELS.ZT702S.maxHz[s.id] > 0).map((s) => s.id), ['SQU'], 'ZT702S: a square only');
{
  // MATH: one input is the reason on a ZT702S (its CH2 reads off), ahead of "needs CH1 and CH2 on".
  const st = useDev.getState(), ch = [st.scope.ch[0], { ...st.scope.ch[1], on: false }] as typeof st.scope.ch;
  const why = (model: 'ZT702S' | 'ZT703S') => mathBlocker({ caps: openoscCaps(model, '0.23.19-702s'), scope: { ...st.scope, ch } });
  assert.deepEqual([why('ZT702S'), why('ZT703S')], [ONE_INPUT, 'MATH needs CH1 and CH2 on']);
}
// Wireless signal: the meter's own grading (signal_levels.hpp) and the panel's warning (≤ -81 dBm or a stall).
assert.deepEqual(['-60', '-61', '-75', '-76'].map((d) => signalText(+d)), ['-60 dBm (Good)', '-61 dBm (Fair)', '-75 dBm (Fair)', '-76 dBm (Weak)']);
assert.deepEqual([rssiOf('-73,NAN,0', 'wifi'), rssiOf('-73,-58,0', 'ble'), rssiOf('-73,NAN,0', 'ble'), rssiOf('NAN,NAN,0', 'wifi'), rssiOf('', 'wifi')], [-73, -58, null, null, null]);
{
  const poll = (s: typeof SIGNAL_NONE, ...steps: [number | null, number][]) => steps.reduce((x, [dbm, ms]) => nextSignal(x, dbm, ms), s);
  assert.equal(poll(SIGNAL_NONE, [-80, 20]).warn, false, '-80 dBm, in time: no warning');
  assert.equal(poll(SIGNAL_NONE, [-81, 20]).warn, true, '-81 dBm warns');
  assert.equal(poll(SIGNAL_NONE, [-70, 1500]).warn, true, 'a 1.5 s answer is a stall');
  assert.equal(poll(SIGNAL_NONE, [null, Infinity]).warn, true, 'no answer is a stall');
  assert.equal(poll(SIGNAL_NONE, [-73, 20], [null, Infinity]).dbm, -73, 'a lost poll keeps the last level');
  assert.equal(poll(SIGNAL_NONE, [null, 20]).warn, false, 'no level, in time: no warning');
  const bad = poll(SIGNAL_NONE, [-84, 20]);
  assert.equal(poll(bad, [-75, 20]).warn, true, 'one good poll is not recovery');
  assert.equal(poll(bad, [-75, 20], [-75, 20]).warn, false, 'two good polls clear it');
  assert.equal(poll(bad, [-75, 20], [-84, 20], [-75, 20]).warn, true, 'good polls must be consecutive');
  const hidden = { ...bad, hidden: true };
  assert.equal(poll(hidden, [-84, 20], [-86, 20]).hidden, true, 'hidden stays hidden while it lasts');
  const back = poll(hidden, [-75, 20], [-75, 20], [-84, 20]);
  assert.deepEqual([back.warn, back.hidden], [true, false], 'after recovery a new episode shows again');
  // The warning's text: the level when there is one, the remedy that fits the link; none hidden, none over USB.
  const weak = { ...SIGNAL_NONE, dbm: -84, warn: true };
  assert.equal(signalWarning(weak, 'wifi'), 'Wi-Fi link unstable (-84 dBm): the panel may freeze or drop. Move the meter closer to the router, or raise Wi-Fi TX power on the meter (Settings → Wireless Module).');
  assert.equal(signalWarning({ ...weak, dbm: null }, 'ble'), 'Bluetooth link unstable: the panel may freeze or drop. Move the meter closer to this computer.');
  assert.deepEqual([signalWarning({ ...weak, hidden: true }, 'wifi'), signalWarning(weak, 'usb'), signalWarning({ ...weak, warn: false }, 'wifi')], [null, null, null]);
}
assert.deepEqual(interleaveBlockers(4 | 8 | 64), ['timebase', 'not CH1 alone', 'generator DAC']);
// Probe picker: 20 and 200 from the 0.22 level only (the firmware refuses them before, -222).
assert.deepEqual(probesFor('0.22.12'), [1, 10, 20, 50, 100, 200, 500, 1000, 10000]);
assert.deepEqual(probesFor('0.21.19'), [1, 10, 50, 100, 500, 1000, 10000]);
assert.deepEqual(probesFor('0.22.11'), probesFor(undefined), '0.22.11 is not the 0.22 level');

// --- screenWindow: 10 div around the trigger; untriggered (origin 0 or rounding dust) uses TRIG:POS
{
  const tb = 20e-6; // 20 µs/div → 200 µs screen = 2000 samples at 100 MSa/s
  const s = { tb, trig: { src: 1, slope: 'POS', level: 0, nrej: false, pos: 50 } } as const;
  const at = (first: number, end: number) => ({ first, end, start: first, len: end - first });
  assert.deepEqual(screenWindow(65536, 1e-7, -1e-7 * 30000, s), at(29000, 31000), 'triggered at 30000');
  assert.deepEqual(screenWindow(65536, 1e-7, 0, s), at(31767, 33767), 'untriggered: the pretrigger point, as a triggered record (32767)');
  assert.deepEqual(screenWindow(65536, 1e-7, -1e-7 * 32767, s), at(31767, 33767), 'triggered at the pretrigger point: the same window');
  assert.deepEqual(screenWindow(65536, 1e-7, -1e-21, s), at(31767, 33767), 'origin rounding dust is untriggered');
  // A reference (trigger-relative time) on an untriggered trace (xorigin 0: time 0 = the record's start): the screen
  // starts pos·len before the trigger point either way (limitations.md: REF not drawn / blinking with the level off).
  for (const origin0 of [0, -1e-7 * 30000]) {
    const w = screenWindow(65536, 1e-7, origin0, s), f = { ch: 0 as const, seq: 1, xinc: 1e-7, xorig: origin0 + 1e-7 * w.first, volts: new Float32Array(w.end - w.first), win: { ...w, interval: 1e-7 } };
    near(f.xorig + (w.start - w.first) * 1e-7 - trigShift(f, 65536, 50), -1e-4, 1e-12, `screen start in trigger time, origin0 ${origin0}`);
  }
  // Bench 0.30.0: a stopped record viewed at a slower timebase: all of it, at its place on the longer screen.
  const rounded = (w: ReturnType<typeof screenWindow>) => [w.first, w.end, Math.round(w.start * 1e6) / 1e6, Math.round(w.len * 1e6) / 1e6];
  assert.deepEqual(rounded(screenWindow(1000, 1e-7, 0, s)), [0, 1000, -501, 2000], 'record shorter than the screen: its pretrigger point (499) centred, untriggered');
  assert.deepEqual(rounded(screenWindow(1000, 1e-7, -1e-7 * 300, s)), [0, 1000, -700, 2000], 'record shorter than the screen: its trigger at TRIG:POS');
  // Bench, 0.30.0: Single at 500 µs/div (620 ns a sample), then 100 ns/div: 1.6 samples on a 1 µs screen.
  const z = screenWindow(262144, 6.2e-7, -6.2e-7 * 100000, { ...s, tb: 1e-7 });
  assert.deepEqual([z.first, z.end], [99999, 100002], 'sparse: the samples around the screen, one past each edge');
  assert.ok(Math.abs(z.start - (100000 - 0.5 * 1e-6 / 6.2e-7)) < 1e-9 && Math.abs(z.len * 6.2e-7 - 1e-6) < 1e-15, 'sparse: the screen is exactly 1 µs, centred on the trigger');
}

// --- pointTime: a PEAK bucket sits at the centre of its samples, so a WAV:VIEW? frame of 1-sample buckets (always
// pairs) draws each sample where a WAV:FRAM? sample frame does: a stopped zoom alternating the two stays put
{
  const win = { first: 100, end: 140, interval: 1e-8, start: 100, len: 40 };
  const plain = { ch: 0, seq: 1, xinc: 1e-8, xorig: 1e-6, volts: new Float32Array(40), win } as Frame;
  const pairs = { ...plain, lo: new Float32Array(40), hi: new Float32Array(40) } as Frame;
  assert.equal(pointTime(pairs, 7), pointTime(plain, 7), '1-sample buckets: the sample itself');
  const four = { ...pairs, xinc: 4e-8 } as Frame; // samples 4i..4i+3 → centre 4i + 1.5
  assert.ok(Math.abs(pointTime(four, 2) - (1e-6 + 9.5e-8)) < 1e-18, `4-sample bucket: its centre (${pointTime(four, 2)})`);
}

// --- triggered: a Single stopped under Roll settings keeps its trigger (bench 0.30.0); a rolling record has none
{
  const f = (first: number, xorig: number) => ({ ch: 0, seq: 1, xinc: 1e-7, xorig, volts: new Float32Array(4), win: { first, end: first + 4, interval: 1e-7, start: first, len: 4 } }) as Frame;
  assert.equal(triggered(f(0, -1e-7 * 300)), true, 'whole record, trigger at sample 300');
  assert.equal(triggered(f(200, -1e-7 * 100)), true, 'a window from sample 200, trigger at 300');
  assert.equal(triggered(f(0, 0)), false, 'untriggered (a rolling record): origin 0');
  assert.equal(triggered(f(0, -1e-21)), false, 'origin rounding dust is untriggered');
  assert.equal(triggered({ ...f(0, -1e-5), win: undefined }), false, 'no window: taken as untriggered');
}

// --- parseFrame: WAV:FRAM? block with a STR channel and a PEAK channel (bytes may be 0x0a) -----
{
  const enc = new TextEncoder();
  const head = enc.encode('42,2\nCHAN1,0,0,3,1,1e-6,-2e-6,0,0.1,0,128\nCHAN2,0,1,2,1,2e-6,0,0,0.5,-28,128\n');
  const data = Uint8Array.from([128, 138, 10, /* CH2 pairs */ 10, 120, 100, 110]);
  const fr = parseFrame(Uint8Array.from([...head, ...data]));
  assert.equal(fr.length, 2);
  assert.deepEqual([fr[0].ch, fr[0].seq, fr[0].xinc, fr[0].xorig], [0, 42, 1e-6, -2e-6]);
  assert.deepEqual([...fr[0].volts].map((v) => +v.toFixed(3)), [0, 1, -11.8]);
  assert.equal(fr[0].lo, undefined, 'STR frame has no envelope');
  assert.deepEqual([...fr[1].lo!], [-45, 0], 'PEAK min: (code − 128 − (−28)) × 0.5');
  assert.deepEqual([...fr[1].hi!], [10, 5]);
  assert.deepEqual([...fr[1].volts], [-17.5, 2.5], 'PEAK volts = bucket midpoint');
  assert.throws(() => parseFrame(Uint8Array.from([...head, 1, 2])), /cut short/);
  // Swap CH1/CH2: the meter's CHAN2 block is the screen's CH1 (its own xinc and samples), whatever order they come in
  const sw = parseFrame(Uint8Array.from([...head, ...data]), true);
  assert.deepEqual(sw.map((f) => [f.ch, f.xinc]), [[1, 1e-6], [0, 2e-6]], 'swapped: CHAN1 block is ch 1, CHAN2 block is ch 0');
  assert.deepEqual([...sw[1].hi!], [10, 5], 'and each keeps its own samples');
}

// --- MEAN frames (type 2: min, max, int16 LE mean in codes × 256) and the Samples choice --------------
{
  const enc = new TextEncoder();
  const head = enc.encode('7,1\nCHAN1,0,2,2,1,4e-6,0,0,0.5,-28,128\n');
  // bucket 0: min 100, max 120, mean +2.5 codes (640); bucket 1: min 10, max 12, mean −117 codes (−29952 = 0x8B00)
  const data = Uint8Array.from([100, 120, 0x80, 0x02, 10, 12, 0x00, 0x8b]);
  const [f] = parseFrame(Uint8Array.from([...head, ...data]));
  assert.equal(f.mean, true);
  assert.deepEqual([...f.lo!], [0, -45], 'MEAN min as PEAK: (code − 128 − (−28)) × 0.5');
  assert.deepEqual([...f.hi!], [10, -44]);
  assert.deepEqual([...f.volts], [15.25, -44.5], 'volts = (mean/256 − zero) × yinc, not the midpoint');
  assert.throws(() => parseFrame(Uint8Array.from([...head, ...data.slice(0, 6)])), /cut short/, 'MEAN is 4 bytes a bucket');
  const win = { first: 0, end: 8, interval: 1e-6, start: 0, len: 8 };
  assert.equal(pointTime({ ...f, win }, 0), 1.5e-6, 'a mean sits at its bucket centre');
  assert.equal(shownAs(f, 'PEAK'), f, 'Peak draws the envelope');
  assert.equal(shownAs(f, 'MEAN').lo, undefined, 'HD mean draws the means');
  assert.equal(shownAs({ ...f, mean: undefined }, 'MEAN').lo, f.lo, 'a PEAK frame keeps its envelope under HD');
  assert.deepEqual(scopeDiff({ ...useDev.getState().scope }, { ...useDev.getState().scope, reduction: 'AUTO' }), ['DISP:CONT REDUCTION,2']);
}

// --- Auto (HD/Peak): the meter's AdaptiveChoice ----------------------------------------------
{
  const noisy = { noise: 6, band: 100, excursion: 8 }, pulse = { noise: 6, band: 100, excursion: 60 };
  const c = new AutoChoice();
  const step = (x: typeof noisy, at: number, fresh = true) => c.update(x.noise, x.band, x.excursion, fresh, at);
  assert.equal(step(noisy, 0), true, 'the first record decides at once (clear of the margin)');
  assert.equal(step(pulse, 10), false, 'a pulse takes Peak at once');
  let t = 10;
  // HD fell back to Peak 10 ms after it began: the hold doubles to 3 s
  for (let k = 0; k < 7; k++) assert.equal(step(noisy, (t += 400)), false, `clean record ${k + 1} of 8 keeps Peak`);
  assert.equal(step(noisy, (t += 100)), false, '8 clean records but 3 s not yet past');
  assert.equal(step(noisy, (t += 300)), true, 'past the doubled hold: HD again');
  assert.equal(step(pulse, t + 1, false), true, 'a repaint (not fresh) keeps the choice');
  c.reset();
  assert.equal(step(pulse, t + 2), false, 'after a reset the next record decides');
  // inputs from buckets: flat noise of ±3 codes, then one spike
  const lo = new Float32Array(100).fill(-3), hi = new Float32Array(100).fill(3), volts = new Float32Array(100);
  const fr = { ch: 0 as const, seq: 1, xinc: 1, xorig: 0, volts, lo, hi, mean: true, scale: { yinc: 1, zero: 0, yref: 128 } };
  assert.deepEqual(autoInputs(fr), { noise: 6, band: 6, excursion: 6 });
  hi[50] = 60;
  assert.equal(autoInputs(fr)!.excursion, 63, 'a spike in one bucket is its excursion');
  // 1 kHz square, ±50 codes, ±3 codes of noise, an edge inside every 50th bucket (owner bench 0.50.0: the meter's
  // Auto takes HD here): edges are trend, not excursion
  const sq = (k: number) => (Math.floor(k / 50) % 2 ? 50 : -50);
  for (let i = 0; i < 100; i++) { const a = sq(i), b = sq(i + 1); lo[i] = Math.min(a, b) - 3; hi[i] = Math.max(a, b) + 3; volts[i] = (a + b) / 2; }
  const q = autoInputs(fr)!;
  assert.ok(new AutoChoice().update(q.noise, q.band, q.excursion, true, 0), `a noisy square wave is HD: ${JSON.stringify(q)}`);
  hi[20] = 90; // a glitch on the flat top
  const g = autoInputs(fr)!;
  assert.equal(new AutoChoice().update(g.noise, g.band, g.excursion, true, 0), false, `a glitch on it is Peak: ${JSON.stringify(g)}`);
}

// --- parseMeas: WAV:MEAS? field order; NAN stays NaN ----------------------------------------
{
  const m = parseMeas('1000,3.3,1.8,0.001,0.99,0,3.3,1.5,30,10,NAN,1000.2,3.28,3.29,0.01,1,EDGE')!;
  assert.deepEqual([m.freq, m.vpp, m.rms, m.period, m.mean, m.min, m.max, m.acRms, m.duty, m.edges], [1000, 3.3, 1.8, 0.001, 0.99, 0, 3.3, 1.5, 30, 10]);
  assert.deepEqual([m.amp, m.top, m.base, m.clipped, m.src], [3.28, 3.29, 0.01, true, 'EDGE']);
  assert.ok(Number.isNaN(parseMeas('NAN,1,1,NAN,0,0,0,0,NAN,0,NAN,NAN,NAN,NAN,NAN,0,NONE')!.freq));
  assert.equal(parseMeas('NAN'), null, 'a failed query (-230) gives no readouts');
  // 0.22.0 (#171): CNT? is an approximate count, marked like SPEC; CNT is exact.
  assert.equal(parseMeas('1000,1,1,0.001,0,0,1,1,50,10,NAN,1000,1,1,0,0,CNT?\n')!.src, 'CNT?', 'CNT? survives parsing');
  assert.deepEqual(['SPEC', 'CNT?', 'CNT', 'EDGE', 'NONE', 'HOST'].map(approxFreq), [true, true, false, false, false, false]);
}

// --- DEC:RES? (18 fields, scpi/decode.cpp) and DEC:DATA? CSV (columns by name, csv_stream.cpp) --------
{
  const r = parseDecRes('done,UART,2,1,3,0,0,4096,4096,7,812,123456789,32768,0x0BADF00D,0x12345678,100000000,1,5')!;
  assert.deepEqual(r, { status: 'done', protocol: 'UART', events: 2, lost: 1, dropped: 3, hash: '0x12345678', revision: 5 });
  for (const bad of ['-230', '0', '', 'done,UART,2,1,3,0,0,4096,4096,7,812,123456789,32768,0x0BADF00D,0x12345678,100000000,1']) {
    assert.equal(parseDecRes(bad), null, `DEC:RES? "${bad}" is no result`);
  }

  const head = 'event_index,group,cont,group_last,start_sample,end_sample,start_s,end_s,time_ref,protocol,kind,status,flags,flags_hex,id_hex,id_bits,lin_pid_hex,rw,element_bits,element_count,data_hex,data_ascii,crc_model';
  const uart = [
    '# format=openosc-decode-events-csv-v2', '# protocol=uart', '# decode_status=done', '# events=3', head,
    '0,0,0,1,100,200,-0.000001000000,0.000000500000,trigger,uart,uart_data,ok,,0x0000,,,,,8,1,48,"H",',
    '1,1,0,1,300,400,0.000002000000,0.000003000000,trigger,uart,uart_data,ok,PARITY|FRAMING,0x0180,,,,,8,1,69,"i",',
    '2,2,0,1,500,600,0.000004000000,0.000005000000,trigger,uart,uart_data,ok,,0x0000,,,,,8,3,2C 22 5C,",""\\\\",',
  ].join('\r\n') + '\r\n';
  assert.deepEqual(parseDecCsv(uart).map((e) => [e.start, e.kind, e.hex, e.ascii, e.flags]), [
    [-0.000001, 'uart_data', '48', 'H', ''], [0.000002, 'uart_data', '69', 'i', 'PARITY|FRAMING'],
    [0.000004, 'uart_data', '2C 22 5C', ',"\\\\', ''],
  ], 'rows by column name; a quoted field keeps its comma and its doubled quote');
  const dmx = parseDecCsv(['# format=openosc-decode-events-csv-v3', `kind,start_s,flags,data_hex,data_ascii,dmx_first_slot,dmx_slots,break_s,mab_s`,
    'dmx_packet,0.5,,00 FF,,1,2,0.000092,0.000012', ''].join('\n'));
  assert.deepEqual(dmx.map((e) => [e.start, e.kind, e.hex, e.ascii]), [[0.5, 'dmx_packet', '00 FF', '']], 'v3 (more columns, another order) by name, LF endings');
  assert.deepEqual(parseDecCsv('# events=0\r\n' + head + '\r\n'), [], 'no events: header only');
  // id_hex (0.23: address, ROM command, LED or PHY number; firmware csv_stream.cpp): empty for UART.
  const modbus = [head, '0,0,0,1,100,900,0.0001,0.0009,trigger,modbus,modbus_frame,ok,,0x0000,11,,,,8,6,03 00 6B 00 03,,crc16_modbus'].join('\n');
  assert.deepEqual(parseDecCsv(modbus).map((e) => [e.kind, e.id, e.hex]), [['modbus_frame', '11', '03 00 6B 00 03']], 'a Modbus frame keeps its address');
  assert.deepEqual(parseDecCsv(uart).map((e) => e.id), ['', '', ''], 'UART rows have no ID');
  // extra: the protocol's own non-empty columns, not the bookkeeping ones (event_index, end_s, status …).
  assert.deepEqual(parseDecCsv(modbus)[0].extra, { crc_model: 'crc16_modbus' }, 'Modbus: its CRC model in the details');
  assert.deepEqual(dmx[0].extra, { dmx_first_slot: '1', dmx_slots: '2', break_s: '0.000092', mab_s: '0.000012' }, 'DMX512 v3 columns in the details');

  // The Decoder table's filter: text in any shown cell, case ignored; "flagged only" and text must both pass.
  const [u0, u1, u2] = parseDecCsv(uart), [mb] = parseDecCsv(modbus);
  const shown = (text: string, flagged = false) => [u0, u1, u2].map((e) => decMatch(e, text, flagged));
  assert.deepEqual(shown(''), [true, true, true], 'empty filter: every row');
  assert.equal(decMatch(mb, '6b', false), true, 'hex byte, case ignored');
  assert.equal(decMatch(mb, '11', false), true, 'the ID cell');
  assert.equal(decMatch(mb, 'CRC16', false), true, 'a details value');
  assert.equal(decMatch(mb, 'model', false), true, 'a details name (shown as name=value)');
  assert.deepEqual(shown('framing'), [false, true, false], 'a flag, case ignored');
  assert.deepEqual(shown('uart_data'), [true, true, true], 'the kind');
  assert.deepEqual(shown('"'), [false, false, true], 'ASCII cell');
  assert.deepEqual(shown('zz'), [false, false, false], 'text in no cell');
  assert.deepEqual(shown('', true), [false, true, false], 'flagged only');
  assert.deepEqual(shown('48', true), [false, false, false], 'flagged only and text must both pass');
  assert.deepEqual(shown('69', true), [false, true, false], 'flagged row with the text');
}

// --- scopeDiff interleave: ACQ:INT does not release the panel's held record (0.23.10 scope.cpp, unlike
// Engine::apply), and a held record makes the meter refuse it (-221): WAV:SNAP goes right before it.
{
  const sc = useDev.getState().scope;
  for (const mode of ['ON', 'OFF', 'AUTO'] as const) {
    const from = { ...sc, interleave: mode === 'OFF' ? 'AUTO' as const : 'OFF' as const };
    assert.deepEqual(scopeDiff(from, { ...from, interleave: mode }), ['WAV:SNAP', `ACQ:INT ${mode}`], `interleave ${mode}`);
  }
  assert.ok(!scopeDiff(sc, { ...sc, tb: 2e-3 }).includes('WAV:SNAP'), 'other settings release it themselves');
}

// --- trigDiff: the meter refuses (-222) a band end that crosses the other (measured 0.21.19). Replaying the
// commands on that rule, every move must end at the target with no refusal. EDGE:LEV never in a band type.
{
  const T0 = useDev.getState().scope.trig;
  const at = (type: TrigType, lvLow: number, lvHigh: number) => ({ ...T0, type, lvLow, lvHigh });
  const replay = (from: { lvLow: number; lvHigh: number }, cmds: string[]) => {
    const band = { low: from.lvLow, high: from.lvHigh };
    for (const c of cmds) {
      const [, end, v] = c.match(/^TRIG:LEV:(LOW|HIGH) (\S+)$/) ?? [];
      if (!end) continue;
      if (end === 'LOW' ? +v > band.high : +v < band.low) assert.fail(`-222: ${c} with band ${band.low}..${band.high} (${cmds.join(' | ')})`);
      band[end === 'LOW' ? 'low' : 'high'] = +v;
    }
    return [band.low, band.high];
  };
  for (const [what, from, to] of [
    ['up past the old high', [0.5, 1], [1.5, 2]], ['down past the old low', [1.5, 2], [0.5, 1]],
    ['widen', [1, 1.5], [0.5, 2]], ['narrow', [0.5, 2], [1, 1.5]], ['high only', [0.5, 1], [0.5, 3]], ['low only', [0.5, 1], [0.8, 1]],
  ] as const) {
    for (const type of ['RUNT', 'SLOP'] as const) {
      const cmds = trigDiff(at(type, ...from), at(type, ...to), true);
      assert.deepEqual(replay({ lvLow: from[0], lvHigh: from[1] }, cmds), [...to], `${type} band ${what}`);
      assert.ok(!cmds.some((c) => c.startsWith('TRIG:EDGE:LEV')), `${type}: no EDGE:LEV for a band`);
    }
  }
  assert.deepEqual(trigDiff(at('RUNT', 0.5, 1), at('RUNT', 0.5, 1), true), [], 'unchanged band sends nothing');
  // The deciding level (firmware docs/SCOPE_TRIGGERS.md): runt + low, runt − high, rise high, fall low.
  assert.deepEqual((['RUNT', 'SLOP'] as const).flatMap((type) => (['POS', 'NEG'] as const).map((slope) => decidesHigh({ type, slope }))), [false, true, true, false]);
  // A type change goes first; Pulse keeps the single level.
  assert.deepEqual(trigDiff(at('EDGE', 0, 0), { ...at('PULS', 0, 0), when: 'LESS', level: 2 }, true), ['TRIG:MODE PULS', 'TRIG:WHEN LESS', 'TRIG:EDGE:LEV 2']);
  // Older firmware: whatever the store says, only the Edge settings go out.
  assert.deepEqual(trigDiff(at('EDGE', 0, 0), { ...at('RUNT', 0.5, 1), when: 'ANY', tUpp: 2e-6, level: 1 }, false), ['TRIG:EDGE:LEV 1']);
}

// --- genDiff: SOUR:FUNC must never be sent while the frequency is over the new shape's limit
{
  const g = useDev.getState().gen;
  assert.deepEqual(genDiff({ ...g, shape: 'SQU', freq: 1e6 }, { ...g, shape: 'SIN', freq: 343_999 }, G('ZT703S')), ['SOUR:FREQ 343999', 'SOUR:FUNC SINusoid']);
  assert.deepEqual(genDiff({ ...g, shape: 'SIN', freq: 1e3 }, { ...g, shape: 'SQU', freq: 5e5 }, G('ZT703S')), ['SOUR:FUNC SQUare', 'SOUR:FREQ 500000']);
  // ZT706S: lower amplitude before the shape/frequency change, higher after; no DAC level commands.
  assert.deepEqual(genDiff({ ...g, amp: 5, freq: 1e3 }, { ...g, amp: 3, freq: 8e6 }, G('ZT706S')), ['SOUR:VOLT 3.0', 'SOUR:FREQ 8000000']);
  assert.deepEqual(genDiff({ ...g, amp: 3, freq: 8e6 }, { ...g, amp: 5, freq: 1e3 }, G('ZT706S')), ['SOUR:FREQ 1000', 'SOUR:VOLT 5.0']);
  assert.deepEqual(genDiff(g, { ...g, low: 100, out: true }, G('ZT706S')), ['OUTP ON']);
  assert.deepEqual(genDiff(g, { ...g, low: 100, out: true }, G('ZT703S')), ['SOUR:LEV:LOW 100', 'OUTP ON']);
}

// --- AWG tables: the meter's CSV rules, presets spanning the code range, trace resampling, the block payload
{
  const z3 = MODELS.ZT703S.arb!, z6 = MODELS.ZT706S.arb!;
  const csv = '\uFEFFcode\r\n# ramp\r\n500\r\n\r\n1000\r\n1500\r\n2000\r\n';
  assert.deepEqual(parseArbCsv(csv, z3), { codes: Uint16Array.from([500, 1000, 1500, 2000]) }, 'docs/AWG.md example, BOM, CRLF, heading, comment');
  assert.match((parseArbCsv('code\n1\n2\n3\n4\n5\n4096\n', z3) as { error: string }).error, /^Line 7: "4096"/);
  assert.match((parseArbCsv('1\n2.5\n', z3) as { error: string }).error, /^Line 2/, 'a fraction is refused');
  assert.match((parseArbCsv('-1\n2\n', z3) as { error: string }).error, /^Line 1/, 'a negative first line is no heading');
  const lines = Array.from({ length: 300 }, (_, i) => i).join('\n');
  assert.match((parseArbCsv(lines, z6) as { error: string }).error, /20 to 255/);
  assert.equal((parseArbCsv(lines, z3) as { codes: Uint16Array }).codes.length, 300);
  for (const p of PRESETS.filter((x) => x.id !== 'dc')) for (const n of [20, 1024]) {
    const c = presetTable(p.id, n, 100, 3000)!;
    assert.deepEqual([c.length, Math.min(...c), Math.max(...c)], [n, 100, 3000], `${p.id} at ${n} spans 100..3000`);
  }
  assert.deepEqual(presetTable('noise', 50, 0, 4095), presetTable('noise', 50, 0, 4095), 'noise is stable');
  assert.deepEqual([...new Set(presetTable('dc', 64, 100, 3000))], [3000], 'DC: the high code throughout');
  const pulse = presetTable('pulse', 1000, 0, 4095)!;
  assert.equal(pulse.filter((c) => c === 4095).length, 100, 'pulse: 10 % duty');
  // Harmonics played 20 periods into the scope: the panel's THD reads √(0.1² + 0.05²) = 11.2 %.
  const harm = presetTable('harm', 1024, 0, 4095)!;
  const played = Float32Array.from({ length: 20 * 1024 }, (_, i) => (harm[i % 1024] / 4095) * 200 - 100);
  near(harmonics({ ch: 0, seq: 1, xinc: 1e-6, xorig: 0, volts: played, scale: { yinc: 1, zero: 0, yref: 128 }, clipped: false }, 20.3 / (played.length * 1e-6)).pct, 100 * Math.hypot(0.1, 0.05), 0.1, 'Harmonics preset THD');
  assert.ok(PRESETS.filter((x) => x.fine).map((x) => x.id).join() === 'burst,chirp,am', 'the 200-point note: Burst, Chirp, AM');
  // Silhouettes alternate top and bottom: at the middle of the heart the top dips to 0, the bottom is its point.
  const h = presetTable('heart', 1024, 0, 4095)!;
  assert.ok(h[0] === h[1] && h[512] === h[0] && h[513] === 0 && h[300] - h[301] > 2000, 'heart: flat outside, top then bottom inside');
  const d = presetTable('duck', 1024, 0, 4095)!;
  assert.ok(d[512] - d[513] > 1500 && Math.abs(d[50] - d[51]) < 100, 'duck: body filled top to bottom, the line into the beak thin');
  const ramp = Float32Array.from({ length: 1000 }, (_, i) => i / 999 - 0.5);
  assert.deepEqual([...fromTrace(ramp, 5, 0, 4000)!], [0, 1000, 2000, 3000, 4000], 'a ramp resamples to a ramp spanning low..high');
  assert.equal(fromTrace(new Float32Array(100).fill(1.2), 10, 0, 4095), null, 'flat trace refused');
  assert.deepEqual([...arbBlock(Uint16Array.from([1, 4095]))], [1, 0, 0xff, 0x0f]);
  assert.deepEqual([...codesOf(arbBlock(Uint16Array.from([10, 59, 2560, 4095])))], [10, 59, 2560, 4095]);
  assert.equal(rateError(6_250_001, z3), null, 'above 6.25 MS/s is the clock\'s call (-222)');
  assert.match(rateError(10_000_001, z3) ?? '', /1 to 10000000/);
  assert.match(rateError(1.5, z3) ?? '', /whole/);
}

// --- AWG: read back as AWG, never sent a frequency, left through the widest shape, restored by Bode
{
  const g = { ...useDev.getState().gen, freq: 2500 };
  const levels = ['Dedicated', '0', '4095', 'FACT'];
  const r = parseGen(['ARB', 'NAN', '50', '1', 'OFF', ...levels, '48000'], g, G('ZT703S'), true);
  assert.equal(r.shape, 'ARB', 'SOUR:FUNC? ARB reads as AWG');
  assert.equal(r.freq, 2500, 'the built-in frequency is kept under AWG (FREQ? is AWG repetition or NAN)');
  assert.equal(r.arbRate, 48000);
  assert.equal(parseGen(['SIN', '1000', '50', '0', 'OFF', ...levels], g, G('ZT703S'), false).arbRate, g.arbRate, 'no AWG query, rate kept');
  const arb = { ...g, shape: 'ARB' as const };
  assert.deepEqual(genDiff(g, arb, G('ZT703S')), ['SOUR:FUNC ARBitrary']);
  assert.deepEqual(genDiff(arb, { ...arb, freq: 9e5 }, G('ZT703S')), [], 'no SOUR:FREQ while AWG plays');
  assert.deepEqual(genDiff(arb, { ...g, shape: 'SIN', freq: 1e3 }, G('ZT703S')), ['SOUR:FUNC SQUare', 'SOUR:FREQ 1000', 'SOUR:FUNC SINusoid'], 'ZT703S leaves AWG through the square');
  assert.deepEqual(genDiff(arb, { ...g, shape: 'SIN', freq: 1e3 }, G('ZT706S')), ['SOUR:FUNC SINusoid', 'SOUR:FREQ 1000'], 'ZT706S: the sine is the widest');
  assert.deepEqual(genDiff(g, { ...arb, arbRate: 5000, out: true }, G('ZT703S')), ['SOUR:FUNC ARBitrary', 'SOUR:ARB:SRAT 5000', 'OUTP ON'], 'AWG and its rate before the output');
  assert.deepEqual(genRestore({ ...arb, out: true }, G('ZT703S')), ['OUTP ON', 'SOUR:FUNC ARBitrary'], 'Bode puts AWG back, no frequency or rate');
  assert.equal(genRestore(g, G('ZT703S'))[2], 'SOUR:FUNC SINusoid', 'a shape restores as before');
  assert.equal(genRestore({ ...g, shape: 'SQU', freq: 1e6 }, G('ZT703S'))[1], 'SOUR:FREQ 343999', 'the first SOUR:FREQ fits the sweep\'s sine');
  const arbOff = (m: 'ZT702S' | 'ZT703S' | 'ZT706S', fw: string) => openoscCaps(m, fw).why.arb?.text ?? null;
  assert.equal(arbOff('ZT702S', '0.23.20'), SQUARE_ONLY);
  assert.match(arbOff('ZT703S', '0.22.11') ?? '', /0\.22\.12/);
  assert.equal(arbOff('ZT706S', '0.23.20'), null);
  assert.ok(genHalvesScope(G('ZT703S'), { ...arb, out: true }), 'AWG plays through the DAC: scope halved');
}

// --- Bode re-range: one step up on clipping, straight down when tiny, else exactly unchanged ---
{
  const sine = (amp: number) => frame(0, 1000, 1e-5, (t) => amp * Math.sin(2 * Math.PI * 1000 * t));
  const steps = VDIV_MV.map((m) => m / 1000), i1v = steps.indexOf(1);
  assert.deepEqual(rerange([sine(4.5), sine(0.5), sine(2)].map(frameSpan), [1, 1, 1.0000001], [1, 1, 1]), [steps[i1v + 1], steps[i1v - 1], 1.0000001]);
  // A tiny channel lands in one call where one-step walking would end (≥ 1.5 div p-p, or 20 mV/div).
  for (const amp of [0.0001, 0.004, 0.017, 0.051, 0.13, 0.31, 0.7]) {
    let i = i1v;
    while (i > 0 && (2 * amp) / steps[i] < 1.5) i--;
    assert.deepEqual(rerange([sine(amp)].map(frameSpan), [1], [1]), [steps[i]], `${amp} V from 1 V/div`);
  }
  // Under one 8-bit code a signal reads flat: at 5 V/div (0.2 V codes) that is not proof of silence, so
  // the jump goes only where one code would show (0.1 V/div), not on to 20 mV where it could clip.
  const flat = { ...sine(0), scale: { yinc: 0.2, zero: 0, yref: 128 } };
  assert.deepEqual(rerange([flat].map(frameSpan), [5], [1]), [0.1]);
  // Tiny but offset (0.1 V DC): never down into a range its peak would clip, or it steps back up for ever.
  const offset = frame(0, 1000, 1e-5, (t) => 0.1 + 0.01 * Math.sin(2 * Math.PI * 1000 * t));
  assert.deepEqual([rerange([offset].map(frameSpan), [1], [1]), rerange([offset].map(frameSpan), [0.04], [1])], [[0.04], [0.04]]);
}

// --- Bode restore covers everything the sweep touches on the scope -------------------------
{
  const head = (c: string) => c.split(' ')[0];
  const touched = new Set([...sweepScope(true), ...pointCmds(1000, 1e-3), 'CHAN1:SCAL 1', 'CHAN2:SCAL 1'].map(head).filter((h) => !h.startsWith('SOUR') && h !== 'RUN'));
  assert.deepEqual(pointCmds(1000, 1e-3, 1e-3), ['SOUR:FREQ 1000'], 'an unchanged timebase is not sent again');
  const saved = {
    tb: '0.001', hoff: '0', swe: 'NORMal', stat: 'STOP', src: 'CHAN2', d1: '1', d2: '0',
    s1: '0.5', s2: '2', o1: '0.1', o2: '-0.4', p1: '10', p2: '1', c1: 'DC', c2: 'GND', roll: '1', mdep: '2.58048e+5',
    slope: 'NEG', nrej: '1', lev: '1.44375e+0', mode: 'RUNT', pos: '0', int: 'AUTO',
  };
  const restore = scopeRestore(saved);
  // ACQ:MDEP? is the planned length: 258 048 sent back would select 512K (measured), so snap it.
  assert.ok(restore.includes('ACQ:MDEP 262144') && restore.includes('ACQ:ROLL ON') && restore.includes('CHAN1:COUP DC') && restore.includes('CHAN2:COUP GND'), restore.join('; '));
  const at = (h: string) => restore.findIndex((c) => c.startsWith(h));
  assert.ok(at('ACQ:MDEP') > at('CHAN1:DISP') && at('ACQ:MDEP') > at('CHAN2:DISP'), 'depth restored after the channels');
  assert.ok(!scopeRestore({ ...saved, c1: '', mdep: 'NAN' }).some((c) => c.startsWith('CHAN1:COUP') || c.startsWith('ACQ:MDEP')), 'unreported coupling/depth skipped');
  assert.ok(sweepScope(true).indexOf('ACQ:MDEP 32768') > sweepScope(true).indexOf('CHAN2:DISP ON'), 'sweep: 32 768 per channel of two = the 64K budget, the smallest');
  // ACQ:MDEP is per enabled channel (firmware RecordBudget::covering): 2 channels on a 64K budget report 32 768.
  const two = (mdep: string) => scopeRestore({ ...saved, d2: '1', mdep }).find((c) => c.startsWith('ACQ:MDEP'));
  assert.deepEqual([two('3.2768e+4'), two('1.26976e+5'), two('2.58048e+5')], ['ACQ:MDEP 32768', 'ACQ:MDEP 131072', 'ACQ:MDEP 262144']);
  for (const h of touched) assert.ok(restore.some((c) => head(c) === h), `restore misses ${h}`);
  assert.ok(restore.includes('TRIG:SWE NORM') && restore.includes('TRIG:EDGE:SOUR CHAN2') && restore.at(-1) === 'STOP', restore.join('; '));
  assert.ok(scopeRestore({ ...saved, swe: 'SINGle', stat: 'WAIT' }).at(-1) === 'SING', 'single is restored with SING');
  assert.ok(!scopeRestore({ ...saved, s1: '' }).some((c) => c.startsWith('CHAN1:SCAL')), 'missing value is skipped');
  // The trigger type: Edge before any channel change, the user's type back only after the channels and the
  // level (in Runt/Rise-fall a V/div or offset change clamps the band's other level to the screen).
  const sweep = sweepScope(true), first = (list: string[], re: RegExp) => list.findIndex((c) => re.test(c));
  const last = (list: string[], re: RegExp) => list.findLastIndex((c) => re.test(c));
  assert.ok(first(sweep, /^TRIG:MODE EDGE$/) === 0 && first(sweep, /^CHAN\d:(SCAL|OFFS)/) > 0, `sweep: Edge first (${sweep.join('; ')})`);
  assert.ok(!sweepScope(false).some((c) => c.startsWith('TRIG:MODE')), 'older firmware: no TRIG:MODE');
  assert.ok(sweep.includes('TRIG:EDGE:LEV 0') && sweep.includes('TRIG:EDGE:SLOP POS') && sweep.includes('TRIG:EDGE:NREJ OFF'), 'an edge the AC sine always crosses');
  const lev = first(restore, /^TRIG:EDGE:LEV /), mode = first(restore, /^TRIG:MODE /);
  assert.ok(lev > last(restore, /^CHAN\d:(SCAL|OFFS|PROB)/) && mode > lev, `restore: channels, then level, then type (${restore.join('; ')})`);
  assert.ok(restore.includes('TRIG:EDGE:LEV 1.44375') && restore.includes('TRIG:MODE RUNT') && restore.includes('TRIG:EDGE:SLOP NEG') && restore.includes('TRIG:EDGE:NREJ ON'));
  assert.ok(!scopeRestore({ ...saved, mode: '' }).some((c) => c.startsWith('TRIG:MODE')), 'no type read (older firmware): none restored');
}

// --- unsavedData: the reload/close guard fires exactly when a log or a running sweep would be lost
const s0 = useDev.getInitialState();
for (const [s, want, what] of [
  [s0, false, 'fresh state'],
  [{ ...s0, logging: true }, false, 'logging armed, no rows yet'],
  [{ ...s0, dstats: { ...s0.dstats, n: 1 } }, true, 'DMM recorded readings'],
  [{ ...s0, bode: { ...s0.bode, running: true } }, true, 'Bode sweep running'],
  [{ ...s0, bode: { ...s0.bode, points: [{ f: 1, db: 0, ph: 0 }], zPoints: [{ f: 1, db: 0, ph: 0 }] } }, false, 'finished Bode results: kept (bodeSaved)'],
  [{ ...s0, bodeUnstored: true, bode: { ...s0.bode, zPoints: [{ f: 1, db: 0, ph: 0 }] } }, true, 'a finished result storage could not take'],
  [{ ...s0, bodeUnstored: true }, false, 'storing failed, no result shown'],
] as const) {
  assert.equal(unsavedData(s), want, `unsavedData: ${what}`);
}

// --- Recording: chunked columns, one NaN entry per gap, `gen` moves on clear and load ------------
{
  const r = new Recording();
  for (let i = 0; i < 1500; i++) r.push(1000 + i, i % 7);
  assert.equal(r.gap(2500), true, 'a gap after a value');
  assert.equal(r.gap(2501), false, 'never two gaps in a row');
  r.push(2400, 5); // the clock stepped back
  assert.deepEqual([r.length, r.valid, r.chunks.length], [1502, 1501, 2], 'across a chunk boundary');
  assert.ok(Number.isNaN(r.v(1500)) && r.t(1500) === 2500 && r.v(1499) === 1499 % 7, 'the gap is one entry, no repeated value');
  assert.equal(r.t(1501), 2500, 'a timestamp never goes back');
  const g = r.gen;
  const copy = new Recording();
  copy.load([r.chunk(0), r.chunk(1)]);
  assert.deepEqual([copy.length, copy.valid, copy.t(1501), copy.v(1023), copy.v(1024)], [r.length, r.valid, 2500, 1023 % 7, 1024 % 7], 'chunk export → load round trip');
  assert.ok(Number.isNaN(copy.v(1500)) && copy.gen !== 0, 'load keeps gaps and moves gen');
  assert.equal(r.chunk(1).t.length, 1502 - 1024, 'the tail is saved at its length');
  r.clear();
  assert.deepEqual([r.length, r.valid, r.chunks.length, r.gen !== g], [0, 0, 0, true], 'clear empties and moves gen');
  assert.equal(REC_MAX, 1_800_000);
}

// --- CSV parts: header once, one row per reading, no row for a break, the first four columns as before, then the
// session and the lap within it --------
{
  const r = new Recording();
  r.beginSession(0);
  r.startLap(); r.push(0, 1.5); r.push(1, 1.25); r.gap(2);
  r.startLap(); r.push(3, 2);
  const csv = r.csvParts('DC Voltage', 'V').join('');
  assert.equal(csv, 'time,function,value,unit,session,lap\n1970-01-01T00:00:00.000Z,DC Voltage,1.5,V,1,1\n1970-01-01T00:00:01.000Z,DC Voltage,1.25,V,1,1\n1970-01-01T00:00:03.000Z,DC Voltage,2,V,1,2\n');
}

// --- flushPlan: what a flush writes; a wrong plan corrupts the saved copy silently ---------------
{
  const plan = (saved: { gen: number; length: number }, gen: number, length: number, valid = length) => flushPlan(saved, { gen, length, valid });
  for (const [got, want, what] of [
    [plan({ gen: 1, length: 0 }, 1, 10), { clear: false, from: 0 }, 'first flush'],
    [plan({ gen: 1, length: 10 }, 1, 20), { clear: false, from: 0 }, 'append within the tail rewrites it'],
    [plan({ gen: 1, length: 1000 }, 1, 1030), { clear: false, from: 0 }, 'a tail sealed since the last flush is written once more'],
    [plan({ gen: 1, length: 1024 }, 1, 1030), { clear: false, from: 1 }, 'a chunk saved full is not rewritten'],
    [plan({ gen: 1, length: 3000 }, 2, 5), { clear: true, from: 0 }, 'clear then refill: old chunks must not survive'],
    [plan({ gen: 1, length: 3000 }, 2, 0, 0), { clear: true, from: null }, 'empty recording clears storage'],
    [plan({ gen: 1, length: 3000 }, 1, 3, 0), { clear: true, from: null }, 'no valid reading counts as empty'],
    [plan({ gen: 2, length: 0 }, 2, 0, 0), null, 'nothing saved, nothing recorded'],
    [plan({ gen: 1, length: 30 }, 1, 30), null, 'nothing changed'],
    [plan({ gen: 7, length: 1502 }, 7, 1502), null, 'just loaded'],
  ] as const) {
    assert.deepEqual(got, want, `flushPlan: ${what}`);
  }
}

// --- decimate: each column's real min and max at their own times; a gap breaks the line ----------
{
  const rec = (vals: number[], dt = 1) => { const r = new Recording(); vals.forEach((v, i) => (Number.isNaN(v) ? r.gap(i * dt) : r.push(i * dt, v))); return r; };
  const pairs = (d: { t: number[]; v: (number | null)[] }) => d.t.map((t, i) => [t, d.v[i]]);
  assert.deepEqual(pairs(decimate(rec([1, 2, 3, 4, 5]), 0, 10, 1200)), [[0, 1], [1, 2], [2, 3], [3, 4], [4, 5]], 'sparse columns are the readings as they are');
  assert.deepEqual(pairs(decimate(rec([1, 2, NaN, 3]), 0, 10, 1200)), [[0, 1], [1, 2], [2, 2], [2, null], [3, 3]], 'a gap: the held value to its time, then a break');
  const spike = Array.from({ length: 10000 }, (_, i) => (i === 5000 ? 9 : i === 7000 ? -4 : 1));
  const wide = decimate(rec(spike), 0, 10000, 10);
  assert.ok(wide.t.length <= 20 && wide.v.includes(9) && wide.v.includes(-4), 'a spike survives a wide column');
  assert.equal(wide.t[wide.v.indexOf(9)], 5000, 'at its own time');
  const desc = decimate(rec([5, 9, 1, 3]), 0, 4, 1);
  assert.deepEqual(pairs(desc), [[1, 9], [2, 1]], 'min and max in time order');
  const gapWide = decimate(rec([...Array(500).fill(1), NaN, ...Array(499).fill(2)]), 0, 1000, 1);
  assert.deepEqual(pairs(gapWide), [[0, 1], [500, 1], [500, null], [999, 2]], 'a gap inside a wide column breaks it');
  assert.deepEqual(decimate(rec([1, 2, 3, 4, 5, 6]), 2.5, 4.5, 1200).t, [2, 3, 4], 'the reading held into the window is included');
  assert.deepEqual(decimate(new Recording(), 0, 10).t, [], 'empty');
  assert.deepEqual(decimate(rec([1, NaN, 2, NaN, 3, NaN, 4]), 0, 6, 1200).gaps, [1, 3, 5], 'a marker per gap in sparse columns');
  assert.deepEqual(decimate(rec([...Array(300).fill(1), NaN, 1, NaN, ...Array(300).fill(1)]), 0, 600, 2).gaps, [300], 'one marker per wide column, at its first gap');

  // The block-summary path equals a plain per-column scan, gaps and ties included.
  const columnPoints = (r: Recording, idx: number[]) => {
    const vals = idx.filter((i) => !Number.isNaN(r.v(i))), gaps = idx.filter((i) => Number.isNaN(r.v(i)));
    const pts: [number, number | null][] = [];
    if (vals.length) {
      const lo = vals.reduce((a, i) => (r.v(i) < r.v(a) ? i : a)), hi = vals.reduce((a, i) => (r.v(i) >= r.v(a) ? i : a));
      pts.push([r.t(lo), r.v(lo)]);
      if (hi !== lo) pts.push([r.t(hi), r.v(hi)]);
      if (r.t(hi) < r.t(lo)) pts.reverse();
    }
    for (const g of new Set([gaps[0], gaps.at(-1)].filter((g) => g !== undefined))) {
      if (g > 0 && !Number.isNaN(r.v(g - 1))) pts.push([r.t(g), r.v(g - 1)]);
      pts.push([r.t(g), null]);
    }
    return pts.sort((p, q) => p[0] - q[0]);
  };
  const naive = (r: Recording, x0: number, x1: number, cols: number) => {
    const w = x1 > x0 ? (x1 - x0) / cols : 1, byCol = new Map<number, number[]>();
    let i0 = 0;
    while (i0 + 1 < r.length && r.t(i0 + 1) <= x0) i0++;
    for (let i = i0; i < r.length && r.t(i) <= x1; i++) {
      const c = Math.floor((r.t(i) - x0) / w);
      if (!byCol.has(c)) byCol.set(c, []);
      byCol.get(c)!.push(i);
    }
    return [...byCol.values()].flatMap((idx) => columnPoints(r, idx));
  };
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const r = new Recording();
  for (let i = 0; i < 200_000; i++) (rnd() < 0.001 ? r.gap(i / 3) : r.push(i / 3, Math.round(rnd() * 50) / 10));
  for (const [x0, x1, cols] of [[0, r.t(r.length - 1), 1200], [100, 5000, 300], [-50, 70_000, 7], [20_000, 20_010, 1200], [1234.5, 60_000, 1200]]) {
    assert.deepEqual(pairs(decimate(r, x0, x1, cols)), naive(r, x0, x1, cols), `summary path = plain scan for [${x0}, ${x1}] / ${cols}`);
  }
}

// --- decimate cost: a week at the limit reads block summaries, not every reading. A ratio, not a
// time, so a slow CI runner can't fail it (measured 4×; with the summary path off it is below 1×).
{
  const r = new Recording();
  for (let i = 0; i < REC_MAX; i++) (i % 9000 === 0 ? r.gap(i / 3) : r.push(i / 3, Math.sin(i / 1e4)));
  const x1 = r.t(r.length - 1), cols = 1200, w = x1 / cols;
  const rawScan = () => {
    const lo = new Float64Array(cols + 1).fill(Infinity), hi = new Float64Array(cols + 1).fill(-Infinity);
    for (const ch of r.chunks) for (let j = 0; j < ch.t.length; j++) { const c = Math.floor(ch.t[j] / w), v = ch.v[j]; if (v < lo[c]) lo[c] = v; if (v >= hi[c]) hi[c] = v; }
    return lo;
  };
  const median = (f: () => unknown) => {
    const ms: number[] = [];
    for (let k = 0; k < 15; k++) { const s = performance.now(); f(); ms.push(performance.now() - s); }
    return ms.sort((a, b) => a - b)[7];
  };
  const fast = median(() => decimate(r, 0, x1, cols)), raw = median(rawScan);
  assert.ok(raw / fast >= 2, `decimate ${fast.toFixed(2)} ms vs raw scan ${raw.toFixed(2)} ms`);
}

// --- host UART decoder: synthetic lines with known bytes, timing, errors and polarity ------------
{
  type Item = number | { space: number } | { mark: number }; // a character, or the line held for seconds
  type Synth = { baudErr?: number; noise?: number; idleBefore?: number; hi?: number; lo?: number; badParity?: boolean; stopSpace?: boolean };
  // One item as [MARK?, seconds] segments on the wire, for a sender whose bit lasts T.
  const itemSegs = (it: Item, cfg: UartCfg, T: number, o: Synth): [boolean, number][] => {
    if (typeof it !== 'number') return ['space' in it ? [false, it.space] : [true, it.mark]];
    const data = Array.from({ length: cfg.bits }, (_, k) => (it >> (cfg.lsbFirst === false ? cfg.bits - 1 - k : k)) & 1);
    const odd = data.reduce((s, b) => s + b, 0) % 2 === 1;
    const parity: [boolean, number][] = cfg.parity === 'N' ? [] : [[(cfg.parity === 'E' ? odd : !odd) !== !!o.badParity, T]];
    return [[false, T], ...data.map((b): [boolean, number] => [b === 1, T]), ...parity, [!o.stopSpace, cfg.stop * T]];
  };
  // The waveform a UART would put on the wire, sampled at fs. idleBefore and the 2-bit tail are in
  // bits; baudErr runs the sender's clock off the receiver's setting; noise is uniform ± volts.
  const synthUart = (items: Item[], cfg: UartCfg, fs: number, o: Synth = {}) => {
    const T = 1 / (cfg.baud * (1 + (o.baudErr ?? 0)));
    const segs: [boolean, number][] = [[true, (o.idleBefore ?? 3) * T], ...items.flatMap((it) => itemSegs(it, cfg, T, o)), [true, 2 * T]];
    const total = segs.reduce((s, [, d]) => s + d, 0), v = new Float32Array(Math.floor(total * fs));
    const mark = cfg.inverted ? (o.lo ?? 0) : (o.hi ?? 3.3), space = cfg.inverted ? (o.hi ?? 3.3) : (o.lo ?? 0);
    let seed = 12345, k = 0, end = segs[0][1];
    for (let n = 0; n < v.length; n++) {
      while (n / fs >= end && k < segs.length - 1) end += segs[++k][1];
      seed = (seed * 1103515245 + 12345) >>> 0;
      v[n] = (segs[k][0] ? mark : space) + (o.noise ?? 0) * (2 * (seed / 2 ** 32) - 1);
    }
    return v;
  };
  const cfgOf = (baud: number, fmt: string, extra: Partial<UartCfg> = {}): UartCfg => ({
    baud, bits: +fmt[0] as UartCfg['bits'], parity: fmt[1] as UartCfg['parity'], stop: +fmt.slice(2) as UartCfg['stop'],
    inverted: false, threshold: 1.65, hysteresis: 0.3, ...extra,
  });
  const run = (v: Float32Array, cfg: UartCfg, fs: number, line = 'CH1') =>
    decodeUart(levels(v, cfg.threshold, cfg.hysteresis, cfg.inverted), 1 / fs, cfg, line);
  const text = (s: string) => [...s].map((c) => c.charCodeAt(0));

  // 'Hello' at 38400 8O1, 10 samples per bit: exact bytes, each start within one bit of its edge.
  const sony = cfgOf(38400, '8O1'), fsSony = 384000;
  const hello = run(synthUart(text('Hello'), sony, fsSony), sony, fsSony);
  assert.deepEqual(hello.map((b) => [b.value, b.err, b.line]), text('Hello').map((c) => [c, undefined, 'CH1']), 'Hello 8O1');
  hello.forEach((b, k) => near(b.t, (3 + 11 * k) / 38400, 1 / 38400, `Hello byte ${k} time`));
  // MSB first, for the odd device that sends so.
  const msb = cfgOf(38400, '8N1', { lsbFirst: false });
  assert.deepEqual(run(synthUart([0x01, 0x80], msb, fsSony), msb, fsSony).map((b) => b.value), [0x01, 0x80], 'MSB first');

  // 9600 8N1 with the sender's clock 3 % off either way: sampling from each start edge keeps the drift
  // under half a bit over the frame.
  const visca = cfgOf(9600, '8N1');
  for (const baudErr of [0.03, -0.03]) {
    const got = run(synthUart(text('Test 123'), visca, 96000, { baudErr }), visca, 96000);
    assert.deepEqual(got.map((b) => [b.value, b.err]), text('Test 123').map((c) => [c, undefined]), `9600 8N1 at ${baudErr * 100} % baud error`);
  }

  // A wrong parity bit keeps the value and marks it; a SPACE stop bit is a framing error.
  const tsl = cfgOf(38400, '8E1');
  assert.deepEqual(run(synthUart([0x41, 0x5a], tsl, fsSony, { badParity: true }), tsl, fsSony).map((b) => [b.value, b.err]), [[0x41, 'parity'], [0x5a, 'parity']], 'parity error');
  assert.deepEqual(run(synthUart([0x41], sony, fsSony, { stopSpace: true }), sony, fsSony).map((b) => [b.value, b.err]), [[0x41, 'framing']], 'framing error');

  // A 2 ms SPACE at 9600 (a frame is 1.04 ms) is one break, then the line decodes on.
  const brk = run(synthUart([0x55, { space: 0.002 }, { mark: 0.0005 }, 0x55], visca, 96000), visca, 96000);
  assert.deepEqual(brk.map((b) => [b.value, b.err]), [[0x55, undefined], [0, 'break'], [0x55, undefined]], '2 ms SPACE is one break');

  // Inverted polarity: idle low on the wire, decoded with inverted set.
  const inv = cfgOf(38400, '8N1', { inverted: true });
  assert.deepEqual(run(synthUart(text('Hi'), inv, fsSony), inv, fsSony).map((b) => b.value), text('Hi'), 'inverted polarity');

  // DMX512 at 250 kBd 8N2: break (>= 88 µs), mark after break, start code 00, three slots.
  const dmx = cfgOf(250000, '8N2'), fsDmx = 2.5e6;
  const pkt = run(synthUart([{ space: 100e-6 }, { mark: 12e-6 }, 0x00, 0x10, 0x80, 0xff], dmx, fsDmx), dmx, fsDmx);
  assert.deepEqual(pkt.map((b) => [b.value, b.err]), [[0, 'break'], [0, undefined], [0x10, undefined], [0x80, undefined], [0xff, undefined]], 'DMX break + start code + 3 slots');

  // An RS-422 pair as two single-ended channels: A swings ±2.5 V, B is its complement.
  const pairCfg = cfgOf(38400, '8N1', { threshold: 0, hysteresis: 0.5 });
  const a = synthUart(text('RS422'), pairCfg, fsSony, { hi: 2.5, lo: -2.5 }), b = a.map((x) => -x);
  const d = differential({ seq: 7, xinc: 1 / fsSony, volts: a }, { seq: 7, xinc: 1 / fsSony, volts: b });
  near(d[0], 5, 1e-6, 'differential idle = A - B');
  const [pair] = lineSources([{ ch: 0, seq: 7, xinc: 1 / fsSony, volts: a }, { ch: 1, seq: 7, xinc: 1 / fsSony, volts: b }], 'pair');
  const pairBytes = decodeLine(pair, pairCfg, { threshold: 0, hysteresis: 0.5 }).bytes;
  assert.deepEqual(pairBytes.map((x) => [x.value, x.line]), text('RS422').map((c) => [c, 'CH1-CH2']), 'differential pair decodes as CH1-CH2');
  assert.deepEqual([d.length, run(d, pairCfg, fsSony, 'CH1-CH2').length], [a.length, 5], 'differential keeps every sample');
  assert.throws(() => differential({ seq: 7, xinc: 1e-6, volts: a }, { seq: 8, xinc: 1e-6, volts: b }), /records differ/, 'mismatched seq throws');
  assert.throws(() => differential({ seq: 7, xinc: 1e-6, volts: a }, { seq: 7, xinc: 2e-6, volts: b }), /intervals differ/, 'mismatched xinc throws');
  assert.throws(() => lineSources([{ ch: 0, seq: 1, xinc: 1e-6, volts: a }], 'duplex'), /Turn on CH2/, 'full duplex needs both channels');

  // autoBaud: a mixed-byte stream at 38400 and at 9600, sampled at 1 MSa/s (not a whole number of
  // samples per bit), snaps to the standard rate; a rate far from any standard comes back measured.
  const fsAuto = 1e6;
  for (const [baud, msg] of [[38400, 'Hello, world! 0x55'], [9600, 'VISCA 81 01 06 01']] as const) {
    const c = cfgOf(baud, '8N1'), lv = levels(synthUart(text(msg), c, fsAuto), 1.65, 0.3, false);
    assert.equal(autoBaud(lv, 1 / fsAuto)?.baud, baud, `autoBaud ${baud}`);
  }
  const odd = autoBaud(levels(synthUart(text('UUUU'), cfgOf(14000, '8N1'), fsAuto), 1.65, 0.3, false), 1 / fsAuto);
  near(odd?.baud ?? 0, 14000, 140, 'autoBaud off-standard rate is measured');
  assert.equal(autoBaud(new Uint8Array(100).fill(1), 1e-6), null, 'autoBaud on an idle line');

  // levels(): noise inside the band never flips the state; the first sample's side starts it.
  assert.deepEqual([...levels([0, 1.6, 1.7, 1.6, 1.7, 3.3, 1.6, 1.7, 1.5, 0], 1.65, 0.4, false)], [0, 0, 0, 0, 0, 1, 1, 1, 1, 0], 'Schmitt trigger holds inside the band');
  assert.deepEqual([...levels([2, 3.3, 0], 1.65, 0.4, true)], [0, 0, 1], 'inverted: high is SPACE');
  const noisy = synthUart(text('Noise'), sony, fsSony, { noise: 0.15 });
  assert.deepEqual(run(noisy, sony, fsSony).map((x) => [x.value, x.err]), text('Noise').map((c) => [c, undefined]), 'noise smaller than the band');
  const lvl = autoLevels(synthUart(text('Hello'), sony, fsSony, { hi: 5, lo: 0 }));
  near(lvl.threshold, 2.5, 1e-6, 'autoLevels threshold mid-swing');
  near(lvl.hysteresis, 0.5, 1e-6, 'autoLevels band 10 % of the swing');
  // Auto on a mostly idle line: one Sony command (4 bytes, ~1 ms) in a 200 ms record is under 0.5 % SPACE
  // samples, a percentile-based swing would miss it. A 2-sample spike to 12 V must not set the swing.
  const sparse = synthUart([0x20, 0x00, 0x20, 0x01], sony, fsSony, { hi: 4, lo: 1, idleBefore: 8000 });
  sparse[100] = 12; sparse[101] = 12;
  const sl = autoLevels(sparse);
  near(sl.threshold, 2.5, 1e-6, 'autoLevels on a sparse line with a spike');
  const auto1 = decodeLine({ line: 'CH1', volts: sparse, dt: 1 / fsSony }, sony, null);
  assert.deepEqual([auto1.auto, auto1.bytes.map((x) => [x.value, x.err])], [true, [[0x20, undefined], [0x00, undefined], [0x20, undefined], [0x01, undefined]]], 'Auto level decodes a sparse single-ended line');
  // An idle line (noise only) under Auto decodes nothing instead of noise crossings, and says why.
  const idle = Float32Array.from({ length: 5000 }, (_, k) => 3.3 + 0.02 * Math.sin(k * 1.7));
  const idleR = decodeLine({ line: 'CH2', volts: idle, dt: 1 / fsSony }, sony, null);
  assert.deepEqual([idleR.bytes.length, idleR.note?.startsWith('No traffic')], [0, true], 'Auto on an idle line');
  // An idle line at a too-slow record gives both notes, the slow one first.
  const idleSlow = decodeLine({ line: 'CH1', volts: idle, dt: 1 / 25000 }, { ...sony, baud: 250000 }, null);
  assert.ok(idleSlow.note?.startsWith('Record too slow') && idleSlow.note.includes('No traffic'), 'slow and idle notes together');

  // Packet CSV: quoting of commas and quotes in detail, and the kind filter.
  const pk = (kind: PacketKind, detail: string): Packet => ({ t: 1.5, line: 'CH1', bytes: [0xa0, 0x01], proto: 'sony9', kind, name: 'n', detail, check: 'ok' });
  const csvAll = packetsCsv([pk('command', 'a, "b"'), pk('reply', 'x')]).trim().split('\n');
  assert.deepEqual([csvAll.length, csvAll[1].includes('"a, ""b"""'), packetsCsv([pk('command', 'a'), pk('reply', 'x')], 'reply').trim().split('\n').length], [3, true, 2], 'packets csv');

  // Hookup guide: every protocol has a pinout, no pin is listed twice, the warning is fixed text.
  for (const p of PROTOCOLS) {
    const h = HOOKUPS[p.id];
    assert.ok(h && h.pins.length >= 2, `${p.id} has a pinout`);
    const keys = h.pins.map((x) => x.pin);
    assert.equal(new Set(keys).size, keys.length, `${p.id}: no pin assigned twice`);
  }
  assert.ok(/not isolated/.test(HOOKUP_WARNING), 'hookup warning');

  // DMM checks (#145): tolerance window, SI input, E-series sorting, dB.
  assert.deepEqual([parseSi('4.7k'), parseSi('1.5k'), parseSi('1,5 M'), parseSi('abc'), parseSi('10e3')], [4700, 1500, 1.5e6, null, 10000], 'parseSi');
  const lim = tolLimits(100, 5);
  assert.deepEqual([inLimits(104.9, lim), inLimits(95, lim), inLimits(105.1, lim), inLimits(94.9, lim), inLimits(null, lim)], [true, true, false, false, null], 'tolerance window');
  assert.deepEqual([sortPart(4650, 'E24', 5)?.nominal, sortPart(4650, 'E12', 5)?.nominal, sortPart(98e3, 'E24', 1)?.ok, sortPart(0, 'E24', 5)], [4700, 4700, false, null], 'E-series sort');
  const bn = addPart(addPart(addPart(emptyBins(), 4700, 'E24', 5), 4650, 'E24', 5), 6000, 'E24', 1);
  assert.deepEqual([bn.by.get(4700), bn.reject], [2, 1], 'bins and reject');
  near(dBV(1)!, 0, 1e-12, 'dBV 1 V'); near(dBu(0.7746)!, 0, 1e-3, 'dBu'); near(dBm(0.7746, 600)!, 0, 1e-3, 'dBm 600 ohm');
  assert.deepEqual([dBV(0), dBm(1, 0)], [null, null], 'dB of zero');

  // Measurement report (#81): one self-contained page, text escaped, only a PNG/JPEG data URL becomes an image.
  const rep = buildReport({ title: 'T <b>', date: new Date('2026-12-16T10:00:00Z'), device: { model: 'ZT703S', serial: 'S1', fw: '0.21.19' }, image: 'data:image/png;base64,AAAA', settings: [['Timebase', '1 ms/div']], meas: { head: ['M', 'CH1', 'CH2'], rows: [['vpp', '3.3', '—']] }, dmm: null });
  assert.deepEqual([rep.includes('T &lt;b&gt;'), rep.includes('<img alt="Screenshot" src="data:image/png;base64,AAAA">'), rep.includes('2026-12-16 10:00:00 UTC'), rep.includes('ZT703S'), rep.includes('Multimeter statistics'), /<script|https?:\/\//.test(rep)], [true, true, true, true, false, false], 'report page');
  assert.ok(!buildReport({ title: 'x', date: new Date(0), device: null, image: 'javascript:alert(1)', settings: [], meas: null, dmm: null }).includes('<img'), 'report: foreign image URL dropped');
  assert.equal(esc('a&"\'<'), 'a&amp;&quot;&#39;&lt;', 'report: escape');

  // Sniff session (#96): gaps marked, totals, the pattern stop, the cap drops the oldest.
  {
    const pk = (t: number, kind: PacketKind, bytes: number[], check: 'ok' | 'bad' = 'ok'): Packet => ({ t, line: 'CH1', bytes, proto: 'sony9', kind, name: 'n', detail: '', check });
    const r1 = addSessionRecord(emptySession(), { at: 0, span: 1, packets: [pk(0.1, 'command', [0x20, 0x01]), pk(0.5, 'nak', [0x12, 0x12], 'bad')] }, { pattern: [0x99] });
    const r2 = addSessionRecord(r1.session, { at: 3, span: 1, packets: [pk(0.2, 'reply', [0x10])] }, { pattern: [0x12, 0x12] });
    const gaps = r2.session.rows.filter((r) => r.kind === 'gap');
    assert.deepEqual([r1.hit, r2.hit, gaps.length, gaps[0]?.kind === 'gap' && gaps[0].seconds, r2.session.totals, r2.session.rows.at(-1)?.kind === 'packet' && r2.session.rows.at(-1)!.kind === 'packet' ? (r2.session.rows.at(-1) as { p: Packet }).p.t : null],
      [false, false, 1, 2, { packets: 3, bad: 1, nak: 1, errors: 0 }, 3.2], 'session: gap row, totals, session time');
    const hit = addSessionRecord(r1.session, { at: 1, span: 1, packets: [pk(0, 'nak', [0x01, 0x12, 0x12])] }, { pattern: [0x12, 0x12] });
    assert.equal(hit.hit, true, 'session: pattern inside a packet stops the sniff');
    let capped = emptySession();
    for (let k = 0; k < 5; k++) capped = addSessionRecord(capped, { at: k * 2, span: 1, packets: [pk(0, 'command', [k]), pk(0.5, 'command', [k])] }, { cap: 4 }).session;
    const left = capped.rows.flatMap((r) => (r.kind === 'packet' ? [r.p.bytes[0]] : []));
    assert.deepEqual([left, capped.dropped, capped.rows[0].kind], [[3, 3, 4, 4], 6, 'packet'], 'session: cap drops the oldest, a leading gap goes too');
    assert.deepEqual([patternBytes(''), patternBytes('90 60 41'), 'error' in (patternBytes('zz') as object)], [null, [0x90, 0x60, 0x41], true], 'session: pattern text');
    assert.ok(totalsText(capped).includes('6 oldest dropped'), 'session: totals line');
  }

  // Edge latency (#119): debounce of a bouncing relay, filter pairing, both kinds of miss, the edge cut by the record end.
  {
    const dtE = 1e-4, n = 10000; // 1 s at 10 kSa/s
    const v = new Float32Array(n);
    const hi = (from: number, to: number) => v.fill(3.3, from, to);
    hi(1000, 1010); hi(1020, 1030); hi(1040, 5000); // a bouncing relay closes at 0.1 s (bounces within 4 ms), opens at 0.5 s
    hi(9990, n); // an edge in the last millisecond
    const raw = detectEdges(v, dtE, { threshold: 1.5, hysteresis: 0.2, edge: 'rise', debounceS: 0 });
    const deb = detectEdges(v, dtE, { threshold: 1.5, hysteresis: 0.2, edge: 'rise', debounceS: 0.005 });
    const both = detectEdges(v, dtE, { threshold: 1.5, hysteresis: 0.2, edge: 'both', debounceS: 0.005 });
    assert.deepEqual([raw.length, deb.map((e) => +e.t.toFixed(4)), both.length], [4, [0.1, 0.999], 3], 'edges: relay bounce debounced');
    const pk = (t: number, name: string, bytes: number[]): Packet => ({ t, line: 'CH2', bytes, proto: 'tsl31', kind: 'data', name, detail: '', check: 'ok' });
    const res = edgeLatency(deb, [pk(0.112, 'Tally', [0x81, 0x31]), pk(0.113, 'Other', [0x82]), pk(0.7, 'Tally', [0x81, 0x31])], 1, { windowS: 0.05, filter: { name: 'tally' } });
    assert.deepEqual([res.pairs.length, res.pairs[0] && +(res.pairs[0].latencyS * 1000).toFixed(1), res.noMessage.length, res.noEdge.length, res.cut.length, res.stats?.n], [1, 12, 0, 1, 1, 1], 'edge latency: filter pairing, message without edge, edge at the record end is no miss');
    const miss = edgeLatency(deb.slice(0, 1), [], 1, { windowS: 0.05 });
    assert.deepEqual([miss.noMessage.length, miss.stats], [1, null], 'edge latency: edge without a message');
    const pre = edgeLatency(deb.slice(0, 1), [pk(0.12, 'x', [0x90, 0x41]), pk(0.121, 'x', [0x81])], 1, { windowS: 0.05, filter: { hexPrefix: [0x81] } });
    assert.deepEqual([pre.pairs.length, +(pre.pairs[0].latencyS * 1000).toFixed(1)], [1, 21], 'edge latency: hex prefix filter');
    assert.deepEqual([latencyHistogram([{ latencyS: 0.01 }, { latencyS: 0.02 }, { latencyS: 0.02 }], 2), latencyCsv(res).split('\n')[0]], [[0, 3], 'edge_s,message_s,latency_ms,message'], 'edge latency: histogram and csv');
  }

  // Math traces, references, mask and limits (#141-#144, pure functions).
  {
    const fr = (ch: 0 | 1, vals: number[], xinc = 1): Frame => ({ ch, seq: 1, xinc, xorig: 0, volts: Float32Array.from(vals) });
    const a = fr(0, [1, 2, 3, 4]), b = fr(1, [2, 2, 2, 0]);
    assert.deepEqual([...mathTrace('add', a, b).volts, ...mathTrace('sub', a, b).volts, ...mathTrace('mul', a, b, 0.5).volts], [3, 4, 5, 4, -1, 0, 1, 4, 1, 2, 3, 0], 'math: add, sub, mul with factor');
    assert.deepEqual([mathTrace('div', a, b).volts[3], mathTrace('mul', a, b, 1, 'V', 'A').unit, mathTrace('int', a, null).unit], [NaN, 'V·A', 'V·s'], 'math: division by zero and units');
    assert.deepEqual([...mathTrace('int', a, null).volts, ...mathTrace('inv', a, null).volts], [1, 3, 6, 10, -1, -2, -3, -4], 'math: integrate and invert');
    assert.deepEqual([...mathTrace('diff', fr(0, [0, 2, 4, 6], 2), null).volts], [1, 1, 1, 1], 'math: derivative of a ramp');
    assert.throws(() => mathTrace('add', a, null), 'math: needs both channels');
    const ts = traceStats(Float32Array.from([1, NaN, 3]));
    assert.deepEqual([ts?.min, ts?.max, ts?.mean, ts?.pp], [1, 3, 2, 2], 'trace stats ignore NaN');
    const ref = { name: 'r', xinc: 1, volts: Float32Array.from([0, 1, 2, 3]) };
    assert.deepEqual([...alignRef(ref, 3, 2)].map((x) => (Number.isNaN(x) ? 'nan' : x)), [0, 2, 'nan'], 'reference resampled by time, outside is NaN');
    const live = Float32Array.from([0, 1.5, 2, 3]);
    const d = diffTrace(live, 1, ref);
    near(d.rms!, Math.sqrt(0.25 / 4), 1e-9, 'reference: rms deviation');
    const mk = maskCheck(live, 1, ref, 0.4), ok = maskCheck(live, 1, ref, 0.6);
    assert.deepEqual([mk.pass, mk.failed, mk.regions, ok.pass], [false, 1, [[1, 2]], true], 'mask: failing region marked, tolerance widens it');
    const lim = checkLimits({ vpp: 5.05, freq: 1000 }, [{ key: 'vpp', lo: 4.9, hi: 5.1 }, { key: 'freq', nominal: 1000, pct: 1 }, { key: 'rms', lo: 1 }, { key: 'vpp', hi: 5 }]);
    assert.deepEqual(lim.map((r) => r.pass), [true, true, false, false], 'limits: window, nominal +-%, missing value, upper only');
    const t = tallyAdd(tallyAdd({ tested: 0, passed: 0, failed: 0 }, true), false);
    assert.deepEqual(t, { tested: 2, passed: 1, failed: 1 }, 'tally');
    let r = runEmpty();
    for (const x of [2, 4, 4, 4, 5, 5, 7, 9]) r = runAdd(r, x);
    near(r.mean, 5, 1e-12, 'running mean'); near(runSigma(r), Math.sqrt(32 / 7), 1e-12, 'running sigma (n-1)');
    assert.deepEqual([r.min, r.max, runAdd(r, NaN).n], [2, 9, 8], 'running min/max, NaN skipped');
  }

  // B4 lens frames (#21): length, function, data, checksum summing to 0; unknown codes stay raw; resync after a bad byte.
  {
    const bt = (vals: number[], t0 = 0): SerialByte[] => vals.map((value, i) => ({ t: t0 + i * 10 / 38400, value, line: 'CH1' }));
    const fr = (code: number, data: number[]) => { const v = [data.length, code, ...data]; return [...v, (256 - (v.reduce((x, y) => x + y, 0) & 0xFF)) & 0xFF]; };
    const good = parseB4Lens(bt(fr(0x3F, [0x80, 0x00])));
    assert.deepEqual([good.length, good[0].check, good[0].name, good[0].detail], [1, 'ok', 'Function 0x3F (unknown)', 'data 80 00'], 'b4lens: good frame, a code not in the table stays raw');
    const bad = fr(0x30, [0x80, 0x00]);
    bad[4] ^= 0x01;
    assert.deepEqual([parseB4Lens(bt(bad))[0].check, parseB4Lens(bt(bad))[0].err], ['bad', 'checksum error'], 'b4lens: bad checksum');
    const two = parseB4Lens(bt([...fr(0x01, []), ...fr(0x02, [0x11])]));
    assert.deepEqual(two.map((p) => [p.check, p.bytes.length]), [['ok', 3], ['ok', 4]], 'b4lens: two back-to-back frames');
    const re = parseB4Lens(bt([0xEE, ...fr(0x01, [])]));
    assert.deepEqual(re.map((p) => p.check), ['bad', 'ok'], 'b4lens: resync after a corrupt byte');
    assert.deepEqual([percent16(0, 0), +percent16(0x7F, 0xFF).toFixed(2), percent16(0xFF, 0xFF)], [0, 50, 100], 'b4lens: 16-bit position as percent');
    // The function code table and data formats of the L10 specification 1.40 (416B10443504).
    const d1 = (code: number, ...data: number[]) => { const p = parseB4Lens(bt(fr(code, data)))[0]; return `${p.kind} | ${p.name} | ${p.detail}`; };
    assert.deepEqual(fr(0x20, [0x80, 0x80]), [0x02, 0x20, 0x80, 0x80, 0xDE], 'b4lens fixture: the example frame of p. 5');
    assert.deepEqual([d1(0x31), d1(0x31, 0, 0), d1(0x31, 0x7F, 0xFF), d1(0x31, 0xFF, 0xFF)],
      ['command | Zoom position | request', ...['0.0', '50.0', '100.0'].map((x) => `reply | Zoom position | ${x} % (0 wide, 100 tele)`)], 'b4lens: zoom position at 0, 50 and 100 %');
    assert.deepEqual([d1(0x20, 0x80, 0x80), d1(0x20)], ['command | Iris control | 50.2 % (0 closed, 100 open)', 'ack | Iris control | acknowledged'], 'b4lens: control and its ACK');
    assert.deepEqual([d1(0x11, ...[...'XA20x'].map((c) => c.charCodeAt(0))), d1(0x13, 0xE0, 0x00), d1(0x14, 0xB2, 0x08), d1(0x16, 0xF0, 0x09)],
      ['reply | Lens name 1 | "XA20x"', 'reply | Open F number | F2.0', 'reply | Tele-end focal length | 5.2 mm', 'reply | MOD | 0.9 m'], 'b4lens: name, F number (p. 11), B208H = 5.2 mm (p. 11), MOD');
    assert.deepEqual([d1(0x52, 0xFF), d1(0x42, 0xCF), d1(0x54, 0xF9), d1(0x56, 0xFE)],
      ['reply | Switch 2 position | forced iris servo on · iris remote', 'command | Switch 2 control | forced iris servo off · iris auto',
        'reply | Switch 4 position | iris host · zoom host · focus local', 'reply | Switch 6 position | stabilizer on'], 'b4lens: switch bits');
    assert.deepEqual([0xFF, 0xFE, 0xEE, 0xF1, 0xE0, 0x7F, 0xFD].map((v) => d1(0x53, v).split(' | ')[2]),
      ['extender x1.0', 'extender x2.0', 'extender x2.4 · 4:3 mode', 'extender x0.8', 'extender x1.2 · 4:3 mode', 'projector on', 'extender code D'], 'b4lens: extender table (p. 15)');
    assert.deepEqual([d1(0x43, 0xFE), d1(0x43, 0xF1)], ['command | Switch 3 control | extender x2.0 (4:3 mode: x2.4)', 'command | Switch 3 control | extender code 1'], 'b4lens: extender control');
    assert.deepEqual([d1(0xB6, 0xFC), d1(0xA5, 0xFE), d1(0xAF, 0x10), d1(0x30, 0x10)],
      ['reply | PF switch 1 position | best focus', 'command | PF switch 0 control | PF on', 'command | PF speed control | data 10', 'reply | Iris position | data 10'], 'b4lens: PF; a wrong data length stays raw');
    // The specification's exchange on two lines (examples/fujinon-l10.json): sides, multiple data, timing.
    const cap = fromCapture(readFileSync(new URL('../examples/fujinon-l10.json', import.meta.url), 'utf8'));
    assert.ok('bytes' in cap);
    const l10 = parseB4Lens(cap.bytes);
    assert.deepEqual(l10.slice(0, 2).concat(l10.slice(6, 10)).map((p) => [p.line, p.kind, p.detail]), [
      ['CH1', 'command', 'request'], ['CH2', 'ack', 'connected'],
      ['CH1', 'command', 'Iris position, Zoom position, Focus position, Switch 3 position'], ['CH2', 'reply', 'Iris position, Zoom position, Focus position'],
      ['CH1', 'command', 'request'], ['CH2', 'reply', 'Iris position 7.1 % (0 closed, 100 open) · Zoom position 33.8 % (0 wide, 100 tele) · Focus position 60.4 % (0 near, 100 infinity)'],
    ], 'b4lens: both directions, the order the lens confirmed');
    const lt = sonyTiming(l10, cap.bytes, 38400, B4LENS_LIMITS);
    assert.equal(timingLine(lt, B4LENS_LIMITS), 'Reply time min 3.0 / median 3.0 / max 3.0 ms · 0 over 10 ms · 0 missing · 0 byte gaps over 1 ms', 'b4lens: reply times');
    assert.equal(identifyProtocol(cap.bytes, 38400).candidates[0].id, 'b4lens', 'b4lens example: identified');
    // A request the lens does not know comes back empty: an ACK on the lens line, not a second request.
    const duplex = (lens: number[]) => parseB4Lens([...bt([...fr(0x01, []), ...fr(0x30, []), ...fr(0x56, [])]), ...bt(lens, 0.01).map((b) => ({ ...b, line: 'CH2' }))]).map((p) => p.kind);
    assert.deepEqual(duplex([...fr(0x01, []), ...fr(0x20, []), ...fr(0x30, [1, 2]), ...fr(0x56, [])]), ['command', 'command', 'command', 'ack', 'ack', 'reply', 'ack'], 'b4lens: the line tells the sender');
    assert.deepEqual(duplex([...fr(0x30, [1, 2]), ...fr(0x56, [])]), ['data', 'command', 'command', 'reply', 'command'], 'b4lens: no majority on a line, the frames speak for themselves');
  }

  // Agent access offline (#126): the tools that work without a device are exactly the ones the catalog says so for.
  assert.deepEqual(CATALOG.filter((t) => !needsDevice(t.name)).map((t) => t.name), ['identify', 'open_capture', 'interpret'], 'mcp: tools that work without a device');
  assert.ok(CATALOG.filter((t) => needsDevice(t.name)).length === CATALOG.length - 3 && needsDevice('dmm_read') && needsDevice('scpi'), 'mcp: everything else needs the device');

  // Custom protocols (#33): a definition equivalent to Pelco-D decodes like it, bad ones say what is wrong.
  {
    const def: CustomDef = {
      format: CUSTOM_FORMAT, version: 1, name: 'Pelco-D like', baud: 9600, frame: '8N1', length: 7, sync: [0xFF], nameField: 'cmd2',
      checksum: { algo: 'sum8', start: 1, end: 6, at: 6 },
      fields: [{ name: 'addr', offset: 1, size: 1 }, { name: 'cmd1', offset: 2, size: 1 }, { name: 'cmd2', offset: 3, size: 1, values: { '0x02': 'Pan Right', '0x04': 'Pan Left' } }, { name: 'data', offset: 4, size: 2, endian: 'be' }],
    };
    assert.deepEqual(validateDef(def), [], 'custom: valid definition');
    const tb = (hex: string): SerialByte[] => hex.split(' ').map((h, i) => ({ t: i * 10 / 9600, value: parseInt(h, 16), line: 'CH1' }));
    const ref = parsePelcoD(tb('FF 01 00 02 20 00 23'));
    const mine = parseCustom(def, tb('FF 01 00 02 20 00 23'));
    assert.deepEqual([mine.length, mine[0].check, mine[0].name, mine[0].detail, mine[0].bytes], [1, 'ok', 'Pan Right', 'addr 0x01 · cmd1 0x00 · data 0x2000', ref[0].bytes], 'custom: decodes the Pelco-D example');
    assert.deepEqual(parseCustom(def, tb('FF 01 00 02 20 00 24')).map((p) => [p.check, p.err]), [['bad', 'checksum error']], 'custom: bad checksum');
    assert.deepEqual(parseCustom(def, tb('12 FF 01 00 04 10 00 15')).map((p) => [p.check, p.name]), [['bad', 'Unknown'], ['ok', 'Pan Left']], 'custom: resync on a bad sync');
    const bad = validateDef({ ...def, length: 5, fields: [{ name: 'a', offset: 3, size: 2 }, { name: 'b', offset: 4, size: 1 }], checksum: { algo: 'nope', start: 0, end: 1, at: 4 } });
    assert.deepEqual([bad.some((e) => e.includes('overlaps')), bad.some((e) => e.includes('unknown checksum algorithm')), validateDef({ ...def, fields: [{ name: 'x', offset: 6, size: 2 }] }).some((e) => e.includes('outside'))], [true, true, true], 'custom: validation reports');
    const tels = [[0xA5, 1, 2, 0x10, 0, 0xB8], [0xA5, 2, 2, 0x10, 0, 0xB9], [0xA5, 3, 4, 0x10, 0, 0xBC]];
    const dr = draftFromCluster(tels, { algo: 'sum8', start: 0, end: 5, checkAt: 5, width: 1, hits: 3, total: 3 }, 9600, '8N1');
    assert.deepEqual([validateDef(dr), dr.sync, dr.fields.map((f) => f.offset), dr.length], [[], [0xA5], [1, 2, 3, 4], 6], 'custom: draft from a cluster validates');
  }

  // Status poller (#11): the AWG table, played back as volts, decodes to the telegram with the real UART decoder.
  {
    const telegram = [0x20, 0x00, 0x20];
    for (const [frame, cfg] of [['8O1', { bits: 8 as const, parity: 'O' as const, stop: 1 as const }], ['8N1', { bits: 8 as const, parity: 'N' as const, stop: 1 as const }], ['8E1', { bits: 8 as const, parity: 'E' as const, stop: 1 as const }]] as const) {
      const p = pollerTable(telegram, 38400, frame, 1024, 6_250_000, 2);
      if ('error' in p) throw new Error(p.error);
      const volts = Float32Array.from([...new Array(10 * p.spb).fill(4095), ...p.codes, ...p.codes], (c) => (c / 4095) * 3.3);
      const got = decodeLine({ line: 'CH1', volts, dt: 1 / p.rate }, { baud: 38400, ...cfg, inverted: false }, { threshold: 1.65, hysteresis: 0.3 });
      assert.deepEqual([got.bytes.map((b) => b.value), got.errors.parity + got.errors.framing, p.codes.length <= 1024, p.spb >= 5], [[...telegram, ...telegram], 0, true, true], `poller: ${frame} round trip`);
    }
    const tooLong = pollerTable(new Array(40).fill(1), 9600, '8N1', 1024, 6_250_000);
    assert.ok('error' in tooLong && tooLong.error.includes('shorten'), 'poller: a telegram that does not fit says so');
    assert.deepEqual(uartBits([0x01], '8E1'), [0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 1], 'poller: even parity bit, LSB first');
    assert.deepEqual(uartBits([0x01], '8O1').slice(9), [0, 1], 'poller: odd parity bit');
  }

  // A frame cut by the record end is dropped, not read past the end.
  const ab = synthUart(text('AB'), sony, fsSony), cut = ab.subarray(0, Math.round(fsSony * (3 + 11 + 6) / 38400));
  assert.deepEqual(run(cut, sony, fsSony).map((x) => x.value), [0x41], 'frame cut by the record end');

  // Samples per bit and the slow-record note; byte rendering for the list.
  near(samplesPerBit(1e-6, 250000), 4, 1e-9, 'samples per bit');
  assert.deepEqual([slowNote(4)?.startsWith('Record too slow: 4.0 samples per bit'), slowNote(10)], [true, null], 'slow-record note');
  assert.deepEqual([fmtByte(0x48, 8, false), fmtByte(0x48, 8, true), fmtByte(0x0a, 8, true), fmtByte(0x1ff, 9, false)], ['48', 'H', '.', '1FF'], 'fmtByte');

  // --- wiring diagnosis (#133): re-decode the record with A/B swapped, another baud or framing ---
  // Telegrams with an idle gap between them, as a controller sends them.
  const withGaps = (tgs: number[][], gap: number): Item[] => tgs.flatMap((t) => [...t, { mark: gap }]);
  const src1 = (volts: Float32Array, fs: number, line = 'CH1') => [{ line, volts, dt: 1 / fs }];
  const noLv = { CH1: null, CH2: null, 'CH1-CH2': null };
  const plain = ({ threshold: _t, hysteresis: _h, ...rest }: UartCfg) => rest;
  const uart = plain(cfgOf(9600, '8N1'));
  const viscaTgs = [[0x81, 0x01, 0x04, 0x07, 0x02, 0xff], [0x90, 0x41, 0xff], [0x90, 0x51, 0xff], [0x81, 0x09, 0x04, 0x47, 0xff], [0x90, 0x50, 0x01, 0x02, 0x03, 0x04, 0xff], [0x81, 0x01, 0x04, 0x07, 0x03, 0xff]];
  const viscaInv = synthUart(withGaps(viscaTgs, 0.004), cfgOf(9600, '8N1', { inverted: true }), 96000);
  const viscaLines = src1(viscaInv, 96000).map((x) => decodeLine(x, uart, null));
  assert.ok(needsDiagnosis(viscaLines), 'inverted VISCA read normal needs a diagnosis');
  const dv = diagnoseWiring(src1(viscaInv, 96000), uart, noLv);
  assert.deepEqual([dv?.fix, dv?.protocol?.id, dv?.framingAfter], [{ inverted: true }, 'visca', 0], 'inverted VISCA: fix Inverted on');
  assert.ok(dv!.text.startsWith('The probe is on the B (−) wire, or the line is inverted: decodes cleanly as VISCA with Inverted on'), dv!.text); // one wire vs GND
  assert.ok(dv!.framingBefore > dv!.framingAfter || viscaLines[0].errors.break > 0, 'diagnosis improves the decode');

  // An RS-485 pair at the DMX rate with A and B swapped: the difference is negated.
  const dmxTgs: Item[] = [];
  for (let k = 0; k < 3; k++) dmxTgs.push({ space: 100e-6 }, { mark: 12e-6 }, 0x00, ...[1, 2, 3, 4, 5, 6, 7, 8].map((x) => x * 16 + k), { mark: 200e-6 });
  const dmxA = synthUart(dmxTgs, cfgOf(250000, '8N2'), 2.5e6, { hi: 2.5, lo: -2.5 }), dmxB = dmxA.map((x) => -x);
  const swapped = lineSources([{ ch: 0, seq: 3, xinc: 4e-7, volts: dmxB }, { ch: 1, seq: 3, xinc: 4e-7, volts: dmxA }], 'pair');
  const dmxCfg = plain(cfgOf(250000, '8N2'));
  assert.ok(needsDiagnosis(swapped.map((x) => decodeLine(x, dmxCfg, null))), 'swapped DMX pair needs a diagnosis');
  const dd = diagnoseWiring(swapped, dmxCfg, noLv);
  assert.deepEqual([dd?.fix, dd?.protocol?.id], [{ inverted: true }, 'dmx'], 'swapped DMX pair: fix Inverted on');

  // Sony 9-pin at 38400 8O1 read at 9600: Auto baud's measurement is the fix.
  const sonyTgs = [[0x20, 0x01, 0x21], [0x10, 0x01, 0x11], [0x20, 0x00, 0x20], [0x10, 0x01, 0x11], [0x61, 0x0c, 0x01, 0x6e], [0x10, 0x01, 0x11]];
  const sonyV = synthUart(withGaps(sonyTgs, 0.002), cfgOf(38400, '8O1'), fsSony);
  const sony9600 = plain(cfgOf(9600, '8O1'));
  assert.ok(needsDiagnosis(src1(sonyV, fsSony).map((x) => decodeLine(x, sony9600, null))), 'Sony at the wrong baud needs a diagnosis');
  const ds = diagnoseWiring(src1(sonyV, fsSony), sony9600, noLv);
  assert.deepEqual([ds?.fix, ds?.protocol?.id], [{ baud: 38400 }, 'sony9'], 'Sony 9-pin at 9600: fix baud 38400');
  assert.ok(ds!.text.startsWith('Baud is 38400, not 9600'), ds!.text);

  // TSL UMD 3.1 (8E1) read as 8N1: the parity bit lands on the stop bit.
  const tslPkt = (addr: number, label: string) => [0x80 + addr, 0x03, ...text(label.padEnd(16))];
  const tslV = synthUart(withGaps([tslPkt(1, 'CAMERA 1 WIDE'), tslPkt(2, 'CAMERA 2 MAIN'), tslPkt(3, 'PLAYBACK MAIN')], 0.001), cfgOf(38400, '8E1'), fsSony);
  const tsl8n1 = plain(cfgOf(38400, '8N1'));
  assert.ok(needsDiagnosis(src1(tslV, fsSony).map((x) => decodeLine(x, tsl8n1, null))), '8E1 read as 8N1 needs a diagnosis');
  const dt = diagnoseWiring(src1(tslV, fsSony), tsl8n1, noLv);
  assert.deepEqual(dt?.fix, { parity: 'E' }, '8E1 read as 8N1: fix parity E');
  assert.ok(dt!.text.startsWith('Frames carry a parity bit: 8E1'), dt!.text);

  // A clean line needs nothing and gets nothing.
  const viscaOk = synthUart(withGaps(viscaTgs, 0.004), cfgOf(9600, '8N1'), 96000);
  const okLines = src1(viscaOk, 96000).map((x) => decodeLine(x, uart, null));
  assert.deepEqual([needsDiagnosis(okLines), needsDiagnosis(okLines, identifyProtocol(okLines[0].bytes, 9600)), diagnoseWiring(src1(viscaOk, 96000), uart, noLv)], [false, false, null], 'clean line: no diagnosis');
  // A clean line Identify cannot place asks for one, but no change decodes it better.
  const textLines = src1(synthUart(text('Hello world, plain text'), cfgOf(9600, '8N1'), 96000), 96000);
  assert.deepEqual([needsDiagnosis(textLines.map((x) => decodeLine(x, uart, null)), { verdict: 'not-enough' }), diagnoseWiring(textLines, uart, noLv)], [true, null], 'clean unknown text: asked, nothing better');

  // Both wrong (inverted and a quarter of the rate): the combined candidate; the pass count stays capped.
  const d2 = diagnoseWiring(src1(viscaInv, 96000), plain(cfgOf(2400, '8N1')), noLv);
  assert.deepEqual(d2?.fix, { inverted: true, baud: 9600 }, 'inverted and wrong baud: combined fix');
  assert.ok(d2!.text.startsWith('The probe is on the B (−) wire, or the line is inverted: decodes cleanly as VISCA with Inverted on (RS-422: probe A (+) against ground); Baud is 9600, not 2400'), d2!.text);
  assert.ok(d2!.passes <= 12, `passes ${d2!.passes}`);
  const duplex = [...src1(viscaInv, 96000, 'CH1'), ...src1(viscaInv, 96000, 'CH2')];
  const dd2 = diagnoseWiring(duplex, uart, noLv);
  assert.deepEqual([dd2?.fix, dd2!.passes <= 12, dd2!.passes % 2], [{ inverted: true }, true, 0], 'duplex costs two passes a setting');
  // A budget too small for even one candidate after the current setting finds nothing.
  assert.equal(diagnoseWiring(duplex, uart, noLv, 3), null, 'pass budget caps the search');

  // decode_uart's diagnosis: the fix in the tool's own argument names; a clean decode adds nothing.
  const mcpDiag = (srcs: ReturnType<typeof src1>, c: typeof uart) => diagnosisView(srcs.map((x) => decodeLine(x, c, null)), srcs, c, noLv);
  assert.deepEqual(mcpDiag(src1(tslV, fsSony), tsl8n1)?.diagnosis?.fix, { parity: 'even' }, 'decode_uart diagnosis: parity as the tool names it');
  assert.equal(mcpDiag(src1(viscaInv, 96000), uart)?.diagnosis?.protocol?.id, 'visca', 'decode_uart diagnosis names the protocol');
  assert.equal(mcpDiag(src1(viscaOk, 96000), uart), undefined, 'decode_uart: a clean decode has no diagnosis');
  assert.deepEqual(mcpDiag(textLines, uart), { diagnosis: null, diagnosis_reason: 'No wiring change (polarity, baud, framing) decodes this record cleanly' }, 'decode_uart: null with a reason');

  // fixText for a combined fix and for framing changes.
  assert.equal(fixText(plain(cfgOf(9600, '8O1')), { baud: 38400, parity: 'N', stop: 2 }), 'Baud is 38400, not 9600; Frame is 8N2, not 8O1', 'fixText combined');
  assert.equal(fixText(plain(cfgOf(250000, '8N1')), { stop: 2 }, { label: 'DMX512' }), 'Two stop bits: 8N2; decodes cleanly as DMX512', 'fixText stop bits');
  assert.equal(fixText(uart, { inverted: true, baud: 38400 }, { label: 'VISCA' }), 'Data+ and Data− are swapped (or the line is inverted): decodes cleanly as VISCA with Inverted on; Baud is 38400, not 9600', 'fixText inverted + baud');
}

// --- dmmLimits: what the meter can read, so a typed trigger or chart value it never shows is refused.
// Sources: firmware TypeK, DiodeScale, the display counts; the top range from the meter ---
for (const [args, want] of [
  [['VDC', 1000, 25000, null, false, false], [-1000, 1000]],
  [['VAC', 750, 25000, null, false, false], [0, 750]],
  [['MADC', 0.25, 25000, null, false, false], [-0.25, 0.25]],
  [['RES', 250e6, 25000, null, false, false], [0, 250e6]],
  [['RES', null, 25000, null, false, false], [0, Infinity]], // a recorded function: top range not known
  [['CONT', null, 25000, null, false, false], [0, 250]],
  [['CONT', null, 66000, null, false, false], [0, 660]],
  [['DIOD', null, 25000, null, false, false], [0, 3.3]],
  [['TEMP', null, 25000, null, false, false], [-270, 1372]],
  [['TEMP', null, 25000, null, true, false], [-454, 2501.6]],
  [['TEMP', null, 25000, 'J', false, false], [-210, 1200]],
  [['TEMP', null, 25000, 'B', false, false], [250, 1820]],
  [['VAC', 750, 25000, null, false, true], [-750, 750]], // REL: a difference either way
  [['TEMP', null, 25000, null, false, true], [-1642, 1642]],
] as const) {
  const got = dmmLimits(...(args as unknown as Parameters<typeof dmmLimits>));
  assert.ok(Math.abs(got[0] - want[0]) < 1e-9 || got[0] === want[0], `dmmLimits(${args}) lo ${got[0]}`);
  assert.ok(Math.abs(got[1] - want[1]) < 1e-9 || got[1] === want[1], `dmmLimits(${args}) hi ${got[1]}`);
}

// --- decoder setup (DEC:*, decode_settings.cpp): the protocols each firmware level offers, the settings each
// uses, the values the meter refuses, and the commands an edit sends ---
{
  const ids = (fw: string) => decProtocols(openoscCaps('ZT703S', fw).decoder).map((p) => p.id);
  assert.deepEqual(ids('0.22.20'), ['UART', 'I2C', 'SPI', 'LIN', 'CAN', 'RS232', 'RS485', 'DMX512'], '0.22 level: the 8 base protocols');
  assert.equal(ids('0.23.7').length, 13, '0.23.7: thirteen');
  assert.deepEqual([ids('0.22.5'), ids('0.23.6').includes('MODBUS')], [[], false], 'none before setup; 0.23.0–0.23.6 count as 0.22');
  assert.ok(!DEC_PROTOCOLS.some((p) => p.id === 'CANFD'), 'CAN is one entry (CANFD is an alias)');
  // ZT702S: every source but CH1 stays listed, disabled with the reason (the meter refuses it, -221).
  const open = (k: 'rs485Src' | 'canSrc', m: 'ZT702S' | 'ZT703S') => decOptions(DEC_FIELDS[k] as never, m === 'ZT702S' ? ONE_INPUT : undefined).filter((o) => !o.disabled).map((o) => o.id);
  assert.deepEqual([open('rs485Src', 'ZT702S'), open('canSrc', 'ZT702S'), open('canSrc', 'ZT703S').length], [['CHAN1'], ['CHAN1'], 3]);
  assert.equal(decOptions(DEC_FIELDS.canSrc as never, ONE_INPUT).find((o) => o.id === 'DIFF')?.title, ONE_INPUT);
  for (const p of DEC_PROTOCOLS) {
    const read = decReadFields(p);
    assert.equal(new Set(read).size, read.length, `${p.id}: each setting once`);
    assert.ok(read.every((k) => k in DEC_FIELDS), `${p.id}: only settings that exist`);
  }
  const v = { ...DEC_DEFAULTS };
  assert.deepEqual(decFields('UART', v), ['src', 'baud', 'bits', 'par', 'stop', 'order', 'pol', 'thr1', 'hystMode'], 'UART: its framing, its source\'s threshold');
  assert.deepEqual(decFields('RS232', v).filter((k) => k.startsWith('thr')), [], 'RS-232: its own threshold, none per channel');
  assert.deepEqual(decFields('RS485', v).slice(0, 3), ['rs485Src', 'rs485Pol', 'rs485Thr'], 'RS-485 differential: CH1 − CH2 threshold');
  assert.ok(decFields('RS485', { ...v, rs485Src: 'CHAN2' }).includes('thr2') && !decFields('RS485', { ...v, rs485Src: 'CHAN2' }).includes('rs485Thr'), 'RS-485 receiver on CH2: CH2 threshold');
  assert.deepEqual(decFields('SPI', { ...v, spiWord: 'MAN', hystMode: 'MAN' }).filter((k) => /spiP|thr|hyst/.test(k)), ['spiPoint', 'thr1', 'thr2', 'hystMode', 'hyst'], 'SPI point mode, manual hysteresis');
  assert.deepEqual(decFields('OFF', v), [], 'off: no settings');
  for (const [k, val, ok] of [
    ['baud', 49, false], ['baud', 20_000_001, false], ['baud', 50, true], ['baud', 20_000_000, true], ['baud', 9600.5, false],
    ['thr1', 1.6504, false], ['thr1', 1.65, true], ['thr1', -400, true], ['thr1', 400.001, false], ['rs232Thr', 26, false],
    ['spiPause', 10e-6, true], ['spiPause', 1.5e-9, false], ['canSamp', 87.5, true], ['canSamp', 87.55, false],
    ['fdRate', 250_000, false], ['fdRate', 500_000, true], ['canRate', 1_000_000, true], ['canRate', 2_000_000, false],
  ] as const) {
    assert.equal(decRefusal(k, val, v) === null, ok, `${k} ${val} ${ok ? 'accepted' : 'refused'}`);
  }
  assert.equal(decRefusal('canRate', 1_000_000, { ...v, fdRate: 800_000 })?.includes('FD data rate'), true, 'nominal above the data rate refused');
  assert.deepEqual([decArg('spiPause', 10e-6), decArg('thr1', 1.65), decArg('canSamp', 75), decArg('baud', 9600), decArg('par', 'ODD')], ['10000NS', '1.650', '75.0', '9600', 'ODD']);
  assert.deepEqual([decValue('src', 'CHAN2'), decValue('par', 'spac'), decValue('thr1', '-1.650'), decValue('baud', 'NAN'), decValue('par', 'X')], ['CHAN2', 'SPAC', -1.65, undefined, undefined]);
  const uart = { prot: 'UART', ...DEC_DEFAULTS }, i2c = { ...uart, prot: 'I2C', baud: 9600 };
  assert.deepEqual(decDiff(uart, i2c), ['DEC:PROT I2C'], 'UART → I2C: the protocol, no UART setting');
  assert.deepEqual(decDiff(uart, { ...uart, baud: 9600, thr1: 3.3 }), ['DEC:UART:BAUD 9600', 'DEC:THR:CHAN1 3.300'], 'settings in force');
  assert.deepEqual(decDiff(uart, { ...uart, prot: 'OFF' }), ['DEC:PROT OFF'], 'Off');
  assert.deepEqual(decDiff(uart, { ...uart }), [], 'unchanged: nothing');
  assert.ok(!decDiff({ ...uart, prot: 'OFF' }, { ...uart, prot: 'CAN' }).some((c) => c.includes('CANFD')), 'CAN is sent as CAN');
  // 0.23.20: MAVLink, SBUS, CRSF, DShot; IR names RC-5/RC-6 only there.
  const irLabel = (fw: string) => decProtocols(openoscCaps('ZT703S', fw).decoder).find((p) => p.id === 'IR')?.label;
  assert.deepEqual([ids('0.23.19').length, irLabel('0.23.19'), ids('0.23.19').includes('SBUS')], [13, 'IR (NEC)', false], '0.23.19: thirteen, NEC only');
  assert.deepEqual([ids('0.23.20').slice(-4), ids('0.23.20').length, irLabel('0.23.20')], [['MAVLINK', 'SBUS', 'CRSF', 'DSHOT'], 17, 'IR (NEC, RC-5, RC-6)'], '0.23.20: seventeen');
  assert.deepEqual([decFields('MAVLINK', v), decFields('SBUS', v), decFields('CRSF', v), decFields('DSHOT', v)], [
    ['src', 'baud', 'pol', 'thr1', 'hystMode'], ['src', 'sbusPol', 'thr1', 'hystMode'], ['src', 'pol', 'thr1', 'hystMode'], ['src', 'dshotMode', 'thr1', 'hystMode'],
  ], 'shared UART settings where used, own SBUS polarity and DShot mode');
  const sbus = { ...uart, prot: 'SBUS' };
  assert.deepEqual(decDiff(sbus, { ...sbus, sbusPol: 'NORM' }), ['DEC:SBUS:POL NORM'], 'SBUS polarity, UART polarity untouched');
  assert.deepEqual(decDiff({ ...uart, prot: 'DSHOT' }, { ...uart, prot: 'DSHOT', dshotMode: 'BID' }), ['DEC:DSHOT:MODE BID'], 'DShot bidirectional');
  assert.equal(DEC_DEFAULTS.sbusPol, 'INV', 'SBUS idles low by default (inverted UART)');
}

// --- servo tester: width ↔ duty on a 50 Hz square, angle on a span, 20 µs steps ---
{
  assert.deepEqual([servoDuty(1500), servoDuty(1520), servoDuty(1000)], [7.5, 7.6, 5], 'width → duty, 0.1 % steps');
  assert.deepEqual([angleWidth(45, 'std'), angleWidth(90, 'wide'), angleWidth(0, 'std'), angleWidth(180, 'wide')], [1260, 1500, 1000, 2500], '45° standard → 1.26 ms (rounded), 90° wide → 1.5 ms');
  assert.deepEqual([servoWidth({ shape: 'SQU', freq: 50.2, duty: 5 }), servoWidth({ shape: 'SQU', freq: 51, duty: 5 }), servoWidth({ shape: 'SIN', freq: 50, duty: 5 })], [1000, null, null], 'width read back only for a ~50 Hz square');
  assert.deepEqual([widthAngle(1500, 'std'), widthAngle(2400, 'std'), widthAngle(2400, 'wide')], [90, null, 171], 'angle from width, none outside the span');
}

// --- workspaces (the second row): the saved one if the instrument lists it, else its first ---
{
  const list = [{ id: 'live', label: 'Live' }, { id: 'test', label: 'Test' }] as const;
  for (const [saved, want] of [['test', 'test'], ['live', 'live'], [undefined, 'live'], ['decoder', 'live']] as const) {
    assert.equal(shownWorkspace(list, saved), want, `shownWorkspace(${saved})`);
  }
  for (const m of ['dmm', 'scope', 'gen', 'bode'] as const) {
    assert.equal(shownWorkspace(WORKSPACES[m], undefined), WORKSPACES[m][0].id, `${m}: first workspace by default`);
  }
}

// --- prefs: what a reload restores. A value this build doesn't offer (an old build's, a hand edit)
// is dropped, never handed to a view that would draw or sweep with it ---
{
  const good = {
    cursors: 'TV', fftWin: 'BLACK', fftScale: 'LIN', fftSpan: 'FULL', scopeFolds: ['acq', 'ch1'], scopeInterp: 'spline', persist: 65535, trendWin: 600,
    trendY: { key: 'VDC V', lo: -1, hi: 2.5, byTrig: true }, bode: { start: 25, stop: 40_000, custom: true, ppd: 20, count: 50 },
    workspace: { dmm: 'live', scope: 'trace', bode: 'impedance' }, servo: { angle: true, span: 'wide' }, bodeR: 99.2, mathR: 47, dmmDb: 'dBV',
  };
  assert.deepEqual(parsePrefs(JSON.stringify(good)), { ...good, scopeFolds: ['ch1', 'acq'] }, 'prefs round trip');
  for (const raw of [null, '', 'not json', '42', 'null', '[]']) {
    assert.deepEqual(parsePrefs(raw), {}, `parsePrefs(${raw})`);
  }
  const bad = {
    cursors: 'X', fftWin: 'KAISER', fftScale: 'dB', fftSpan: 'HALF', scopeFolds: ['persistence'], scopeInterp: 'cubic', persist: 2000, trendWin: 30,
    trendY: { key: 'VDC V', lo: 2, hi: 1 }, servo: { angle: true, span: 'huge' }, bodeR: 0, mathR: 0, dmmDb: 'dBW',
  };
  assert.deepEqual(parsePrefs(JSON.stringify(bad)), { scopeFolds: [] }, 'values this build does not offer are dropped');
  assert.deepEqual(parsePrefs('{"trendY":null}'), { trendY: null }, 'a cleared manual Y stays cleared');
  assert.deepEqual(parsePrefs('{"trendY":{"key":"VDC V","lo":0,"hi":1,"byTrig":1}}'), { trendY: { key: 'VDC V', lo: 0, hi: 1 } }, 'a malformed byTrig: a typed range');
  // Workspaces: each instrument's id is kept only if this build lists it for that instrument.
  const ws = { dmm: 'trace', scope: 'trace', gen: 5, bode: null, logic: 'live' };
  assert.deepEqual(parsePrefs(JSON.stringify({ workspace: ws })), { workspace: { scope: 'trace' } }, 'workspace ids per instrument');
  // Test references per function: a good one kept, each bad one dropped alone.
  const refs = {
    RES: { ref: '10k', tol: '1', mode: 'percent' }, CAP: { ref: 5, tol: '1', mode: 'percent' },
    DIOD: { ref: '0.6', tol: '5', mode: 'ppm' }, VDC: { ref: '5', tol: '1', mode: 'percent' },
  };
  assert.deepEqual(parsePrefs(JSON.stringify({ testRefs: refs })), { testRefs: { RES: refs.RES } }, 'test references per function');
  assert.deepEqual(parsePrefs(JSON.stringify({ testRefs: { RES: { ...refs.RES, ref: 'x'.repeat(41) } } })), { testRefs: {} }, 'a reference too long to be typed');
  // A reload restores the references; the batch rows and Sound are never written.
  const stored: Record<string, string> = { 'openosc-panel.prefs': JSON.stringify({ testRefs: { CAP: refs.CAP, RES: refs.RES } }) };
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (k: string) => stored[k] ?? null, setItem: (k: string, v: string) => { stored[k] = v; } } });
  loadPrefs();
  assert.deepEqual(useDev.getState().test.refs, { RES: refs.RES }, 'a reload restores the good references');
  setTestRef('DIOD', { ref: '0.6', tol: '5', mode: 'percent' });
  setSound(true);
  useDev.setState((s) => ({ test: { ...s.test, rows: [{ t: 0, func: 'RES', v: 1, ref: 1, tol: '1%', verdict: 'PASS', dev: 0 }], captured: 1 } }));
  const saved = JSON.parse(stored['openosc-panel.prefs']);
  assert.deepEqual(saved.testRefs, { RES: refs.RES, DIOD: { ref: '0.6', tol: '5', mode: 'percent' } }, 'an edit is saved');
  assert.ok(!/"rows"|"sound"|"captured"/.test(stored['openosc-panel.prefs']), 'rows and Sound are not saved');
  useDev.setState({ test: { refs: {}, rows: [], captured: 0, dropped: 0, sound: false, phase: 'none' } });
  for (const workspace of ['live', ['live'], null]) {
    assert.deepEqual(parsePrefs(JSON.stringify({ workspace })), {}, `workspace ${JSON.stringify(workspace)}`);
  }
  for (const bode of [
    { ...good.bode, start: 0.5 }, // below 1 Hz
    { ...good.bode, stop: 25 }, // Start ≥ Stop
    { ...good.bode, custom: false }, // 25 Hz is no preset Start
    { ...good.bode, ppd: 7 },
    { ...good.bode, count: 1000 },
    { ...good.bode, stop: '40000' },
  ]) {
    assert.equal(parsePrefs(JSON.stringify({ bode })).bode, undefined, `bode ${JSON.stringify(bode)}`);
  }
}

// --- themes: a saved choice is trusted only if it names a theme. A token a theme forgets silently
// shows the default dark colour there, and a literal colour in a component ignores every theme ---
{
  for (const [saved, id] of [
    ['dark', 'dark'], ['carbon', 'carbon'], ['datasheet', 'datasheet'], ['frontpanel', 'frontpanel'],
    ['system', 'system'], [null, 'system'], ['', 'system'], ['solarized', 'system'], ['constructor', 'system'],
  ] as const) {
    assert.equal(initialTheme(saved), id, `initialTheme(${saved})`);
  }
  // System follows the OS; an explicit pick ignores it.
  for (const [choice, osDark, id] of [
    ['system', true, 'dark'], ['system', false, 'datasheet'], ['carbon', false, 'carbon'], ['datasheet', true, 'datasheet'],
  ] as const) {
    assert.equal(resolveTheme(choice, osDark), id, `resolveTheme(${choice}, ${osDark})`);
  }
  const src = new URL('../src/', import.meta.url);
  const css = readFileSync(new URL('index.css', src), 'utf8');
  const block = (head: string) => css.split(`\n${head} {`)[1]?.split('\n}')[0] ?? '';
  const tokens = (head: string) => [...block(head).matchAll(/(--(?:color|glow|trig)-[\w-]+):/g)].map((m) => m[1]).sort();
  const base = tokens('@theme static');
  assert.ok(base.includes('--color-plot') && base.includes('--glow-text') && base.includes('--trig-alpha'), `default theme tokens: ${base}`);
  for (const { id } of THEMES.slice(1)) {
    assert.deepEqual(tokens(`[data-theme='${id}']`), base, `theme ${id} defines exactly the default's tokens`);
  }
  // WCAG contrast of text on its background, for pairs that were once unreadable or look alike.
  const lum = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrast = (a: string, b: string) => {
    const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };
  for (const { id } of THEMES) {
    const body = block(id === 'dark' ? '@theme static' : `[data-theme='${id}']`);
    const of = (name: string) => body.match(new RegExp(`--color-${name}: (#[0-9a-f]{6});`))?.[1] ?? assert.fail(`${id}: no #rrggbb --color-${name}`);
    for (const [text, on] of [['on-border', 'border'], ['command', 'panel'], ['muted', 'plot']] as const) {
      const ratio = contrast(of(text), of(on));
      assert.ok(ratio >= 4.5, `${id}: ${text} on ${on} is ${ratio.toFixed(2)}:1`);
    }
    assert.notEqual(of('command'), of('fg'), `${id}: sent console commands stand apart from replies`);
  }
  // bg-black stays allowed: dialog backdrops and the device screenshot are the same in every theme.
  const hues = 'slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose';
  const utils = 'text|border(?:-[trblxyse])?|ring|outline|fill|stroke|shadow|accent|caret|decoration|divide|placeholder|from|via|to';
  const literal = new RegExp([
    '#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})\\b',
    '\\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\\(',
    `\\b(?:bg|${utils})-(?:(?:${hues})-\\d{2,3}|white)\\b`,
    `\\b(?:${utils})-black\\b`,
    '([\'"`])(?:white|black|red|green|blue|yellow|orange|purple|cyan|magenta|gray|grey|silver)\\1',
  ].join('|'), 'g');
  // Comments are dropped first: an issue number such as #123 reads as a colour.
  const literals = (code: string) => code.replace(/\/\*[\s\S]*?\*\/|(?<![:'"`])\/\/.*/g, '').match(literal) ?? [];
  // Planted violations: a pattern that stops matching would pass the scan below for ever.
  for (const bad of [
    "'#fff'", 'bg-[#07090d]', 'rgba(0,0,0,0.5)', 'hsl(0 0% 50%)', 'oklch(0.7 0.1 200)', 'className="border-white"',
    'border-t-black', 'text-red-500', 'bg-sky-400/20', 'fill="white"', "g.fillStyle = 'red'", "'https://x' + '#fff'",
  ]) {
    assert.ok(literals(bad).length, `caught as a literal colour: ${bad}`);
  }
  for (const fine of [
    '// see issue #123', '{/* #fff */}', 'bg-black/60', 'text-amber bg-amber/10', 'tone="success"', 'colors().ch',
    'color-mix(in srgb, var(--color-ch1) 33%, transparent)',
  ]) {
    assert.deepEqual(literals(fine), [], `not a literal colour: ${fine}`);
  }
  const found = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => /\.tsx?$/.test(f))
    .flatMap((f) => literals(readFileSync(new URL(f, src), 'utf8')).map((m) => `${f}: ${m}`));
  assert.deepEqual(found, [], 'colours come from the theme tokens (index.css)');
}

// --- device decoder CSV: DEC:DATA? (firmware decode/export/csv_stream.cpp) and DEC:RES? ----------
{
  const real = parseDecodeCsv(readFileSync(new URL('../test/fixtures/DEC00001-dmx512.csv', import.meta.url), 'utf8'));
  assert.deepEqual([real.version, real.protocol, real.events.length, real.samples], [3, 'dmx512', 3, 32768], 'fixture: format, protocol, events, record');
  assert.ok(real.events.every((e) => e.kind === 'dmx_break' && e.status === 'BRK'), 'fixture: three BREAKs');
  assert.deepEqual(real.events[2].flags, ['OPEN'], 'fixture: the last BREAK runs past the record');
  assert.deepEqual(real.events[0].flags, [], 'fixture: an empty flags cell is no flag');
  near(real.events[0].breakS!, 0.00113026, 1e-9, 'fixture: break_s');
  near(real.fsHz, 3225806.45, 0.01, 'fixture: fs_hz');
  assert.deepEqual(lineRoles(real.meta), ['CH1 = DATA+ thr 0 mV hyst 12 mV auto', 'CH2 = DATA- thr 0 mV hyst 12 mV auto'], 'fixture: source lines');
  const breaks = eventBytes(real, 'CH1-CH2');
  assert.deepEqual(breaks.map((b) => [b.value, b.err, b.line]), [[0, 'break', 'CH1-CH2'], [0, 'break', 'CH1-CH2'], [0, 'break', 'CH1-CH2']], 'fixture: three break markers');

  // The 50 v2 columns, in the firmware's order; v3 adds the four DMX512 ones.
  const v2 = ['event_index', 'group', 'cont', 'group_last', 'start_sample', 'end_sample', 'start_s', 'end_s', 'time_ref',
    'protocol', 'kind', 'status', 'flags', 'flags_hex', 'id_hex', 'id_bits', 'lin_pid_hex', 'rw', 'element_bits',
    'element_count', 'data_hex', 'data_ascii', 'crc_model', 'crc_state', 'crc_received', 'crc_calculated', 'ack',
    'nak_count', 'nak_first', 'start_cond', 'end_cond', 'can_extended', 'can_rtr', 'can_dlc', 'spi_partial_bits',
    'dominant_bits', 'aux_hex', 'can_fd', 'can_brs', 'can_esi', 'can_rrs', 'can_res', 'crc_bits', 'sbc_received',
    'sbc_value', 'sbc_calculated', 'sbc_parity', 'stop_field', 'crc_delimiter_bits', 'ack_bits'];
  const v3 = [...v2, 'dmx_first_slot', 'dmx_slots', 'break_s', 'mab_s'];
  assert.equal(v2.length, 50, 'v2 has 50 columns');
  // A row from named cells; data_ascii is quoted like the firmware writes it.
  const row = (cols: string[], cells: Record<string, string>) => cols.map((c) => (c === 'data_ascii' ? `"${(cells[c] ?? '').replaceAll('"', '""')}"` : cells[c] ?? '')).join(',');
  const file = (version: number, protocol: string, cols: string[], rows: Record<string, string>[]) =>
    [`# format=openosc-decode-events-csv-v${version}`, `# protocol=${protocol}`, '# fs_numerator=10000000', '# fs_denominator=1', '# record_samples=100000',
      cols.join(','), ...rows.map((r) => row(cols, r))].join('\r\n') + '\r\n';

  const uart = parseDecodeCsv(file(2, 'rs485', v2, [
    { event_index: '0', start_s: '0.001', end_s: '0.0013', kind: 'uart_data', status: 'ok', data_hex: '48 65 6C', data_ascii: 'He,"l' },
    { event_index: '1', start_s: '0.002', end_s: '0.0021', kind: 'uart_data', status: 'FE', flags: 'FRAMING', data_hex: '00' },
  ]));
  assert.deepEqual([uart.version, uart.fsHz, uart.events[0].kind], [2, 10e6, 'uart_data'], 'v2: version, fs from the fraction, kind');
  const ub = eventBytes(uart, 'RO');
  assert.deepEqual(ub.map((b) => b.value), [0x48, 0x65, 0x6c, 0x00], 'v2: bytes from data_hex past a quoted comma and ""');
  assert.ok(ub[0].t < ub[1].t && ub[1].t < ub[2].t && ub[2].t < ub[3].t, 'v2: byte times increase');
  near(ub[0].t, 0.001, 1e-12, 'v2: the first byte at start_s');
  assert.deepEqual(ub.map((b) => b.err), [undefined, undefined, undefined, 'framing'], 'v2: FRAMING flags its byte');

  // A packet of 3 slots split over a CONT row: break, START code, then the slots in order.
  const dmx = parseDecodeCsv(file(3, 'dmx512', v3, [
    { event_index: '0', group: '0', cont: '0', group_last: '0', start_s: '0.0001', end_s: '0.0003', kind: 'dmx_packet', status: 'ok', id_hex: '00', data_hex: '11 22', dmx_first_slot: '1', break_s: '0.000092', mab_s: '0.000012' },
    { event_index: '1', group: '0', cont: '1', group_last: '1', start_s: '0.0003', end_s: '0.0004', kind: 'dmx_packet', status: 'ok', flags: 'CONT', id_hex: '00', data_hex: '33', dmx_first_slot: '3', dmx_slots: '3' },
  ]));
  const db = eventBytes(dmx, 'CH1-CH2');
  assert.deepEqual(db.map((b) => [b.value, b.err]), [[0, 'break'], [0, undefined], [0x11, undefined], [0x22, undefined], [0x33, undefined]], 'v3: break, START, slots');
  assert.ok(db.every((b, i) => !i || b.t > db[i - 1].t), 'v3: byte times increase across the CONT row');
  near(db[4].t - db[1].t, 3 * 44e-6, 1e-12, 'v3: slot 3 is three slot times after the START code');
  assert.deepEqual([dmx.events[1].cont, dmx.events[1].dmxSlots, dmx.events[0].dmxSlots], [true, 3, null], 'v3: cont and dmx_slots');
  // A DMX file opened in the workbench must split at 250 kbaud, not at the picker's 9600.
  assert.deepEqual([csvBaud(dmx), csvBaud(uart)], [250_000, undefined], 'csvBaud: DMX512 is fixed, UART files carry no rate');

  const res = parseDecodeResult('done,DMX512,3,0,0,0,0,32768,32768,2,13474,1146334648,1072,0x834A0BE5,0x7AF1BF07,100000000,31,5');
  assert.deepEqual(res && [res.status, res.events, res.samples, res.sequence, res.fingerprint, res.fsNumerator / res.fsDenominator, res.revision],
    ['done', 3, 32768, 13474, '0x834A0BE5', 100000000 / 31, 5], 'DEC:RES?: 18 fields');
  assert.equal(parseDecodeResult('NAN'), null, 'DEC:RES? NAN: no result yet');
  assert.equal(parseDecodeResult('done,DMX512,3'), null, 'DEC:RES?: a short reply is no result');
  // DEC:SAVE? on 0.21.19 right after DEC:SAVE answered "BUSY": that is no file name.
  assert.deepEqual(saveState('"BUSY"'), { state: 'busy' }, 'DEC:SAVE?: BUSY while writing');
  assert.deepEqual(saveState('"/openosc/DECODE/DEC00002.CSV"'), { state: 'saved', path: '/openosc/DECODE/DEC00002.CSV' }, 'DEC:SAVE?: the path');
  assert.equal(saveState('"DECODE CSV CANCELLED: SHUTDOWN"').state, 'failed', 'DEC:SAVE?: the writer error');
  assert.equal(saveState('""').state, 'failed', 'DEC:SAVE?: nothing saved');
  assert.throws(() => parseDecodeCsv('time_s,CH1_V\n0,1.5\n'), /openosc-decode-events-csv-v/, 'a scope CSV is refused, naming the format');
}

// --- protocol layer: byte sequences from the protocol documents (src/protocol/*) --------------
{
  // Bytes on one line, all at t = 0 (no gaps) unless times are given.
  const sb = (hex: string, line = 'A', t0 = 0, step = 0): SerialByte[] => {
    const r = parseHex(hex);
    assert.ok('bytes' in r, `hex ${hex}`);
    return r.bytes.map((b, i) => ({ ...b, line, t: t0 + i * step }));
  };
  const one = (ps: ReturnType<typeof parseSony9>, what: string) => { assert.equal(ps.length, 1, `${what}: one packet, got ${JSON.stringify(ps)}`); return ps[0]; };

  // Sony 9-pin
  let p = one(parseSony9(sb('20 01 21')), 'sony play');
  assert.deepEqual([p.name, p.check, p.kind], ['Play', 'ok', 'command'], 'sony 20 01 21 = Play');
  p = one(parseSony9(sb('20 01 22')), 'sony bad sum');
  assert.deepEqual([p.check, p.err], ['bad', 'checksum error'], 'sony 20 01 22: checksum bad');
  p = one(parseSony9(sb('10 01 11')), 'sony ack');
  assert.deepEqual([p.name, p.kind, p.check], ['ACK', 'ack', 'ok'], 'sony 10 01 11 = ACK');
  // Edit controller commands (#98), Sony 9-967-242-01 (1989). Speed p. 9: 0 still, 32 = 0.1x, 64 = 1x.
  const sony = (hex: string) => { const v = hex.split(' ').map((h) => parseInt(h, 16)), q = one(parseSony9(sb(hexOf([...v, v.reduce((x, y) => x + y, 0) & 0xFF]))), hex); return `${q.kind} | ${q.name} | ${q.detail}`; };
  assert.deepEqual([sonySpeed(0), +sonySpeed(32).toFixed(6), sonySpeed(64), +sonySpeed(96).toFixed(6)], [0, 0.1, 1, 10], 'sony speed: the anchor points of p. 9');
  near(sonySpeed(64, 128), (sonySpeed(64) + sonySpeed(65)) / 2, 1e-12, 'sony speed: DATA-2 is a straight line to the next step');
  assert.deepEqual(['21 13 40', '21 23 20', '21 11 00', '22 12 40 80'].map(sony), [
    'command | Shuttle Fwd | forward 1.00x play speed (speed 64)', 'command | Shuttle Rev | reverse 0.100x play speed (speed 32)',
    'command | Jog Fwd | still (speed 0)', 'command | Var Fwd | forward 1.04x play speed (speed 64 + 128/256)'], 'sony: jog, var and shuttle speed');
  assert.deepEqual(['20 40', '20 41', '20 42', '20 64', '20 65', '40 10', '40 11', '40 18', '40 1B', '40 20', '40 25'].map((h) => sony(h).split(' | ')[1]),
    ['Preview', 'Review', 'Auto Edit', 'Edit Off', 'Edit On', 'In Entry', 'Out Entry', 'In Shift +', 'Out Shift -', 'In Reset', 'Out Recall'], 'sony: edit command names');
  assert.deepEqual(['44 14 07 56 34 12', '74 11 07 56 34 12', '41 30 53', '71 30 24', '41 36 02', '71 36 01', '74 05 12 34 56 78', '78 04 07 56 34 12 01 02 03 04', '70 0D'].map(sony), [
    'command | In Preset | 12:34:56:07', 'reply | Out Data | 12:34:56:07', 'command | Edit Preset | INSERT · VIDEO · AUDIO CH-2 · AUDIO CH-1', 'reply | Edit Preset Data | ASSEMBLE · bit 2',
    'command | Timer Mode Select | Timer-1 (later decks: Timer-2)', 'reply | Timer Mode Status | Timer-1', 'reply | LTC User Bits | user bits 12 34 56 78', 'reply | LTC Time Data | 12:34:56:07 · user bits 01 02 03 04',
    'reply | Request Time Data Missing | '], 'sony: edit data');
  // Later decks (1996 summary) and disk recorders (HyperDeck manual).
  assert.deepEqual(['60 2E', '71 2E 40', '20 43', '44 16 07 56 34 12', '74 12 07 56 34 12', '74 07 12 34 56 78', '76 2B 01 02 03 04 05 06', '42 30 53 05', '41 33 01', '41 35 01'].map(sony), [
    'command | Speed Sense | ', 'reply | Speed Data | data 40', 'command | Outpoint Preview | ', 'command | Audio In Preset | 12:34:56:07', 'reply | Audio In Data | 12:34:56:07',
    'reply | VITC User Bits | user bits 12 34 56 78', 'reply | Remaining Time Data | data 01 02 03 04 05 06', 'command | Edit Preset | INSERT · VIDEO · AUDIO CH-2 · AUDIO CH-1 · DA3 · DA1',
    'command | Servo Ref Select | external', 'command | Color Frame Select | 4 field (later decks: 2 field)'], 'sony: later decks');
  assert.deepEqual(['40 42', '41 42 03', '40 44', '41 44 01', '4F 16 00 05 43 4C 49 50 31 00 00 00 00 00 05 00 00', 'A1 01 FF', '81 03 02', '82 02 80 00', '85 05 00 64 00 00 00', '80 06'].map(sony), [
    'command | Spot Erase Off | ', 'command | Set Playback Loop | loop on, timeline', 'command | Audio Split Off | ', 'command | Set Stop Mode | freeze on last frame',
    'command | Append Preset | data 00 05 43 4C 49 50 31 00 00 00 00 00 05 00 00', 'command | Auto Skip | -1 clips', 'command | BMD Seek Relative Clip | 2 clips', 'command | BMD Seek To Timeline Position | data 80 00',
    'command | BMD Play | data 00 64 00 00 00', 'command | BMD Clip | '],
    'sony: disk recorder commands, told apart by CMD1 where a deck has the same CMD2');
  assert.deepEqual(['60 7F', '20 7E', '41 36 07'].map(sony), ['command | Group 6 cmd 0x7F | ', 'command | Group 2 cmd 0x7E | ', 'command | Timer Mode Select | data 07'], 'sony: what no table lists stays raw');
  p = one(parseSony9(sb('11 12 04 27')), 'sony nak');
  assert.deepEqual([p.name, p.kind, p.detail], ['NAK', 'nak', 'checksum error'], 'sony NAK bits');
  // LTC 12:34:56:07, frames first: 07 56 34 12; sum 74+04+07+56+34+12 = 0x11B → 0x1B.
  p = one(parseSony9(sb('74 04 07 56 34 12 1B')), 'sony ltc');
  assert.deepEqual([p.name, p.detail, p.check, p.kind], ['LTC Time Data', '12:34:56:07', 'ok', 'reply'], 'sony LTC time');
  const two = parseSony9(sb('61 0C 01 6E 20 00 20'));
  assert.deepEqual(two.map((q) => [q.name, q.check, q.bytes.length]), [['Current Time Sense', 'ok', 4], ['Stop', 'ok', 3]], 'sony: back-to-back telegrams');
  const resynced = parseSony9(sb('55 20 01 21'));
  assert.deepEqual(resynced.map((q) => [q.name, q.check]), [['Group 5 cmd 0x20', 'bad'], ['Play', 'ok']], 'sony: resync after a stray byte');

  // Idle gaps: 38400 8O1 is 286 µs a byte; the gap is 1 ms. 20 01 21 then 2 ms of silence, 20 00 20.
  const bt = 11 / 38400;
  const gapped = [...sb('20 01', 'A', 0, bt), ...sb('21', 'A', 2 * bt + 0.0005, 0), ...sb('20 00 20', 'A', 0.004, bt)];
  assert.deepEqual(parseSony9(gapped).map((q) => q.name), ['Play', 'Stop'], 'gap split: idle under 1 ms keeps a telegram, 2 ms splits');
  // A pause inside a command block within the deck's 10 ms byte limit keeps one telegram (#41);
  // a longer one leaves it torn into two bad ones.
  const split = [...sb('20 01', 'A', 0, bt), ...sb('21', 'A', 0.003, 0)];
  assert.deepEqual(parseSony9(split).map((q) => [q.name, q.check]), [['Play', 'ok']], 'gap split: a 3 ms pause inside a telegram is joined');
  const torn = [...sb('20 01', 'A', 0, bt), ...sb('21', 'A', 0.015, 0)];
  assert.deepEqual(parseSony9(torn).map((q) => q.check), ['bad', 'bad'], 'gap split: a telegram torn by a pause over 10 ms is two bad ones');
  assert.equal(telegrams(sb('01 02 03', 'A', 0, 0.01), 1 / 9600).length, 3, 'telegrams: 10 ms steps at 9600 split every byte');
  assert.equal(gapS(1e-6), 1e-3, 'gap at least 1 ms');
  // Bytes of two lines interleave in time but frame separately.
  const lines = [...sb('20 01', 'TX', 0, bt), ...sb('10 01', 'RX', bt / 2, bt), ...sb('21', 'TX', 2 * bt, 0), ...sb('11', 'RX', 2.5 * bt, 0)];
  assert.deepEqual(parseSony9(lines).map((q) => [q.line, q.name, q.check]), [['TX', 'Play', 'ok'], ['RX', 'ACK', 'ok']], 'lines frame separately');
  // A character with a framing or parity error makes its telegram bad even when the sum holds.
  const hurt = sb('20 01 21');
  hurt[1].err = 'parity';
  p = one(parseSony9(hurt), 'sony parity');
  assert.deepEqual([p.name, p.check, p.err], ['Play', 'bad', 'parity error at byte 2'], 'parity error marks the telegram bad');

  // Status Sense then Status Data, controller on TX and deck on RX, 5 ms apart. Checksums are
  // computed: the low byte of the sum of the bytes before them.
  const tg = (hex: string) => { const v = parseHex(hex); assert.ok('bytes' in v); const s = v.bytes.reduce((a, b) => a + b.value, 0) & 0xFF; return `${hex} ${hx(s)}`; };
  const pair = (sense: string, reply: string) => [...sb(tg(sense), 'TX', 0, bt), ...sb(tg(reply), 'RX', 0.005, bt)];
  // Byte 1 PLAY, byte 2 SERVO LOCK, byte 0 bit 7 (not in the Sony table), byte 6 bit 3 (unnamed, past byte 3).
  let [sense, data] = parseSony9(pair('61 20 0A', '7A 20 80 01 80 00 00 00 08 00 00 00'));
  assert.deepEqual([sense.name, sense.detail, data.name, data.check], ['Status Sense', 'status bytes 0..9', 'Status Data', 'ok'], 'sony status pair');
  assert.equal(data.detail, 'byte 0 bit 7 · PLAY · SERVO LOCK', 'sony status: set bits in order, unnamed early bits raw, later unnamed left out');
  assert.ok(data.info?.startsWith('byte 0: CASSETTE OUT=0 TAPE TROUBLE=0 HARD ERROR=0 LOCAL=0 byte 0 bit 7=1; byte 1: STANDBY ON=0'), `sony status info: ${data.info}`);
  assert.ok(data.info?.includes('byte 6: byte 6 bit 3=1;') && data.info.includes('byte 9: no named bits; raw 80 01 80'), `sony status info tail: ${data.info}`);
  // 61 20 24: start 2, count 4. The first data byte is status byte 2 (SERVO LOCK only exists there).
  [, data] = parseSony9(pair('61 20 24', '74 20 80 00 00 00'));
  assert.equal(data.detail, 'SERVO LOCK', 'sony status: data read from the sense start');
  [, data] = parseSony9(pair('61 20 24', '72 20 00 00'));
  assert.equal(data.detail, 'no flags set (bytes 2..3) · asked 4, got 2', 'sony status: count differs from the sense');
  data = one(parseSony9(sb(tg('71 20 01'))), 'sony status no sense');
  assert.equal(data.detail, 'LOCAL · start assumed 0', 'sony status without a sense: byte 0');
  data = one(parseSony9(sb('71 20 01 00')), 'sony status bad sum');
  assert.deepEqual([data.detail, data.check, data.info], ['', 'bad', undefined], 'sony status: bad checksum keeps an empty detail');
  // A sense is used by one reply only; a bad-checksum sense sets nothing.
  const twice = [...pair('61 20 21', '71 20 01'), ...sb(tg('71 20 01'), 'RX', 0.01, bt)];
  assert.deepEqual(parseSony9(twice).map((q) => q.detail), ['status bytes 2..2', 'CUE UP COMPLETE', 'LOCAL · start assumed 0'], 'sony status: sense used once');
  const badSense = [...sb('61 20 21 00', 'TX', 0, bt), ...sb(tg('71 20 01'), 'RX', 0.005, bt)];
  assert.equal(parseSony9(badSense)[1].detail, 'LOCAL · start assumed 0', 'sony status: a bad sense is not used');

  // Device Type (#82): 12 11 DATA-1 DATA-2 named from the sourced table, the 525/625 variant in
  // DATA-1's low nibble; an ID the table lacks stays hex; a reply short of two bytes says so.
  p = one(parseSony9(sb(tg('12 11 20 25'))), 'sony device type');
  assert.deepEqual([p.name, p.kind, p.check, p.detail], ['Device Type', 'reply', 'ok', 'Sony BVW-75, 525 (0x2025)'], 'sony 12 11 20 25 = BVW-75');
  assert.equal(one(parseSony9(sb(tg('12 11 21 25'))), 'sony 625').detail, 'Sony BVW-75, 625 (0x2125)', 'sony device type: X = 1 is the 625 model');
  assert.equal(one(parseSony9(sb(tg('12 11 AB CD'))), 'sony unknown').detail, 'unknown (0xABCD)', 'sony device type: unknown ID in hex');
  p = one(parseSony9(sb(tg('11 11 20'))), 'sony short device type');
  assert.equal(p.detail, 'Device Type reply too short (1 of 2 bytes)', 'sony device type: one data byte flagged');
  assert.deepEqual([sonyDeviceName([0x20]).short, sonyDeviceName([0x20, 0x25]).short, sonyDeviceName([0xAB, 0xCD]).known], [true, false, false], 'sonyDeviceName flags');
  // Paired with its request, the reply check marks the short reply's length once; the deck line still reads it.
  const devAt = (hex: string, line: string, t: number) => sb(tg(hex), line, t, bt);
  const shortPair = [...devAt('00 11', 'TX', 0), ...devAt('11 11 20', 'RX', 0.005)];
  const shortT = sonyTiming(parseSony9(shortPair), shortPair);
  const shortR = sonyReplyCheck(shortT);
  assert.deepEqual([shortR.summary?.wrongLength, shortR.packets[1].check, sonyDeckOf(shortR.packets)?.short], [1, 'bad', true], 'sony device type: short reply is one wrong length, deck line says short');
  // HyperDeck (PAL) NAKs Local Enable and leaves Local Disable unanswered: both are outside its
  // documented command list and get the note; the NAK to Stop (a command it takes) does not.
  const hd = [
    ...devAt('00 11', 'TX', 0), ...devAt('12 11 F1 E0', 'RX', 0.005),
    ...devAt('00 1D', 'TX', 0.02), ...devAt('11 12 01', 'RX', 0.025),
    ...devAt('20 00', 'TX', 0.04), ...devAt('11 12 01', 'RX', 0.045),
    ...devAt('00 0C', 'TX', 0.06), ...devAt('20 01', 'TX', 0.08),
  ];
  const hdT = sonyTiming(parseSony9(hd), hd);
  const hdR = sonyReplyCheck(hdT);
  const deck = sonyDeckOf(hdR.packets);
  assert.equal(deck?.text, 'Blackmagic HyperDeck, PAL (0xF1E0)', 'sony deck: last Device Type reply');
  assert.deepEqual(unsupportedNotes(deck?.entry, hdR.packets, hdT.pairs), [
    'Local Enable: NAK x1 (not supported by Blackmagic HyperDeck, PAL per Blackmagic HyperDeck manual, Supported RS-422 Commands)',
    'Local Disable: no reply x1 (not supported by Blackmagic HyperDeck, PAL per Blackmagic HyperDeck manual, Supported RS-422 Commands)',
  ], 'sony deck: unsupported note for listed commands only');
  // The edit commands (#98) against the same list: every one the manual lacks gets the note, by its code, so an unnamed
  // one too; the ones it has, and a garbled telegram, do not.
  const hdNotes = (cmds: string[]) => {
    const bytes = [...devAt('00 11', 'TX', 0), ...devAt('12 11 F0 E0', 'RX', 0.005), ...cmds.flatMap((c, i) => [...devAt(c, 'TX', 0.02 * (i + 1)), ...devAt('11 12 01', 'RX', 0.02 * (i + 1) + 0.005)])];
    const tm = sonyTiming(parseSony9(bytes), bytes), ps = sonyReplyCheck(tm).packets;
    return unsupportedNotes(sonyDeckOf(ps)?.entry, ps, tm.pairs).map((l) => l.split(':')[0]);
  };
  assert.deepEqual(hdNotes(['20 42', '20 54', '20 55', '20 64', '20 65', '44 00 00 00 00 00', '44 05 00 00 00 00', '40 08', '40 24', '40 25', '41 30 40', '41 36 01', '40 48', '40 49', '60 30', '40 7F', '40 42', '44 16 00 00 00 00']),
    ['Auto Edit', 'Anti-Clog Timer Disable', 'Anti-Clog Timer Enable', 'Edit Off', 'Edit On', 'Timer-1 Preset', 'User Bits Preset', 'Timer-1 Reset', 'In Recall', 'Out Recall', 'Edit Preset',
      'Timer Mode Select', 'Video Reference Disable Off', 'Video Reference Disable On', 'Edit Preset Sense', 'Group 4 cmd 0x7F', 'Spot Erase Off', 'Audio In Preset'], 'sony deck: the edit commands a HyperDeck does not list');
  assert.deepEqual(hdNotes(['20 40', '20 41', '20 43', '20 60', '20 61', '20 63', '40 10', '40 11', '44 14 00 00 00 00', '44 15 00 00 00 00', '40 18', '40 1B', '40 20', '40 23', '44 31 00 05 00 00', '40 40', '40 41',
    '41 37 01', '60 10', '60 13', '60 2E', '60 31', '60 36', '61 0A 01', '82 02 00 00', '87 04 01 00 00 00 05 00 00', '85 05 00 64 00 00 00', '80 06', 'A1 01 01', '41 42 01', '4F 16 00 05 43 4C 49 50 31 00 00 00 00 00 05 00 00']), [], 'sony deck: the edit commands a HyperDeck does list');
  // Replies of the later senses: Speed Data comes with one or two bytes, the wrong reply is still named.
  const replyOf = (cmd: string, reply: string) => {
    const bytes = [...devAt(cmd, 'TX', 0), ...devAt(reply, 'RX', 0.005)];
    return sonyReplyCheck(sonyTiming(parseSony9(bytes), bytes)).packets[1].err ?? 'ok';
  };
  assert.deepEqual([replyOf('60 2E', '71 2E 40'), replyOf('60 2E', '72 2E 40 00'), replyOf('61 30 02', '72 30 40 01'), replyOf('60 2B', '76 2B 00 00 00 00 00 00'), replyOf('20 34', '10 01'), replyOf('A1 01 01', '10 01')],
    ['ok', 'ok', 'ok', 'ok', 'ok', 'ok'], 'sony replies: later decks');
  assert.deepEqual([replyOf('60 2E', '10 01'), replyOf('60 3E', '71 3E 00')], ['expected Speed Data (7X 2E), got ACK (10 01)', 'expected 72 3E with 2 bytes, got 1'], 'sony replies: later decks, wrong');
  assert.deepEqual(unsupportedNotes(sonyDeviceName([0x20, 0x25]).entry, hdR.packets, hdT.pairs), [], 'sony deck: no note for a deck without a documented list');
  assert.equal(sonyDeckOf(parseSony9(sb('20 01 21'))), null, 'sony deck: none without a Device Type reply');
  // Table integrity: one entry per ID, each with a source; a documented list has its source named.
  const ids = SONY9_DEVICES.map((d) => d.id);
  assert.equal(new Set(ids).size, ids.length, `sony devices: duplicate id ${ids.find((id, i) => ids.indexOf(id) !== i)?.toString(16)}`);
  assert.ok(SONY9_DEVICES.every((d) => d.source.trim() && d.name.trim() && d.id >= 0 && d.id <= 0xFFFF), 'sony devices: every entry has a name, a 16-bit id and a source');
  assert.ok(SONY9_DEVICES.every((d) => !(d.unsupported || d.takes) || d.unsupportedPer), 'sony devices: unsupported lists name their source');

  // VISCA
  p = one(parseVisca(sb('81 01 04 00 02 FF')), 'visca power');
  assert.deepEqual([p.name, p.kind, p.check, p.detail], ['Power On', 'command', 'ok', 'camera 1'], 'visca Power On');
  assert.deepEqual([one(parseVisca(sb('90 41 FF')), 'ack').kind, one(parseVisca(sb('90 41 FF')), 'ack').detail], ['ack', 'camera 1 · socket 1'], 'visca ACK socket 1');
  p = one(parseVisca(sb('90 51 FF')), 'visca done');
  assert.deepEqual([p.name, p.kind], ['Completion', 'reply'], 'visca completion');
  p = one(parseVisca(sb('90 60 02 FF')), 'visca err');
  assert.deepEqual([p.name, p.kind, p.check], ['Syntax error', 'error', 'ok'], 'visca syntax error');
  p = one(parseVisca(sb('81 01 04 00')), 'visca unterminated');
  assert.deepEqual([p.check, p.err], ['bad', 'unterminated'], 'visca unterminated');
  const drive = parseVisca(sb('81 01 06 01 05 03 01 02 FF 81 01 04 47 01 02 03 04 FF'));
  assert.deepEqual(drive.map((q) => [q.name, q.detail]), [
    ['Pan-tilt Drive', 'camera 1 · left down · pan speed 0x05 · tilt speed 0x03'], ['Zoom Direct', 'camera 1 · position 0x1234'],
  ], 'visca pan-tilt drive and zoom direct');
  const inq = parseVisca([...sb('81 09 04 47 FF', 'TX'), ...sb('90 50 00 04 00 00 FF', 'RX', 0.01)]);
  assert.deepEqual(inq.map((q) => q.detail), ['camera 1', 'camera 1 · socket 0 · zoom position 0x0400'], 'visca inquiry reply read by the inquiry');
  assert.deepEqual([one(parseVisca(sb('81 01 04 3F 02 20 FF')), 'recall').name, one(parseVisca(sb('81 01 04 3F 02 20 FF')), 'recall').detail], ['Memory Recall', 'camera 1 · preset 32'], 'visca: preset above 15 (BRC/SRG)');
  assert.equal(one(parseVisca(sb('88 30 01 FF')), 'addr').name, 'Address Set', 'visca address set');
  assert.equal(one(parseVisca(sb('88 01 00 01 FF')), 'ifclear').detail, 'broadcast', 'visca IF_Clear broadcast');
  assert.equal(parseVisca(sb('81 01 01 01 01 01 01 01 01 01 01 01 01 01 01 01 01 FF')).map((q) => q.check).join(), 'bad,bad', 'visca: over 16 bytes is bad');

  // Pelco-D
  p = one(parsePelcoD(sb('FF 01 00 04 20 00 25')), 'pelco left');
  assert.deepEqual([p.name, p.detail, p.check], ['Left', 'address 1 · pan speed 0x20', 'ok'], 'pelco left');
  p = one(parsePelcoD(sb('FF 01 00 04 20 00 26')), 'pelco bad');
  assert.deepEqual([p.name, p.check, p.err], ['Left', 'bad', 'checksum error'], 'pelco wrong sum');
  p = one(parsePelcoD(sb('FF 01 00 07 00 05 0D')), 'pelco preset');
  assert.deepEqual([p.name, p.detail], ['Go To Preset', 'address 1 · preset 5'], 'pelco go to preset 5');
  assert.equal(one(parsePelcoD(sb('FF 01 00 00 00 00 01')), 'stop').name, 'Stop', 'pelco all zero = Stop');
  assert.deepEqual(parsePelcoD(sb('00 12 FF 02 00 08 00 3F 49')).map((q) => [q.name, q.check]), [['Unknown', 'bad'], ['Up', 'ok']], 'pelco resync on 0xFF');

  // Pelco-P: STX A0, address (0-based), data 1..4, ETX AF, XOR of bytes 0..6. The checksum is
  // computed here, never typed, so a fixture cannot agree with a wrong decoder by construction.
  const pp = (addr: number, d1: number, d2: number, d3: number, d4: number, mutate = (v: number[]) => v) => {
    const v = [0xA0, addr, d1, d2, d3, d4, 0xAF];
    return hexOf(mutate([...v, v.reduce((a, b) => a ^ b, 0)]));
  };
  // The manual's own example: SET PRESET 32 at address 1 is A0 00 00 03 00 20 AF 2C.
  assert.equal(pp(0, 0, 0x03, 0, 0x20), 'A0 00 00 03 00 20 AF 2C', 'pelco-p: XOR matches the manual example');
  p = one(parsePelcoP(sb(pp(0, 0, 0x04, 0x1F, 0))), 'pelco-p left');
  assert.deepEqual([p.name, p.kind, p.detail, p.check], ['Pan Left', 'command', 'camera 1 (address 0) · pan speed 0x1F', 'ok'], 'pelco-p pan left with speed');
  assert.equal(one(parsePelcoP(sb(pp(1, 0, 0x02, 0x10, 0))), 'pelco-p right').detail, 'camera 2 (address 1) · pan speed 0x10', 'pelco-p pan right, address 1 = camera 2');
  assert.equal(one(parsePelcoP(sb(pp(0, 0, 0x08, 0, 0x20))), 'pelco-p up').detail, 'camera 1 (address 0) · tilt speed 0x20', 'pelco-p tilt up speed 0x20');
  p = one(parsePelcoP(sb(pp(0, 0, 0x0C, 0x40, 0x3F))), 'pelco-p turbo');
  assert.deepEqual([p.name, p.detail], ['Pan Left + Tilt Up', 'camera 1 (address 0) · pan speed turbo · tilt speed 0x3F'], 'pelco-p pan turbo 0x40');
  assert.equal(one(parsePelcoP(sb(pp(0, 0x41, 0, 0, 0))), 'pelco-p d1').name, 'Focus Far + Camera On', 'pelco-p data 1 bits');
  p = one(parsePelcoP(sb(pp(2, 0, 0x07, 0, 0x05))), 'pelco-p goto');
  assert.deepEqual([p.name, p.detail], ['Go To Preset', 'camera 3 (address 2) · preset 5'], 'pelco-p go to preset: argument in data 4');
  assert.equal(one(parsePelcoP(sb(pp(0, 0, 0x07, 0, 0x21))), 'flip').name, 'Flip', 'pelco-p go to preset 0x21 = Flip');
  assert.equal(one(parsePelcoP(sb(pp(0, 0, 0x45, 1, 2))), 'ext').detail, 'camera 1 (address 0) · data 0x01 0x02', 'pelco-p unknown extended stays raw');
  assert.equal(one(parsePelcoP(sb(pp(0, 0, 0x45, 1, 2))), 'ext').name, 'Extended 0x45', 'pelco-p unknown extended name');
  assert.equal(one(parsePelcoP(sb(pp(0, 0, 0, 0, 0))), 'stop').name, 'Stop', 'pelco-p all zero = Stop');
  p = one(parsePelcoP(sb(pp(0, 0, 0x04, 0x1F, 0, (v) => [...v.slice(0, 7), v[7] ^ 1]))), 'pelco-p bad');
  assert.deepEqual([p.name, p.check, p.err], ['Pan Left', 'bad', 'checksum error'], 'pelco-p wrong XOR');
  p = one(parsePelcoP(sb(pp(0, 0, 0x04, 0x1F, 0, (v) => [...v.slice(0, 6), 0xAE, v[7]]))), 'pelco-p no etx');
  assert.deepEqual([p.check, p.err], ['bad', 'no ETX'], 'pelco-p missing ETX');
  const lost = pp(0, 0, 0x04, 0x1F, 0, (v) => [...v.slice(0, 3), ...v.slice(4)]);
  assert.deepEqual(parsePelcoP(sb(`${lost} ${pp(0, 0, 0x08, 0, 0x20)}`)).map((q) => [q.name, q.check]), [['Unknown', 'bad'], ['Tilt Up', 'ok']], 'pelco-p resync after a lost byte');
  const pBytes = sb(`${pp(0, 0, 0x04, 0x1F, 0)} ${pp(0, 0, 0, 0, 0)}`);
  // Pelco-D and Pelco-P share wiring and rates: identify must tell them apart by whole frames.
  const rank = (bs: SerialByte[]) => identifyProtocol(bs).candidates.map((c) => c.id);
  const before = (ids: string[], a: string, b: string) => ids.indexOf(a) < ids.indexOf(b);
  assert.deepEqual([before(rank(pBytes), 'pelcop', 'pelcod'), before(rank(sb('FF 01 00 04 20 00 25 FF 01 00 00 00 00 01')), 'pelcod', 'pelcop'), identifyProtocol(sb(pp(0, 0, 0x04, 0x1F, 0))).verdict],
    [true, true, 'not-enough'], 'identify pelco: two A0 … AF frames rank Pelco-P first, Pelco-D frames Pelco-D, one frame is not enough');
  assert.ok(before(rank(sb(`${pp(0, 0, 0x07, 0, 0xFF)} ${pp(0, 0, 0x03, 0, 0x5F)}`)), 'pelcop', 'pelcod'), 'identify pelco: a 0xFF data byte is not Pelco-D');

  // TSL UMD
  const text = (s: string) => [...s.padEnd(16)].map((c) => c.charCodeAt(0).toString(16)).join(' ');
  p = one(parseTsl(sb(`81 03 ${text('CAM 1')}`)), 'tsl31');
  assert.deepEqual([p.proto, p.check, p.detail], ['tsl31', 'none', 'address 1 · tally 1+2 · brightness 0 · "CAM 1"'], 'tsl 3.1 packet');
  p = one(parseTsl(sb(`81 43 ${text('CAM 1')}`)), 'tsl31 bit6');
  assert.equal(p.check, 'bad', 'tsl 3.1: CTRL bit 6 set is bad');
  // V4.0: same packet + checksum ((-sum) mod 128) + VBC 0x02 + L red/text green/RH off, R amber LH.
  const v31 = sb(`81 33 ${text('CAM 1')}`).map((b) => b.value), chk = -v31.reduce((a, b) => a + b, 0) & 0x7F;
  p = one(parseTsl(sb(`${v31.map((b) => b.toString(16)).join(' ')} ${chk.toString(16).padStart(2, '0')} 02 18 30`)), 'tsl4');
  assert.deepEqual([p.proto, p.check, p.detail.split(' · ').slice(-2)], ['tsl4', 'ok', ['L: LH red, text green, RH off', 'R: LH amber, text off, RH off']], 'tsl 4.0 packet');
  p = one(parseTsl(sb(`${v31.map((b) => b.toString(16)).join(' ')} ${((chk + 1) & 0x7F).toString(16).padStart(2, '0')} 02 18 30`)), 'tsl4 bad');
  assert.equal(p.check, 'bad', 'tsl 4.0 wrong checksum');
  assert.deepEqual(parseTsl(sb(`81 03 ${text('A')} 82 01 ${text('B')}`)).map((q) => q.detail.split(' · ')[0]), ['address 1', 'address 2'], 'tsl 3.1 back to back');
  // V5.0 wrapped: PBC 12, VER 0, FLAGS 0, SCREEN 0, INDEX 1, CONTROL 0xC9 (RH red, text green, LH off, bright 3), LENGTH 2, "AB". DLE in the text is stuffed.
  p = one(parseTsl5(sb('FE 02 0C 00 00 00 00 00 01 00 C9 00 02 00 41 42')), 'tsl5');
  assert.deepEqual([p.check, p.detail], ['ok', 'screen 0 · v5.00 · display 1 "AB" LH off, text green, RH red, brightness 3'], 'tsl 5.0 packet');
  p = one(parseTsl5(sb('FE 02 0B 00 00 00 00 00 01 00 00 00 01 00 FE FE')), 'tsl5 dle');
  assert.deepEqual([p.check, p.bytes.length], ['ok', 16], 'tsl 5.0 DLE stuffing');
  assert.equal(one(parseTsl5(sb('FE 02 0D 00 00 00 00 00 01 00 00 00 02 00 41 42')), 'tsl5 pbc').check, 'bad', 'tsl 5.0 byte count mismatch');

  // TSL state table (#49): one telegram per call, t0 = its time, so every packet has its own t.
  const at = (hex: string, t: number) => parseTsl(sb(hex, 'A', t));
  const v31Of = (addr: number, ctrl: number, s: string) => `${hx(0x80 + addr)} ${hx(ctrl)} ${text(s)}`;
  // V4.0: checksum computed here (as above), never typed; bad = off by one.
  const v4Of = (addr: number, ctrl: number, s: string, xl: number, xr: number, bad = false) => {
    const h = v31Of(addr, ctrl, s), r = parseHex(h);
    assert.ok('bytes' in r);
    const c = (-r.bytes.reduce((a, b) => a + b.value, 0) + (bad ? 1 : 0)) & 0x7F;
    return `${h} ${hx(c)} 02 ${hx(xl)} ${hx(xr)}`;
  };
  // (1) 81, 82, 81 with tally 1 -> 1+2: two rows, address 1 changed once at the third packet.
  let ts = tslState([...at(v31Of(1, 0x01, 'CAM 1'), 0.1), ...at(v31Of(2, 0x00, 'CAM 2'), 0.2), ...at(v31Of(1, 0x03, 'CAM 1'), 0.3)])!;
  assert.deepEqual(ts.map((r) => [r.key, r.label, r.version, r.tally, r.changes, r.lastChangeT, r.lastSeenT, r.text]),
    [['a1', 'Address 1', 'tsl31', [1, 2], 1, 0.3, 0.3, 'CAM 1'], ['a2', 'Address 2', 'tsl31', [], 0, 0.2, 0.2, 'CAM 2']], 'tsl state: two V3.1 addresses');
  assert.deepEqual(ts.map(tallyText), ['tally 1+2', 'off'], 'tsl state: tally text');
  // (2) A V4.0 packet with a wrong checksum leaves the good state alone.
  ts = tslState([...at(v4Of(3, 0x00, 'VT', 0x10, 0x00), 0.1), ...at(v4Of(3, 0x00, 'XX', 0x30, 0x30, true), 0.2)])!;
  assert.deepEqual(ts.map((r) => [r.version, r.text, r.changes, r.lastSeenT, tallyText(r)]),
    [['tsl4', 'VT', 0, 0.1, 'L: LH red, text off, RH off · R: LH off, text off, RH off']], 'tsl state: bad V4.0 packet ignored');
  // (3) One V5.0 packet, two display messages: index 1 RH red "AB" bright 3, index 2 LH green "C".
  ts = tslState(parseTsl5(sb('FE 02 13 00 00 00 00 00 01 00 C1 00 02 00 41 42 02 00 20 00 01 00 43', 'A', 0.5)))!;
  assert.deepEqual(ts.map((r) => [r.key, r.label, r.version, r.tally, r.lamps, r.brightness, r.text]), [
    ['s0/i1', 'Screen 0 · display 1', 'tsl5', null, [{ lh: 'off', text: 'off', rh: 'red' }], 3, 'AB'],
    ['s0/i2', 'Screen 0 · display 2', 'tsl5', null, [{ lh: 'green', text: 'off', rh: 'off' }], 0, 'C'],
  ], 'tsl state: two V5.0 display messages');
  assert.equal(tallyText(ts[0]), 'LH off, text off, RH red', 'tsl state: V5.0 tally text');
  // (4) A change stays recent for TSL_RECENT telegrams, then fades as other addresses go by.
  const cyc = (k: number, t0: number) => Array.from({ length: k }, (_, i) => at(v31Of(10 + (i % 3), 0, 'X'), t0 + i * 0.01)).flat();
  const change = [...at(v31Of(1, 0x00, 'PGM'), 0), ...at(v31Of(1, 0x01, 'PGM'), 0.05)];
  const rec = (ps: ReturnType<typeof parseTsl>) => tslState(ps)!.find((r) => r.key === 'a1')!.recent;
  assert.deepEqual([rec(change), rec([...change, ...cyc(TSL_RECENT - 1, 0.1)]), rec([...change, ...cyc(TSL_RECENT, 0.1)]), rec([...at(v31Of(1, 0, 'PGM'), 0)])],
    [true, true, false, false], 'tsl state: recent window; a first appearance is no change');
  // (5) A stuffed DLE (FE FE) in V5.0 text is one 0xFE character.
  ts = tslState(parseTsl5(sb('FE 02 0B 00 00 00 00 00 01 00 00 00 01 00 FE FE')))!;
  assert.deepEqual([ts.length, ts[0].text], [1, '\u00FE'], 'tsl state: DLE stuffing in V5.0 text');
  // (6) Nothing TSL, or only bad packets: no table.
  assert.deepEqual([tslState(parsePelcoD(sb('FF 01 00 04 20 00 25'))), tslState(at(v4Of(3, 0, 'VT', 0, 0, true), 0))], [null, null], 'tsl state: no valid TSL packet');
  // Broadcast index 0xFFFF on screen 0 updates the known displays and keeps its own row.
  ts = tslState(parseTsl5(sb('FE 02 0C 00 00 00 00 00 01 00 00 00 02 00 41 42 FE 02 0C 00 00 00 00 00 FF FF 03 00 02 00 41 42')))!;
  assert.deepEqual(ts.map((r) => [r.label, r.lamps[0].rh, r.changes]), [['Screen 0 · display 1', 'amber', 1], ['Screen 0 · all displays', 'amber', 0]], 'tsl state: V5.0 broadcast index');
  // Two lines are two buses: address 1 on A and on B are two rows, neither changes.
  ts = tslState([...parseTsl(sb(v31Of(1, 0x01, 'A1'), 'A', 0)), ...parseTsl(sb(v31Of(1, 0x02, 'B1'), 'B', 0.1)), ...parseTsl(sb(v31Of(1, 0x01, 'A1'), 'A', 0.2))])!;
  assert.deepEqual(ts.map((r) => [r.key, r.label, r.text, r.changes]), [['A:a1', 'A · Address 1', 'A1', 0], ['B:a1', 'B · Address 1', 'B1', 0]], 'tsl state: one table per line');

  // Probel SW-P-08 (#117). Sources: SW-P-88 Issue 4b sections 7-8 and Appendix 1 (the four frames
  // below are its own examples), SW-P-08 Issue 32 sections 3.4-3.5 for the extended commands.
  const pb = (data: number[]) => hexOf(probelFrame(data));
  p = one(parseProbel(sb('10 02 01 11 00 01 04 E9 10 03')), 'probel interrogate');
  assert.deepEqual([p.proto, p.kind, p.name, p.detail, p.check], ['probel', 'command', 'Crosspoint Interrogate', 'matrix 1 · level 1 · dest 1', 'ok'], 'probel: SW-P-88 10.2 interrogate');
  assert.match(p.info ?? '', /^cmd 1 \(0x01\) .*\(\+1 = panel numbering\)$/, 'probel: info names the command and the 0-based numbering');
  p = one(parseProbel(sb('10 02 03 11 01 01 19 05 CC 10 03')), 'probel tally');
  assert.deepEqual([p.kind, p.name, p.detail, p.check], ['reply', 'Crosspoint Tally', 'matrix 1 · level 1 · dest 1 · src 153', 'ok'], 'probel: SW-P-88 10.2 tally, source 153 via the multiplier');
  assert.deepEqual([parseProbel(sb('10 02 02 11 00 02 00 05 E6 10 03'))[0].detail, parseProbel(sb('10 02 04 11 00 02 00 05 E4 10 03'))[0].name],
    ['matrix 1 · level 1 · dest 2 · src 0', 'Crosspoint Connected'], 'probel: SW-P-88 10.3 connect and connected');
  assert.deepEqual([pb([0x01, 0x11, 0x00, 0x01]), pb([0x03, 0x11, 0x01, 0x01, 0x19])], ['10 02 01 11 00 01 04 E9 10 03', '10 02 03 11 01 01 19 05 CC 10 03'], 'probelFrame: matches the SW-P-88 examples');
  // DLE stuffing both ways: dest MOD 128 = 0x10 and a checksum of 0x10 (5A + 7F + 02 + 10 + 05 = 0x1F0).
  const stuffed = '10 02 02 5A 00 10 10 7F 05 10 10 10 03';
  assert.equal(pb([0x02, 0x5A, 0x00, 0x10, 0x7F]), stuffed, 'probelFrame: DLE in DATA and CHK doubled');
  p = one(parseProbel(sb(stuffed)), 'probel stuffed');
  assert.deepEqual([p.check, p.detail, p.bytes.length, probelPacketData(p)], ['ok', 'matrix 5 · level 10 · dest 16 · src 127', 13, [0x02, 0x5A, 0x00, 0x10, 0x7F]], 'probel: DLE DLE de-stuffed before count and checksum');
  // Bad framing, said with what was expected.
  p = one(parseProbel(sb('10 02 01 11 00 01 04 E8 10 03')), 'probel bad chk');
  assert.deepEqual([p.check, p.err], ['bad', 'checksum 0xE8, expected 0xE9'], 'probel: wrong checksum');
  p = one(parseProbel(sb('10 02 01 11 00 01 05 E8 10 03')), 'probel bad btc');
  assert.deepEqual([p.check, p.err], ['bad', 'byte count 5, expected 4'], 'probel: byte count mismatch');
  assert.deepEqual([one(parseProbel(sb('10 02 01 11 00 01 04 E9')), 'no etx').err, one(parseProbel(sb('10 02 01 11 00 10 01 04 E9 10 03')), 'lone').err?.split('; ')[0], one(parseProbel(sb('55 AA')), 'junk').err],
    ['no DLE ETX', 'lone DLE at byte 6', 'no DLE STX'], 'probel: missing DLE ETX, lone DLE, bytes outside a frame');
  assert.deepEqual(parseProbel(sb('10 02 01 11 00 01 04 E9 10 02 03 11 01 01 19 05 CC 10 03')).map((q) => [q.name, q.check, q.err]),
    [['Crosspoint Interrogate', 'bad', 'no DLE ETX before the next DLE STX'], ['Crosspoint Tally', 'ok', undefined]], 'probel: a DLE STX inside a frame starts the next one');
  p = one(parseProbel(sb('10 02 01 11 00 10 06 01 04 E9 10 03')), 'probel embedded');
  assert.deepEqual([p.check, /1 embedded ACK\/NAK/.test(p.info ?? '')], ['ok', true], 'probel: an embedded DLE ACK is legal and noted');
  assert.equal(one(parseProbel(sb(pb([0x02, 0x00, 0x00, 0x01]))), 'short').err, '3 message bytes, cmd 2 (0x02) has 4', 'probel: a connect one byte short');
  // ACK / NAK: own packets, nothing to check.
  assert.deepEqual(parseProbel(sb(`${pb([0x01, 0x11, 0x00, 0x01])} 10 06 10 15`)).map((q) => [q.kind, q.name, q.check]),
    [['command', 'Crosspoint Interrogate', 'ok'], ['ack', 'ACK', 'none'], ['nak', 'NAK', 'none']], 'probel: DLE ACK and DLE NAK');
  // The multiplier ([88] 8.1.1 byte 2): dest 300 = 2 * 128 + 44, src 129 = 1 * 128 + 1 -> 0x21; bit 3 source bad.
  const mult = [0x02, 0x03, 0x04].map((c) => one(parseProbel(sb(pb([c, 0x00, 0x21, 0x2C, 0x01]))), `mult ${c}`));
  assert.deepEqual(mult.map((q) => [q.name, q.detail, q.check]), [
    ['Crosspoint Connect', 'matrix 0 · level 0 · dest 300 · src 129', 'ok'], ['Crosspoint Tally', 'matrix 0 · level 0 · dest 300 · src 129', 'ok'],
    ['Crosspoint Connected', 'matrix 0 · level 0 · dest 300 · src 129', 'ok']], 'probel: dest 300 / src 129 through the multiplier');
  assert.equal(one(parseProbel(sb(pb([0x03, 0x00, 0x29, 0x2C, 0x01]))), 'bad src').detail, 'matrix 0 · level 0 · dest 300 · src 129 (source bad)', 'probel: multiplier bit 3 = source bad');
  assert.equal(one(parseProbel(sb(pb([0x02, 0x00, 0xA1, 0x2C, 0x01]))), 'bit7').err, 'multiplier bit 7 set (must be 0)', 'probel: multiplier bit 7');
  // Extended ([08] 3.4.2 / 3.5.2): dest 1500 = 0x05DC, own matrix and level bytes; 132 carries a status byte.
  p = one(parseProbel(sb(pb([0x82, 0x11, 0x02, 0x05, 0xDC, 0x01, 0x2C]))), 'ext connect');
  assert.deepEqual([p.name, p.detail, p.check], ['Extended Crosspoint Connect', 'matrix 17 · level 2 · dest 1500 · src 300', 'ok'], 'probel: extended connect 0x82');
  assert.deepEqual([pb([0x84, 0x11, 0x02, 0x05, 0xDC, 0x01, 0x2C, 0x00]), pb([0x84, 0x11, 0x02, 0x05, 0xDC, 0x01, 0x2C])].map((h) => one(parseProbel(sb(h)), 'ext').check), ['ok', 'ok'], 'probel: 0x84 with or without its status byte');
  assert.match(one(parseProbel(sb(pb([0x99, 0x01]))), 'other').name, /^Message 153 \(0x99\)$/, 'probel: an unread command keeps its checked frame');
  // Tally dumps: [88] 8.2.3 byte (dest 4.., sources 5 6 7), 8.2.4 word, [08] 3.5.7 extended word.
  p = one(parseProbel(sb(pb([0x16, 0x12, 0x03, 0x04, 0x05, 0x06, 0x07]))), 'dump byte');
  assert.deepEqual([p.name, p.detail, /4=5, 5=6, 6=7/.test(p.info ?? '')], ['Crosspoint Tally Dump (byte)', 'matrix 1 · level 2 · 3 tallies · dest 4-6', true], 'probel: tally dump (byte)');
  assert.equal(one(parseProbel(sb(pb([0x16, 0x12, 0x03, 0x04, 0x05, 0x06]))), 'dump short').err, '3 tallies need 4 bytes after the count, got 3', 'probel: tally dump count mismatch');
  assert.equal(one(parseProbel(sb(pb([0x17, 0x00, 0x02, 0x01, 0x2C, 0x00, 0x09, 0x04, 0x00]))), 'dump word').detail, 'matrix 0 · level 0 · 2 tallies · dest 300-301', 'probel: tally dump (word)');
  assert.equal(one(parseProbel(sb(pb([0x97, 0x14, 0x00, 0x01, 0x05, 0xDC, 0x00, 0x07]))), 'ext dump').detail, 'matrix 20 · level 0 · 1 tally · dest 1500-1500', 'probel: extended tally dump (word)');
  assert.deepEqual([pb([0x15, 0x12]), pb([0x95, 0x14, 0x00])].map((h) => one(parseProbel(sb(h)), 'req').detail), ['matrix 1 · level 2', 'matrix 20 · level 0'], 'probel: dump requests 21 (0x15) and 149 (0x95)');
  assert.equal(interpret('probel', sb('10 02 01 11 00 01 04 E9 10 03'))[0].name, 'Crosspoint Interrogate', 'interpret: probel');

  // Probel state: rows per matrix/level/dest; a connect waits PROBEL_CONFIRM_S for its CONNECTED.
  const pAt = (data: number[], t: number, line = 'TX') => parseProbel(sb(pb(data), line, t));
  const conn = (dest: number, src: number, t: number) => pAt([0x02, 0x00, 0x00, dest, src], t);
  const conned = (dest: number, src: number, t: number) => pAt([0x04, 0x00, 0x00, dest, src], t, 'RX');
  const row = (ps: Packet[], dest: number) => probelState(ps)!.find((r) => r.dest === dest)!;
  const pick = (r: ProbelRow) => [r.src, r.by, r.confirm, r.unconfirmed];
  assert.deepEqual(pick(row([...conn(3, 1, 0), ...conned(3, 1, 0.05)], 3)), [1, 'reported', 'confirmed', 0], 'probel state: connect confirmed by CONNECTED');
  assert.deepEqual(pick(row([...conn(3, 1, 0), ...conned(3, 2, 0.05)], 3)), [2, 'reported', 'other', 0], 'probel state: CONNECTED names another source');
  assert.deepEqual(pick(row([...conn(3, 1, 0), ...pAt([0x01, 0x00, 0x00, 0x07], PROBEL_CONFIRM_S + 0.1)], 3)), [1, 'commanded', 'unconfirmed', 1], 'probel state: no CONNECTED within the window = unconfirmed');
  assert.deepEqual(pick(row([...conn(3, 1, 0), ...pAt([0x01, 0x00, 0x00, 0x07], PROBEL_CONFIRM_S - 0.1)], 3)), [1, 'commanded', 'pending', 0], 'probel state: capture ends inside the window = pending, not flagged');
  assert.deepEqual(pick(row([...conn(3, 1, 0), ...conned(3, 1, PROBEL_CONFIRM_S + 0.2)], 3)), [1, 'reported', 'late', 1], 'probel state: a late CONNECTED counts as unconfirmed');
  assert.deepEqual(pick(row([...conn(3, 1, 0), ...conn(3, 2, 1), ...conned(3, 2, 1.01)], 3)), [2, 'reported', 'confirmed', 1], 'probel state: an earlier lost connect stays counted');
  // A dump request and its byte dump fill one row per destination; a bad frame sets nothing.
  const dumped = probelState([...pAt([0x15, 0x00], 0), ...pAt([0x16, 0x00, 0x04, 0x00, 0x05, 0x06, 0x07, 0x08], 0.01, 'RX'), ...parseProbel(sb('10 02 03 00 00 09 01 05 00 10 03', 'RX', 0.02))])!;
  assert.deepEqual(dumped.map((r) => [r.matrix, r.level, r.dest, r.src, r.by]), [[0, 0, 0, 5, 'reported'], [0, 0, 1, 6, 'reported'], [0, 0, 2, 7, 'reported'], [0, 0, 3, 8, 'reported']], 'probel state: tally dump fills rows, bad checksum ignored');
  assert.deepEqual([probelState(pAt([0x15, 0x00], 0)), probelState(parsePelcoD(sb('FF 01 00 04 20 00 25')))], [null, null], 'probel state: no crosspoint yet');
  assert.ok(row([...conn(3, 1, 0), ...conned(3, 1, 0.05)], 3).changed.has('confirm'), 'probel state: recent change highlighted');

  // DMX512
  const pk = parseDmx(sb('BRK 00 10 20 30 BRK 00 10 99 30'));
  assert.deepEqual(pk.map((q) => [q.name, q.bytes.length, q.check]), [['Dimmer (NULL)', 4, 'none'], ['Dimmer (NULL)', 4, 'none']], 'dmx packets');
  const u = dmxSlots(pk)!;
  assert.deepEqual([u.count, u.slots, [...u.changed]], [3, [0x10, 0x99, 0x30], [2]], 'dmx slots: slot 2 changed');
  const cut = parseDmx(sb('BRK 00 10 FE! 30 40'));
  assert.deepEqual([cut[0].bytes, cut[0].check, cut[0].err], [[0, 0x10], 'bad', 'framing error at slot 2: packet ends there'], 'dmx framing error truncates');
  // A truncated packet does not become the universe: slots 2 and 3 keep their values, nothing changed.
  const kept = dmxSlots(parseDmx(sb('BRK 00 10 20 30 BRK 00 10 FE! 30 BRK 00 10 20 30')))!;
  assert.deepEqual([kept.count, kept.slots, [...kept.changed]], [3, [0x10, 0x20, 0x30], []], 'dmx: a bad NULL packet is left out of the universe');
  assert.deepEqual(parseDmx(sb('BRK CC BRK 17 BRK 91 BRK 7A')).map((q) => q.name), ['RDM', 'Text', 'Manufacturer', 'Alternate START code 0x7A'], 'dmx START codes');
  const timed = parseDmx([...sb('BRK 00 01', 'A', 0, 1e-4), ...sb('BRK 00 02', 'A', 0.025, 1e-4), ...sb('BRK 00 03', 'A', 0.05, 1e-4)]);
  near(dmxSlots(timed)!.rate!, 40, 1e-9, 'dmx refresh rate from BREAK times');
  assert.equal(parseDmx(sb('10 20 BRK 00 05'))[0].err, 'no BREAK before these bytes', 'dmx: bytes before the first BREAK');

  // DMX slot watch: one point per good NULL-START packet; times from the BREAKs, part numbers dropped.
  const dmxT = (...ps: string[]) => parseDmx(ps.flatMap((h, i) => sb(h, 'A', i * 0.025, 1e-4)));
  let dw = dmxWatch(dmxT('BRK 00 10 20 30', 'BRK 00 11 21 31', 'BRK 00 12 22 32'), [1, 3], new Set());
  assert.deepEqual([dw.untimed, dw.series.map((s) => [s.slot, s.v])], [false, [[1, [0x10, 0x11, 0x12]], [3, [0x30, 0x31, 0x32]]]], 'dmx watch: series across 3 packets');
  near(dw.t[2], 0.05, 1e-9, 'dmx watch: x is the BREAK time');
  dw = dmxWatch(dmxT('BRK 00 10 20 30', 'BRK 00 10', 'BRK 00 10 20 30'), [3], new Set());
  assert.deepEqual(dw.series[0].v, [0x30, null, 0x30], 'dmx watch: a short packet does not carry the slot');
  dw = dmxWatch(dmxT('BRK 00 10', 'BRK CC 01', 'BRK 17 00 20 41', 'BRK 00 FE!', 'BRK 00 11'), [1], new Set());
  assert.deepEqual(dw.series[0].v, [0x10, 0x11], 'dmx watch: alternate START codes and a bad packet are skipped');
  dw = dmxWatch(dmxT('BRK 00 01 FF', 'BRK 00 01 00', 'BRK 00 02 00'), [1], new Set([1]));
  assert.deepEqual([dw.series[0].pair, dw.series[0].v], [true, [0x01FF, 0x0100, 0x0200]], 'dmx watch: pair is coarse*256+fine');
  assert.deepEqual(dmxGlitches(dw.series).map((g) => [g.kind, g.i]), [['pairWrap', 1]], 'dmx watch: fine wrapped before coarse is flagged');
  assert.deepEqual(dmxGlitches(dmxWatch(dmxT('BRK 00 01 FE', 'BRK 00 01 FF', 'BRK 00 02 00'), [1], new Set([1])).series), [], 'dmx watch: a clean 16-bit carry is no glitch');
  // Live charts keep a drag zoom while packets stream in; only a window inside the data counts.
  assert.equal(xZoomed(0, 40, 0, 40), false, 'xZoomed: the full extent is no zoom');
  assert.equal(xZoomed(6.4, 15.5, 0, 40), true, 'xZoomed: a dragged window inside the data');
  assert.equal(xZoomed(-0.5, 0.5, 0, 0), false, 'xZoomed: uPlot pads a single point, no zoom');
  assert.equal(xZoomed(null, null, 0, 40), false, 'xZoomed: no scale yet');
  const vals = (...v: number[]) => dmxT(...v.map((x) => `BRK 00 ${hx(x)}`));
  assert.deepEqual(dmxGlitches(dmxWatch(vals(10, 10, 99, 10, 10), [1], new Set()).series).map((g) => [g.kind, g.i]), [['spike', 2]], 'dmx watch: one-packet spike');
  assert.deepEqual(dmxGlitches(dmxWatch(vals(10, 10, 50, 50), [1], new Set()).series), [], 'dmx watch: a real step is no spike');
  assert.deepEqual(dmxGlitches(dmxWatch(vals(0x80, 0x81, 0x80, 0x81, 0x80), [1], new Set()).series).map((g) => [g.kind, g.i]), [['jitter', 1]], 'dmx watch: ±1 toggling is jitter, once');
  assert.deepEqual(dmxGlitches(dmxWatch(vals(10, 11, 12, 13), [1], new Set()).series), [], 'dmx watch: a ramp is no jitter');
  dw = dmxWatch(dmxT('BRK 00 01'), [0, 513, 1, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10], new Set([512]));
  assert.deepEqual(dw.series.map((s) => s.slot), [1, 2, 3, 4, 5, 6, 7, 8], 'dmx watch: out of range dropped, duplicates once, capped');
  assert.equal(dw.series.length, WATCH_MAX, 'dmx watch: at most WATCH_MAX entries');
  assert.equal(dmxWatch(dmxT('BRK 00 01'), [512], new Set([512])).series[0].pair, undefined, 'dmx watch: slot 512 has no fine slot');
  // Pasted hex: part numbers are no times, x becomes the packet number.
  const pasted = parseDmx(parseHex('BRK 00 05 BRK 00 06 | BRK 00 07').bytes);
  dw = dmxWatch(pasted, [1], new Set());
  assert.deepEqual([dw.untimed, dw.t, dw.series[0].v], [true, [0, 1, 2], [5, 6, 7]], 'dmx watch: pasted hex is numbered by packet');
  // Two decoded lines are two universes: parseDmx lists them line after line, so only one is watched.
  const twoLines = parseDmx([...sb('BRK 00 10', 'A', 0, 1e-4), ...sb('BRK 00 11', 'A', 0.025, 1e-4), ...sb('BRK 00 90', 'B', 0.01, 1e-4), ...sb('BRK 00 91', 'B', 0.03, 1e-4)]);
  dw = dmxWatch(twoLines, [1], new Set());
  assert.deepEqual([dw.line, dw.others, dw.t, dw.series[0].v], ['B', 1, [0.01, 0.03], [0x90, 0x91]], 'dmx watch: one line only, the newest packet\'s');
  assert.ok(dw.t.every((x, i) => i === 0 || x >= dw.t[i - 1]), 'dmx watch: time axis ascending');

  // RDM discovery (E1.20 clause 7.5): the responder answers without a BREAK. Checksums are summed
  // here from the bytes, never typed in.
  const withSum = (v: number[]) => { const s = v.reduce((a, b) => a + b, 0) & 0xFFFF; return [...v, s >> 8, s & 0xFF]; };
  const uidB = uidBytes;
  // CC 01 len, dst, src, TN, port (response type in a response), message count, sub-device, CC, PID, PDL, parameter data.
  const rdmMsg = (dst: number[], src: number[], cc: number, pid: number, pd: number[], port = 1) =>
    withSum([0xCC, 0x01, 24 + pd.length, ...dst, ...src, 0x00, port, 0x00, 0x00, 0x00, cc, pid >> 8, pid & 0xFF, pd.length, ...pd]);
  const ctl = uidB(0x4C5A, 0x00000001), all = uidB(0xFFFF, 0xFFFFFFFF);
  const dub = rdmMsg(all, ctl, 0x10, 0x0001, [...uidB(0, 0), ...all]);
  const dubReply = (uid: number[], pre: number) => {
    const e = uid.flatMap((b) => [b | 0xAA, b | 0x55]), s = e.reduce((a, b) => a + b, 0) & 0xFFFF;
    return [...Array(pre).fill(0xFE), 0xAA, ...e, (s >> 8) | 0xAA, (s >> 8) | 0x55, (s & 0xFF) | 0xAA, (s & 0xFF) | 0x55];
  };
  const fix = uidB(0x4C5A, 0x12345678);
  for (const pre of [7, 0]) {
    const ex = parseDmx(sb(`BRK ${h2(dub)} ${h2(dubReply(fix, pre))}`));
    assert.deepEqual(ex.map((q) => [q.kind, q.name, q.check, q.bytes.length]), [['data', 'RDM', 'ok', 38], ['reply', 'Discovery response', 'ok', pre + 17]], `rdm DUB + response, ${pre} preamble bytes: two packets`);
    assert.equal(ex[1].detail, 'UID 4C5A:12345678', `rdm response UID, ${pre} preamble bytes`);
  }
  assert.equal(parseDmx(sb(`BRK ${h2(dub)}`))[0].detail, 'Discovery · PID DISC_UNIQUE_BRANCH (0x0001) · range 0000:00000000 – FFFF:FFFFFFFF · 4C5A:00000001 → FFFF:FFFFFFFF', 'rdm DUB detail: PID name and range');
  // The tail keeps its own first byte's time, not the BREAK's.
  const tt = parseDmx(sb(`BRK ${h2(dub)} ${h2(dubReply(fix, 7))}`, 'A', 0, 1e-5));
  near(tt[1].t, 39e-5, 1e-12, 'rdm response time is its first byte');
  // Collision: two responders OR-ed on the line, one byte with a framing error.
  const both = dubReply(fix, 7).map((b, k) => b | dubReply(uidB(0x0101, 0x00000002), 7)[k]);
  const coll = parseDmx(sb(`BRK ${h2(dub)} ${h2(both.slice(0, 10))} FE! ${h2(both.slice(11))}`))[1];
  assert.deepEqual([coll.kind, coll.check, coll.detail, /^framing error at byte 11/.test(coll.err ?? '')], ['reply', 'bad', 'collision', true], 'rdm collision');
  const sumBad = dubReply(fix, 3); sumBad[sumBad.length - 1] ^= 0x02;
  const cs = parseDmx(sb(`BRK ${h2(dub)} ${h2(sumBad)}`))[1];
  assert.deepEqual([cs.check, cs.detail, /^checksum 0x[0-9A-F]{4}, expected 0x[0-9A-F]{4}$/.test(cs.err ?? '')], ['bad', 'collision', true], 'rdm response checksum bad');
  assert.deepEqual(parseDmx(sb(`BRK ${h2(dub)} 12 34`)).map((q) => [q.kind, q.err]), [['data', undefined], ['unknown', 'bytes after the RDM message, no BREAK']], 'rdm: stray bytes after a message');
  // The instrument's DMX512 decoder has no slot timeout: the answer arrives as more slots of the
  // request's row, and a framing error ends the row (status FE, flag FRAMING) and drops that slot.
  const dmxCsv = (rows: { id: string; data: number[]; endS: number; flags?: string }[]) => parseDecodeCsv([
    '# format=openosc-decode-events-csv-v3', '# protocol=dmx512', '# fs_numerator=10000000', '# fs_denominator=1', '# record_samples=100000',
    'event_index,group,cont,group_last,start_s,end_s,kind,status,flags,id_hex,data_hex,dmx_first_slot,break_s,mab_s',
    ...rows.map((r, k) => `${k},${k},0,1,${0.001 + k * 0.01},${r.endS + k * 0.01},dmx_packet,${r.flags ? 'FE' : 'ok'},${r.flags ?? ''},${r.id},${h2(r.data)},1,0.000092,0.000012`),
  ].join('\r\n') + '\r\n');
  const devDub = parseDmx(eventBytes(dmxCsv([{ id: 'CC', data: [...dub.slice(1), ...dubReply(fix, 7)], endS: 0.004 }]), 'DMX'));
  assert.deepEqual(devDub.map((q) => [q.name, q.check, q.detail.split(' · ')[0]]), [['RDM', 'ok', 'Discovery'], ['Discovery response', 'ok', 'UID 4C5A:12345678']], 'device CSV: DUB and its answer split');
  near(devDub[1].t, 0.004 - 24 * 44e-6, 1e-9, 'device CSV: the answer is timed back from the row end, after its turnaround');
  near(devDub[0].t, 0.001, 1e-12, 'device CSV: the request is timed at its BREAK');
  const devColl = parseDmx(eventBytes(dmxCsv([{ id: 'CC', data: [...dub.slice(1), ...both.slice(0, 10)], endS: 0.004, flags: 'FRAMING' }]), 'DMX'));
  assert.deepEqual(devColl.map((q) => [q.name, q.check, q.detail.split(' · ')[0]]), [['RDM', 'ok', 'Discovery'], ['Discovery response', 'bad', 'collision']], 'device CSV: a framing error after the DUB is a collision');
  const devFirst = parseDmx(eventBytes(dmxCsv([{ id: 'CC', data: dub.slice(1), endS: 0.004, flags: 'FRAMING' }]), 'DMX'));
  assert.deepEqual(devFirst.map((q) => [q.name, q.detail]), [['RDM', devFirst[0].detail], ['Discovery response', 'collision']], 'device CSV: a collision on the first answer byte still shows');
  const devNull = parseDmx(eventBytes(dmxCsv([{ id: '00', data: [0x10, 0x20], endS: 0.0015, flags: 'FRAMING' }, { id: '00', data: [0x10, 0x20, 0x30], endS: 0.0015 }]), 'DMX'));
  assert.deepEqual([devNull[0].check, devNull[0].err, dmxSlots(devNull)!.count], ['bad', 'framing error at slot 3: packet ends there', 3], 'device CSV: an FE NULL packet is bad and left out of the universe');
  const uni = dmxSlots(parseDmx(sb(`BRK 00 01 02 BRK ${h2(dub)} ${h2(dubReply(fix, 7))} BRK 00 10 20 30`)))!;
  assert.deepEqual([uni.count, uni.slots, [...uni.changed]], [3, [0x10, 0x20, 0x30], [1, 2, 3]], 'dmx universe after a discovery exchange');
  const info = parseDmx(sb(`BRK ${h2(rdmMsg(fix, ctl, 0x20, 0x0060, []))} BRK ${h2(rdmMsg(ctl, fix, 0x21, 0x0060, Array(19).fill(0), 0x00))}`));
  assert.deepEqual(info.map((q) => [q.detail.split(' · ').slice(0, 3).join(' · '), q.check]), [['GET · PID DEVICE_INFO (0x0060) · 4C5A:00000001 → 4C5A:12345678', 'ok'], ['GET response · ACK · PID DEVICE_INFO (0x0060)', 'ok']], 'rdm GET DEVICE_INFO named, response type ACK');
  // Only DISC_UNIQUE_BRANCH is answered without a BREAK (clause 7.5): the same bytes behind any
  // other request are not a discovery answer, however well formed.
  const get = rdmMsg(fix, ctl, 0x20, 0x0060, []);
  const stray = (q: { kind: string; name: string; check: string; detail: string }[], n: number, framedNote: boolean, what: string) =>
    assert.deepEqual([q.length, q[1].kind, q[1].name, q[1].check, q[1].detail.startsWith(`${n} bytes`), q[1].detail.endsWith(' · framing error'), q[1].name === 'Discovery response'],
      [2, 'unknown', 'Unexpected bytes after RDM', 'bad', true, framedNote, false], what);
  stray(parseDmx(sb(`BRK ${h2(get)} ${h2(dubReply(fix, 7))}`)), 24, false, 'rdm GET + a valid DUB answer is not a discovery response');
  const mute = rdmMsg(fix, ctl, 0x10, 0x0002, []);
  const muteTail = parseDmx(sb(`BRK ${h2(mute)} ${h2(both.slice(0, 10))} FE! ${h2(both.slice(11))}`));
  stray(muteTail, 24, true, 'rdm DISC_MUTE + framing error is not a collision');
  assert.notEqual(muteTail[1].detail, 'collision', 'rdm DISC_MUTE tail: no collision verdict');
  const devGet = parseDmx(eventBytes(dmxCsv([{ id: 'CC', data: [...get.slice(1), ...dubReply(fix, 7)], endS: 0.004 }]), 'DMX'));
  stray(devGet, 24, false, 'device CSV: bytes after GET are not a discovery response');
  near(devGet[1].t, 0.004 - 24 * 44e-6, 1e-9, 'device CSV: the stray tail is timed back from the row end');
  const uniGet = dmxSlots(parseDmx(sb(`BRK 00 01 02 BRK ${h2(get)} ${h2(dubReply(fix, 7))} BRK 00 10 20 30`)))!;
  assert.deepEqual([uniGet.count, uniGet.slots], [3, [0x10, 0x20, 0x30]], 'dmx universe after GET + stray bytes: last NULL packet only');

  // Dispatch, paste, table
  assert.equal(interpret('tsl4', sb(`81 03 ${text('X')}`))[0].proto, 'tsl31', 'interpret tsl4 uses the 3.1/4.0 decoder');
  assert.deepEqual(PROTOCOLS.map((q) => q.id), ['sony9', 'visca', 'pelcod', 'pelcop', 'tsl31', 'tsl5', 'dmx', 'probel', 'panaptz', 'lanc', 'ascii', 'b4lens', 'midi'], 'protocol list');
  assert.deepEqual(parseHex('0x20,01 2101'), { bytes: [0x20, 0x01, 0x21, 0x01].map((value) => ({ t: 0, value, line: 'paste' })) }, 'paste hex forms');
  assert.deepEqual(parseHex('20 1'), { error: 'not hex bytes: 1' }, 'paste hex: odd digits');
}

// --- Sony 9-pin timing (src/protocol/sony9timing.ts): reply time and byte gaps at real byte times --
{
  // 38400 8O1: each byte starts one character (11 bits) after the one before, never at t = 0.
  const BT = 11 / 38400;
  const hexBytes = (hex: string) => { const r = parseHex(hex); assert.ok('bytes' in r, `hex ${hex}`); return r.bytes.map((b) => b.value); };
  // A telegram with its sum8 checksum appended, as the controller or the deck would send it.
  const withSum = (hex: string) => { const v = hexBytes(hex); return [...v, v.reduce((a, b) => a + b, 0) & 0xFF]; };
  const on = (v: number[], line: string, t0: number): SerialByte[] => v.map((value, i) => ({ t: t0 + i * BT, value, line }));
  // When a telegram that starts at t0 with n bytes has left the wire.
  const endAt = (t0: number, n: number) => t0 + n * BT;
  const run = (bytes: SerialByte[]) => sonyTiming(parseSony9(bytes), bytes);
  const cmdOf = (r: ReturnType<typeof run>, name: string) => { const p = r.packets.find((q) => q.name === name && q.line === 'A'); assert.ok(p, `${name} on A`); return p; };

  // 61 20 0F Status Sense (sum 90), the deck's 7F 20 Status Data 2 ms after the command's end.
  const sense = withSum('61 20 0F');
  assert.equal(sense[3], 0x90, 'fixture: 61 20 0F sums to 90');
  const status = withSum(`7F 20 00 01 ${'00 '.repeat(13)}`);
  const onTime = run([...on(sense, 'A', 0), ...on(status, 'B', endAt(0, 4) + 0.002)]);
  let c = cmdOf(onTime, 'Status Sense');
  assert.equal(c.detail, 'status bytes 0..14 · reply 2.0 ms', 'sony timing: on-time reply in the detail');
  assert.ok(c.info?.includes('Status Data 2.0 ms after the command'), `sony timing info: ${c.info}`);
  assert.deepEqual([onTime.summary?.pairs, onTime.summary?.late, onTime.summary?.missing, onTime.summary?.gapsOver], [1, 0, 0, 0], 'sony timing: one pair, nothing flagged');
  near(onTime.summary?.latency?.median ?? NaN, 0.002, 1e-9, 'sony timing: latency from the command end');
  assert.equal(timingLine(onTime), 'Reply time min 2.0 / median 2.0 / max 2.0 ms · 0 over 9 ms · 0 missing · 0 byte gaps over 10 ms', 'sony timing: summary line');
  assert.equal(onTime.packets.find((q) => q.line === 'B')?.detail, 'PLAY', 'sony timing: the reply row keeps its own detail');

  // Late: the same reply 12 ms after the command.
  const late = run([...on(sense, 'A', 0), ...on(status, 'B', endAt(0, 4) + 0.012)]);
  c = cmdOf(late, 'Status Sense');
  assert.equal(c.detail, 'status bytes 0..14 · reply 12.0 ms · LATE', 'sony timing: late reply flagged');
  assert.ok(c.info?.includes('over the 9 ms limit'), `sony timing late info: ${c.info}`);
  assert.equal(late.summary?.late, 1, 'sony timing: late counted');

  // Missing: Play, then Stop 20 ms later with no reply in between; the deck ACKs only the Stop.
  const play = withSum('20 01'), stop = withSum('20 00'), ack = withSum('10 01');
  const miss = run([...on(play, 'A', 0), ...on(stop, 'A', 0.020), ...on(ack, 'B', endAt(0.020, 3) + 0.001)]);
  assert.equal(cmdOf(miss, 'Play').detail, 'no reply', 'sony timing: no reply before the next command');
  assert.equal(cmdOf(miss, 'Stop').detail, 'reply 1.0 ms', 'sony timing: the ACK belongs to the Stop');
  assert.deepEqual([miss.summary?.pairs, miss.summary?.missing], [1, 1], 'sony timing: one pair, one missing');
  // A last command whose limit runs past the capture's end is not called missing.
  const tail = run([...on(ack, 'B', 0), ...on(play, 'A', 0.010)]);
  assert.equal(tail.summary?.missing, 0, 'sony timing: capture ended before the deck was due');

  // A 3 ms pause between CMD2 and the checksum: one telegram (within 10 ms), shown as a byte gap.
  const paused = [...on(play.slice(0, 2), 'A', 0), ...on(play.slice(2), 'A', endAt(0, 2) + 0.003)];
  const gap = run([...paused, ...on(ack, 'B', endAt(0, 2) + 0.003 + BT + 0.001)]);
  assert.deepEqual(gap.packets.filter((q) => q.line === 'A').map((q) => [q.name, q.check]), [['Play', 'ok']], 'sony timing: paused command is one packet');
  assert.equal(cmdOf(gap, 'Play').detail, 'byte gap 3.0 ms · reply 1.0 ms', 'sony timing: inner gap and reply from the real end');
  assert.equal(gap.summary?.gapsOver, 0, 'sony timing: a gap within the limit is not over');
  // 12 ms: the deck has timed out, the telegram stays torn and the pause is reported.
  const tornBytes = [...on(play.slice(0, 2), 'A', 0), ...on(play.slice(2), 'A', endAt(0, 2) + 0.012), ...on(withSum('11 12 80'), 'B', 0.020)];
  const over = run(tornBytes);
  const first = over.packets.find((q) => q.line === 'A');
  assert.deepEqual([first?.check, first?.detail], ['bad', 'byte gap 12.0 ms'], 'sony timing: torn command reports the pause');
  assert.deepEqual([over.summary?.gapsOver, over.summary?.pairs, over.summary?.latency], [1, 0, null], 'sony timing: gap over the limit, no pair from a fragment');
  assert.equal(timingLine(over), 'No command/reply pairs · 0 over 9 ms · 0 missing · 1 byte gaps over 10 ms', 'sony timing: summary without pairs');

  // One direction only, and pasted hex (no byte times): a note, no summary, no latency in any row.
  const single = run(on(sense, 'A', 0));
  assert.deepEqual([single.summary, single.note], [null, 'Reply timing needs both directions (CH1 and CH2).'], 'sony timing: single line');
  const pasted = parseHex(`61 20 0F 90 | ${status.map((v) => hx(v)).join(' ')}`);
  assert.ok('bytes' in pasted);
  const fromPaste = sonyTiming(parseSony9(pasted.bytes), pasted.bytes);
  assert.equal(fromPaste.summary, null, 'sony timing: pasted hex has no summary');
  assert.equal(timingLine(fromPaste), 'Reply timing needs captured byte times; pasted hex has none.', 'sony timing: pasted note');
  assert.ok(fromPaste.packets.every((q) => !q.detail.includes('reply')), 'sony timing: pasted hex gives no latency');
}

// --- VISCA timing (src/protocol/viscatiming.ts): ACK and Completion per camera at real byte times --
{
  // 9600 8N1: each byte starts one character (10 bits) after the one before.
  const BT = 10 / 9600;
  const hexBytes = (hex: string) => { const r = parseHex(hex); assert.ok('bytes' in r, `hex ${hex}`); return r.bytes.map((b) => b.value); };
  const on = (hex: string, line: string, t0: number): SerialByte[] => hexBytes(hex).map((value, i) => ({ t: t0 + i * BT, value, line }));
  // When a telegram of n bytes that starts at t0 has left the wire.
  const endAt = (t0: number, n: number) => t0 + n * BT;
  const run = (bytes: SerialByte[]) => viscaTiming(parseVisca(bytes), bytes);
  const cmdOf = (r: ReturnType<typeof run>, name: string) => { const p = r.packets.find((q) => q.name === name); assert.ok(p, name); return p; };

  // (1) Zoom Tele, ACK 2 ms after its end, Completion 30 ms after the ACK's end.
  const ackT = endAt(0, 6) + 0.002, doneT = endAt(ackT, 3) + 0.030;
  const normal = run([...on('81 01 04 07 02 FF', 'A', 0), ...on('90 41 FF', 'B', ackT), ...on('90 51 FF', 'B', doneT)]);
  assert.equal(normal.cams.length, 1, 'visca timing: one camera');
  const c1 = normal.cams[0];
  near(c1.ack?.median ?? NaN, 0.002, 1e-9, 'visca timing: ACK from the command end');
  near(c1.completion?.median ?? NaN, 0.002 + 3 * BT + 0.030, 1e-9, 'visca timing: Completion from the command end');
  assert.deepEqual([c1.commands, c1.missing, c1.pending], [1, 0, 0], 'visca timing: nothing missing');
  assert.equal(cmdOf(normal, 'Zoom Tele').detail, 'camera 1 · ACK 2.0 ms · done 35.1 ms', 'visca timing: command marked');
  assert.equal(viscaTimingLine(normal), 'Camera 1: 1 commands · ACK min/median/max 2.0/2.0/2.0 ms · done median 35.1 ms · 0 missing', 'visca timing: line');
  assert.equal(viscaTimingBad(normal), false, 'visca timing: not red');

  // (2) Zoom Position Inquiry: a Completion with data, no ACK expected.
  const inq = run([...on('81 09 04 47 FF', 'A', 0), ...on('90 50 01 02 03 04 FF', 'B', endAt(0, 5) + 0.003)]);
  const ci = inq.cams[0];
  assert.deepEqual([ci.inquiries, ci.commands, ci.missing, ci.ack], [1, 0, 0, null], 'visca timing: inquiry needs no ACK');
  near(ci.completion?.median ?? NaN, 0.003, 1e-9, 'visca timing: inquiry answer paired');
  assert.ok(cmdOf(inq, 'Zoom Position Inquiry').detail.endsWith('reply 3.0 ms'), 'visca timing: inquiry marked');

  // (3) No reply while the capture goes on: missing, marked 'no ACK'.
  const miss = run([...on('81 01 04 07 03 FF', 'A', 0), ...on('90 50 02 FF', 'B', 0.5)]);
  assert.equal(miss.cams[0].missing, 1, 'visca timing: missing ACK');
  assert.ok(cmdOf(miss, 'Zoom Wide').detail.includes('no ACK'), 'visca timing: no ACK marked');
  assert.equal(viscaTimingBad(miss), true, 'visca timing: missing is red');

  // (4) Command buffer full: rejected, counted by name, not missing.
  const full = run([...on('81 01 04 07 02 FF', 'A', 0), ...on('90 60 03 FF', 'B', endAt(0, 6) + 0.001), ...on('90 50 02 FF', 'B', 0.5)]);
  assert.deepEqual([full.cams[0].errors['Command buffer full'], full.cams[0].missing], [1, 0], 'visca timing: buffer full is an error, not missing');
  assert.ok(cmdOf(full, 'Zoom Tele').detail.endsWith('rejected: Command buffer full'), 'visca timing: rejected marked');
  assert.ok(viscaTimingLine(full).endsWith('errors: Command buffer full 1'), 'visca timing: errors in the line');

  // (5) Two cameras on one half-duplex line: each reply goes to its own camera by header.
  const two = run([
    ...on('81 01 04 07 02 FF', 'A', 0), ...on('82 01 04 07 03 FF', 'A', endAt(0, 6) + 0.001),
    ...on('A0 41 FF', 'A', 0.020), ...on('90 41 FF', 'A', 0.030), ...on('A0 51 FF', 'A', 0.050), ...on('90 51 FF', 'A', 0.070),
  ]);
  assert.deepEqual(two.cams.map((c) => [c.cam, c.commands, c.missing]), [[1, 1, 0], [2, 1, 0]], 'visca timing: two cameras');
  near(two.cams[0].ack?.median ?? NaN, 0.030 - endAt(0, 6), 1e-9, 'visca timing: camera 1 ACK');
  near(two.cams[1].ack?.median ?? NaN, 0.020 - endAt(endAt(0, 6) + 0.001, 6), 1e-9, 'visca timing: camera 2 ACK');
  near(two.cams[1].completion?.median ?? NaN, 0.050 - endAt(endAt(0, 6) + 0.001, 6), 1e-9, 'visca timing: camera 2 Completion');
  assert.ok(viscaTimingLine(two).startsWith('Camera 1: 1 commands') && viscaTimingLine(two).includes(' | Camera 2: '), 'visca timing: one part per camera');

  // (6) ACK seen, the capture ends 1 s later: pending, not missing.
  const pend = run([...on('81 01 06 01 05 05 01 03 FF', 'A', 0), ...on('90 42 FF', 'B', endAt(0, 9) + 0.002), ...on('90 50 02 FF', 'B', 1)]);
  assert.deepEqual([pend.cams[0].pending, pend.cams[0].missing], [1, 0], 'visca timing: Completion still due');
  assert.ok(cmdOf(pend, 'Pan-tilt Drive').detail.endsWith('ACK 2.0 ms · not done yet'), 'visca timing: pending marked');
  // The same, but the capture runs on 6 s past the ACK: the Completion is missing.
  const late = run([...on('81 01 06 01 05 05 01 03 FF', 'A', 0), ...on('90 42 FF', 'B', endAt(0, 9) + 0.002), ...on('90 50 02 FF', 'B', 6)]);
  assert.equal(late.cams[0].missing, 1, 'visca timing: Completion missing after the limit');
  // A command right at the capture's end is pending: its ACK limit had not run out.
  const tail = run([...on('90 50 02 FF', 'B', 0), ...on('81 01 04 07 00 FF', 'A', 0.010)]);
  assert.deepEqual([tail.cams[0].pending, tail.cams[0].missing], [1, 0], 'visca timing: capture ended before the ACK was due');

  // Command Cancel on the drive's socket: 0x04 answers the cancel and closes the socket.
  const cancel = run([
    ...on('81 01 06 01 05 05 01 03 FF', 'A', 0), ...on('90 41 FF', 'B', endAt(0, 9) + 0.002),
    ...on('81 21 FF', 'A', 0.100), ...on('90 61 04 FF', 'B', endAt(0.100, 3) + 0.004), ...on('90 50 02 FF', 'B', 0.5),
  ]);
  assert.deepEqual([cancel.cams[0].commands, cancel.cams[0].missing, cancel.cams[0].pending, cancel.cams[0].errors['Command canceled']], [2, 0, 0, 1], 'visca timing: cancel answered');
  assert.ok(cmdOf(cancel, 'Pan-tilt Drive').detail.endsWith('ACK 2.0 ms · canceled: Command canceled'), 'visca timing: canceled command marked');
  assert.ok(cmdOf(cancel, 'Command Cancel').detail.endsWith('Command canceled 4.0 ms'), 'visca timing: cancel marked');
  assert.equal(viscaTimingBad(cancel), false, 'visca timing: an asked-for cancel is not red');

  // A late inquiry answer (after the ACK limit) while a command waits for its ACK: the answer must
  // not close the command, which then gets its own ACK and Completion.
  const lateInq = run([
    ...on('81 09 04 47 FF', 'A', 0), ...on('81 01 04 07 02 FF', 'A', 0.200),
    ...on('90 50 01 02 03 04 FF', 'B', endAt(0.200, 6) + 0.001), ...on('90 41 FF', 'B', endAt(0.200, 6) + 0.010),
    ...on('90 51 FF', 'B', endAt(0.200, 6) + 0.050),
  ]);
  assert.deepEqual([lateInq.cams[0].missing, lateInq.cams[0].pending], [1, 0], 'visca timing: late inquiry answer leaves the command alone');
  near(lateInq.cams[0].ack?.median ?? NaN, 0.010, 1e-9, 'visca timing: command ACK after a late inquiry answer');
  assert.ok(cmdOf(lateInq, 'Zoom Tele').detail.endsWith('ACK 10.0 ms · done 50.0 ms'), 'visca timing: command still paired');
  // IF_Clear to one camera completes on socket 0 without an ACK.
  const clr = run([...on('81 01 00 01 FF', 'A', 0), ...on('90 50 FF', 'B', endAt(0, 5) + 0.002)]);
  assert.deepEqual([clr.cams[0].commands, clr.cams[0].missing, clr.cams[0].pending], [1, 0, 0], 'visca timing: IF_Clear completes without an ACK');
  // A Syntax error on socket 0 goes to the oldest wait: here the inquiry, not the later command.
  const syn = run([
    ...on('81 09 04 47 FF', 'A', 0), ...on('81 01 04 07 02 FF', 'A', endAt(0, 5) + 0.001),
    ...on('90 60 02 FF', 'B', 0.020), ...on('90 41 FF', 'B', 0.030), ...on('90 51 FF', 'B', 0.060),
  ]);
  assert.ok(cmdOf(syn, 'Zoom Position Inquiry').detail.endsWith('error: Syntax error'), 'visca timing: syntax error to the inquiry');
  assert.deepEqual([syn.cams[0].missing, syn.cams[0].pending], [0, 0], 'visca timing: command after it still paired');
  // Inquiries only: no 'no ACK' in the line.
  assert.ok(!viscaTimingLine(inq).includes('no ACK'), 'visca timing: inquiries need no ACK in the line');

  // Broadcasts (Address Set and its reply around the chain) are no camera's and never missing.
  const bc = run([...on('88 30 01 FF', 'A', 0), ...on('88 30 02 FF', 'B', 0.010), ...on('81 09 04 00 FF', 'A', 0.020), ...on('90 50 02 FF', 'B', 0.030)]);
  assert.deepEqual(bc.cams.map((c) => [c.cam, c.commands, c.inquiries, c.missing]), [[1, 0, 1, 0]], 'visca timing: broadcast left out');

  // One direction only, and pasted hex: a note, no cameras.
  const onlyCmd = run(on('81 01 04 07 02 FF', 'A', 0));
  assert.deepEqual([onlyCmd.cams, viscaTimingLine(onlyCmd)], [[], "No camera replies captured: decode the camera's TX line too."], 'visca timing: commands only');
  const onlyReply = run(on('90 41 FF', 'B', 0));
  assert.equal(onlyReply.note, 'No controller commands captured.', 'visca timing: replies only');
  const pasted = parseHex('81 01 04 07 02 FF | 90 41 FF | 90 51 FF');
  assert.ok('bytes' in pasted);
  const fromPaste = viscaTiming(parseVisca(pasted.bytes), pasted.bytes);
  assert.deepEqual([fromPaste.cams, viscaTimingLine(fromPaste)], [[], 'Reply timing needs captured byte times; pasted hex has none.'], 'visca timing: pasted note');
}

// --- unknown-protocol workbench (src/protocol/explore.ts): lengths, field map, checksum hunt -----
{
  // mulberry32: a fixed seed, so a chance checksum hit would fail the check every run, not once.
  let st = 0x2026;
  const rnd = () => {
    st = (st + 0x6D2B79F5) | 0;
    let z = Math.imul(st ^ (st >>> 15), 1 | st);
    z = (z + Math.imul(z ^ (z >>> 7), 61 | z)) ^ z;
    return ((z ^ (z >>> 14)) >>> 0) / 2 ** 32;
  };
  const rb = (lo = 0, hi = 255) => lo + Math.floor(rnd() * (hi - lo + 1));
  const s8 = (v: number[]) => v.reduce((a, b) => a + b, 0) & 0xFF;
  // Telegrams on one line, 50 ms apart, characters back to back at 9600 8N1.
  const BYTE = 10 / 9600;
  const stream = (tels: number[][], line = 'A', t0 = 0): SerialByte[] =>
    tels.flatMap((v, k) => v.map((value, i) => ({ t: t0 + k * 0.05 + i * BYTE, value, line })));
  const asSb = (v: number[]): SerialByte[] => v.map((value, i) => ({ t: i * BYTE, value, line: 'A' }));
  const hits = (c: number[][]) => huntChecksum(c).map((h) => [h.algo, h.start, h.checkAt]);

  // CRC reference vectors: "123456789" (CRC catalogue check values).
  const ascii = [...'123456789'].map((c) => c.charCodeAt(0));
  const crc = (id: string) => ALGOS.find((a) => a.id === id)!.fn(ascii);
  assert.deepEqual(['crc8', 'crc8maxim', 'ccitt', 'modbus', 'kermit'].map(crc), [0xF4, 0xA1, 0x29B1, 0x4B37, 0x2189], 'CRC reference vectors');

  // Sony 9-pin: cmd1 (group | 2 data bytes), cmd2, 2 data, sum8 of all four. The decoder agrees.
  const sony = Array.from({ length: 20 }, () => {
    const v = [(rb(0, 7) << 4) | 2, rb(), rb(), rb()];
    return [...v, s8(v)];
  });
  assert.ok(sony.every((v) => parseSony9(asSb(v))[0].check === 'ok'), 'synthetic Sony 9-pin frames are valid');
  assert.deepEqual(hits(sony), [['sum8', 0, 4]], 'hunt: Sony 9-pin sum8 over bytes 0..3');
  // Pelco-D: sync 0xFF, sum8 of bytes 1..5 at byte 6.
  const pelco = Array.from({ length: 20 }, () => {
    const v = [rb(1, 254), rb(), rb(), rb(), rb()];
    return [0xFF, ...v, s8(v)];
  });
  assert.ok(pelco.every((v) => parsePelcoD(asSb(v))[0].check === 'ok'), 'synthetic Pelco-D frames are valid');
  assert.deepEqual(hits(pelco), [['sum8', 1, 6]], 'hunt: Pelco-D sum8 leaves the sync out');
  // TSL V4.0: header (0x80 + address), CTRL, 16 characters, -(sum) mod 128, then VBC 0x02 and two
  // display bytes: the check sits 3 bytes before the end.
  const tsl = Array.from({ length: 20 }, () => {
    const v = [0x80 + rb(1, 126), rb(0, 0x3F), ...Array.from({ length: 16 }, () => rb(0x20, 0x7E))];
    return [...v, -v.reduce((a, b) => a + b, 0) & 0x7F, 0x02, rb(0, 0x3F), rb(0, 0x3F)];
  });
  assert.ok(tsl.every((v) => parseTsl(asSb(v))[0].check === 'ok' && parseTsl(asSb(v))[0].proto === 'tsl4'), 'synthetic TSL 4.0 frames are valid');
  assert.deepEqual(hits(tsl), [['neg7', 0, 18]], 'hunt: TSL 4.0 two\'s complement mod 128 before a 3-byte trailer');
  // A MODBUS-style frame: CRC-16 low byte first.
  const mb = Array.from({ length: 10 }, () => {
    const v = [rb(1, 247), 3, rb(), rb(), 0, rb(1, 8)];
    const c = ALGOS.find((a) => a.id === 'modbus')!.fn(v);
    return [...v, c & 0xFF, c >> 8];
  });
  const mh = huntChecksum(mb)[0];
  assert.deepEqual([mh.algo, mh.start, mh.checkAt, mh.width, mh.order], ['modbus', 0, 6, 2, 'le'], 'hunt: MODBUS CRC, low byte first');
  // Random bytes: no algorithm holds by chance. Constant telegrams: none either (one check value).
  const noise = Array.from({ length: 50 }, () => Array.from({ length: 8 }, () => rb()));
  assert.deepEqual(huntChecksum(noise), [], 'hunt: random bytes give no 100 % candidate');
  assert.deepEqual(huntChecksum([[1, 2, 3], [1, 2, 3], [1, 2, 3]]), [], 'hunt: constant telegrams give no candidate');
  assert.deepEqual(huntChecksum(sony.slice(0, 2)), [], 'hunt: fewer than minTelegrams');

  // Lengths and first bytes on a mixed stream, split by the decoders' gap rule.
  const mixed = splitTelegrams(stream([...pelco.slice(0, 3), [0x20, 1, 2, 3, 4], [0x20, 9, 9, 9, 9]]), 9600);
  assert.deepEqual(lengthHistogram(mixed), [{ len: 7, count: 3 }, { len: 5, count: 2 }], 'length histogram');
  assert.deepEqual(firstByteStats(mixed), [{ value: 0xFF, count: 3, share: 0.6 }, { value: 0x20, count: 2, share: 0.4 }], 'first-byte stats');
  assert.deepEqual([...clusters(mixed).values()].map((c) => c[0].bytes.length), [7, 5], 'clusters by length');

  // Field map: constant sync, counter with wrap, an enum of 3 codes, a varying byte.
  const fm = fieldMap(splitTelegrams(stream(Array.from({ length: 10 }, (_, k) => [0xAA, (0xFC + k) & 0xFF, [1, 2, 3][k % 3], (k * 37) & 0xFF])), 9600));
  assert.deepEqual(fm.map((f) => f.kind), ['constant', 'counter', 'enum', 'varying'], 'field map kinds');
  assert.deepEqual([fm[0].values, fm[2].values], [[0xAA], [1, 2, 3]], 'field map values');

  // Pairing: line A asks, line B answers 2 ms after the request's last character.
  const req = [0x81, 0x09, 0x04, 0x00, 0xFF], rep = [0x90, 0x50, 0x02, 0xFF];
  const two = [
    ...Array.from({ length: 5 }, (_, k) => req.map((value, i) => ({ t: k * 0.05 + i * BYTE, value, line: 'A' }))).flat(),
    ...Array.from({ length: 5 }, (_, k) => rep.map((value, i) => ({ t: k * 0.05 + 5 * BYTE + 0.002 + i * BYTE, value, line: 'B' }))).flat(),
  ];
  const tt = splitTelegrams(two, 9600);
  const pairs = pairReplies(tt);
  assert.deepEqual(pairs.map((p) => [p.req.line, p.reply.line]), Array(5).fill(['A', 'B']), 'pairs: every request with its reply, no reply taken as a request');
  const ls = latencyStats(pairs)!;
  near(ls.min, 0.002, 1e-9, 'latency min'); near(ls.median, 0.002, 1e-9, 'latency median'); near(ls.max, 0.002, 1e-9, 'latency max');
  assert.equal(ls.n, 5, 'latency n');
  assert.equal(latencyStats([]), null, 'latency without pairs');
  const an = analyze(tt, 9600, '8N1', lineCount(two));
  assert.deepEqual([an.lines, an.latency?.n, an.clusters.map((c) => c.len)], [2, 5, [4, 5]], 'analysis: two lines, pairs, clusters');
  const js = JSON.parse(exportJson(an, tt));
  assert.deepEqual([js.clusters[0].fields.length, js.telegramList.length, js.telegramList[0].hex, js.telegramList[0].cluster], [4, 10, '81 09 04 00 FF', 'A/len5'], 'JSON export round-trips, with the telegrams');

  // CSV: RFC 4180 quoting, checksum_ok from the cluster's best candidate.
  assert.deepEqual([csvField('A'), csvField('A,B'), csvField('say "hi"'), csvField('x\ny')], ['A', '"A,B"', '"say ""hi"""', '"x\ny"'], 'CSV quoting');
  const pt = splitTelegrams(stream([...pelco.slice(0, 4), [0xFF, 1, 2, 3, 4, 5, 0]], 'cam, "left"'), 2400);
  const csv = exportCsv(pt, analyze(pt.slice(0, 4), 2400, '8N1', 1).clusters).trimEnd().split('\r\n');
  assert.equal(csv[0], 'time_s,line,len,hex,cluster,checksum_ok', 'CSV header');
  assert.deepEqual([csv[1].endsWith('/len7",yes'), csv[5].endsWith('/len7",no'), csv[1].includes('"cam, ""left""/len7"')], [true, true, true], 'CSV rows');

  // Pasted hex: | ends a telegram, so the workbench works without a device. Before, every pasted
  // byte had t = 0 and the whole paste was one telegram.
  const ph = parseHex(pelco.slice(0, 5).map((v) => v.map((n) => n.toString(16).padStart(2, '0')).join(' ')).join(' | '));
  assert.ok('bytes' in ph, 'paste with |');
  const pTels = splitTelegrams(ph.bytes, 9600);
  const pAn = analyze(pTels, 9600, '8N1', lineCount(ph.bytes));
  assert.deepEqual([pTels.length, pAn.clusters[0].checksums[0]?.algo, pAn.clusters[0].checksums[0]?.start], [5, 'sum8', 1], 'paste: | splits telegrams, the hunt finds Pelco-D');
  assert.deepEqual(parseHex('01 02|03'), { bytes: [{ t: 0, value: 1, line: 'paste' }, { t: 0, value: 2, line: 'paste' }, { t: 1, value: 3, line: 'paste' }] }, 'paste: | without spaces');

  // Full duplex: B sends a status telegram while A's request is still on the wire, then answers
  // 5 ms after it. The status is no reply (it would give a negative latency); the answer is.
  const dup = splitTelegrams([
    ...req.map((value, i) => ({ t: i * BYTE, value, line: 'A' })),
    ...[0x55, 0x01].map((value, i) => ({ t: 2 * BYTE + i * BYTE, value, line: 'B' })),
    ...rep.map((value, i) => ({ t: 5 * BYTE + 0.005 + i * BYTE, value, line: 'B' })),
  ], 9600);
  const dp = pairReplies(dup);
  assert.deepEqual(dp.map((p) => p.reply.bytes.length), [4], 'pairs: a telegram that began during the request is not its reply');
  near(dp[0].latencyS, 0.005, 1e-9, 'pairs: latency of the real reply');

  // Clusters by line: A carries a sum8, B the same length without one. Mixed, the hunt found nothing.
  const aTel = pelco.slice(0, 6).map((v) => v.slice(1));
  const bTel = Array.from({ length: 6 }, () => Array.from({ length: 6 }, () => rb()));
  const ab = splitTelegrams([...stream(aTel, 'A'), ...stream(bTel, 'B', 0.02)], 9600);
  const abAn = analyze(ab, 9600, '8N1', 2);
  assert.deepEqual(abAn.clusters.map((c) => [c.line, c.len, c.checksums[0]?.algo ?? null, c.checksums[0]?.start ?? null]), [['A', 6, 'sum8', 0], ['B', 6, null, null]], "clusters per line: one side's checksum still holds");

  // A/B diff: baseline A is the idle line, B the same line while one button is held.
  // Pelco-D with a fixed address and varying data bytes, so the hunt finds the sum8 at byte 6.
  const pd = (cmd2: number, k: number) => { const v = [0x01, 0x00, cmd2, (k * 13) & 0xFF, (k * 7 + 3) & 0xFF]; return [0xFF, ...v, s8(v)]; };
  const idle = splitTelegrams(stream(Array.from({ length: 10 }, (_, k) => pd(0x00, k))), 9600);
  assert.ok(diffEmpty(diffCaptures(idle, idle)), 'diff: the same capture as A and B differs in nothing');
  const newTel = [0x42, 1, 2, 3, 4, 5];
  const withNew = splitTelegrams([...stream(Array.from({ length: 10 }, (_, k) => pd(0x00, k))), ...stream([newTel, newTel, newTel], 'A', 0.02)], 9600);
  const dn = diffCaptures(idle, withNew);
  assert.deepEqual([dn.onlyB.map((c) => [c.len, c.count, c.example]), dn.onlyA.length, dn.changed.length], [[[6, 3, newTel]], 0, 0], 'diff: a new 6-byte telegram only in B');
  const pressed = splitTelegrams(stream(Array.from({ length: 10 }, (_, k) => pd(0x20, k))), 9600);
  const dp2 = diffCaptures(idle, pressed);
  assert.deepEqual(dp2.changed.map((c) => c.offsets.map((o) => [o.offset, o.aValues, o.bValues, o.added, o.removed])), [[[3, [0x00], [0x20], [0x20], [0x00]]]],
    'diff: Pelco-D command 2 changed; sync, address and the sum8 at byte 6 are not reported');
  // The real-world case: an idle line repeats one telegram and a held button another, so neither
  // capture alone has two check values. The pooled hunt still finds the sum8 and leaves it out.
  const still = (cmd2: number, line = 'A') => splitTelegrams(stream(Array.from({ length: 10 }, () => pd(cmd2, 0)), line), 9600);
  assert.deepEqual(diffCaptures(still(0x00), still(0x20)).changed.map((c) => c.offsets.map((o) => o.offset)), [[3]],
    'diff: constant idle vs constant pressed telegram reports command 2 only, not the checksum');
  // A telegram with a framing error holds any value; it is not a value B "added".
  const bad = stream([pd(0x00, 0)], 'A', 0.5).map((b, i) => (i === 3 ? { ...b, value: 0x77, err: 'framing' as const } : b));
  const noisy = [...stream(Array.from({ length: 10 }, (_, k) => pd(0x00, k))), ...bad];
  assert.ok(diffEmpty(diffCaptures(idle, splitTelegrams(noisy, 9600))), 'diff: a telegram with a framing error is not a change');
  // A from the host UART decoder (line "CH1"), B from pasted hex: one line each is the same line.
  const pasted = (() => { const r = parseHex(Array.from({ length: 5 }, () => hexOf(pd(0x20, 0))).join(' | ')); return splitTelegrams('bytes' in r ? r.bytes : [], 9600); })();
  const xs = diffCaptures(still(0x00, 'CH1'), pasted);
  assert.deepEqual([xs.onlyA.length, xs.onlyB.length, xs.changed.map((c) => [c.line, c.offsets.map((o) => o.offset)])], [0, 0, [['paste', [3]]]],
    'diff: one line on each side compares across sources with different line names');
  // A sequence number with different start values in A and B: differs in value, not in meaning.
  const ctr = (start: number) => splitTelegrams(stream(Array.from({ length: 10 }, (_, k) => [0xAA, (start + k) & 0xFF, 0x01])), 9600);
  assert.ok(diffEmpty(diffCaptures(ctr(0x10), ctr(0xF8))), 'diff: a counter byte is not reported');
  // Rates: one cluster at 10 Hz in A, at 30 Hz (reported) or 12 Hz (jitter range, not) in B.
  const poll = (hz: number) => Array.from({ length: hz }, (_, k) => [0x30, 0x01, 0x02].map((value, i) => ({ t: k / hz + i * BYTE, value, line: 'A' })));
  const atHz = (hz: number) => splitTelegrams(poll(hz).flat(), 9600);
  const r30 = diffCaptures(atHz(10), atHz(30), { durA: 1, durB: 1 });
  assert.deepEqual([r30.rate.map((r) => [r.len, r.rateA, r.rateB, r.ratio]), r30.changed.length], [[[3, 10, 30, 3]], 0], 'diff: 10 Hz -> 30 Hz is a rate change');
  assert.ok(diffEmpty(diffCaptures(atHz(10), atHz(12))), 'diff: 10 Hz -> 12 Hz is jitter, from the telegram times');
  assert.deepEqual(diffCaptures(atHz(10), atHz(30)).rate.length, 1, 'diff: rate from the telegram times');
  const one = splitTelegrams(stream([[0x30, 0x01, 0x02]]), 9600);
  assert.deepEqual([diffCaptures(one, atHz(30)).rate.length, diffCaptures(one, atHz(30)).changed.length], [0, 0], 'diff: a single telegram spans nothing, no rate');
  const pasteOf = (n: number) => { const r = parseHex(Array(n).fill('30 01 02').join(' | ')); return splitTelegrams('bytes' in r ? r.bytes : [], 9600); };
  assert.deepEqual([pasteOf(3).length, diffCaptures(pasteOf(3), pasteOf(9)).rate.length], [3, 0], 'diff: pasted hex has no times, no rate');
  // Export: diff written last with hex examples; without one the output is unchanged.
  const anIdle = analyze(withNew, 9600, '8N1', 1);
  const plain = exportJson(anIdle, withNew), withDiff = JSON.parse(exportJson(anIdle, withNew, dn));
  assert.deepEqual([withDiff.diff.onlyB[0].example, Object.keys(JSON.parse(plain)).includes('diff')], ['42 01 02 03 04 05', false], 'export: diff in the JSON, none without a baseline');
  const { diff: _d, ...rest } = withDiff;
  assert.equal(JSON.stringify(rest, null, 2), plain, 'export: without a diff byte-identical to the rest of the export');
}

// --- analyses: distortion, ripple and LTC on synthetic records with known answers -------------
{
  // Fixed-seed PRNG (mulberry32) and Box-Muller: the same noise every run.
  let seed = 0x9e3779b9;
  const rnd = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t ^= t + Math.imul(t ^ (t >>> 7), 61 | t); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const gauss = () => Math.sqrt(-2 * Math.log(1 - rnd())) * Math.cos(2 * Math.PI * rnd());
  const L = 65536, cyc = 0.0187353; // cycles per sample: not a bin, not a sub-multiple of the rate
  const sine = (k: number, i: number) => Math.sin(2 * Math.PI * k * cyc * i + 0.3 * k);

  const h = harmonicTable(wave(L, (i) => sine(1, i) + 0.01 * sine(3, i) + 0.005 * sine(5, i)))!;
  near(h.f0, cyc * 1e6, 0.5, 'harmonics: fundamental');
  near(h.a1, 1, 0.005, 'harmonics: fundamental level from its lobe');
  near(h.thdPct, Math.hypot(1, 0.5), 0.05, 'harmonics: THD of 1 % H3 + 0.5 % H5');
  near(h.rows[2].dBc, -40, 0.2, 'harmonics: H3 dBc');
  near(h.rows[4].dBc, 20 * Math.log10(0.005), 0.2, 'harmonics: H5 dBc');
  near(h.rows[2].hz, 3 * h.f0, 1, 'harmonics: H3 found at 3·f0');
  near(h.sfdrDb, 40, 0.3, 'harmonics: SFDR to the largest spur (H3)');
  near(h.spurHz, 3 * h.f0, 10, 'harmonics: the spur is H3');
  assert.deepEqual([h.rows.length, h.notes], [10, []], 'harmonics: 10 rows, nothing to note');

  const sigma = 0.01, noisy = harmonicTable(wave(L, (i) => sine(1, i) + sigma * gauss()))!;
  const want = 10 * Math.log10(0.5 / sigma ** 2);
  near(noisy.sinadDb, want, 1, 'SINAD of a sine in known white noise');
  near(noisy.enob, (noisy.sinadDb - 1.76) / 6.02, 1e-9, 'ENOB from SINAD');
  near(noisy.thdnPct, 100 * 10 ** (-noisy.sinadDb / 20), 1e-9, 'THD+N is SINAD as a ratio');
  assert.ok(noisy.thdPct < noisy.thdnPct, 'THD (harmonics only) under THD+N');

  const q8 = harmonicTable(wave(L, (i) => (Math.round(127.5 + 127.5 * sine(1, i)) - 127.5) / 32))!;
  near(q8.sinadDb, 49.9, 1.5, 'ideal 8-bit quantised full-scale sine: SINAD ≈ 6.02·8 + 1.76');
  assert.ok(q8.notes.includes('adc-floor'), '8-bit ENOB above 7 is noted');

  assert.equal(harmonicTable(wave(L, (i) => Math.sin((2 * Math.PI * (minPeriods('BLACK') - 1) * i) / L))), null, 'harmonics: too few periods for the window');
  assert.equal(harmonicTable(wave(L, () => 0.5)), null, 'harmonics: flat line has no fundamental');
  const fast = harmonicTable(wave(L, (i) => Math.sin(2 * Math.PI * 0.15 * i) + sigma * gauss()))!;
  assert.deepEqual([fast.rows.length, fast.notes], [3, ['aliased']], 'harmonics: past half the rate omitted and noted');
  const short = harmonicTable(wave(4096, (i) => Math.sin((2 * Math.PI * 9.3 * i) / 4096) + sigma * gauss()), 'HANN')!;
  assert.deepEqual(short.notes, ['few-periods'], 'harmonics: under 10 periods noted');

  // Ripple: 5 V DC + 50 mVpp at 100 Hz, 10 kS/s for 1 s.
  const r = ripple(frame(0, 10_000, 1e-4, (t) => 5 + 0.025 * Math.sin(2 * Math.PI * 100 * t)), 1);
  near(r.mean, 5, 1e-5, 'ripple mean');
  near(r.pp, 0.05, 1e-5, 'ripple pp');
  near(r.rms, 0.025 / Math.SQRT2, 1e-5, 'ripple rms (AC)');
  near(r.dominantHz!, 100, 0.5, 'ripple frequency');
  near(r.rmsPct!, (100 * 0.025) / Math.SQRT2 / 5, 1e-4, 'ripple rms % of mean');
  assert.deepEqual([r.acHint, ripple(frame(0, 10_000, 1e-4, (t) => 5 + 0.025 * Math.sin(2 * Math.PI * 100 * t)), 0.2).acHint], [true, false], 'ripple: AC hint under 2 % of 8 div');
  assert.equal(ripple(frame(0, 10_000, 1e-4, (t) => 5 + 0.025 * Math.sin(2 * Math.PI * 1.5 * t)), 1).dominantHz, null, 'ripple: 1.5 periods give no frequency');
  const acr = ripple(frame(0, 10_000, 1e-4, (t) => 0.025 * Math.sin(2 * Math.PI * 100 * t)), 0.2, true);
  assert.deepEqual([acr.acHint, acr.rmsPct], [false, null], 'ripple AC coupled: no AC advice, no % of a 0 V mean');

  // Real full records carry the byte scale, never a clipped flag: clipping must come from the rails.
  const scaled = (amp: number): Frame => {
    const sc = { yinc: 0.01, zero: 0, yref: 128 }, toV = (b: number) => (b - sc.yref - sc.zero) * sc.yinc;
    const w = wave(L, (i) => toV(Math.min(255, Math.max(0, Math.round(128 + (amp / sc.yinc) * sine(1, i))))));
    return { ...w, scale: sc };
  };
  assert.ok(harmonicTable(scaled(1.6))!.notes.includes('clipped'), 'harmonics: clipped at the ADC rails from the scale');
  assert.ok(!harmonicTable(scaled(1))!.notes.includes('clipped'), 'harmonics: inside the rails is not clipped');
  // The scope's noise at a coarse scale peaks near half the rate: no harmonic fits, so THD is unknown.
  const lone = harmonicTable(wave(L, (i) => Math.sin(2 * Math.PI * 0.4 * i) + sigma * gauss()))!;
  assert.deepEqual([lone.rows.length, Number.isNaN(lone.thdPct), Number.isNaN(lone.thdDb)], [1, true, true], 'harmonics: no harmonic below half the rate gives no THD');

  // LTC encoder, independent of the decoder: BCD LSB first, sync 0011 1111 1111 1101, biphase mark.
  type Tc = [h: number, m: number, s: number, f: number];
  const ltcBits = ([hh, mm, ss, ff]: Tc, drop: boolean, ub: number) => {
    const b = new Array<number>(80).fill(0);
    const put = (at: number, n: number, v: number) => { for (let k = 0; k < n; k++) b[at + k] = (v >> k) & 1; };
    put(0, 4, ff % 10); put(8, 2, Math.floor(ff / 10)); b[10] = drop ? 1 : 0;
    put(16, 4, ss % 10); put(24, 3, Math.floor(ss / 10)); put(32, 4, mm % 10); put(40, 3, Math.floor(mm / 10));
    put(48, 4, hh % 10); put(56, 2, Math.floor(hh / 10));
    [4, 12, 20, 28, 36, 44, 52, 60].forEach((g, k) => put(g, 4, (ub >> (4 * k)) & 15));
    [0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 1].forEach((x, k) => { b[64 + k] = x; });
    return b;
  };
  // Samples from cell `from` to cell `to` (fractions start mid-cell), 1.2 V ± 0.35 V, one-pole rounded
  // edges as a real LTC output has, plus a little noise.
  const ltcRecord = (frames: number[][], rate: number, fs: number, from: number, to: number): Frame => {
    const bits = frames.flat(), ones = [0];
    for (const x of bits) ones.push(ones.at(-1)! + x);
    const n = Math.floor(((to - from) / rate) * fs), volts = new Float32Array(n);
    let y = 0;
    for (let i = 0; i < n; i++) {
      const c = from + (i / fs) * rate, k = Math.floor(c), flips = k + ones[k] + (bits[k] && c - k >= 0.5 ? 1 : 0);
      y += 0.35 * ((flips & 1 ? 1 : -1) - y);
      volts[i] = 1.2 + 0.35 * y + 0.005 * gauss();
    }
    return { ch: 0, seq: 1, xinc: 1 / fs, xorig: 0, volts };
  };
  const tcs: Tc[] = Array.from({ length: 12 }, (_, i) => [1, 23, 45, 11 + i]);
  const rec25 = ltcRecord(tcs.map((t) => ltcBits(t, false, 0x12345678)), 2000, 48_000, 40.37, 12 * 80 - 30);
  const l = decodeLtc(rec25), wantTc = tcs.slice(1, 11).map(([, , , f]) => `01:23:45:${f}`);
  assert.deepEqual([l.note, l.direction, l.fpsLabel, l.frames.map((x) => x.tc)], [null, 'forward', '25', wantTc], 'LTC 25 fps: timecodes');
  assert.ok(l.frames.every((x) => x.ok && x.cont && !x.drop && x.userBits === '87654321'), 'LTC 25 fps: frames intact, continuous, user bits');
  near(l.fps!, 25, 1e-9, 'LTC fps');
  near(l.bitRate!, 2000, 2, 'LTC bit rate');
  near(l.frames[1].t - l.frames[0].t, 0.04, 1e-4, 'LTC frame spacing 40 ms');

  const rev = decodeLtc({ ...rec25, volts: rec25.volts.slice().reverse() });
  assert.deepEqual([rev.direction, rev.frames.map((x) => x.tc)], ['reverse', [...wantTc].reverse()], 'LTC played backwards');
  assert.ok(rev.frames.every((x) => x.ok && x.cont), 'LTC backwards: counts down without a break');

  const df: Tc[] = [[0, 0, 59, 27], [0, 0, 59, 28], [0, 0, 59, 29], [0, 1, 0, 2], [0, 1, 0, 3], [0, 1, 0, 4]];
  const d = decodeLtc(ltcRecord(df.map((t) => ltcBits(t, true, 0)), 2400 / 1.001, 48_000, 50.5, 6 * 80 - 20));
  assert.deepEqual([d.fpsLabel, d.frames.map((x) => x.tc)], ['29.97 DF', ['00:00:59;28', '00:00:59;29', '00:01:00;02', '00:01:00;03']], 'LTC 29.97 drop frame');
  assert.ok(d.frames.every((x) => x.cont), 'LTC drop frame: 59;29 → 00;02 is continuous');

  const gapped = decodeLtc(ltcRecord([tcs[0], tcs[1], tcs[3], tcs[4], tcs[5]].map((t) => ltcBits(t, false, 0)), 2000, 48_000, 40.5, 5 * 80 - 10));
  assert.deepEqual(gapped.frames.map((x) => x.cont), [true, false, true], 'LTC: a skipped frame breaks continuity');
  // parseFrame only knows f ≤ 29: frame 25 at 25 fps and a skipped drop-frame number are invalid.
  const over = decodeLtc(ltcRecord([22, 23, 24, 25, 26].map((f) => ltcBits([1, 2, 3, f], false, 0)), 2000, 48_000, 40.5, 5 * 80 - 10));
  assert.deepEqual([over.fpsLabel, over.frames.map((x) => x.ok)], ['25', [true, true, false]], 'LTC: frame 25 is out of range at 25 fps');
  const skipped: Tc[] = [[0, 0, 59, 28], [0, 0, 59, 29], [0, 1, 0, 0], [0, 1, 0, 1], [0, 1, 0, 2], [0, 1, 0, 3]];
  const dfBad = decodeLtc(ltcRecord(skipped.map((t) => ltcBits(t, true, 0)), 2400 / 1.001, 48_000, 50.5, 6 * 80 - 20));
  assert.deepEqual(dfBad.frames.map((x) => x.ok), [true, false, false, true], 'LTC drop frame: 00;00 and 00;01 at minute 1 do not exist');
  assert.deepEqual(decodeLtc(wave(48_000, () => gauss())).frames, [], 'LTC: noise gives no frames');
  assert.equal(decodeLtc(ltcRecord(tcs.map((t) => ltcBits(t, false, 0)), 2000, 10_000, 40.5, 500)).note, 'slow', 'LTC: 5 samples per cell is too slow');
  // Measured on the ZT703S: an open input at 500 mV/div (20 mV a step) swings 3 to 4 steps and crosses
  // every few samples, which read as 'slow' (4.5 samples a cell at 3.2 MSa/s) before the swing gate.
  const sc = { yinc: 0.02, zero: 0, yref: 128 };
  const openInput = { ...wave(32_768, () => sc.yinc * Math.round(0.6 * gauss())), xinc: 1 / 3.2258e6, scale: sc };
  assert.equal(decodeLtc(openInput).note, 'no-signal', 'LTC: a swing of a few ADC steps is no signal');
  assert.equal(decodeLtc({ ...rec25, scale: sc }).note, null, 'LTC: a real swing passes the step gate');
}

// --- Files view: MMEM catalog paging, path quoting, file kinds, capture CSV, DMM session (src/files.ts)
{
  assert.deepEqual(parseCatalog('3,2,"SCR00001.PNG",12345,"SCR00002.PNG",9876'), {
    total: 3, count: 2, entries: [{ name: 'SCR00001.PNG', bytes: 12345 }, { name: 'SCR00002.PNG', bytes: 9876 }],
  }, 'catalog: a normal page');
  assert.deepEqual(parseCatalog('0,0'), { total: 0, count: 0, entries: [] }, 'catalog: empty folder');
  assert.deepEqual(parseCatalog('5,1,"A,B.CSV",7'), { total: 5, count: 1, entries: [{ name: 'A,B.CSV', bytes: 7 }] }, 'catalog: a name with a comma');
  assert.deepEqual((parseCatalog('1,1,"Q""T.CSV",3') as Catalog).entries, [{ name: 'Q"T.CSV', bytes: 3 }], 'catalog: "" tolerated as a quote');
  for (const bad of ['NAN', '', '2,1', '1,1,"X.PNG"', '1,1,X.PNG,3', '1,1,"X.PNG",3,', '1,1,"X.PNG,3', '1,1,"X.PNG",-3', '-1,0']) {
    assert.ok('error' in parseCatalog(bad), `catalog: malformed ${JSON.stringify(bad)} is an error`);
  }
  // count 0 before the end: one name too long (-223), skipped with start + 1
  assert.equal(skippedName(4, 0, 9), true, 'catalog: zero entries before the end is the -223 skip');
  assert.equal(skippedName(0, 0, 0), false, 'catalog: an empty folder is no skip');
  assert.equal(nextStart(4, 0, 9), 5, 'catalog: -223 page → start + 1');
  assert.equal(nextStart(8, 0, 9), null, 'catalog: skipping the last name ends the folder');
  // 3 pages over 25 entries: 0 (+10), 10 (+10), 20 (+5) and done
  const starts: number[] = [];
  for (let s: number | null = 0; s !== null; s = nextStart(s, Math.min(10, 25 - s), 25)) starts.push(s);
  assert.deepEqual(starts, [0, 10, 20], 'catalog: paging over three pages');
  assert.equal(nextStart(0, 0, 0), null, 'catalog: empty folder is one page');

  assert.equal(catQuery('SCREENSHOTS'), 'MMEM:CAT? "SCREENSHOTS",0', 'catQuery default start');
  assert.equal(catQuery('LOGS', 20), 'MMEM:CAT? "LOGS",20', 'catQuery start');
  assert.equal(dataQuery('CAPTURES', 'CAP00001.CSV.GZ'), 'MMEM:DATA? "CAPTURES/CAP00001.CSV.GZ"', 'dataQuery quotes folder/name');
  assert.equal(delCmd('DECODE', 'DEC00002.CSV'), 'MMEM:DEL "DECODE/DEC00002.CSV"', 'delCmd quotes folder/name');
  for (const name of ['', 'a"b.csv', '../x', 'a/b', 'a\\b', 'a\nb', 'a?.csv']) assert.throws(() => dataQuery('LOGS', name), `bad name ${JSON.stringify(name)} rejected`);
  assert.throws(() => delCmd('ETC' as never, 'X'), 'unknown folder rejected');
  assert.throws(() => catQuery('LOGS', -1), 'negative start rejected');
  assert.throws(() => catQuery('LOGS', 1.5), 'fractional start rejected');

  for (const [name, folder, kind] of [
    ['SCR00001.PNG', 'SCREENSHOTS', 'png'], ['scr00002.bmp', 'SCREENSHOTS', 'bmp'],
    ['CAP00001.CSV', 'CAPTURES', 'scope-csv'], ['CAP00002.CSV.GZ', 'CAPTURES', 'scope-csv-gz'],
    ['CAP00003.RAW.GZ', 'CAPTURES', 'raw-gz'], ['CAP00004.RAW', 'CAPTURES', 'raw'],
    ['SES00001.CSV', 'LOGS', 'dmm-session'], ['SES00002.TMP', 'LOGS', 'dmm-session'], ['DMM00001.CSV', 'LOGS', 'dmm-packets'],
    ['DEC00001.CSV', 'DECODE', 'decode-csv'], ['FRA00001.CSV', 'FRA', 'bode-csv'], ['NOTES.TXT', 'LOGS', 'other'], ['X.CSV', 'LOGS', 'other'],
  ] as const) {
    assert.equal(fileKind(name, folder), kind, `fileKind ${folder}/${name}`);
  }
  assert.deepEqual([fmtBytes(512), fmtBytes(12345), fmtBytes(3_400_000)], ['512 B', '12.3 kB', '3.4 MB'], 'fmtBytes');

  const capHead = (ch2: string, trig: string) => [
    '# OpenOSC CSV 1', '# timestamp_us=123456,sequence=42,samples=3,ring=0,origin=0',
    `# sample_rate=1000000/1,timing_verified=1,layout=0,${trig}`,
    '# ch1: enabled=1,mV_div=1000,probe=1/1,coupling=DC,calibrated=1,cal_crc=ABCD,volts_code=0.04,zero_code=0,analog_position=0',
    `# ch2: enabled=${ch2},mV_div=500,probe=10/1,coupling=AC,calibrated=1,cal_crc=ABCD,volts_code=0.02,zero_code=0,analog_position=0`,
    'index,time_seconds,ch1_code,ch2_code,ch1_volts,ch2_volts',
  ];
  const two = parseDeviceScopeCsv([...capHead('1', 'triggered=1,trigger_index=1'), '0,0,10,-5,0.4,-0.1', '1,0.000001,20,0,0.8,0', '2,0.000002,-10,5,-0.4,0.1', ''].join('\r\n'));
  assert.deepEqual(two.map((f) => [f.ch, f.seq, [...f.volts].map((v) => +v.toFixed(4))]), [[0, 42, [0.4, 0.8, -0.4]], [1, 42, [-0.1, 0, 0.1]]], 'capture CSV: two channels');
  near(two[0].xinc, 1e-6, 1e-18, 'capture CSV: xinc from sample_rate 1000000/1');
  near(two[0].xorig, -1e-6, 1e-18, 'capture CSV: xorig = -trigger_index × xinc when triggered');
  const one = parseDeviceScopeCsv([...capHead('0', 'triggered=0,trigger_index=1'), '0,0,10,,0.4,', '1,0.000001,20,,0.8,'].join('\r\n'));
  assert.deepEqual([one.length, one[0].ch, one[0].xorig, one[0].volts.length], [1, 0, 0, 2], 'capture CSV: CH1 only, disabled CH2 omitted, untriggered origin 0');
  assert.throws(() => parseDeviceScopeCsv('index,time_seconds\r\n0,0'), 'capture CSV: wrong first line');
  // Interleaved CH1 record (layout 1): CH2 says enabled=1, yet csv.cpp leaves its code and volts cells empty.
  const inter = parseDeviceScopeCsv([...capHead('1', 'triggered=0,trigger_index=0'), '0,0,10,,0.4,', '1,0.000001,20,,0.8,'].join('\r\n'));
  assert.deepEqual(inter.map((f) => f.ch), [0], 'capture CSV: enabled CH2 with empty cells (interleaved) is omitted');

  // docs/DMM_SESSION_LOGGING.md "File format", with CRLF
  const ses = [
    '# OpenOSC DMM session 1', '# mode=interval,interval_s=1,duration_s=3600,threshold_pct=5.0,floor_counts=5',
    '# function=voltage_dc,quantity=voltage,unit=V,dmm_relative=0,board=ZT703S',
    '# time=seconds since the session start (no real-time clock),values=SI units',
    'index,start_s,end_s,status,trigger,readings,first,last,min,max,avg,overloads',
    '0,0,1,ok,,3,1.2345e+0,1.2346e+0,1.2344e+0,1.2346e+0,1.2345e+0,0',
    '1,1,2,ok,,3,1.2346e+0,9.876e+0,1.2345e+0,9.876e+0,4.11223333333e+0,0',
    '2,2,5,no_data,,0,,,,,,0',
  ];
  const end = '# end=manual,elapsed_s=125.4,records=126,readings=371,deviations=0,overloads=0,min=1.2344e+0,max=9.876e+0,avg=1.30144e+0';
  const done = parseSessionCsv([...ses, end, ''].join('\r\n'));
  assert.deepEqual([done.meta.function, done.meta.unit, done.meta.mode, done.rows.length, done.finished, done.summary?.end, done.summary?.records], ['voltage_dc', 'V', 'interval', 3, true, 'manual', '126'], 'session: meta, rows, summary');
  assert.deepEqual([done.rows[1].avg, done.rows[1].max, done.rows[2].status, done.rows[2].avg, done.rows[2].readings, done.rows[2].endS], [4.11223333333, 9.876, 'no_data', null, 0, 5], 'session: values and an empty no_data row');
  const open = parseSessionCsv([...ses, '3,5,6,ok,,1,1,1,1,1', ''].join('\r\n'));
  assert.deepEqual([open.finished, open.summary, open.rows.length, open.skipped], [false, null, 3, 1], 'session: unfinished, a cut last line skipped');
  assert.throws(() => parseSessionCsv('# OpenOSC CSV 1\r\n'), 'session: not a session');
}

// --- Line check (decode/phy.ts): E1.11 timing, bit rate and pair levels on synthetic lines ------
{
  type Seg = [mark: boolean, seconds: number];
  const dtP = 0.1e-6; // 10 MSa/s
  // One 8N2 (or 8N1) character, LSB first, for a sender whose bit lasts T.
  const charSegs = (v: number, T: number, stop = 2): Seg[] => [[false, T], ...Array.from({ length: 8 }, (_, k): Seg => [((v >> k) & 1) === 1, T]), [true, stop * T]];
  type Dmx = { brk?: number; mab?: number; bit?: number; start?: number; slots?: number; packets?: number; mbb?: number };
  const dmxSegs = ({ brk = 100e-6, mab = 12e-6, bit = 4e-6, start = 0, slots = 24, packets = 2, mbb = 40e-6 }: Dmx = {}): Seg[] => [
    [true, 20e-6],
    ...Array.from({ length: packets }, (): Seg[] => [
      [false, brk], [true, mab], ...charSegs(start, bit), ...Array.from({ length: slots }, (_, k) => charSegs((k * 37 + 5) & 0xff, bit)).flat(), [true, mbb],
    ]).flat(),
  ];
  // MARK/SPACE as 1/0 at dt; the levels below scale it to volts, with seeded LCG noise.
  const bitsOf = (segs: Seg[], dt: number) => {
    const total = segs.reduce((t, [, d]) => t + d, 0), out = new Uint8Array(Math.floor(total / dt));
    let k = 0, end = segs[0][1];
    for (let n = 0; n < out.length; n++) {
      while (n * dt >= end && k < segs.length - 1) end += segs[++k][1];
      out[n] = segs[k][0] ? 1 : 0;
    }
    return out;
  };
  const volts = (lv: Uint8Array, mark: number, space: number, noise = 0, seed0 = 99) => {
    let seed = seed0;
    return Float32Array.from(lv, (b) => {
      seed = (seed * 1103515245 + 12345) >>> 0;
      return (b ? mark : space) + noise * (2 * (seed / 2 ** 32) - 1);
    });
  };
  const byId = (rows: PhyRow[], id: string) => {
    const r = rows.find((x) => x.id === id);
    assert.ok(r, `row ${id} present`);
    return r!;
  };
  const grades = (rows: PhyRow[]) => Object.fromEntries(rows.map((r) => [r.id, r.grade]));

  // 1. A good line: every row passes; refresh as built (BREAK + MAB + 25 frames + MBB per packet).
  const good = dmxTiming(bitsOf(dmxSegs(), dtP), dtP);
  assert.equal(good.packets, 2, 'dmx: two packets');
  assert.deepEqual(good.rows.filter((r) => r.grade !== 'pass').map((r) => r.id), [], 'dmx: a good line passes every row');
  assert.deepEqual([byId(good.rows, 'start').value, byId(good.rows, 'slots').value, byId(good.rows, 'slots').note], [0, 24, 'min 24, max 24'], 'dmx: start code 0x00, 24 slots');
  near(byId(good.rows, 'refresh').value!, 1 / (100e-6 + 12e-6 + 25 * 44e-6 + 40e-6), 1, 'dmx: refresh rate as built');
  near(byId(good.rows, 'break').value!, 100, 0.2, 'dmx: BREAK µs');
  near(byId(good.rows, 'mab').value!, 12, 0.2, 'dmx: MAB µs');
  near(byId(good.rows, 'bit').value!, 4, 0.02, 'dmx: bit time µs');
  near(byId(good.rows, 'mbb').value!, 40, 0.5, 'dmx: mark before break µs');
  near(byId(good.rows, 'interslot').value!, 0, 0.5, 'dmx: back-to-back slots');
  assert.equal(phyValue(byId(good.rows, 'start')), '0x00', 'phyValue: hex');
  assert.equal(byId(dmxTiming(bitsOf(dmxSegs({ start: 0xcc }), dtP), dtP).rows, 'start').note, 'RDM', 'dmx: 0xCC is RDM');
  const alt = byId(dmxTiming(bitsOf(dmxSegs({ start: 0x17 }), dtP), dtP).rows, 'start');
  assert.deepEqual([alt.grade, alt.note], ['warn', 'alternate START code 0x17'], 'dmx: other START code warns');

  // 2./3. Short BREAK fails; a 6 µs MAB fails, 10 µs only warns (receivers accept it, a TX should send 12).
  assert.equal(grades(dmxTiming(bitsOf(dmxSegs({ brk: 80e-6 }), dtP), dtP).rows).break, 'fail', 'dmx: 80 µs BREAK fails');
  assert.equal(grades(dmxTiming(bitsOf(dmxSegs({ brk: 90e-6 }), dtP), dtP).rows).break, 'warn', 'dmx: 90 µs BREAK warns (TX)');
  assert.equal(grades(dmxTiming(bitsOf(dmxSegs({ mab: 6e-6 }), dtP), dtP).rows).mab, 'fail', 'dmx: 6 µs MAB fails');
  assert.equal(grades(dmxTiming(bitsOf(dmxSegs({ mab: 10e-6 }), dtP), dtP).rows).mab, 'warn', 'dmx: 10 µs MAB warns, not fails');

  // 4. Bit time fitted over whole slots: 3 % slow fails, 1 % passes.
  const slow3 = byId(dmxTiming(bitsOf(dmxSegs({ bit: 4.12e-6 }), dtP), dtP).rows, 'bit');
  assert.equal(slow3.grade, 'fail', 'dmx: 4.12 µs bit fails');
  near(slow3.value!, 4.12, 0.02, 'dmx: 4.12 µs bit measured');
  assert.equal(byId(dmxTiming(bitsOf(dmxSegs({ bit: 4.04e-6 }), dtP), dtP).rows, 'bit').grade, 'pass', 'dmx: 1 % slow passes');
  // At 2.5 MSa/s (10 samples per bit, one edge = 2.5 % of a bit) the fit still grades 1 %.
  assert.equal(byId(dmxTiming(bitsOf(dmxSegs({ bit: 4.04e-6 }), 0.4e-6), 0.4e-6).rows, 'bit').grade, 'pass', 'dmx: 1 % slow at 10 samples/bit');

  // 5. Serial line at 38400 8N1: 3.3 % fast (just past the 3 % limit) fails, 2.5 % warns, 0.5 % passes.
  const serial = (err: number) => {
    const T = 1 / (38400 * (1 + err)), text = [...'Line check 0x55 U?'].map((c) => c.charCodeAt(0));
    return byId(serialLine(bitsOf([[true, 5 * T], ...text.flatMap((c) => charSegs(c, T, 1)), [true, 5 * T]], dtP), dtP, 38400), 'baud');
  };
  assert.deepEqual([serial(0.033).grade, serial(0.025).grade, serial(0.005).grade, serial(-0.033).grade], ['fail', 'warn', 'pass', 'fail'], 'serial: baud error grades');
  near(serial(0.005).value!, 38400 * 1.005, 40, 'serial: measured baud');

  // 6. Pair levels: ±0.15 V fails at the receiver, ±2 V passes, ±1 V warns; 15 V common mode fails.
  const dmxLv = bitsOf(dmxSegs(), dtP);
  const pair = (diff: number, cm: number) => pairLevels(volts(dmxLv, cm + diff / 2, cm - diff / 2, 0.02, 1), volts(dmxLv, cm - diff / 2, cm + diff / 2, 0.02, 2), dtP, 4e-6);
  const weak = grades(pair(0.15, 2.5)), strong = grades(pair(2, 2.5)), mid = grades(pair(1, 2.5));
  assert.deepEqual([weak.vmark, weak.vspace, strong.vmark, strong.vspace, mid.vmark, strong.cm, grades(pair(2, 15)).cm], ['fail', 'fail', 'pass', 'pass', 'warn', 'pass', 'fail'], 'pair: swing and common mode');
  near(byId(pair(2, 2.5), 'vmark').value!, 2, 0.01, 'pair: MARK |Vdiff|');
  near(byId(pair(2, 2.5), 'cm').value!, 2.5, 0.01, 'pair: common mode');
  // Ideal steps: faster than the sample rate. A 10-sample moving average makes a 0.8 µs 10–90 % ramp.
  assert.deepEqual([strong.rise, byId(pair(2, 2.5), 'rise').note], ['na', 'edge faster than the sample rate'], 'pair: step edge is na');
  const box = (v: Float32Array) => Float32Array.from(v, (_, i) => { let s = 0; for (let k = 0; k < 10; k++) s += v[Math.max(0, i - k)]; return s / 10; });
  const ramp = pairLevels(box(volts(dmxLv, 1, -1)), box(volts(dmxLv, -1, 1)), dtP, 4e-6);
  near(byId(ramp, 'rise').value!, 800, 15, 'pair: rise time ns');
  near(byId(ramp, 'fall').value!, 800, 15, 'pair: fall time ns');
  assert.equal(byId(ramp, 'rise').grade, 'pass', 'pair: 0.8 µs edge within 30 % of 4 µs');
  const single = pairLevels(volts(dmxLv, 3.3, 0), null, dtP);
  assert.deepEqual([byId(single, 'high').grade, byId(single, 'high').note?.includes('CH1 = Data+/A and CH2 = Data−/B')], ['na', true], 'pair: single wire reports the level only');
  near(byId(single, 'high').value!, 3.3, 1e-6, 'pair: single wire high level');

  // 7. Too slow a record: one row only.
  const tooSlow = dmxTiming(bitsOf(dmxSegs(), 2e-6), 2e-6);
  assert.deepEqual([tooSlow.rows.length, tooSlow.rows[0].label, tooSlow.rows[0].grade], [1, 'Record too slow', 'fail'], 'dmx: record too slow');

  // 8. A single BREAK: refresh na with its note; slot count needs a packet that a next BREAK closes.
  const one = dmxTiming(bitsOf(dmxSegs({ packets: 1 }), dtP), dtP);
  const ref = byId(one.rows, 'refresh');
  assert.deepEqual([one.packets, ref.grade, ref.note, byId(one.rows, 'slots').grade, byId(one.rows, 'break').grade], [1, 'na', 'record holds fewer than two packets: use a slower timebase', 'na', 'pass'], 'dmx: single BREAK');
  assert.equal(dmxTiming(new Uint8Array(5000).fill(1), dtP).rows[0].grade, 'na', 'dmx: no BREAK is na');

  // RS-232 (#109): ±10 V passes, ±4 V fails the levels, 0/5 V is a TTL line, a swapped line gives polarity.
  {
    const spb = 20, bd = 9600, dtR = 1 / (bd * spb);
    const wave = (mark: number, space: number, swap = false) => {
      const out: number[] = [];
      const put = (b: number, n: number) => { const lvl = (b ? mark : space); for (let k = 0; k < n; k++) out.push(swap ? -lvl : lvl); };
      put(1, 300);
      for (const c of [0x55, 0x41, 0x0f, 0xa3]) { put(0, spb); for (let i = 0; i < 8; i++) put((c >> i) & 1, spb); put(1, spb); put(1, 2 * spb); }
      put(1, 300);
      return Float32Array.from(out);
    };
    const f232 = (v: Float32Array): Frame => ({ ch: 0, seq: 1, xinc: dtR, xorig: 0, volts: v });
    const ok = phyCheck([f232(wave(-10, 10))], 'rs232', bd).rows;
    assert.deepEqual([ok.find((r) => r.id === 'vmark')?.grade, ok.find((r) => r.id === 'vspace')?.grade, ok.find((r) => r.id === 'slew')?.grade, ok.some((r) => r.id === 'polarity')], ['pass', 'pass', 'pass', false], 'rs232: +-10 V passes');
    const low = phyCheck([f232(wave(-4, 4))], 'rs232', bd).rows;
    assert.deepEqual([low.find((r) => r.id === 'vmark')?.grade, low.find((r) => r.id === 'vspace')?.grade], ['fail', 'fail'], 'rs232: +-4 V fails');
    const ttl = phyCheck([f232(wave(5, 0))], 'rs232', bd).rows;
    assert.deepEqual([ttl[0].id, ttl[0].note?.startsWith('This is a TTL/CMOS UART')], ['ttl', true], 'rs232: TTL verdict');
    const sw = phyCheck([f232(wave(-10, 10, true))], 'rs232', bd).rows;
    assert.equal(sw.some((r) => r.id === 'polarity'), true, 'rs232: swapped polarity');
  }

  // Video sync (#10): a synthetic 625/50 line train passes, a 150 mV sync fails the amplitude, too short a record says so.
  {
    const dtV = 50e-9, per = Math.round(64e-6 / dtV), sw = Math.round(4.7e-6 / dtV);
    const lines = (n: number, tipV: number) => {
      const v = new Float32Array(per * n);
      for (let k = 0; k < n; k++) for (let i = 0; i < per; i++) v[k * per + i] = i < sw ? tipV : i < 300 ? 0 : 0.35 + 0.35 * Math.sin(i / 40);
      return v;
    };
    const fv = (v: Float32Array): Frame => ({ ch: 0, seq: 1, xinc: dtV, xorig: 0, volts: v });
    const good = phyCheck([fv(lines(5, -0.3))], 'video').rows;
    assert.deepEqual([good.find((r) => r.id === 'syncw')?.grade, good.find((r) => r.id === 'hperiod')?.grade, good.find((r) => r.id === 'syncamp')?.grade, good.some((r) => r.id === 'bandwidth')], ['pass', 'pass', 'pass', true], 'video: PAL lines pass, bandwidth caveat shown');
    near(good.find((r) => r.id === 'hperiod')!.value!, 64, 0.01, 'video: line period');
    assert.equal(phyCheck([fv(lines(5, -0.15))], 'video').rows.find((r) => r.id === 'syncamp')?.grade, 'fail', 'video: weak sync amplitude fails');
    assert.equal(phyCheck([fv(lines(2, -0.3))], 'video').rows[0].grade, 'na', 'video: record too short');
  }

  // phyCheck: both channels -> the pair; one -> that wire; CH2 alone is B, read inverted.
  const fr = (ch: 0 | 1, v: Float32Array): Frame => ({ ch, seq: 3, xinc: dtP, xorig: 0, volts: v });
  const both = phyCheck([fr(0, volts(dmxLv, 4.5, 0.5)), fr(1, volts(dmxLv, 0.5, 4.5))], 'dmx');
  assert.deepEqual([both.line, both.rows.filter((r) => r.grade !== 'pass' && r.id !== 'rise' && r.id !== 'fall').map((r) => r.id)], ['CH1−CH2', []], 'phyCheck: pair passes');
  const bOnly = phyCheck([fr(1, volts(dmxLv, 0.5, 4.5))], 'dmx');
  assert.deepEqual([bOnly.line, byId(bOnly.rows, 'break').grade, byId(bOnly.rows, 'slots').value], ['CH2 (B only, inverted)', 'pass', 24], 'phyCheck: B alone decodes inverted');
  assert.equal(phyCheck([fr(0, volts(new Uint8Array(4000).fill(1), 3.3, 0, 0.01))], 'rs422').rows[0].id, 'idle', 'phyCheck: idle line');
  assert.throws(() => phyCheck([fr(0, volts(dmxLv, 1, 0)), { ...fr(1, volts(dmxLv, 0, 1)), seq: 4 }], 'dmx'), /records differ/, 'phyCheck: mismatched records throw');
  assert.equal(phyCheck([fr(0, volts(dmxLv, 1, 0))], 'dmx', undefined).rows.length > 1, true, 'phyCheck: single wire gives timing and levels');

  // dmxBreaks: each packet's BREAK (100 µs) and MAB (12 µs) for the RDM timing check, starting
  // 20 µs into the record as dmxSegs lays them out; an idle line gives none.
  const bk = dmxBreaks([fr(0, volts(dmxLv, 4.5, 0.5)), fr(1, volts(dmxLv, 0.5, 4.5))])!;
  assert.equal(bk.length, 2, 'dmxBreaks: one per packet');
  near(bk[0].t, 20e-6, 2 * dtP, 'dmxBreaks: BREAK start'); near(bk[0].breakS, 100e-6, 2 * dtP, 'dmxBreaks: BREAK length'); near(bk[0].mabS, 12e-6, 2 * dtP, 'dmxBreaks: MAB length');
  assert.equal(dmxBreaks([fr(0, volts(new Uint8Array(4000).fill(1), 3.3, 0, 0.01))]), null, 'dmxBreaks: idle line');

  // A and B swapped: a long MBB reads as a SPACE past the BREAK length, so without the polarity
  // check the swapped line would grade false BREAKs. It fails Polarity and grades the fixed line.
  const longMbb = bitsOf(dmxSegs({ mbb: 200e-6, packets: 3 }), dtP);
  const crossed = phyCheck([fr(0, volts(longMbb, 0.5, 4.5)), fr(1, volts(longMbb, 4.5, 0.5))], 'dmx');
  assert.deepEqual([byId(crossed.rows, 'polarity').grade, byId(crossed.rows, 'break').grade, byId(crossed.rows, 'slots').value, byId(crossed.rows, 'mbb').grade],
    ['fail', 'pass', 24, 'pass'], 'phyCheck: swapped DMX pair fails polarity, timing graded as fixed');
  const straight = phyCheck([fr(0, volts(longMbb, 4.5, 0.5)), fr(1, volts(longMbb, 0.5, 4.5))], 'dmx');
  assert.equal(straight.rows.some((r) => r.id === 'polarity'), false, 'phyCheck: straight DMX pair has no polarity row');
  // Serial with idle gaps: swapped idles in SPACE.
  const T = 1 / 38400, txt = [...'AB'].map((c) => c.charCodeAt(0));
  const ser = bitsOf([[true, 30 * T], ...txt.flatMap((c) => charSegs(c, T, 1)), [true, 30 * T], ...txt.flatMap((c) => charSegs(c, T, 1)), [true, 30 * T]], dtP);
  const serX = phyCheck([fr(0, volts(ser, -2, 2)), fr(1, volts(ser, 2, -2))], 'rs422', 38400);
  assert.deepEqual([byId(serX.rows, 'polarity').grade, byId(serX.rows, 'baud').grade], ['fail', 'pass'], 'phyCheck: swapped serial pair fails polarity');
  assert.equal(phyCheck([fr(0, volts(ser, 2, -2)), fr(1, volts(ser, -2, 2))], 'rs422', 38400).rows.some((r) => r.id === 'polarity'), false, 'phyCheck: straight serial pair');
}

// --- RDM parameter data (src/protocol/rdmparam.ts): E1.20 responses, hand-built -----------------
{
  const sb = (hex: string): SerialByte[] => {
    const r = parseHex(hex);
    assert.ok('bytes' in r, `hex ${hex}`);
    return r.bytes.map((b) => ({ ...b, line: 'A', t: 0 }));
  };
  const uidB = uidBytes;
  const ctl = uidB(0x4C5A, 0x00000001), fix = uidB(0x4C5A, 0x12345678);
  // Clause 6.2: CC 01 len, dst, src, TN, response type, message count, sub-device, CC, PID, PDL,
  // data, then the 16-bit sum of everything before it. cc 0x21 = GET_COMMAND_RESPONSE.
  const resp = (pid: number, pd: number[], { rt = 0x00, cc = 0x21, src = fix } = {}) => {
    const v = [0xCC, 0x01, 24 + pd.length, ...ctl, ...src, 0x00, rt, 0x00, 0x00, 0x00, cc, pid >> 8, pid & 0xFF, pd.length, ...pd];
    const sum = v.reduce((a, b) => a + b, 0) & 0xFFFF;
    return [...v, sum >> 8, sum & 0xFF];
  };
  const w16 = (n: number) => [n >> 8, n & 0xFF];
  // DEVICE_INFO (clause 10.5.1): version, model, category, software (32 bit), footprint,
  // personality current/count, start address, sub-device count, sensor count.
  const devInfo = (foot: number, start: number, pers = [2, 5]) =>
    [...w16(0x0100), ...w16(0x1234), ...w16(0x0101), 0x01, 0x02, 0x03, 0x04, ...w16(foot), pers[0], pers[1], ...w16(start), ...w16(0), 3];
  assert.deepEqual(rdmParam(resp(0x0060, devInfo(12, 1))), { text: 'RDM 1.0 · model 0x1234 · category 0x0101 · software 0x01020304 · footprint 12 · personality 2 of 5 · start 1 · 0 sub-devices · 3 sensors' }, 'rdm DEVICE_INFO: every field');
  assert.equal(rdmParam(resp(0x0060, devInfo(0, 0xFFFF)))!.text.includes('start none'), true, 'rdm DEVICE_INFO: 0xFFFF is no start address');
  const name = [...'Spot 1'].map((c) => c.charCodeAt(0));
  assert.deepEqual(rdmParam(resp(0x0082, [...name, 0, 0, 0])), { text: '"Spot 1"' }, 'rdm DEVICE_LABEL: trailing NULs stripped');
  assert.equal(rdmParam(resp(0x0082, Array(33).fill(0x41)))!.err !== undefined, true, 'rdm label over 32 bytes is an error');
  assert.equal(rdmParam(resp(0x00F0, w16(6), { rt: 0x02, cc: 0x31 }))!.text, 'reason DATA_OUT_OF_RANGE (0x0006)', 'rdm NACK DATA_OUT_OF_RANGE');
  assert.equal(rdmParam(resp(0x00F0, w16(0x0042), { rt: 0x02 }))!.text, 'reason 0x0042', 'rdm NACK: unknown reason raw');
  assert.equal(rdmParam(resp(0x0060, w16(3), { rt: 0x01 }))!.text, 'retry in 0.3 s', 'rdm ACK_TIMER: 3 x 100 ms');
  assert.equal(rdmParam(resp(0x0050, [0x00, 0x60], { rt: 0x03 }))!.text, 'partial, more follows', 'rdm ACK_OVERFLOW: nothing decoded');
  const wrong = rdmParam(resp(0x00F0, [0x00, 0x01, 0x02]))!;
  assert.deepEqual([wrong.text, /expected 2/.test(wrong.err ?? '')], ['PDL 3, expected 2', true], 'rdm DMX_START_ADDRESS with PDL 3: flagged, not decoded');
  assert.equal(rdmParam(resp(0x0050, [0x00, 0x60, 0x80, 0x01]))!.text, 'supports DEVICE_INFO, 0x8001', 'rdm SUPPORTED_PARAMETERS: known and unknown PID');
  assert.equal(rdmParam(resp(0x00F0, [], { cc: 0x31 })), null, 'rdm ACK to SET: no parameter data to decode');
  const req = resp(0x0060, []); req[20] = 0x20;
  assert.equal(rdmParam(req), null, 'rdm GET request: not decoded');

  // Through parseDmx: the decoded data in the detail; a wrong PDL keeps a good checksum 'ok' and
  // goes to the tooltip.
  const e2e = parseDmx(sb(`BRK ${h2(resp(0x00F0, w16(37)))} BRK ${h2(resp(0x00F0, [0, 1, 2]))}`));
  assert.deepEqual(e2e.map((q) => [q.check, q.detail.split(' · ').at(-1), q.info?.endsWith('expected 2 (E1.20 Table A-3)') ?? false]), [['ok', 'start 37', false], ['ok', 'PDL 3, expected 2', true]], 'rdm parseDmx: detail carries the parameter data, a wrong PDL the tooltip');
  assert.equal(e2e[0].detail, 'GET response · ACK · PID DMX_START_ADDRESS (0x00F0) · 4C5A:12345678 → 4C5A:00000001 · start 37', 'rdm parseDmx: full detail of a response');

  // Responder table: A 1..12 and B 10..13 overlap; C first says 100, then DMX_START_ADDRESS 20
  // moves it to 20..23, clear of both. A's label from DEVICE_LABEL.
  const A = uidB(0x4C5A, 0x0000000A), B = uidB(0x0101, 0x0000000B), C = uidB(0x4C5A, 0x0000000C);
  const at = (v: number[], t: number) => parseDmx(sb(`BRK ${h2(v)}`)).map((q) => ({ ...q, t }));
  const sumBad = resp(0x00F0, w16(10), { src: C }); sumBad[sumBad.length - 1] ^= 1;
  const tab = rdmResponders([
    ...at(resp(0x0060, devInfo(12, 1), { src: A }), 0.1), ...at(resp(0x0082, [...name, 0], { src: A }), 0.2),
    ...at(resp(0x0060, devInfo(4, 10, [1, 1]), { src: B }), 0.3),
    ...at(resp(0x0060, devInfo(4, 100), { src: C }), 0.4), ...at(resp(0x00F0, w16(20), { src: C }), 0.5), ...at(sumBad, 0.6),
  ]);
  assert.deepEqual(tab.map((r) => [r.uid, r.manufacturer, r.label, r.start, r.footprint, r.personality, r.lastSeen, r.overlap]), [
    ['4C5A:0000000A', '4C5A', 'Spot 1', 1, 12, '2 of 5', 0.2, ['0101:0000000B']],
    ['0101:0000000B', '0101', undefined, 10, 4, '1 of 1', 0.3, ['4C5A:0000000A']],
    ['4C5A:0000000C', '4C5A', undefined, 20, 4, '2 of 5', 0.5, []],
  ], 'rdm responders: fields, latest start, overlap marked, bad checksum ignored');
  assert.deepEqual(rdmResponders(parseDmx(sb(`BRK ${h2(req)} BRK 00 01 02`))), [], 'rdm responders: none without a response');
  // DMX_PERSONALITY switches A to personality 3: its footprint (of personality 2) is unknown now,
  // so no clash with B is claimed; the same personality again keeps it.
  const pers = (p: number[], t: number) => at(resp(0x00E0, p, { src: A }), t);
  const swap = rdmResponders([...at(resp(0x0060, devInfo(12, 1), { src: A }), 0.1), ...at(resp(0x0060, devInfo(4, 10, [1, 1]), { src: B }), 0.2), ...pers([3, 5], 0.3)]);
  assert.deepEqual(swap.map((r) => [r.footprint, r.personality, r.overlap.length]), [[undefined, '3 of 5', 0], [4, '1 of 1', 0]], 'rdm responders: new personality drops the stale footprint');
  const same = rdmResponders([...at(resp(0x0060, devInfo(12, 1), { src: A }), 0.1), ...pers([2, 5], 0.2)]);
  assert.equal(same[0].footprint, 12, 'rdm responders: same personality keeps the footprint');
}

// --- rdmTiming (src/protocol/rdmtiming.ts): turnaround, missing, pending, discovery, BREAK/MAB ---
{
  // 250 kBd 8N2: 44 µs a slot. A packet is a BREAK byte, 176 µs BREAK + 12 µs MAB, then its slots.
  const byteS = 44e-6, line = 'CH1';
  const uidB = uidBytes;
  const ctl = uidB(0x4C5A, 0x00000001), fix = uidB(0x4C5A, 0x12345678), all = uidB(0xFFFF, 0xFFFFFFFF), found = uidB(0x0101, 0x0000BEEF);
  // The frames of scripts/rdm-frames.mts (clause 6.2, Table 7-1), port/response type 0.
  const msg = (cc: number, pid: number, pd: number[], dst: number[], src: number[], tn: number) => rdmMessage(dst, src, tn, cc, pid, pd, 0x00);
  const get = (tn: number) => msg(0x20, 0x0060, [], fix, ctl, tn);
  const info = (tn: number) => msg(0x21, 0x0060, Array(19).fill(0), ctl, fix, tn);
  const dub = msg(0x10, 0x0001, [...uidB(0, 0), ...uidB(0xFFFF, 0xFFFFFFFE)], all, ctl, 0);
  const capture = () => {
    const bytes: SerialByte[] = [];
    // Slots from t0, one byte time apart; err on every slot with it. Gives the end of the last one.
    const send = (t0: number, v: number[], err?: SerialByte['err']) => { v.forEach((value, i) => bytes.push({ t: t0 + i * byteS, value, line, ...(err && { err }) })); return t0 + v.length * byteS; };
    const packet = (t0: number, v: number[]) => { bytes.push({ t: t0, value: 0, line, err: 'break' }); return send(t0 + 188e-6, v); };
    return { bytes, send, packet };
  };
  const verdicts = (r: RdmTiming) => r.requests.map((q) => q.verdict);

  // GET DEVICE_INFO answered after 150 µs, 1 ms and 2.5 ms; then one with no answer before the next
  // request 10 ms on; a broadcast IDENTIFY nobody answers; a GET at the very end of the capture.
  const a = capture();
  const turns = [150e-6, 1e-3, 2.5e-3], respT: number[] = [];
  turns.forEach((d, k) => { const end = a.packet(0.010 * k, get(k + 1)); respT.push(end + d); a.packet(end + d, info(k + 1)); });
  a.packet(0.030, get(4));
  a.packet(0.040, msg(0x30, 0x1000, [1], all, ctl, 5));
  a.packet(0.050, get(6));
  const ra = rdmTiming(parseDmx(a.bytes), a.bytes);
  assert.deepEqual(verdicts(ra), ['early', 'ok', 'late', 'missing', 'none', 'pending'], 'rdm timing: early, ok, late, missing, broadcast, pending');
  ra.requests.slice(0, 3).forEach((q, k) => near(q.turnaroundS!, turns[k], 1e-9, `rdm timing: turnaround ${k + 1}`));
  assert.deepEqual([ra.summary!.responses, ra.summary!.missing, ra.summary!.late, ra.summary!.early, ra.summary!.pending], [3, 1, 1, 1, 1], 'rdm timing: summary counts');
  assert.deepEqual(ra.responders.map((r) => [r.uid, r.responses, r.missing, r.late, r.early]), [['4C5A:12345678', 3, 1, 1, 1]], 'rdm timing: per-responder counts');
  near(ra.responders[0].worstTurnaroundS!, 2.5e-3, 1e-9, 'rdm timing: per-responder worst turnaround');
  assert.equal(rdmTimingLine(ra), '3 responses, 1 missing, 1 late, 1 early, worst 2.5 ms (UID 4C5A:12345678) · 1 pending · BREAK/MAB length needs the scope record (Serial decode, or the Physical layer check).', 'rdm timing: summary line');
  assert.equal(rdmTimingBad(ra), true, 'rdm timing: late, early and missing are bad');
  const late = ra.packets.find((p) => p.t === 0.020)!;
  assert.ok(late.info!.includes('Response 2.5 ms after the request (E1.20 Table 3-4: max 2.0 ms)'), `rdm timing: late reason in the tooltip (${late.info})`);
  assert.ok(ra.packets.find((p) => p.t === 0)!.detail.endsWith('early 150 µs'), 'rdm timing: early in the Detail column');
  assert.ok(ra.packets.find((p) => p.t === 0.030)!.info!.includes("No response from 4C5A:12345678 before the controller's next packet"), 'rdm timing: missing reason');

  // A request the capture ends right behind is pending; the same request with 3 ms of capture after
  // it (another universe's bytes on a second line) is missing.
  const b = capture();
  b.packet(0, get(1));
  assert.deepEqual(verdicts(rdmTiming(parseDmx(b.bytes), b.bytes)), ['pending'], 'rdm timing: the capture ends inside the timeout');
  const tail = [...b.bytes, { t: 0.010, value: 0, line: 'CH2', err: 'break' as const }, { t: 0.0102, value: 0, line: 'CH2' }];
  assert.deepEqual(verdicts(rdmTiming(parseDmx(tail), tail)), ['missing'], `rdm timing: past the ${RDM_TIMEOUT_S * 1000} ms timeout`);
  // A broadcast with no answer is never missing, even with time to spare after it.
  const c = capture();
  c.packet(0, msg(0x30, 0x1000, [1], uidB(0x4C5A, 0xFFFFFFFF), ctl, 1));
  c.packet(0.010, [0x00, 1, 2, 3]);
  const rc = rdmTiming(parseDmx(c.bytes), c.bytes);
  assert.deepEqual([verdicts(rc), rc.summary!.missing, rdmTimingBad(rc)], [['none'], 0, false], 'rdm timing: a manufacturer broadcast expects no response');

  // DISC_UNIQUE_BRANCH: a good answer 300 µs after the request is ok and filed under its UID; one
  // with framing errors is a collision, not a miss; one nobody answers is nothing due.
  const d = capture();
  const dubEnd = d.packet(0, dub);
  d.send(dubEnd + 300e-6, dubAnswer(found));
  const dubEnd2 = d.packet(0.010, dub);
  d.send(dubEnd2 + 300e-6, dubAnswer(found).slice(0, 10), 'framing');
  d.packet(0.020, dub);
  d.packet(0.030, [0x00, 1, 2, 3]);
  const rd = rdmTiming(parseDmx(d.bytes), d.bytes);
  assert.deepEqual(rd.requests.map((q) => [q.verdict, q.uid]), [['ok', '0101:0000BEEF'], ['collision', 'collision'], ['none', 'FFFF:FFFFFFFF']], 'rdm timing: discovery ok, collision, silence');
  near(rd.requests[0].turnaroundS!, 300e-6, 1e-9, 'rdm timing: discovery turnaround');
  assert.deepEqual([rd.summary!.missing, rd.summary!.collisions, rdmTimingBad(rd), rd.note], [0, 1, false, undefined], 'rdm timing: a collision is no fault; BREAK/MAB not asked for discovery alone');
  assert.deepEqual(rd.responders.map((r) => [r.uid, r.responses]), [['0101:0000BEEF', 1]], 'rdm timing: the discovered UID as a responder');
  assert.ok(rdmTimingLine(rd).includes('1 discovery collision'), 'rdm timing: collision in the line');

  // BREAK/MAB from the scope record: 100 µs each on the 1 ms response is out of range (176–352 µs,
  // 12–88 µs); a break at another time is not this response's. In range: no complaint.
  const rb = rdmTiming(parseDmx(a.bytes), a.bytes, [{ t: respT[1], breakS: 100e-6, mabS: 100e-6 }, { t: 0.5, breakS: 1e-6, mabS: 1e-6 }]);
  assert.deepEqual([rb.summary!.breakBad, rb.note], [1, undefined], 'rdm timing: BREAK/MAB out of range, note gone with a record');
  const resp1 = rb.packets.find((p) => Math.abs(p.t - respT[1]) < 1e-9)!;
  assert.ok(resp1.detail.endsWith('BREAK 100 µs · MAB 100 µs'), `rdm timing: BREAK/MAB in the Detail column (${resp1.detail})`);
  const fine = rdmTiming(parseDmx(a.bytes), a.bytes, [{ t: respT[1], breakS: 200e-6, mabS: 20e-6 }]);
  assert.equal(fine.summary!.breakBad, 0, 'rdm timing: BREAK/MAB in range');
  assert.ok(rdmTimingLine(rb).includes('1 with BREAK/MAB out of range'), 'rdm timing: BREAK/MAB in the line');

  // Inter-slot gap: a response with 3 ms of MARK in the middle (over 2.1 ms); the controller sends
  // its next request 100 µs after the response (under 176 µs).
  const g = capture();
  const gEnd = g.packet(0, get(1)), resp = info(1);
  g.bytes.push({ t: gEnd + 500e-6, value: 0, line, err: 'break' });
  const half = g.send(gEnd + 500e-6 + 188e-6, resp.slice(0, 10));
  const rEnd = g.send(half + 3e-3, resp.slice(10));
  g.packet(rEnd + 100e-6, get(2));
  g.packet(rEnd + 0.010, [0x00, 1]);
  const rg = rdmTiming(parseDmx(g.bytes), g.bytes);
  near(rg.summary!.interslotMaxS!, 3e-3, 1e-9, 'rdm timing: longest inter-slot MARK');
  assert.deepEqual([rg.summary!.gaps, rg.summary!.spacing, rdmTimingBad(rg)], [1, 1, true], 'rdm timing: slot gap and controller spacing counted');
  assert.ok(rg.packets.find((p) => p.t === rEnd + 100e-6)!.info!.includes('after the response (E1.20 Table 3-2: min 176 µs)'), 'rdm timing: spacing reason on the next request');

  // What real lines carry and the frames above do not: a NULL packet cut by a framing error (its
  // remaining slots are dropped), then a BREAK with no START code. Neither may shift the byte times
  // of the exchange behind them: the 1 ms turnaround stays 1 ms, and the lone BREAK ends no wait.
  const n = capture();
  n.packet(0, [0x00, 1, 2]); n.send(188e-6 + 3 * byteS, [3], 'framing'); n.send(188e-6 + 4 * byteS, [4, 5, 6, 7]);
  n.bytes.push({ t: 0.002, value: 0, line, err: 'break' });
  const nEnd = n.packet(0.004, get(1));
  n.packet(nEnd + 1e-3, info(1));
  n.packet(0.020, [0x00, 1]);
  const rn = rdmTiming(parseDmx(n.bytes), n.bytes);
  assert.deepEqual(verdicts(rn), ['ok'], 'rdm timing: a cut packet and a lone BREAK before the exchange');
  near(rn.requests[0].turnaroundS!, 1e-3, 1e-9, 'rdm timing: turnaround after a cut packet and a lone BREAK');
  assert.equal(rn.summary!.spacing, 0, 'rdm timing: no spacing fault from misread byte times');

  // Pasted hex has no times; DMX without RDM gives no line at all.
  const pasted = parseHex(`BRK ${hexOf(get(1))}`);
  assert.ok('bytes' in pasted);
  assert.equal(rdmTimingLine(rdmTiming(parseDmx(pasted.bytes), pasted.bytes)), 'RDM timing needs captured byte times; pasted hex has none.', 'rdm timing: pasted hex');
  const nul = capture(); nul.packet(0, [0x00, 1, 2]);
  assert.equal(rdmTimingLine(rdmTiming(parseDmx(nul.bytes), nul.bytes)), '', 'rdm timing: no RDM, no line');
}

// --- identifyProtocol (src/protocol/identify.ts): every decoder scored, the right one first ------
{
  // Pasted-hex fixtures: | parts are telegrams a second apart, as the panel pastes them.
  const sb = (hex: string): SerialByte[] => { const r = parseHex(hex); assert.ok('bytes' in r, `hex ${hex}`); return r.bytes; };
  const times = (hex: string, n: number) => Array(n).fill(hex).join(' | ');
  const xorFrame = (v: number[]) => hexOf([...v, v.reduce((a, b) => a ^ b, 0)]);
  const umd = (addr: number, ctrl: number, s: string) => `${hx(0x80 + addr)} ${hx(ctrl)} ${[...s.padEnd(16)].map((c) => hx(c.charCodeAt(0))).join(' ')}`;
  const fixtures: [string, string][] = [
    ['sony9', times('20 01 21 | 10 01 11 | 74 04 07 56 34 12 1B', 4)],
    ['visca', times('81 01 04 00 02 FF | 90 41 FF | 90 51 FF', 4)],
    ['pelcod', times('FF 01 00 04 20 00 25 | FF 01 00 00 00 00 01', 3)],
    ['pelcop', times(`${xorFrame([0xA0, 0, 0, 0x04, 0x1F, 0, 0xAF])} | ${xorFrame([0xA0, 1, 0, 0x08, 0, 0x20, 0xAF])}`, 3)],
    ['tsl31', times(`${umd(1, 0x03, 'CAM 1')} | ${umd(2, 0x01, 'CAM 2')}`, 2)],
    ['tsl5', times('FE 02 0C 00 00 00 00 00 01 00 C9 00 02 00 41 42', 3)],
    ['dmx', times('BRK 00 10 20 30 40 50 60 70 80', 3)],
    // SW-P-88 Appendix 1 10.2: interrogate, ACK, tally, ACK.
    ['probel', times('10 02 01 11 00 01 04 E9 10 03 | 10 06 | 10 02 03 11 01 01 19 05 CC 10 03 | 10 06', 2)],
  ];
  for (const [id, hex] of fixtures) {
    const r = identifyProtocol(sb(hex));
    assert.deepEqual([r.verdict, r.candidates[0].id], ['ok', id], `identify: ${id} fixture ranks itself first (${r.candidates.slice(0, 3).map((c) => `${c.id} ${c.score.toFixed(2)}`).join(', ')})`);
  }
  // At 9600, the LANC rate, the 9600 protocols still rank first and LANC scores 0 (pasted, untimed).
  for (const [id, hex] of fixtures.filter(([x]) => ['sony9', 'visca', 'pelcod', 'pelcop'].includes(x))) {
    const r = identifyProtocol(sb(hex), 9600);
    assert.deepEqual([r.candidates[0].id, r.candidates.find((c) => c.id === 'lanc')?.score], [id, 0], `identify: ${id} at 9600 still ranks first, LANC scores 0`);
  }
  // The reason names the evidence: Sony's three telegrams four times over, all checksum-OK.
  assert.equal(identifyProtocol(sb(fixtures[0][1])).candidates[0].reason, '52 of 52 bytes in 12 checksum-OK Sony 9-pin telegrams', 'identify: reason line');
  assert.match(identifyProtocol(sb(fixtures[4][1])).candidates[0].reason, /structurally valid TSL UMD 3\.1/, 'identify: TSL 3.1 has no checksum, said so');
  // Random bytes (seeded LCG, so the run is the same every time) fit nothing well enough.
  let seed = 12345;
  const rnd = Array.from({ length: 400 }, () => { seed = (seed * 1103515245 + 12345) >>> 0; return hx(seed >>> 24); }).join(' ');
  assert.equal(identifyProtocol(sb(rnd)).verdict, 'not-enough', 'identify: random bytes are not enough');
  assert.equal(identifyProtocol(sb('20 01 21')).verdict, 'not-enough', 'identify: one short telegram is not enough');
  // The same noise cut into telegrams (as a live line arrives), and the trivial passes: an all-zero
  // line fits Sony's checksum by arithmetic, bytes after BREAKs with an unnamed START code fit DMX by
  // structure. None of them may name a winner.
  const cuts = rnd.split(' ').map((b, i) => (i && i % 7 === 0 ? `| ${b}` : b)).join(' ');
  assert.deepEqual([identifyProtocol(sb(cuts)).verdict, identifyProtocol(sb(Array(40).fill('00').join(' '))).verdict, identifyProtocol(sb(times('BRK 37 A2 11 F4', 6))).verdict],
    ['not-enough', 'not-enough', 'not-enough'], 'identify: cut noise, zeros and unnamed-START BREAK bursts are not enough');
  assert.equal(identifyProtocol(sb(times('BRK 00 00 00 00 00 00 00 00', 4))).candidates[0].id, 'dmx', 'identify: an all-zero DMX blackout is still DMX');
  // One corrupt byte (a lost terminator) still leaves VISCA first.
  const hurt = fixtures[1][1].replace('90 41 FF', '90 41 0F');
  assert.equal(identifyProtocol(sb(hurt)).candidates[0].id, 'visca', 'identify: VISCA with one corrupt byte');
  // Decoded at the wrong rate: the winner says which rate to use; at its own rate it says nothing.
  const sony = (baud: number) => identifyProtocol(sb(fixtures[0][1]), baud).candidates[0];
  assert.deepEqual([sony(9600).id, sony(9600).baudNote], ['sony9', 'decoded at 9600 baud; Sony 9-pin uses 38400 8O1 - re-decode at that rate'], 'identify: baud note at 9600');
  assert.equal(sony(38400).baudNote, undefined, 'identify: no baud note at 38400');
  // Line errors are named in the reason as a frame-setting hint.
  const fe = sb(fixtures[0][1]); fe[1].err = 'parity';
  assert.match(identifyProtocol(fe).candidates[0].reason, /1 parity\/framing error: check the line's baud and frame setting$/, 'identify: line errors hint at the frame setting');
  // SW-P-08 ACKs (10 06) carry nothing to check: a line of only ACKs, or idle 0x10 bytes, is no
  // Probel evidence; with frames around them the ACKs neither help nor hurt.
  const probelFx = fixtures.find(([id]) => id === 'probel')![1];
  const pc = identifyProtocol(sb(probelFx)).candidates[0];
  assert.deepEqual([identifyProtocol(sb(times('10 06', 20))).verdict, identifyProtocol(sb(Array(40).fill('10').join(' '))).verdict, pc.score, pc.reason],
    ['not-enough', 'not-enough', 1, '42 of 50 bytes in 4 checksum-OK Probel SW-P-08 telegrams'], 'identify: ACK-only and all-DLE lines are not Probel; ACKs are neutral');
}

// --- Sony 9-pin timecode continuity (src/protocol/sony9tc.ts): the deck's time against its transport
{
  const bt = 11 / 38400;
  // A telegram with its sum8 checksum, as timed bytes on one line.
  const tel = (v: number[], line: string, t0: number): SerialByte[] =>
    [...v, v.reduce((a, b) => a + b, 0) & 0xFF].map((value, i) => ({ value, line, t: t0 + i * bt }));
  const bcd = (n: number) => ((n / 10) | 0) << 4 | n % 10;
  // 74 04 LTC time; flags: 0x40 drop frame, 0x80 colour frame on the frames byte.
  const ltc = (h: number, m: number, s: number, f: number, t: number, flags = 0) =>
    tel([0x74, 0x04, bcd(f) | flags, bcd(s), bcd(m), bcd(h)], 'B', t);
  // 61 20 03 (bytes 0..2) from the controller, 73 20 with status bytes 1 and 2 from the deck.
  const status = (b1: number, b2: number, t: number) => [...tel([0x61, 0x20, 0x03], 'A', t), ...tel([0x73, 0x20, 0x00, b1, b2], 'B', t + 0.005)];
  const PLAY = 0x01, STOP = 0x20;
  // n replies 40 ms apart from 10:00:00:00 at 25 fps, frame k at step k * per.
  const run25 = (n: number, per = 1, f0 = 0) => Array.from({ length: n }, (_, k) => {
    const fr = f0 + k * per;
    return ltc(10, 0, Math.floor(fr / 25) % 60, fr % 25, 0.02 + k * 0.04);
  }).flat();
  const track = (bytes: SerialByte[], fps: 24 | 25 | 30 = 25, df = false) => timecodeTrack(parseSony9(bytes), fps, df);

  const clean = track([...status(PLAY, 0, 0), ...run25(50)]);
  assert.deepEqual(clean.summary, { replies: 50, jumps: 0, frozen: 0, moving: 0, backwards: 0, invalid: 0, dfBad: 0 }, 'tc: clean 25 fps PLAY run');
  assert.equal(clean.guess, '25', 'tc: guess 25 from a 25 fps PLAY run');

  // One second missing after reply 10.
  const jumpBytes = [...status(PLAY, 0, 0), ...run25(10), ...run25(10, 1, 35).map((b) => ({ ...b, t: b.t + 0.4 }))];
  const jumped = track(jumpBytes);
  assert.deepEqual([jumped.summary?.jumps, jumped.packets.filter((p) => p.detail.includes('TC jump')).map((p) => p.detail)], [1, ['10:00:01:10 · TC jump +25 fr']], 'tc: one-second jump flagged');

  const frozenBytes = [...status(PLAY, 0, 0), ...run25(5), ...[5, 6, 7].map((k) => ltc(10, 0, 0, 4, 0.02 + k * 0.04)).flat()];
  assert.equal(track(frozenBytes).summary?.frozen, 1, 'tc: a value held over three frames of PLAY is frozen');
  // Polled every 10 ms, a value held for one second in PLAY is one freeze, though many replies are marked.
  const fastHold = [...status(PLAY, 0, 0), ...Array.from({ length: 100 }, (_, k) => ltc(10, 0, 0, 4, 0.02 + k * 0.01)).flat()];
  const fastTrack = track(fastHold);
  assert.deepEqual([fastTrack.summary?.frozen, fastTrack.packets.filter((p) => p.detail.includes('TC frozen')).length > 50], [1, true], 'tc: one long hold counts once');
  assert.equal(track([...status(STOP, 0, 0), ...run25(10, 0)]).summary?.moving, 0, 'tc: STOP with a steady value passes');
  assert.equal(track([...status(STOP, 0, 0), ...run25(10)]).summary?.moving, 9, 'tc: time running in STOP is flagged');
  assert.equal(track([...status(PLAY, 0, 0), ...run25(5, 1, 10), ...ltc(10, 0, 0, 2, 0.3)]).summary?.backwards, 1, 'tc: backwards in PLAY');
  // No status yet: only the per-reply checks.
  assert.deepEqual(track(run25(10, 0)).summary, { replies: 10, jumps: 0, frozen: 0, moving: 0, backwards: 0, invalid: 0, dfBad: 0 }, 'tc: unknown transport checks no motion');

  // 29.97 DF across the minute: 00:00:59;28, ;29, 00:01:00;02 (00 and 01 are left out), 33.4 ms apart.
  const dfStep = 1001 / 30000, DF = 0x40;
  const dfRun = [...status(PLAY, 0, 0), ...ltc(0, 0, 59, 28, 0.02, DF), ...ltc(0, 0, 59, 29, 0.02 + dfStep, DF), ...ltc(0, 1, 0, 2, 0.02 + 2 * dfStep, DF), ...ltc(0, 1, 0, 3, 0.02 + 3 * dfStep, DF)];
  const dfTrack = track(dfRun, 30, true);
  assert.deepEqual([dfTrack.summary?.jumps, dfTrack.summary?.dfBad, dfTrack.summary?.invalid], [0, 0, 0], 'tc: 29.97 DF across a minute passes');
  assert.equal(dfTrack.guess, '29.97 DF', 'tc: DF flag and a 29.97 rate guess 29.97 DF');
  assert.equal(track([...status(PLAY, 0, 0), ...ltc(0, 1, 0, 0, 0.02, DF)], 30, true).summary?.dfBad, 1, 'tc: DF frame 00 at minute 1 is flagged');
  assert.equal(track(ltc(0, 10, 0, 0, 0.02, DF), 30, true).summary?.dfBad, 0, 'tc: DF frame 00 at minute 10 exists');

  // Frames byte 0x0A: units digit 10.
  const badBcd = track(tel([0x74, 0x04, 0x0A, 0x00, 0x00, 0x10], 'B', 0));
  assert.deepEqual([badBcd.summary?.invalid, badBcd.packets[0].detail], [1, '10:00:00:10 · TC invalid'], 'tc: invalid BCD flagged');
  assert.equal(track(ltc(1, 0, 0, 27, 0)).summary?.invalid, 1, 'tc: frame 27 is invalid at 25 fps');

  assert.deepEqual(sonyTimeOf([0x40 | 0x12, 0x80 | 0x34, 0x56, 0x07]), { h: 7, m: 56, s: 34, f: 12, df: true, cf: false, field: true, badBcd: false }, 'sonyTimeOf: DF and field flags');
  assert.deepEqual([sonyTimeOf([0x80, 0, 0, 0]).cf, sonyTimeOf([0x80, 0, 0, 0]).df], [true, false], 'sonyTimeOf: CF flag');
  assert.equal(parseSony9(ltc(1, 2, 3, 4, 0, DF | 0x80))[0].detail, '01:02:03:04 DF CF', 'sony time text names the flags');

  assert.equal(tcLine({ packets: [], summary: { replies: 312, jumps: 2, frozen: 0, moving: 0, backwards: 1, invalid: 0, dfBad: 3 } }), '312 time replies, 2 jumps, 0 frozen, 1 backwards, 3 DF violations', 'tcLine: nonzero extras only');
  assert.equal(tcLine({ packets: [], summary: { replies: 1, jumps: 1, frozen: 0, moving: 0, backwards: 0, invalid: 0, dfBad: 0 } }), '1 time reply, 1 jump, 0 frozen', 'tcLine: singular');
  assert.equal(tcLine(timecodeTrack(parseSony9(tel([0x20, 0x01], 'A', 0)), 25, false)), '', 'tcLine: no time replies, no line');

  // Pasted hex: one second per part, so only the per-reply checks run.
  const pasted = timecodeTrack(parseSony9([...status(PLAY, 0, 0), ...[1, 2, 3, 4].flatMap((k) => ltc(10, 0, 0, 0, k))].map((b) => ({ ...b, line: PASTE_LINE }))), 25, false);
  assert.deepEqual([pasted.untimed, pasted.summary?.frozen, pasted.summary?.replies, pasted.guess], [true, 0, 4, undefined], 'tc: pasted hex in PLAY checks no motion');
  const pastedBad = timecodeTrack(parseSony9(tel([0x74, 0x04, 0x0A, 0, 0, 0x10], PASTE_LINE, 0)), 25, false);
  assert.equal(pastedBad.summary?.invalid, 1, 'tc: pasted hex still checks the value');
}

// --- Sony 9-pin against house LTC (src/protocol/sony9ltc.ts, #72): the deck's time next to LTC ---
{
  const bt = 11 / 38400;
  const tel = (v: number[], t0: number): SerialByte[] =>
    [...v, v.reduce((a, b) => a + b, 0) & 0xFF].map((value, i) => ({ value, line: 'CH2', t: t0 + i * bt }));
  const bcd = (n: number) => ((n / 10) | 0) << 4 | n % 10;
  const two = (n: number) => String(n).padStart(2, '0');
  // A deck time reply (74 04 LTC time data by default) whose first byte goes out at t.
  const reply = (h: number, m: number, s: number, f: number, t: number, flags = 0, cmd = 0x04) =>
    tel([0x74, cmd, bcd(f) | flags, bcd(s), bcd(m), bcd(h)], t);
  // 25 fps from 10:00:00:00: frame number fr as h/m/s/f, and as LTC text.
  const at25 = (fr: number) => [10, 0, Math.floor(fr / 25) % 60, fr % 25] as const;
  const tc25 = (fr: number) => at25(fr).map(two).join(':');
  // House LTC: frame k starts at k * 40 ms; skip: frame numbers that are missing (a dropout).
  const house = (n: number, skip: number[] = []): LtcRef[] => Array.from({ length: n }, (_, k) => k)
    .filter((k) => !skip.includes(k)).map((k) => ({ t: k * 0.04, tc: tc25(k), drop: false, ok: true }));
  // n replies, one per frame at 20 ms into frame k, carrying frame deck(k).
  const deckRun = (n: number, deck: (k: number) => number, into = 0.02) =>
    Array.from({ length: n }, (_, k) => reply(...at25(deck(k)), k * 0.04 + into)).flat();
  const vs = (bytes: SerialByte[], ltc: LtcRef[], fps: 24 | 25 | 30 = 25, df = false) => sonyVsLtc(parseSony9(bytes), ltc, fps, df);
  const L = house(20);

  const sync = vs(deckRun(10, (k) => k), L);
  assert.deepEqual(sync.summary, { kind: 'constant', replies: 10, matched: 10, unmatched: 0, offset: 0 }, 'vs LTC: in sync is constant 0');
  assert.equal(sonyLtcLine(sync.summary), 'Deck TC in sync with house LTC, 10 replies', 'vs LTC: in-sync line');
  assert.equal(sonyLtcBad(sync.summary), false, 'vs LTC: in sync is not bad');
  assert.deepEqual(ltcMismatches(sync.rows), [], 'vs LTC: in sync has no mismatch rows');
  assert.deepEqual([sync.rows[3].deck, sync.rows[3].ltc, sync.rows[3].offset], ['10:00:00:03', '10:00:00:03', 0], 'vs LTC: a row names both times');

  const lag = vs(deckRun(10, (k) => k - 1 + 25), house(40).map((f, k) => ({ ...f, tc: tc25(k + 25) })));
  assert.deepEqual([lag.summary.kind, lag.summary.offset], ['constant', -1], 'vs LTC: deck one frame behind is constant -1');
  assert.equal(sonyLtcLine(lag.summary), 'Deck TC lags house LTC by 1 frame (offset -1), 10 replies', 'vs LTC: one frame lag worded');
  assert.equal(sonyLtcBad(lag.summary), true, 'vs LTC: a lag is bad');
  assert.equal(ltcMismatches(lag.rows).length, 10, 'vs LTC: mismatch table keeps the newest 10');
  assert.equal(ltcMismatches([...lag.rows, ...lag.rows]).at(-1), lag.rows.at(-1), 'vs LTC: mismatch table ends on the newest');
  const lead = vs(deckRun(10, (k) => k + 1), L);
  assert.equal(sonyLtcLine(lead.summary), 'Deck TC leads house LTC by 1 frame (offset +1), 10 replies', 'vs LTC: one frame lead worded');
  const two2 = vs(deckRun(10, (k) => k + 23), house(40).map((f, k) => ({ ...f, tc: tc25(k + 25) })));
  assert.deepEqual([two2.summary.kind, two2.summary.offset], ['constant', -2], 'vs LTC: constant -2');
  assert.match(sonyLtcLine(two2.summary), /lags house LTC by 2 frames \(offset -2\)/, 'vs LTC: plural frames');

  // The latch rule: a reply 3 ms after an LTC edge may carry the frame before (LATCH_S = 10 ms).
  const edge = (k: number) => (k % 2 ? 0.003 : 0.02);
  const edgeBytes = Array.from({ length: 10 }, (_, k) => reply(...at25(k % 2 ? k - 1 : k), k * 0.04 + edge(k))).flat();
  assert.deepEqual([vs(edgeBytes, L).summary.kind, vs(edgeBytes, L).summary.offset], ['constant', 0], 'vs LTC: a frame early just after an edge still reads in sync');
  // A deck really one frame late stays -1, though its replies at an edge would also admit 0.
  const lateEdge = Array.from({ length: 10 }, (_, k) => reply(...at25(k + 24), k * 0.04 + edge(k))).flat();
  assert.deepEqual([vs(lateEdge, house(40).map((f, k) => ({ ...f, tc: tc25(k + 25) }))).summary.offset], [-1], 'vs LTC: one frame late at and off the edge is -1');
  // 15 ms after the edge is past LATCH_S: the previous frame there is a real -1.
  const lateReply = Array.from({ length: 10 }, (_, k) => reply(...at25(k === 5 ? k - 1 : k), k * 0.04 + (k === 5 ? 0.015 : 0.02))).flat();
  assert.deepEqual([vs(lateReply, L).summary.kind, vs(lateReply, L).summary.from, vs(lateReply, L).summary.to], ['mixed', -1, 0], 'vs LTC: an old frame 15 ms past the edge counts');

  const frozen = vs(deckRun(8, (k) => (k < 3 ? k : 3)), L);
  assert.deepEqual([frozen.summary.kind, frozen.summary.frozenAt, frozen.summary.frozenFor], ['frozen', '10:00:00:03', 5], 'vs LTC: deck TC held while LTC runs is frozen');
  assert.match(sonyLtcLine(frozen.summary), /^Deck TC frozen at 10:00:00:03 over 5 replies while house LTC ran/, 'vs LTC: frozen line');
  assert.equal(sonyLtcBad(frozen.summary), true, 'vs LTC: frozen is bad');
  // Polled four times a frame, an in-sync deck repeats its time; LTC moved under two frames: not frozen.
  const fast = Array.from({ length: 12 }, (_, k) => reply(...at25(Math.floor(k / 4)), k * 0.01 + 0.002)).flat();
  assert.deepEqual([vs(fast, L).summary.kind, vs(fast, L).summary.offset], ['constant', 0], 'vs LTC: fast polling of a running deck is not frozen');

  const drift = vs(deckRun(9, (k) => k - Math.floor(k / 3) + 25), house(40).map((f, k) => ({ ...f, tc: tc25(k + 25) })));
  assert.deepEqual([drift.summary.kind, drift.summary.from, drift.summary.to], ['drifting', 0, -2], 'vs LTC: an offset that grows is drifting');
  assert.match(sonyLtcLine(drift.summary), /^Deck TC drifting against house LTC: 0 → -2 frames over 9 replies/, 'vs LTC: drifting line');
  const mixed = vs(deckRun(4, (k) => k + [0, 2, 0, -1][k] + 25), house(40).map((f, k) => ({ ...f, tc: tc25(k + 25) })));
  assert.deepEqual([mixed.summary.kind, mixed.summary.from, mixed.summary.to], ['mixed', -1, 2], 'vs LTC: a spread offset is mixed');

  // 29.97 DF across the minute: LTC 00:00:59;28, ;29, 00:01:00;02, ;03; the deck one frame ahead.
  const P = 1001 / 30000, DF = 0x40;
  const dfLtc = ['00:00:59;28', '00:00:59;29', '00:01:00;02', '00:01:00;03'].map((tc, k) => ({ t: k * P, tc, drop: true, ok: true }));
  const dfDeck = [...reply(0, 0, 59, 29, 0.015, DF), ...reply(0, 1, 0, 2, P + 0.015, DF), ...reply(0, 1, 0, 3, 2 * P + 0.015, DF)];
  assert.deepEqual([vs(dfDeck, dfLtc, 30, true).summary.kind, vs(dfDeck, dfLtc, 30, true).summary.offset], ['constant', 1], 'vs LTC: 00:00:59;29 → 00:01:00;02 is one frame in drop frame');
  assert.equal(vs(dfDeck, dfLtc, 30, false).summary.kind, 'mixed', 'vs LTC: the same counted non-drop is not one frame');
  // Across midnight the short way: deck 00:00:00:00 against LTC 23:59:59:24 is +1.
  const midnight = vs(reply(0, 0, 0, 0, 0.02), [{ t: 0, tc: '23:59:59:24', drop: false, ok: true }]);
  assert.equal(midnight.summary.offset, 1, 'vs LTC: midnight wrap');

  // Frames 4–6 missing: those replies get no offset, the rest stay in sync.
  const gap = vs(deckRun(10, (k) => k), house(20, [4, 5, 6]));
  assert.deepEqual(gap.rows.map((r) => r.offset), [0, 0, 0, null, null, null, null, 0, 0, 0], 'vs LTC: replies in an LTC dropout have no offset');
  assert.deepEqual([gap.rows[4].note, gap.rows[4].ltc], ['no LTC at this time', '–'], 'vs LTC: dropout row note');
  assert.deepEqual([gap.summary.kind, gap.summary.offset, gap.summary.unmatched, sonyLtcBad(gap.summary)], ['constant', 0, 4, true], 'vs LTC: a dropout is bad');
  assert.match(sonyLtcLine(gap.summary), /; 4 without an offset/, 'vs LTC: dropout count in the line');
  // An unreadable LTC frame is a dropout too; so is a reply past the last frame's period.
  const broken = L.map((f, k) => (k === 2 ? { ...f, ok: false } : f));
  assert.equal(vs(deckRun(4, (k) => k), broken).rows[2].offset, null, 'vs LTC: a broken LTC frame gives no offset');
  assert.equal(vs(deckRun(4, (k) => k), house(2)).rows[3].note, 'no LTC at this time', 'vs LTC: after LTC ends no offset');

  const noLtc = vs(deckRun(3, (k) => k), []);
  assert.deepEqual([noLtc.summary.kind, sonyLtcLine(noLtc.summary), sonyLtcBad(noLtc.summary)], ['no-ltc', 'No house LTC decoded', false], 'vs LTC: no LTC frames');
  const elsewhere = vs(deckRun(3, (k) => k).map((b) => ({ ...b, t: b.t + 5 })), L);
  assert.deepEqual([elsewhere.summary.kind, sonyLtcLine(elsewhere.summary)], ['no-ltc', 'No house LTC at any of the 3 replies'], 'vs LTC: LTC never at a reply');
  assert.equal(vs(tel([0x20, 0x01], 0), L).summary.kind, 'no-replies', 'vs LTC: no time replies');
  // Timer-1 is the deck's own counter, not tape time.
  assert.equal(vs(reply(10, 0, 0, 0, 0.02, 0, 0x00), L).summary.kind, 'no-replies', 'vs LTC: Timer-1 is not compared');
  assert.equal(vs(reply(10, 0, 0, 0, 0.02, 0, 0x06), L).summary.kind, 'constant', 'vs LTC: VITC time is compared');
  assert.equal(vs(tel([0x74, 0x04, 0x0A, 0, 0, 0x10], 0.02), L).rows[0].note, 'deck TC invalid', 'vs LTC: an invalid deck time has no offset');

  // decodeLtc times carry xorig, the serial bytes do not: inSerialTime takes it off.
  const raw = { frames: [{ t: -0.46, tc: '01:00:00;02', drop: true, color: false, userBits: '00000000', ok: true, cont: true }], note: null, samplesPerCell: 10, bitRate: 2397.6, fps: 30000 / 1001, fpsLabel: '29.97 DF', direction: 'forward' as const };
  const moved = inSerialTime(raw, -0.5);
  assert.deepEqual([+moved.frames[0].t.toFixed(9), moved.frames[0].tc, moved.fps, moved.df], [0.04, '01:00:00;02', 30, true], 'inSerialTime: shift by -xorig, 29.97 DF counts at 30 DF');
  assert.deepEqual([inSerialTime({ ...raw, fps: 24000 / 1001, fpsLabel: '23.976' }, 0).fps, inSerialTime({ ...raw, fps: 24000 / 1001, fpsLabel: '23.976' }, 0).df], [24, false], 'inSerialTime: 23.976 counts at 24');
  assert.deepEqual([inSerialTime({ ...raw, frames: [], fps: null, fpsLabel: null, note: 'no-sync' }, 0).fps, inSerialTime({ ...raw, frames: [], fps: null, fpsLabel: null, note: 'no-sync' }, 0).note], [25, 'no-sync'], 'inSerialTime: no rate falls back to 25 and keeps the note');
}

// --- connect with no device: only the desktop shell (no picker) reports it ----------------------
{
  assert.match(noPortText('Mozilla/5.0 LZOpenOSCDesk/0.3.0 Chrome/156.0 Electron/45.5.0 Safari/537.36', false) ?? '', /No ZT703S/, 'noPortText: Electron');
  assert.equal(noPortText('Mozilla/5.0 Chrome/150.0 Safari/537.36', false), null, 'noPortText: browser cancel stays quiet');
  assert.equal(noPortText('Mozilla/5.0 Electron/45.5.0', true), null, 'noPortText: the shell showed its own list, a cancel stays quiet');
  // The desktop shell's port choice (electron/serial.cjs): Electron spells the IDs decimal or hex.
  const ports = [{ portId: 'a', displayName: 'Other', portName: '/dev/x', vendorId: '6790', productId: '29987' }, { portId: 'b', vendorId: '1155', productId: '1' }, { portId: 'c', vendorId: '0483', productId: '572a' }];
  assert.deepEqual([autoPort(ports), autoPort(ports.slice(0, 2)), autoPort(ports.slice(0, 1)), autoPort([])], ['c', 'b', '', ''], 'autoPort: OpenOSC first, then its vendor, else none');
  assert.deepEqual([chooser(ports).buttons, chooser(ports).cancelId], [['Other · /dev/x', 'b', 'c', 'Cancel'], 3], 'chooser: every port by name, Cancel last');
  assert.deepEqual([chooser([]).buttons, chooser([]).message], [['Cancel'], 'No serial port found.'], 'chooser: nothing plugged in');
}

// --- VISCA pan/tilt position and the per-camera state (src/protocol/visca.ts, viscastate.ts, #64) --
{
  const BT = 10 / 9600;
  const on = (hex: string, line: string, t0: number): SerialByte[] => {
    const r = parseHex(hex);
    assert.ok('bytes' in r, `hex ${hex}`);
    return r.bytes.map((b, i) => ({ t: t0 + i * BT, value: b.value, line }));
  };
  // Telegrams 50 ms apart in the given order, each on its line.
  const seq = (...tels: [string, string][]) => tels.flatMap(([hex, line], k) => on(hex, line, k * 0.05));
  const only = (hex: string) => { const ps = parseVisca(on(hex, 'A', 0)); assert.equal(ps.length, 1, hex); return ps[0]; };

  assert.deepEqual([s16(0x7FFF), s16(0x8000), s16(0xFFFF), s16(0)], [32767, -32768, -1, 0], 's16: edge values');

  let p = only('81 01 06 02 18 14 0F 0F 0F 0E 00 00 00 0A FF');
  assert.deepEqual([p.name, p.detail], ['Pan-tilt Absolute Position', 'camera 1 · pan speed 0x18 · tilt speed 0x14 · pan -2 (0xFFFE) · tilt 10 (0x000A)'], 'visca: absolute position, signed pan');
  p = only('82 01 06 03 05 06 00 01 00 00 0F 0F 0F 0B FF');
  assert.deepEqual([p.name, p.detail], ['Pan-tilt Relative Position', 'camera 2 · pan speed 0x05 · tilt speed 0x06 · pan 256 (0x0100) · tilt -5 (0xFFFB)'], 'visca: relative position, + and - offsets');
  assert.equal(only('81 01 06 02 18 14 0F 0F 0F FF').name, 'Command', 'visca: short absolute position is not decoded');

  const pt = parseVisca(seq(['81 09 06 12 FF', 'TX'], ['90 50 0F 0F 0C 0E 00 01 02 03 FF', 'RX']));
  assert.deepEqual(pt.map((q) => [q.name, q.detail]), [
    ['Pan-tilt Position Inquiry', 'camera 1'],
    ['Completion', 'camera 1 · socket 0 · pan -50 (0xFFCE) · tilt 291 (0x0123)'],
  ], 'visca: pan-tilt position inquiry and reply');

  // Camera shading (#97): one command and one inquiry reply per group name and value; an unknown AE
  // mode stays raw; the state table takes iris/gain from commands and inquiry replies.
  const sh = (hex: string) => parseVisca(seq([hex, 'TX'])).map((q) => [q.name, q.detail]);
  assert.deepEqual([
    sh('81 01 04 39 0A FF'), sh('81 01 04 39 07 FF'), sh('81 01 04 0B 02 FF'), sh('81 01 04 4B 00 00 05 0A FF'), sh('81 01 04 0C 03 FF'), sh('81 01 04 0A 00 FF'),
    sh('81 01 04 35 04 FF'), sh('81 01 04 10 05 FF'), sh('81 01 04 43 00 00 02 08 FF'), sh('81 01 04 04 02 FF'), sh('81 01 7E 01 0A 00 02 FF'),
  ].map((r) => r[0]), [
    ['AE Mode', 'camera 1 · Shutter Priority'], ['AE Mode', 'camera 1 · mode 0x07 (raw)'], ['Iris Up', 'camera 1'], ['Iris Direct', 'camera 1 · raw 0x5A'], ['Gain Down', 'camera 1'], ['Shutter Reset', 'camera 1'],
    ['White Balance Mode', 'camera 1 · ATW'], ['One Push WB Trigger', 'camera 1'], ['R Gain Direct', 'camera 1 · raw 0x28'], ['B Gain Up', 'camera 1'], ['Tally On', 'camera 1'],
  ], 'visca shading commands');
  const inqs = parseVisca(seq(['81 09 04 4B FF', 'TX'], ['90 50 00 00 06 0B FF', 'RX'], ['81 09 04 39 FF', 'TX'], ['90 50 0B FF', 'RX'], ['81 09 04 35 FF', 'TX'], ['90 50 01 FF', 'RX']));
  assert.deepEqual(inqs.map((q) => q.detail).filter((d) => d.includes(' · ') && d.includes('socket')), ['camera 1 · socket 0 · iris raw 0x6B', 'camera 1 · socket 0 · AE mode Iris Priority', 'camera 1 · socket 0 · white balance Indoor'], 'visca shading inquiry replies');
  const shState = viscaState(parseVisca(seq(['81 01 04 4C 00 00 01 02 FF', 'TX'], ['81 09 04 4B FF', 'TX'], ['90 50 00 00 06 0B FF', 'RX'], ['81 09 04 39 FF', 'TX'], ['90 50 03 FF', 'RX'], ['81 01 7E 01 0A 00 02 FF', 'TX'])));
  assert.deepEqual([shState[0].gain, shState[0].iris, shState[0].aeMode, shState[0].tally], [0x12, 0x6B, { v: 'Manual', by: 'reported' }, { v: 'on', by: 'commanded' }], 'visca state: shading from commands and replies');

  // A reply is read by the inquiry before it on the same camera: zoom, so pan/tilt stays unknown.
  let st = viscaState(parseVisca(seq(['81 09 04 47 FF', 'TX'], ['90 50 00 04 00 00 FF', 'RX'])));
  assert.deepEqual(st.map((r) => [r.cam, r.zoom, r.panTilt, [...r.changed]]), [[1, 0x0400, null, ['zoom']]], 'visca state: zoom inquiry sets zoom only');
  // A Completion with nothing asked (a command completion, or data without an inquiry) changes nothing.
  st = viscaState(parseVisca(seq(['81 01 04 07 02 FF', 'TX'], ['90 41 FF', 'RX'], ['90 51 FF', 'RX'], ['A0 50 00 04 00 00 FF', 'RX'])));
  assert.deepEqual(st.map((r) => [r.cam, r.zoom, r.changedAt]), [[1, null, null], [2, null, null]], 'visca state: completion without inquiry sets nothing');

  // Two cameras on one shared RS-485 line: camera 2's reply never updates camera 1.
  const two = viscaState(parseVisca(seq(
    ['81 09 04 47 FF', 'L'], ['82 09 06 12 FF', 'L'], ['A0 50 0F 0F 0C 0E 00 01 02 03 FF', 'L'], ['90 50 00 04 00 00 FF', 'L'],
  )));
  assert.deepEqual(two.map((r) => [r.cam, r.zoom, r.panTilt?.pan, r.panTilt?.tilt, r.panTilt?.panHex]), [
    [1, 0x0400, undefined, undefined, undefined], [2, null, -50, 291, 'FFCE'],
  ], 'visca state: two cameras on one line stay apart');

  // A changed value is flagged, an unchanged repeat is not (with a window of one update).
  const poll = (zooms: string[]) => viscaState(parseVisca(seq(...zooms.flatMap((z): [string, string][] => [['81 09 04 47 FF', 'TX'], [`90 50 ${z} FF`, 'RX']]))), 1)[0];
  let r = poll(['00 04 00 00', '00 08 00 00']);
  assert.deepEqual([r.zoom, [...r.changed]], [0x0800, ['zoom']], 'visca state: changed zoom flagged');
  r = poll(['00 04 00 00', '00 08 00 00', '00 08 00 00']);
  assert.deepEqual([r.zoom, [...r.changed], r.changedAt], [0x0800, ['zoom'], 3 * 0.05], 'visca state: an unchanged repeat keeps the flag of the last change');
  r = viscaState(parseVisca(seq(['81 09 04 47 FF', 'TX'], ['90 50 00 04 00 00 FF', 'RX'], ['81 09 04 47 FF', 'TX'], ['90 50 00 04 00 00 FF', 'RX'], ['81 01 04 3F 02 05 FF', 'TX'])), 1)[0];
  assert.deepEqual([[...r.changed], r.lastPreset, r.changedAt], [['lastPreset'], { op: 'recall', n: 5 }, 4 * 0.05], 'visca state: repeat not flagged, a later change is');

  // Commands with a defined outcome, and error replies.
  r = viscaState(parseVisca(seq(['81 01 04 00 02 FF', 'TX'], ['81 01 04 38 03 FF', 'TX'], ['81 01 04 3F 01 20 FF', 'TX'], ['90 60 41 FF', 'RX'])))[0];
  assert.deepEqual([r.power, r.focusMode, r.lastPreset, r.lastError], [
    { v: 'on', by: 'commanded' }, { v: 'manual', by: 'commanded' }, { op: 'set', n: 32 }, 'Command not executable',
  ], 'visca state: commanded power, focus mode, preset and an error');
  r = viscaState(parseVisca(seq(['81 01 04 00 02 FF', 'TX'], ['81 09 04 00 FF', 'TX'], ['90 50 03 FF', 'RX'], ['81 09 04 38 FF', 'TX'], ['90 50 02 FF', 'RX'], ['81 09 04 48 FF', 'TX'], ['90 50 01 02 03 04 FF', 'RX'])))[0];
  assert.deepEqual([r.power, r.focusMode, r.focus], [{ v: 'off', by: 'reported' }, { v: 'auto', by: 'reported' }, 0x1234], 'visca state: reported power, focus mode and focus');
  // Broadcast sets nothing and makes no row.
  assert.equal(viscaState(parseVisca(seq(['88 01 04 00 03 FF', 'TX']))).length, 0, 'visca state: broadcast ignored');
}

// --- pelcoState: per-address Pelco-D / Pelco-P state (src/protocol/pelcostate.ts, #73) ----------
{
  // Telegrams with computed checksums, 100 ms apart (well over the inter-telegram gap at 2400/4800).
  const dTel = (addr: number, c1: number, c2: number, d1: number, d2: number, bad = false) => {
    const v = [0xFF, addr, c1, c2, d1, d2];
    return [...v, ((v.slice(1).reduce((a, b) => a + b, 0) & 0xFF) ^ (bad ? 1 : 0))];
  };
  const pTel = (addr: number, d1: number, d2: number, d3: number, d4: number, bad = false) => {
    const v = [0xA0, addr, d1, d2, d3, d4, 0xAF];
    return [...v, v.reduce((a, b) => a ^ b, 0) ^ (bad ? 1 : 0)];
  };
  const timed = (tels: number[][], baud: number): SerialByte[] =>
    tels.flatMap((v, k) => v.map((value, i) => ({ value, line: 'A', t: k * 0.1 + (i * 10) / baud })));
  const dState = (...tels: number[][]) => pelcoState(parsePelcoD(timed(tels, 2400)));
  const pState = (...tels: number[][]) => pelcoState(parsePelcoP(timed(tels, 4800)));
  const motion = (r: PelcoAddrState) => [r.pan, r.tilt, r.zoom, r.focus, r.iris];

  // Two addresses interleaved: each keeps its own motion.
  let st = dState(dTel(1, 0, 0x02, 0x20, 0), dTel(2, 0, 0x10, 0, 0x08), dTel(1, 0, 0x20, 0, 0));
  assert.deepEqual(st.map((r) => [r.addr, r.pan.dir, r.tilt.dir, r.zoom]), [[1, null, null, 'tele'], [2, null, 'down', null]], 'pelco state: two addresses stay apart');

  // Right 0x20 + Up 0x10, then Stop: all axes idle, the stop seen.
  st = dState(dTel(1, 0, 0x0A, 0x20, 0x10));
  assert.deepEqual([st[0].pan, st[0].tilt, st[0].moving, st[0].stopSent], [{ dir: 'right', speed: 0x20 }, { dir: 'up', speed: 0x10 }, true, false], 'pelco state: move without a stop is flagged');
  st = dState(dTel(1, 0, 0x0A, 0x20, 0x10), dTel(1, 0, 0, 0, 0));
  assert.deepEqual([st[0].pan.dir, st[0].tilt.dir, st[0].moving, st[0].stopSent, st[0].last?.name], [null, null, false, true, 'Stop'], 'pelco state: stop after a move');

  // Turbo: Pelco-D 0xFF, Pelco-P 0x40 (pan only on P).
  assert.equal(dState(dTel(1, 0, 0x04, 0xFF, 0))[0].pan.speed, 'turbo', 'pelco state: D turbo pan');
  assert.equal(pState(pTel(0, 0, 0x04, 0x40, 0))[0].pan.speed, 'turbo', 'pelco state: P turbo pan');

  // Presets, aux (D only), and an extended command leaves the motion alone.
  st = dState(dTel(1, 0, 0x04, 0x10, 0), dTel(1, 0, 0x07, 0, 5));
  assert.deepEqual([st[0].preset, st[0].pan.dir], [{ op: 'goto', n: 5 }, 'left'], 'pelco state: D go to preset 5, motion kept');
  assert.deepEqual(pState(pTel(2, 0, 0x07, 0, 5))[0].preset, { op: 'goto', n: 5 }, 'pelco state: P go to preset 5');
  assert.equal(pState(pTel(0, 0, 0x07, 0, 0x21))[0].preset, null, 'pelco state: P Flip is not a preset');
  assert.deepEqual([dState(dTel(1, 0, 0x07, 0, 0x21))[0].preset, dState(dTel(1, 0, 0x07, 0, 0x22))[0].last?.name], [null, 'Zero Pan Position'], 'pelco state: D Flip / Zero Pan are not presets');
  st = dState(dTel(1, 0, 0x09, 0, 2), dTel(1, 0, 0x09, 0, 3), dTel(1, 0, 0x0B, 0, 2));
  assert.deepEqual(st[0].aux, { 2: false, 3: true }, 'pelco state: D aux set and clear');
  assert.deepEqual(pState(pTel(0, 0, 0x09, 0, 2))[0].aux, {}, 'pelco state: P 0x09 is auto scan, not aux');

  // A bad checksum changes nothing and counts against its address.
  st = dState(dTel(1, 0, 0x04, 0x10, 0), dTel(1, 0, 0, 0, 0, true), dTel(3, 0, 0x02, 0x10, 0, true));
  assert.deepEqual(st.map((r) => [r.addr, r.pan.dir, r.stopSent, r.badChecksum, r.last?.name ?? null]), [[1, 'left', false, 1, 'Left'], [3, null, null, 1, null]], 'pelco state: bad checksum counted, not applied');
  assert.equal(pState(pTel(4, 0, 0x04, 0x10, 0, true))[0].badChecksum, 1, 'pelco state: P bad XOR counted');
  // Pelco-D address 0 is no receiver.
  assert.equal(dState(dTel(0, 0, 0x04, 0x10, 0)).length, 0, 'pelco state: D address 0 ignored');

  // Pan left 0x10 + zoom tele means the same on both protocols.
  const d = dState(dTel(1, 0, 0x24, 0x10, 0))[0], pp = pState(pTel(0, 0, 0x24, 0x10, 0))[0];
  assert.deepEqual(motion(d), motion(pp), 'pelco state: D and P equivalent telegrams agree');
  assert.deepEqual(motion(d), [{ dir: 'left', speed: 0x10 }, { dir: null, speed: null }, 'tele', null, null], 'pelco state: pan left 0x10 + zoom tele');
  // Focus and iris bits sit in different bytes on D and P.
  assert.deepEqual([...motion(dState(dTel(1, 0x05, 0, 0, 0))[0]).slice(3)], ['near', 'close'], 'pelco state: D focus near + iris close');
  assert.deepEqual([...motion(pState(pTel(0, 0x06, 0, 0, 0))[0]).slice(3)], ['near', 'open'], 'pelco state: P focus near + iris open');

  // Changed: within one update only the last changed field is flagged.
  const r = pelcoState(parsePelcoD(timed([dTel(1, 0, 0x04, 0x10, 0), dTel(1, 0, 0x07, 0, 5)], 2400)), 1)[0];
  assert.deepEqual([[...r.changed], r.changedAt], [['preset'], 0.1], 'pelco state: last change flagged');
}

// --- Sony 9-pin reply check (src/protocol/sony9reply.ts): reply type and length per command --------
{
  // 38400 8O1 byte times; the controller on A, the deck on B, each reply 2 ms after its command.
  const step = 11 / 38400;
  // One telegram from hex, its sum8 appended, as timed bytes on one line.
  const sent = (hex: string, line: string, t0: number): SerialByte[] => {
    const v = hex.trim().split(/\s+/).map((h) => parseInt(h, 16));
    return [...v, v.reduce((a, b) => a + b, 0) & 0xFF].map((value, i) => ({ value, line, t: t0 + i * step }));
  };
  // Command/reply pairs 30 ms apart.
  const talk = (pairs: [string, string][]) => pairs.flatMap(([c, r], k) => {
    const cmd = sent(c, 'A', k * 0.03);
    return [...cmd, ...sent(r, 'B', k * 0.03 + cmd.length * step + 0.002)];
  });
  const check = (pairs: [string, string][]) => { const bytes = talk(pairs); return sonyReplyCheck(sonyTiming(parseSony9(bytes), bytes)); };
  const deck = (r: ReturnType<typeof check>) => r.packets.filter((p) => p.line === 'B');

  assert.equal(sent('61 0C 01', 'A', 0)[3].value, 0x6E, 'fixture: 61 0C 01 sums to 6E');
  assert.equal(sent('61 20 05', 'A', 0)[3].value, 0x86, 'fixture: 61 20 05 sums to 86');
  const clean = check([['20 01', '10 01'], ['61 20 05', '75 20 00 01 80 00 00'], ['61 0C 01', '74 04 07 56 34 12'], ['00 11', '12 11 20 E0']]);
  assert.deepEqual(clean.summary, { checked: 4, wrongType: 0, wrongLength: 0, naks: 0, nak: {} }, 'reply check: four right replies');
  assert.ok(deck(clean).every((p) => p.check === 'ok' && !p.detail.includes('wrong')), 'reply check: right replies stay ok');
  assert.equal(replyCheckLine(clean.summary), 'Replies checked 4 · 0 wrong type · 0 wrong length · NAK 0', 'replyCheckLine: clean');

  // ACK to Current Time Sense: wrong type, the ACK row turns bad.
  const ackTime = check([['61 0C 01', '10 01']]);
  const ackRow = deck(ackTime)[0];
  assert.deepEqual([ackTime.summary?.wrongType, ackTime.summary?.wrongLength], [1, 0], 'reply check: ACK to a time sense is wrong type');
  assert.equal(ackRow.check, 'bad', 'reply check: wrong reply row is bad');
  assert.equal(ackRow.err, 'expected time data (74 04 / 74 14), got ACK (10 01)', 'reply check: wrong type error');
  assert.equal(ackRow.detail, 'wrong reply type', 'reply check: mark joins the detail');

  // Status Sense for 5 bytes answered with 3: wrong length.
  const short = check([['61 20 05', '73 20 00 01 80']]);
  assert.deepEqual([short.summary?.wrongType, short.summary?.wrongLength], [0, 1], 'reply check: short status data is wrong length');
  assert.equal(deck(short)[0].err, 'expected 75 20 with 5 bytes, got 3', 'reply check: wrong length error');
  // LTC asked, Timer-1 answered.
  const timer = check([['61 0C 01', '74 00 00 00 00 00']]);
  assert.equal(timer.summary?.wrongType, 1, 'reply check: Timer-1 for LTC is wrong type');
  // LTC and its user bits asked: one 78 04 reply of 8 bytes is right; a 74 04 too.
  assert.equal(check([['61 0C 11', '78 04 00 00 00 10 00 00 00 00'], ['61 0C 11', '74 05 00 00 00 00']]).summary?.checked, 2, 'reply check: TC+UB request takes 78 04 and 74 05');
  assert.equal(check([['61 0C 11', '78 04 00 00 00 10 00 00 00 00'], ['61 0C 11', '74 05 00 00 00 00']]).summary?.wrongType, 0, 'reply check: TC+UB replies are right');
  assert.equal(check([['61 0C 01', '78 04 00 00 00 10 00 00 00 00']]).summary?.wrongLength, 1, 'reply check: 8 bytes for LTC alone is wrong length');

  // NAK with unknown command and time-out bits: counted per reason, not wrong type.
  const nak = check([['20 01', '11 12 81']]);
  assert.deepEqual(nak.summary, { checked: 1, wrongType: 0, wrongLength: 0, naks: 1, nak: { 'unknown command': 1, 'time-out': 1 } }, 'reply check: NAK reasons');
  assert.equal(deck(nak)[0].check, 'ok', 'reply check: a NAK is no wrong reply');
  // Edit controller commands (#98): Sony 9-967-242-01 pp. 5-7 list each one's return.
  const edit = check([['40 10', '10 01'], ['44 14 00 00 00 10', '10 01'], ['20 42', '10 01'], ['60 10', '74 10 07 56 34 12'], ['60 30', '71 30 53'], ['61 0A 11', '78 08 00 00 00 10 01 02 03 04'], ['61 0C 01', '70 0D']]);
  assert.deepEqual(edit.summary, { checked: 7, wrongType: 0, wrongLength: 0, naks: 0, nak: {} }, 'reply check: edit commands, 70 0D is a valid answer to a time sense');
  const editBad = check([['60 10', '10 01'], ['60 11', '74 10 00 00 00 00'], ['61 0A 01', '78 08 00 00 00 10 01 02 03 04'], ['20 41', '74 10 00 00 00 00']]).summary;
  assert.deepEqual([editBad?.wrongType, editBad?.wrongLength], [3, 1], 'reply check: wrong answers to edit commands');
  // Group 5 is not in the table: not judged, not counted.
  const unknown = check([['50 01', '10 01']]);
  assert.deepEqual([unknown.summary?.checked, deck(unknown)[0].check], [0, 'ok'], 'reply check: an unknown command is not judged');

  assert.equal(replyCheckLine({ checked: 12, wrongType: 1, wrongLength: 2, naks: 3, nak: { 'unknown command': 2, 'time-out': 1 } }),
    'Replies checked 12 · 1 wrong type · 2 wrong length · NAK 3 (unknown command x2, time-out x1)', 'replyCheckLine: faults');
  // One line only (or pasted hex): no pairs, no line.
  const alone = sent('20 01', 'A', 0);
  const single = sonyReplyCheck(sonyTiming(parseSony9(alone), alone));
  assert.deepEqual([single.summary, replyCheckLine(single.summary)], [null, ''], 'reply check: nothing without pairs');
}

// --- timed byte capture (src/protocol/capture.ts): save, open, and the timing checks offline -----
{
  const bytes: SerialByte[] = [
    { t: 0.001, value: 0x61, line: 'CH1' }, { t: 1 / 3, value: 0x20, line: 'CH1', err: 'framing' },
    { t: 0.0005, value: 0x10, line: 'CH2', err: 'parity' }, { t: 0.1 + 0.2, value: 0, line: 'CH2', err: 'break' },
    { t: 2, value: 255, line: 'paste' },
  ];
  // A scope capture CSV of a 9600 8N1 line opens as a byte stream: baud found, exact bytes.
  {
    const spb = 100, bits: number[] = [];
    for (const v of [0x55, 0x41, 0x0f, 0xa3, 0x7e]) for (const b of [1, 1, 0, ...Array.from({ length: 8 }, (_, i) => (v >> i) & 1), 1]) for (let k = 0; k < spb; k++) bits.push(b);
    const rows = bits.map((b, i) => `${i},${(i * 1e-6).toFixed(6)},0,0,${b ? 3.3 : 0},`);
    const scopeCsv = [
      '# OpenOSC CSV 1', `# timestamp_us=1,sequence=1,samples=${bits.length},ring=0,origin=0`, '# sample_rate=1000000/1,timing_verified=1,layout=0,triggered=0',
      '# ch1: enabled=1,mV_div=1000,probe=1/1,coupling=DC,calibrated=1,cal_crc=ABCD,volts_code=0.04,zero_code=0,analog_position=0',
      '# ch2: enabled=0,mV_div=500,probe=10/1,coupling=AC,calibrated=1,cal_crc=ABCD,volts_code=0.02,zero_code=0,analog_position=0',
      'index,time_seconds,ch1_code,ch2_code,ch1_volts,ch2_volts', ...rows, '',
    ].join('\r\n');
    const o = openCapture(scopeCsv, 'rec.csv');
    assert.ok(!('error' in o), 'scope csv opens');
    if (!('error' in o)) {
      assert.deepEqual([o.baud, o.streams.length, o.streams[0].bytes.map((b) => b.value)], [9600, 1, [0x55, 0x41, 0x0f, 0xa3, 0x7e]], 'scope csv: baud and bytes');
    }
    assert.ok('error' in openCapture('# OpenOSC CSV 1\r\nfoo', 'x'), 'scope csv: foreign header rejected');
  }
  const text = toCapture(bytes, { created: '2026-11-29T00:00:00.000Z', firmware: '0.21.19', protocol: 'sony9', lines: [{ name: 'CH1', baud: 38400, frame: '8O1' }, { name: 'CH2' }] });
  const back = fromCapture(text);
  assert.ok('bytes' in back, `capture: round trip opens (${'error' in back ? back.error : ''})`);
  assert.deepEqual(back.bytes, bytes, 'capture: bytes, lines and errors come back the same');
  assert.ok(back.bytes.every((b, i) => Object.is(b.t, bytes[i].t)), 'capture: times are bit-identical');
  assert.deepEqual(back.meta, { created: '2026-11-29T00:00:00.000Z', firmware: '0.21.19', protocol: 'sony9', lines: [{ name: 'CH1', baud: 38400, frame: '8O1' }, { name: 'CH2' }, { name: 'paste' }] }, 'capture: meta, a line the meta did not name added');

  // A capture from rows, for the rejections.
  const doc = (rows: unknown[], over: Record<string, unknown> = {}) =>
    JSON.stringify({ format: CAPTURE_FORMAT, version: CAPTURE_VERSION, created: '', lines: [{ name: 'CH1' }, { name: 'CH2' }], bytes: rows, ...over });
  const refused: [string, string, RegExp][] = [
    ['version 2', doc([], { version: 2 }), /version 2/],
    ['wrong format', doc([], { format: 'something-else' }), /something-else/],
    ['value 300', doc([[0, 300, 0]]), /Row 1: value 300/],
    ['unknown err', doc([[0, 1, 0], [0.1, 1, 0, 'noise']]), /Row 2: unknown error "noise"/],
    ['line index 5', doc([[0, 1, 5]]), /Row 1: line index 5/],
    ['t not finite', doc([[null, 1, 0]]), /Row 1: the time/],
    ['decreasing t', doc([[0.2, 1, 0], [0.1, 2, 1], [0.1, 3, 0]]), /Row 3: the time goes back on line CH1/],
    ['not JSON', 'hello', /not JSON/],
  ];
  for (const [what, t, msg] of refused) {
    let r: ReturnType<typeof fromCapture> | undefined;
    assert.doesNotThrow(() => { r = fromCapture(t); }, `capture: ${what} does not throw`);
    assert.ok(r && 'error' in r && r.error.length > 0, `capture: ${what} is refused`);
    assert.match((r as { error: string }).error, msg, `capture: ${what} says why`);
  }
  // Times may interleave across lines.
  assert.ok('bytes' in fromCapture(doc([[0.2, 1, 0], [0.1, 2, 1], [0.3, 3, 0]])), 'capture: lines interleave');

  // The examples: each opens; the Sony one has one late Status Data, the VISCA one is clean, the
  // DMX one splits into three packets at its BREAKs.
  const example = (name: string) => {
    const r = fromCapture(readFileSync(new URL(`../examples/${name}`, import.meta.url), 'utf8'));
    assert.ok('bytes' in r, `example ${name}: ${'error' in r ? r.error : ''}`);
    return r;
  };
  const sony = example('sony9-play-status.json');
  const sonyT = sonyTiming(parseSony9(sony.bytes), sony.bytes);
  assert.deepEqual([sonyT.summary?.late, sonyT.summary?.missing, sonyT.summary?.pairs, sonyT.note], [1, 0, 17, undefined], 'capture: the late Sony reply is found offline');
  const tc = timecodeTrack(sonyT.packets, 25, false);
  assert.deepEqual([tc.summary?.replies, tc.summary?.jumps, tc.summary?.frozen, tc.untimed], [8, 0, 0, undefined], 'capture: timecode runs one frame per 40 ms');
  const visca = example('visca-zoom.json');
  const viscaT = viscaTiming(parseVisca(visca.bytes), visca.bytes);
  assert.deepEqual([viscaTimingBad(viscaT), viscaT.cams[0]?.commands, viscaT.cams[0]?.inquiries], [false, 1, 1], 'capture: VISCA example is on time');
  // Probel: identify ranks it first; the crosspoint table holds the dump, both confirmed connects
  // and the lost one, flagged; the other examples never read as Probel.
  const probel = example('probel-connect.json');
  const probelId = identifyProtocol(probel.bytes);
  assert.deepEqual([probelId.verdict, probelId.candidates[0].id], ['ok', 'probel'], 'capture: Probel example identifies as Probel');
  assert.deepEqual(probelState(parseProbel(probel.bytes))!.map((r) => [r.dest, r.src, r.by, r.confirm, r.unconfirmed]), [
    [0, 5, 'reported', null, 0], [1, 6, 'reported', null, 0], [2, 7, 'reported', null, 0], [3, 8, 'reported', 'confirmed', 0],
    [10, 2, 'commanded', 'unconfirmed', 1], [1500, 7, 'reported', 'confirmed', 0],
  ], 'capture: Probel example state table');
  for (const name of ['sony9-play-status.json', 'visca-zoom.json', 'dmx-breaks.json']) {
    const ids = identifyProtocol(example(name).bytes).candidates.map((c) => c.id);
    assert.ok(ids[0] !== 'probel', `capture: ${name} does not identify as Probel (${ids.join(', ')})`);
  }
  const dmx = example('dmx-breaks.json');
  const dmxP = parseDmx(dmx.bytes);
  assert.deepEqual(dmxP.map((p) => p.bytes.length), [17, 17, 17], 'capture: DMX example, three packets of START + 16 slots');

  // VISCA with the Completion missing: the camera ACKs, then nothing for over 5 s.
  const noDone = fromCapture(doc([[0, 0x81, 0], [0.001, 0x01, 0], [0.002, 0x04, 0], [0.003, 0x07, 0], [0.004, 0x02, 0], [0.005, 0xFF, 0],
    [0.010, 0x90, 1], [0.011, 0x41, 1], [0.012, 0xFF, 1], [6, 0x90, 1], [6.001, 0x50, 1], [6.002, 0xFF, 1]]));
  assert.ok('bytes' in noDone);
  const noDoneT = viscaTiming(parseVisca(noDone.bytes), noDone.bytes);
  assert.ok(viscaTimingBad(noDoneT) && viscaTimingLine(noDoneT).includes('1 missing'), `capture: VISCA missing Completion reported: ${viscaTimingLine(noDoneT)}`);

  // A device decoder CSV opens as the decoder view would read it; a capture keeps its line names.
  const csvText = readFileSync(new URL('../test/fixtures/DEC00001-dmx512.csv', import.meta.url), 'utf8');
  const fromCsv = openCapture(csvText, 'DEC00001.CSV');
  assert.ok('streams' in fromCsv);
  assert.deepEqual(fromCsv, { streams: decodeStreams(parseDecodeCsv(csvText)), baud: 250_000, protocol: 'dmx', name: 'DEC00001.CSV' }, 'openCapture: a decoder CSV');
  const opened = openCapture(readFileSync(new URL('../examples/sony9-play-status.json', import.meta.url), 'utf8'), 'x.json');
  assert.ok('streams' in opened);
  assert.deepEqual([opened.streams.map((s) => s.line), opened.baud, opened.protocol], [['CH1', 'CH2'], 38400, 'sony9'], 'openCapture: real line names, baud, protocol');
  assert.ok('error' in openCapture('# format=openosc-decode-events-csv-v9\n', 'x.csv'), 'openCapture: a bad CSV is an error, not a throw');

  // What a save names. Pasted hex while live lines run at 38400: the file must not hand the pasted
  // bytes that rate on reopening (the panel gives pasted bytes none).
  const pastedBytes = [{ t: 0, value: 0x20, line: 'paste' }, { t: 0.001, value: 0x01, line: 'paste' }];
  const pastedSave = toCapture(pastedBytes, { created: '', lines: captureLines({ pasted: true, lines: ['CH1', 'CH2'], baud: 38400, frame: '8O1' }) });
  const pastedOpen = openCapture(pastedSave, 'p.json');
  assert.ok('streams' in pastedOpen);
  assert.deepEqual([pastedOpen.streams.map((s) => s.line), pastedOpen.baud], [['paste'], undefined], 'captureLines: pasted bytes reopen without the live rate');
  // No rate known (a device decoder CSV of a UART): none is written, so none is claimed.
  assert.deepEqual(captureLines({ pasted: false, lines: ['CH1'], frame: '8N1' }), [{ name: 'CH1' }], 'captureLines: no assumed baud or frame');
  assert.deepEqual(captureLines({ pasted: false, lines: ['CH1', 'CH2'], baud: 38400, frame: '8O1' }),
    [{ name: 'CH1', baud: 38400, frame: '8O1' }, { name: 'CH2', baud: 38400, frame: '8O1' }], 'captureLines: a known rate on every line');
}

// --- offline mode (src/offline.ts, examples/, #71): the shell, the one baud, the bundled examples ---
{
  // A link that is up wins over the offline choice; without one the choice decides.
  for (const [link, off, want] of [
    ['disconnected', false, 'connect'], ['disconnected', true, 'offline'],
    ['connecting', false, 'connect'], ['connecting', true, 'offline'],
    ['connected', false, 'live'], ['connected', true, 'live'],
    ['switching', false, 'live'], ['switching', true, 'live'],
  ] as const) {
    assert.equal(shellFor(link, off), want, `shellFor(${link}, ${off})`);
  }
  assert.equal(offlineTabs('disconnected', true), 'protocol', 'offlineTabs: the offline shell is the Protocol panel only');
  assert.deepEqual(offlineTabs('disconnected', false), [], 'offlineTabs: the connect screen shows no tab');
  const live = offlineTabs('connected', true);
  assert.ok(Array.isArray(live) && ['dmm', 'scope', 'gen', 'bode', 'decode', 'files'].every((m) => live.includes(m as never)), 'offlineTabs: connected shows every instrument');

  // Pasted hex never takes the live lines' rate; a capture's rate wins while one is open.
  assert.equal(captureFirmware('connected', '0.21.19'), '0.21.19', 'captureFirmware: live save notes the firmware');
  for (const link of ['disconnected', 'connecting', 'switching'] as const) assert.equal(captureFirmware(link, '0.21.19'), undefined, `captureFirmware: ${link} (stale *IDN?) -> no firmware`);
  assert.equal(hexBaud({ pasted: true, liveBaud: 38400 }), undefined, 'hexBaud: pasted, no capture -> interpret default, not live 38400');
  assert.equal(hexBaud({ pasted: true, liveBaud: 38400, protoDefault: 9600 }), 9600, 'hexBaud: pasted, no capture -> protocol default');
  assert.equal(hexBaud({ pasted: true, captureBaud: 9600, liveBaud: 38400 }), 9600, 'hexBaud: pasted with a capture -> capture baud');
  assert.equal(hexBaud({ pasted: false, captureBaud: 9600, liveBaud: 38400 }), 9600, 'hexBaud: streams with a capture -> capture baud');
  assert.equal(hexBaud({ pasted: false, liveBaud: 38400, protoDefault: 9600 }), 38400, 'hexBaud: live streams -> live baud');
  // Pasted hex carries frame numbers, not times: every byte of a `|` group shares one t and the
  // groups count up, so no line rate is a real gap for it. Hence no live rate, at any rate.
  const sonyHex = parseHex('20 01 21 | 10 01 11');
  assert.ok('bytes' in sonyHex);
  assert.deepEqual(sonyHex.bytes.map((b) => b.t), [0, 0, 0, 1, 1, 1], 'parseHex: pasted bytes are timed by frame, not by wire');
  for (const liveBaud of [9600, 31250, 38400, 250000]) assert.equal(hexBaud({ pasted: true, liveBaud }), undefined, `hexBaud: pasted ignores live ${liveBaud}`);

  // Every bundled example opens as the panel opens it (src/examples.ts uses import.meta.glob, which
  // node lacks: read the same files here) and holds bytes.
  const dir = new URL('../examples/', import.meta.url);
  const names = readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
  assert.ok(names.length >= 3, 'examples: the bundled captures are there');
  for (const name of names) {
    const c = openCapture(readFileSync(new URL(name, dir), 'utf8'), name);
    assert.ok(!('error' in c), `example ${name}: ${'error' in c ? c.error : ''}`);
    assert.ok(c.streams.reduce((n, s) => n + s.bytes.length, 0) > 0, `example ${name}: holds bytes`);
    assert.ok(PROTOCOLS.some((p) => p.id === c.protocol), `example ${name}: names a panel decoder`);
  }
  // Identify regression (#125): in every example the file's own protocol ranks first, and every
  // decoder's packets survive JSON.
  for (const name of names) {
    const c = openCapture(readFileSync(new URL(name, dir), 'utf8'), name);
    if ('error' in c || !c.protocol) continue;
    const bytes = c.streams.flatMap((x) => x.bytes).sort((x, y) => x.t - y.t);
    const top = identifyProtocol(bytes, c.baud).candidates[0];
    assert.equal(top?.id, c.protocol, `example ${name}: identify ranks ${c.protocol} first (got ${top?.id})`);
    const packets = interpret(c.protocol as ProtoId, bytes, c.baud);
    assert.deepEqual(JSON.parse(JSON.stringify(packets)), packets, `example ${name}: packets are JSON-serialisable`);
  }
}

// --- Panasonic PTZ (src/protocol/panaptz.ts, panaptzstate.ts, panaptztiming.ts, #118): Convertible
// Protocol Ver3.05 framing, both command groups, reply pairing and the per-line state -----------
{
  const BT = 10 / 9600;
  const asc = (s: string) => [...s].map((c) => c.charCodeAt(0));
  const pt = (s: string) => [...asc(s), 0x0D];
  const cam = (s: string) => [0x02, ...asc(s), 0x03];
  const on = (v: number[], line: string, t0: number): SerialByte[] => v.map((value, i) => ({ t: t0 + i * BT, value, line }));
  // Telegrams 150 ms apart in the given order, each on its line.
  const seq = (...tels: [number[], string][]) => tels.flatMap(([v, line], k) => on(v, line, k * 0.15));
  const only = (v: number[]) => { const ps = parsePanaPtz(on(v, 'A', 0)); assert.equal(ps.length, 1, asc.toString()); return ps[0]; };
  const row = (p: { kind: string; name: string; detail: string; check: string; err?: string }) => [p.kind, p.name, p.detail, p.check, p.err];

  assert.deepEqual(PANAPTZ_LINE, { baud: 9600, frame: '8N1' }, 'panaptz: 9600 8N1 (Convertible Protocol p. 1/29)');
  assert.ok(PROTOCOLS.some((p) => p.id === 'panaptz' && p.defaultBaud === 9600), 'panaptz: in PROTOCOLS');

  // Every P/T command group and its reply.
  const cases: [string, string, string][] = [
    ['#O1', 'Power', '#O · power on'], ['#Of', 'Power', '#O · standby'], ['#O', 'Power Inquiry', '#O'],
    ['p1', 'Power', 'p · power on'], ['p0', 'Power', 'p · standby'], ['p3', 'Power', 'p · starting'],
    ['#P25', 'Pan Speed', '#P · left 25/49'], ['#P50', 'Pan Speed', '#P · stop'], ['pS99', 'Pan Speed', 'pS · right 49/49'],
    ['#T60', 'Tilt Speed', '#T · up 10/49'], ['tS50', 'Tilt Speed', 'tS · stop'],
    ['#PTS7550', 'Pan-Tilt Speed', '#PTS · pan right 25/49 · tilt stop'], ['#PTS5050', 'Pan-Tilt Speed', '#PTS · stop'], ['pTS5001', 'Pan-Tilt Speed', 'pTS · pan stop · tilt down 49/49'],
    ['#Z50', 'Zoom Speed', '#Z · stop'], ['#Z99', 'Zoom Speed', '#Z · tele 49/49'], ['zS01', 'Zoom Speed', 'zS · wide 49/49'],
    ['#F50', 'Focus Speed', '#F · stop'], ['fS70', 'Focus Speed', 'fS · far 20/49'],
    ['#I50', 'Iris', '#I · iris 50/99'], ['iC99', 'Iris', 'iC · iris 99/99'],
    ['#AXZ800', 'Zoom Position', '#AXZ · 800h'], ['#AXZ555', 'Zoom Position', '#AXZ · 555h (wide)'], ['#AXZ', 'Zoom Position Inquiry', '#AXZ'], ['axzFFF', 'Zoom Position', 'axz · FFFh (tele)'],
    ['#AXF', 'Focus Position Inquiry', '#AXF'], ['axf9A0', 'Focus Position', 'axf · 9A0h'], ['#AXI6C0', 'Iris Position', '#AXI · 6C0h'],
    ['#APC80008000', 'Pan-Tilt Absolute', '#APC · pan 8000h (center) · tilt 8000h (center)'], ['#APC', 'Pan-Tilt Absolute Inquiry', '#APC'],
    ['aPC8A5C7D20', 'Pan-Tilt Absolute', 'aPC · pan 8A5Ch · tilt 7D20h'],
    ['#APS80008000002', 'Pan-Tilt Absolute w/ Speed', '#APS · pan 8000h (center) · tilt 8000h (center) · preset speed 1/30 · FAST'],
    ['#R00', 'Preset Recall', '#R · preset 1'], ['#R99', 'Preset Recall', '#R · preset 100'], ['#M04', 'Preset Store', '#M · preset 5'], ['s04', 'Preset', 's · preset 5'], ['q04', 'Preset Reached', 'q · preset 5'],
    ['#DA1', 'Red Tally', '#DA · on'], ['dA0', 'Red Tally', 'dA · off'],
    ['#GZ', 'Zoom Position Inquiry', '#GZ'], ['gz800', 'Zoom Position', 'gz · 800h'], ['gz---', 'Zoom Position', 'gz · standby'], ['gi6C01', 'Iris Position', 'gi · 6C0h · auto iris'],
  ];
  for (const [text, name, detail] of cases) {
    const p = only(pt(text));
    assert.deepEqual([p.name, p.detail, p.check, p.kind === (text.startsWith('#') ? 'command' : 'reply')], [name, detail, 'none', true], `panaptz: ${text}`);
  }

  // Camera commands in STX … ETX; the camera's ACK then its reply. A reply on the other line than
  // the command reads as a reply even without the ACK.
  const camPs = parsePanaPtz(seq([cam('QID'), 'TX'], [[0x06, ...cam('OID:AW-UE150')], 'RX'], [cam('QLR'), 'TX'], [cam('OLR:1'), 'RX'], [cam('TLG:1'), 'TX']));
  assert.deepEqual(camPs.map((p) => [p.kind, p.name, p.detail, p.check]), [
    ['command', 'Model Inquiry', 'QID', 'none'], ['ack', 'ACK', 'camera accepted the command', 'none'], ['reply', 'Model', 'OID · AW-UE150', 'none'],
    ['command', 'Red Tally Inquiry', 'QLR', 'none'], ['reply', 'Red Tally', 'OLR · on', 'none'], ['command', 'Green Tally', 'TLG · on', 'none'],
  ], 'panaptz: camera group, ACK and replies');
  // One shared half-duplex pair: the ACK before it makes OGU:38 a reply, without one it is a command.
  const shared = parsePanaPtz(seq([cam('QGU'), 'L'], [[0x06, ...cam('OGU:38')], 'L'], [cam('OGU:3A'), 'L']));
  assert.deepEqual(shared.map((p) => p.kind), ['command', 'ack', 'reply', 'command'], 'panaptz: shared line, direction from the ACK');

  // Out of range: hex positions below 555h, speed 00, preset speed past 1Dh; non-hex is not #AXZ.
  assert.deepEqual(row(only(pt('#AXZ554'))), ['command', 'Zoom Position', '#AXZ · position 554h out of range 555h..FFFh', 'bad', 'position 554h out of range 555h..FFFh'], 'panaptz: #AXZ below 555h is bad');
  assert.equal(only(pt('#AXI000')).check, 'bad', 'panaptz: #AXI 000h is bad');
  assert.deepEqual([only(pt('#P00')).err, only(pt('#PTS5000')).err, only(pt('#Z00')).check], ['speed 00 out of range 01..99', 'speed 00 out of range 01..99', 'bad'], 'panaptz: speed 00 is bad');
  assert.equal(only(pt('#APS800080001E2')).err, 'preset speed 1Eh out of range 00h..1Dh', 'panaptz: #APS preset speed past 1Dh');
  assert.equal(only(pt('#APS80008000001')).err, 'speed table 1 not one of 0, 2', 'panaptz: #APS speed table 1 (MID is #RPS only)');
  assert.deepEqual(row(only(pt('#AXZ8G0'))), ['unknown', 'Unknown', '#AXZ8G0', 'none', undefined], 'panaptz: non-hex #AXZ data is no #AXZ');
  assert.deepEqual(row(only(pt('#APC8000800'))), ['unknown', 'Unknown', '#APC8000800', 'none', undefined], 'panaptz: #APC with 7 hex digits');

  // Errors: both spellings (serial P/T eR, camera and IP spec ER).
  assert.deepEqual([only(pt('eR3:AXZ')).name, only(pt('ER1:XYZ')).name, only(cam('ER2:XSF')).name, only(cam('ER2:XSF')).kind], ['eR3 Out of range', 'ER1 Unsupported', 'ER2 System busy', 'error'], 'panaptz: error replies');

  // Framing errors: a byte outside 20h..7Eh, no terminator, STX without ETX; unknown ASCII is unknown.
  assert.deepEqual(row(only([...asc('#P5'), 0x85, 0x0D])), ['unknown', 'Unknown', '', 'bad', 'non-printable byte 0x85 at byte 4'], 'panaptz: non-printable byte');
  assert.deepEqual(row(only(asc('#PTS5050'))), ['unknown', 'Unknown', '#PTS5050', 'bad', 'no CR terminator'], 'panaptz: missing CR');
  assert.deepEqual(row(only([0x02, ...asc('QID')])), ['unknown', 'Unknown', 'QID', 'bad', 'no ETX terminator'], 'panaptz: missing ETX');
  assert.deepEqual(row(only(pt('hello world'))), ['unknown', 'Unknown', 'hello world', 'none', undefined], 'panaptz: plain ASCII is unknown');
  // Two commands back to back in one telegram split on their CRs.
  assert.deepEqual(parsePanaPtz(on([...pt('#P60'), ...pt('#T40')], 'A', 0)).map((p) => p.name), ['Pan Speed', 'Tilt Speed'], 'panaptz: split on CR');

  // Timing: reply time per command; a required reply that does not come is missing, an unanswered
  // P/T control command is allowed; ER3 goes to the command it names; the last command is pending.
  const timed = (...tels: [number[], string, number][]) => tels.flatMap(([v, line, t]) => on(v, line, t));
  const bs = timed(
    [pt('#PTS7550'), 'TX', 0], [pt('pTS7550'), 'RX', 0.015],
    [pt('#GZ'), 'TX', 0.150],
    [pt('#P60'), 'TX', 0.300],
    [pt('#AXZ800'), 'TX', 0.450], [pt('#R02'), 'TX', 0.470], [pt('eR3:AXZ'), 'RX', 0.490], [pt('s02'), 'RX', 0.510],
    [cam('QID'), 'TX', 0.700], [[0x06], 'RX', 0.708], [cam('OID:AW-HE40'), 'RX', 0.720],
    [cam('QSV'), 'TX', 0.900],
    [pt('#GF'), 'TX', 1.100],
  );
  const tm = panaPtzTiming(parsePanaPtz(bs), bs);
  const det = (name: string, k = 0) => tm.packets.filter((p) => p.name === name)[k]?.detail;
  const end = (v: number[], t: number) => ((t + v.length * BT) * 1000);
  assert.deepEqual([tm.summary?.commands, tm.summary?.answered, tm.summary?.missing, tm.summary?.silent, tm.summary?.pending, tm.summary?.errors],
    [8, 4, 2, 1, 1, { 'ER3 Out of range': 1 }], `panaptz timing: summary ${panaTimingLine(tm)}`);
  assert.equal(det('Pan-Tilt Speed'), `#PTS · pan right 25/49 · tilt stop · reply ${(15 - end(pt('#PTS7550'), 0)).toFixed(1)} ms`, 'panaptz timing: reply time from the command end');
  assert.match(det('Zoom Position Inquiry')!, / · no reply$/, 'panaptz timing: #GZ unanswered within the limit is missing (not at the capture end)');
  assert.match(det('Pan Speed')!, / · no reply$/, 'panaptz timing: #P60 without reply is marked');
  assert.match(det('Zoom Position')!, /error ER3 Out of range/, 'panaptz timing: ER3 paired with #AXZ');
  assert.match(det('Preset Recall')!, /reply \d+\.\d ms$/, 'panaptz timing: s02 paired with #R02 after the error');
  assert.match(det('Model Inquiry')!, /ACK \d+\.\d ms · reply \d+\.\d ms$/, 'panaptz timing: camera ACK and reply');
  assert.match(det('Software Version Inquiry')!, /no ACK$/, 'panaptz timing: camera command without ACK is missing');
  assert.match(det('Focus Position Inquiry')!, /pending$/, 'panaptz timing: last command is pending, not missing');
  assert.ok(panaTimingBad(tm) && PANAPTZ_REPLY_S === 0.13, 'panaptz timing: red, limit 130 ms');
  // Errors pair by group too: ER1 for a camera command, eR2 for the waiting P/T command.
  const errs = timed([cam('XSF:1'), 'TX', 0], [[0x06, ...cam('ER2:XSF')], 'RX', 0.010], [pt('#DA1'), 'TX', 0.2], [pt('eR1:DA'), 'RX', 0.21]);
  const et = panaPtzTiming(parsePanaPtz(errs), errs);
  assert.deepEqual([et.summary?.answered, et.summary?.missing, et.summary?.errors], [2, 0, { 'ER2 System busy': 1, 'ER1 Unsupported': 1 }], 'panaptz timing: errors pair with their commands');
  assert.equal(panaPtzTiming(parsePanaPtz(on(pt('#O1'), 'TX', 0)), on(pt('#O1'), 'TX', 0)).note, "No camera replies captured: decode the camera's TX line too.", 'panaptz timing: one direction only');

  // The example: every reply on time, one ER3; state after it; Identify ranks Panasonic PTZ first.
  const ex = fromCapture(readFileSync(new URL('../examples/panasonic-ptz.json', import.meta.url), 'utf8'));
  assert.ok('bytes' in ex);
  const exP = parsePanaPtz(ex.bytes), exT = panaPtzTiming(exP, ex.bytes);
  assert.deepEqual([exT.summary?.commands, exT.summary?.answered, exT.summary?.missing, exT.summary?.errors, exP.every((p) => p.check === 'none')],
    [8, 8, 0, { 'ER3 Out of range': 1 }, true], `panaptz example: timing (${panaTimingLine(exT)})`);
  const st = panaPtzState(exP);
  assert.deepEqual(st.map((r) => [r.line, r.model, r.power, r.zoom, r.panTilt, r.panSpeed, r.tiltSpeed, r.lastPreset, r.lastError]), [[
    'CH1', 'AW-HE130', { v: 'on', by: 'reported' }, { v: 0x800, by: 'commanded' }, { v: { pan: 0x8A5C, tilt: 0x7D20 }, by: 'reported' },
    { v: 50, by: 'reported' }, { v: 50, by: 'reported' }, { op: 'recall', n: 5 }, 'ER3 Out of range (OGU)',
  ]], 'panaptz example: state row');
  const exId = identifyProtocol(ex.bytes, 9600);
  assert.deepEqual([exId.verdict, exId.candidates[0].id], ['ok', 'panaptz'], 'panaptz example: Identify ranks it first');

  // State details: a zoom query reports, a target echo is commanded; tally both ways; a preset reached.
  const st2 = panaPtzState(parsePanaPtz(seq(
    [pt('#AXZ'), 'TX'], [pt('axz9A0'), 'RX'], [pt('#DA1'), 'TX'], [pt('#M07'), 'TX'], [pt('q03'), 'RX'], [cam('TLG:1'), 'TX'], [pt('#APC80008000'), 'TX'], [pt('#O0'), 'TX'],
  )))[0];
  assert.deepEqual([st2.line, st2.zoom, st2.tallyRed, st2.tallyGreen, st2.lastPreset, st2.panTilt, st2.power],
    ['TX', { v: 0x9A0, by: 'reported' }, { v: true, by: 'commanded' }, { v: true, by: 'commanded' }, { op: 'reached', n: 4 }, { v: { pan: 0x8000, tilt: 0x8000 }, by: 'commanded' }, { v: 'standby', by: 'commanded' }],
    'panaptz state: reported, commanded and notified values');
  // A changed value is flagged, an unchanged repeat is not (window of one update).
  const poll = panaPtzState(parsePanaPtz(seq([pt('#GZ'), 'TX'], [pt('gz600'), 'RX'], [pt('#GZ'), 'TX'], [pt('gz700'), 'RX'], [pt('#GZ'), 'TX'], [pt('gz700'), 'RX'])), 1)[0];
  assert.deepEqual([poll.zoom, [...poll.changed], poll.changedAt], [{ v: 0x700, by: 'reported' }, ['zoom'], 3 * 0.15], 'panaptz state: repeat keeps the flag of the last change');

  // Identify: TSL, plain ASCII and VISCA must not read as Panasonic PTZ.
  // TSL 3.1 display messages (address byte 80h + n, control, 16 ASCII characters) and TSL 5.0
  // packets, a second apart, as in the identify fixtures above.
  const apart = (tels: number[][]) => tels.flatMap((v, k) => on(v, 'A', k));
  const tsl31 = apart(Array.from({ length: 4 }, (_, k) => [0x81 + (k % 2), 0x03 - 2 * (k % 2), ...asc(`CAM ${1 + (k % 2)}`.padEnd(16))]));
  const tsl5 = apart(Array(3).fill([0xFE, 0x02, 0x0C, 0, 0, 0, 0, 0, 0x01, 0, 0xC9, 0, 0x02, 0, 0x41, 0x42]));
  const hello = on(Array(6).fill(asc('hello world\r\n')).flat(), 'A', 0);
  const ptzText = on(Array(4).fill(pt('PRESET 1 READY')).flat(), 'A', 0);
  // VISCA Pan-tiltDrive (81 01 06 01 …): its 06h byte reads as a Panasonic ACK on its own, the rest
  // of each telegram as rejected bytes, so the score stays 0.
  const visca = apart(Array(4).fill([0x81, 0x01, 0x06, 0x01, 0x18, 0x14, 0x03, 0x01, 0xFF]));
  for (const [name, bytes] of [['TSL 3.1/4.0', tsl31], ['TSL 5.0', tsl5], ['hello world', hello], ['upper-case text', ptzText], ['VISCA', visca]] as const) {
    const r = identifyProtocol(bytes);
    assert.ok(r.verdict === 'not-enough' || r.candidates[0].id !== 'panaptz', `panaptz identify: ${name} is not Panasonic PTZ (${r.candidates[0].id} ${r.candidates[0].score})`);
    assert.equal(r.candidates.find((c) => c.id === 'panaptz')?.score, 0, `panaptz identify: ${name} scores 0 as Panasonic PTZ`);
  }

  // interpret() through pasted hex, as the panel and the MCP interpret tool call it.
  const hexIn = parseHex(`${hexOf(pt('#PTS7550'))} | ${hexOf(pt('pTS7550'))}`);
  assert.ok('bytes' in hexIn);
  assert.deepEqual(interpret('panaptz', hexIn.bytes).map((p) => [p.proto, p.name, p.check]), [['panaptz', 'Pan-Tilt Speed', 'none'], ['panaptz', 'Pan-Tilt Speed', 'none']], 'panaptz: interpret via parseHex');
  assert.equal(presetForProtocol('panaptz')?.label, 'Panasonic PTZ (RS-422, 9600 8N1)', 'panaptz: decoder preset');
}

// --- remote panel (src/panel.ts, #7): SYST:KEY commands, confirms, shortcuts, mirror pacing ----------
{
  assert.equal(keyCommand('F1', false), 'SYST:KEY F1', 'keyCommand: short press uses the default 100 ms hold');
  assert.equal(keyCommand('F1', true), 'SYST:KEY F1,1500', 'keyCommand: long press past HoldMs (1 s)');
  assert.equal(keyCommand('AUTO', true), 'SYST:KEY AUTO,2200', 'keyCommand: AUTO long past LongHoldMs (2 s)');
  assert.equal(keyCommand('REL', true), 'SYST:KEY REL,2200', 'keyCommand: REL long past LongHoldMs (2 s)');
  assert.equal(keyCommand('UP', false, 30), 'SYST:KEY UP,30', 'keyCommand: KeyMinMs accepted');
  assert.equal(keyCommand('UP', false, 10000), 'SYST:KEY UP,10000', 'keyCommand: KeyMaxMs accepted');
  for (const ms of [29, 10001, 0, 150.5, NaN]) assert.throws(() => keyCommand('F2', true, ms), RangeError, `keyCommand: ${ms} ms rejected`);

  assert.equal(needsConfirm('REL', holdMs('REL', false)), null, 'needsConfirm: REL short press');
  assert.equal(needsConfirm('REL', 100), null, 'needsConfirm: REL 100 ms');
  assert.match(needsConfirm('REL', 1000) ?? '', /power the device off/, 'needsConfirm: REL 1 s may power off');
  assert.match(needsConfirm('REL', 1500) ?? '', /power the device off/, 'needsConfirm: REL 1.5 s may power off');
  assert.match(needsConfirm('MODE', 100) ?? '', /reconnect USB/, 'needsConfirm: MODE may reconnect');
  assert.match(needsConfirm('REL', holdMs('REL', true)) ?? '', /powers the device off/, 'needsConfirm: REL long always powers off');
  assert.doesNotMatch(needsConfirm('REL', 1500) ?? '', /powers the device off/, 'needsConfirm: REL 1.5 s only can');
  assert.equal(needsConfirm('F1', 1500), null, 'needsConfirm: F1 long');
  assert.equal(needsConfirm('AUTO', 2200), null, 'needsConfirm: AUTO long');

  const ev = (key: string, code: string, more: Partial<Parameters<typeof keyForEvent>[0]> = {}) => keyForEvent({ key, code, shiftKey: false, inInput: false, ...more });
  assert.deepEqual(ev('F1', 'F1'), { key: 'F1', long: false }, 'keyForEvent: F1');
  assert.deepEqual(ev('ArrowUp', 'ArrowUp'), { key: 'UP', long: false }, 'keyForEvent: ArrowUp');
  assert.deepEqual(ev('ArrowUp', 'ArrowUp', { shiftKey: true }), { key: 'UP', long: true }, 'keyForEvent: Shift+ArrowUp is long');
  assert.deepEqual(ev('M', 'KeyM', { shiftKey: true }), { key: 'MENU', long: true }, 'keyForEvent: Shift+M by code');
  assert.deepEqual([ev('h', 'KeyH')?.key, ev('a', 'KeyA')?.key, ev('ArrowLeft', 'ArrowLeft')?.key], ['HOLD', 'AUTO', 'LEFT'], 'keyForEvent: H, A, ArrowLeft');
  assert.equal(ev('F1', 'F1', { inInput: true }), null, 'keyForEvent: typed into a field');
  assert.equal(ev('ArrowUp', 'ArrowUp', { inInput: true, shiftKey: true }), null, 'keyForEvent: Shift+arrow in a field');
  assert.equal(ev('a', 'KeyA', { metaKey: true }), null, 'keyForEvent: Cmd+A stays the app\'s');
  assert.equal(ev('F1', 'F1', { repeat: true }), null, 'keyForEvent: auto-repeat presses nothing');
  assert.equal(ev('x', 'KeyX'), null, 'keyForEvent: unmapped key');
  assert.equal(ev('Enter', 'Enter'), null, 'keyForEvent: Enter unmapped');
  const mapped = ['F1', 'F2', 'F3', 'F4', 'F5', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'r', 'R', 'KeyR', 'o', 'KeyO', 'Escape', 'Delete']
    .flatMap((k) => [ev(k, k)?.key, ev(k, k, { shiftKey: true })?.key]);
  assert.ok(!mapped.includes('REL') && !mapped.includes('MODE'), 'keyForEvent: never REL or MODE');
  assert.ok(PANEL_KEYS.every((k) => (k.id === 'REL' || k.id === 'MODE') === (k.shortcut === null)), 'PANEL_KEYS: only REL and MODE lack a shortcut');
  assert.equal(PANEL_KEYS.length, 13, 'PANEL_KEYS: the 13 keys SYST:KEY knows');

  assert.equal(mirrorDelay(10, false), 1000, 'mirrorDelay: 1 s floor');
  assert.equal(mirrorDelay(400, false), 1600, 'mirrorDelay: 4x a slow fetch');
  assert.equal(mirrorDelay(100, true), 2000, 'mirrorDelay: 2 s floor while the scope is live');
  assert.equal(mirrorDelay(800, true), 3200, 'mirrorDelay: 4x the fetch over the scope floor');
  assert.equal(mirrorDelay(NaN, false), 1000, 'mirrorDelay: unknown fetch time');
  assert.equal(keyTimeout(100, 10), 15000, 'keyTimeout: *OPC? may wait KeyMaxMs + 2 s while a key is injected');
  assert.equal(keyTimeout(2200, 10), 15000, 'keyTimeout: a long press within the device deadline');
  assert.equal(keyTimeout(100, 200000), 205000, 'keyTimeout: a slow sweep (20 s/div) extends the deadline');
  assert.equal(keyTimeout(100, NaN), 15000, 'keyTimeout: unknown sweep');
  assert.ok(keyTimeout(holdMs('AUTO', false), 0) > 12000, 'keyTimeout: AUTO starting Auto Setup is not cut at 3 s');
  assert.equal(fwHas('0.21.14', 'panelKeys'), false, 'fwHas: no SYST:KEY on 0.21.14');
  assert.equal(fwHas('0.21.15', 'panelKeys'), true, 'fwHas: SYST:KEY from 0.21.15');
  assert.equal(fwHas('0.21.19', 'panelKeys'), true, 'fwHas: SYST:KEY on 0.21.19');
}

// --- Charge: the meter's rule (firmware dmm/charge.hpp): trapezoid between valid readings ≤ 2 s apart ---
{
  const r = new Recording();
  r.push(0, 1); r.push(1, 1); r.push(2, 3);
  near(r.coulombs, 3, 1e-12, 'trapezoid: 1 A·s + 2 A·s');
  r.push(5, 3);
  near(r.coulombs, 3, 1e-12, 'a 3 s step adds nothing');
  r.push(5.5, NaN); r.push(6, 3);
  near(r.coulombs, 3, 1e-12, 'a gap breaks both intervals next to it');
  r.push(7, 3, false);
  near(r.coulombs, 3, 1e-12, 'joins = false (REL / HOLD) adds nothing');
  r.push(8, 1);
  near(r.coulombs, 3, 1e-12, 'a REL / HOLD reading ends the run: the next one starts a new one');
  r.push(9, 1);
  near(r.coulombs, 4, 1e-12, 'and joins the one after it');
  const copy = new Recording();
  copy.load([r.chunk(0)]);
  near(copy.coulombs, 9, 1e-12, 'a restored copy joins every pair, REL / HOLD included (flags are not saved)');
  // Firmware ChargeCounter::observe on the same input (independent review): REL / HOLD unlink both sides.
  const run = (pts: [number, number, boolean?][]) => { const x = new Recording(); for (const [t, v, j] of pts) x.push(t, v, j); return x.coulombs; };
  near(run([[0, 1], [1, 0.2, false], [2, 0.2, false], [3, 1], [4, 1]]), 1, 1e-12, 'REL stretch: only the run after it counts');
  near(run([[0, 2], [1, 2, false], [2, 2]]), 0, 1e-12, 'one HOLD reading breaks both intervals');
  near(run([[10, 1], [5, 1], [6, 1]]), 1, 1e-12, 'a clock step back skips that interval only');
  near(run([[0, 1], [2, 1], [4.0001, 1]]), 2, 1e-12, 'exactly 2 s joins, a hair over does not');
  near(run([[0, -1], [1, 1]]), 0, 1e-12, 'a sign change through zero integrates to the mean');
  r.clear();
  assert.equal(r.coulombs, 0, 'clear resets the charge');
  for (const [ah, text] of [
    [0.0012346, '1 mAh'], [0.0004, '0 mAh'], [-0.0004, '0 mAh'], [0.0005474, '1 mAh'], [-0.0216, '-22 mAh'], [0.5, '500 mAh'],
    [0.9994, '999 mAh'], [0.9996, '1.000 Ah'], [0.0005, '1 mAh'], [-0.0005, '-1 mAh'], [0.9995, '1.000 Ah'], [-0.9995, '-1.000 Ah'], [-1.5, '-1.500 Ah'], [0, '0 mAh'], [12.3456, '12.346 Ah'], [1234.5678, '1234.568 Ah'],
  ] as const) {
    assert.equal(fmtCharge(ah), text, `fmtCharge(${ah})`);
  }
  // dB levels as the spec gives them, 2 decimals; null where no level exists.
  for (const [v, type, ref, text] of [
    [1, 'dBm50', null, '13.01'], [1, 'dBm600', null, '2.22'], [1, 'dBu', null, '2.22'], [1, 'dBV', null, '0.00'],
    [0.1, 'dBV', null, '-20.00'], [0.7071, 'dBrel', 1, '-3.01'], [0.5, 'dBrel', 1, '-6.02'],
  ] as const) {
    assert.equal(dbLevel(v, type, ref)?.toFixed(2), text, `dbLevel(${v}, ${type}, ${ref})`);
  }
  for (const [v, type, ref] of [[0, 'dBV', null], [-0.1, 'dBV', null], [NaN, 'dBV', null], [null, 'dBV', null], [1, 'dBrel', null], [1, 'dBrel', 0]] as const) {
    assert.equal(dbLevel(v, type, ref), null, `no level: dbLevel(${v}, ${type}, ${ref})`);
  }
  // Elapsed (a session) and lap times: whole seconds, days past 24 h; laps in tenths under a minute.
  for (const [s, tenths, text] of [
    [125, false, '2:05'], [5400, false, '1:30:00'], [2 * 86400 + 3 * 3600 + 15 * 60 + 14, false, '2 d 03:15:14'], [0, false, '0:00'],
    [4.2, true, '4.2 s'], [75, true, '1:15'], [911, true, '15:11'], [59.96, true, '1:00'], [-3, false, '0:00'], [86399.6, false, '1 d 00:00:00'],
  ] as const) {
    assert.equal(fmtDuration(s, tenths), text, `fmtDuration(${s}, ${tenths})`);
  }
}

// --- hazard: 60 V DC / 30 V AC rms, or OL on the top V range; never on other functions ---------------
for (const [func, v, over, top, want] of [
  ['VDC', -75, false, false, '60 V DC'], ['VAC', 230, false, false, '30 V AC rms'], ['VDC', 60, false, false, null],
  ['VDC', 12, false, false, null], ['VAC', 24, false, false, null], ['VDC', null, true, true, '60 V DC'],
  ['VAC', null, true, true, '30 V AC rms'], ['VDC', null, true, false, null], ['MVDC', 0.2, false, false, null],
  ['ADC', 100, false, false, null], ['RES', 1e6, false, false, null], ['MVAC', null, true, true, null],
] as const) {
  const got = hazard(func, v, over, top);
  if (want === null) assert.equal(got, null, `hazard(${func}, ${v}, ${over}, ${top})`);
  else assert.ok(got?.includes(want), `hazard(${func}, ${v}, ${over}, ${top}) names ${want}: ${got}`);
}
// The meter's Voltage warning settings (0.23 level): its thresholds and on/off; shows at the threshold and clears
// below 95 % of it, as the meter; OL on the top range warns even with the meter's warning off.
{
  const meter = { on: true, dc: 24, ac: 30 };
  assert.ok(hazard('VDC', 30, false, false, meter)?.includes('24 V DC'), 'a threshold set on the meter');
  assert.ok(hazard('VDC', 24, false, false, meter)?.includes('24 V DC'), 'at the threshold, as the meter');
  assert.equal(hazard('VAC', 230, false, false, { ...meter, on: false }), null, 'warning off on the meter');
  assert.ok(hazard('VAC', null, true, true, { ...meter, on: false })?.includes('30 V AC rms'), 'OL on the top range still warns');
  const at60 = { on: true, dc: 60, ac: 30 };
  assert.equal(hazard('VDC', 58, false, false, at60), null, '58 V does not start the warning');
  assert.ok(hazard('VDC', 58, false, false, at60, true), 'a shown warning holds at 58 V');
  assert.ok(hazard('VDC', -57, false, false, at60, true), '…and at 57 V');
  assert.equal(hazard('VDC', 56.9, false, false, at60, true), null, '…and goes below 57 V');
  assert.equal(hazard('VDC', 59.9, false, false, null, true), null, 'pre-0.23: no hold, 60 V DC fixed');
}

// --- thermocouples the app converts: NIST ITS-90 table values (SRD 60), junction compensation, limits ---
for (const [type, c, mv] of [['J', 100, 5.269], ['T', 100, 4.279], ['E', 100, 6.319], ['N', 100, 2.774], ['R', 100, 0.647], ['S', 100, 0.646], ['B', 1000, 4.834], ['J', -100, -4.633], ['T', -100, -3.379], ['E', 900, 68.787], ['N', 1200, 43.846], ['R', 1700, 20.222], ['S', 1500, 15.582], ['J', 1000, 57.953]] as const) {
  near(tcEmf(type, c), mv, 0.0006, `type ${type} at ${c} °C`);
  // The table rounds to 1 µV: its inverse is good to 0.6 µV over the sensitivity (type R: ~6 µV/°C at 100 °C).
  const perC = (tcEmf(type, c + 1) - tcEmf(type, c - 1)) / 2;
  near(tcCelsius(type, mv / 1000, 0) ?? NaN, c, 0.0006 / perC, `type ${type} ${mv} mV inverts`);
  near(tcCelsius(type, tcEmf(type, c) / 1000, 0) ?? NaN, c, 0.01, `type ${type} ${c} °C round trip`);
}
near(tcCelsius('T', (tcEmf('T', 100) - tcEmf('T', 25)) / 1000, 25) ?? NaN, 100, 0.01, 'type T with the junction at 25 °C');
near(tcCelsius('J', (tcEmf('J', -50) - tcEmf('J', 22.4)) / 1000, 22.4) ?? NaN, -50, 0.01, 'type J below the junction');
for (const [type, volts, junction, what] of [
  ['B', tcEmf('B', 100) / 1000, 25, 'type B below 250 °C'], ['J', 0.1, 25, 'type J above 1200 °C'], ['T', 0.03, 0, 'type T above 400 °C'],
  ['R', -0.001, 25, 'type R below −50 °C'], ['J', NaN, 25, 'no reading'],
] as const) {
  assert.equal(tcCelsius(type, volts, junction), null, what);
}

// ---------------------------------------------------------------- agent tools (MCP, #91)
{
  // The catalog: one definition, served as is by electron/mcp-server.cjs.
  const names = CATALOG.map((t) => t.name);
  assert.equal(new Set(names).size, names.length, 'MCP catalog: tool names are unique');
  for (const t of CATALOG) {
    assert.match(t.name, /^[a-z][a-z0-9_]*$/, `MCP catalog: ${t.name} is snake_case`);
    assert.ok(t.description.length > 20, `MCP catalog: ${t.name} has a description`);
    assert.equal(t.inputSchema.type, 'object', `MCP catalog: ${t.name} takes an object`);
    assert.equal(t.inputSchema.additionalProperties, false, `MCP catalog: ${t.name} refuses extra arguments`);
    for (const r of t.inputSchema.required ?? []) assert.ok(r in t.inputSchema.properties, `MCP catalog: ${t.name} requires a declared ${r}`);
    for (const [k, p] of Object.entries(t.inputSchema.properties)) assert.ok(p.description, `MCP catalog: ${t.name}.${k} is described`);
    assert.equal(t.annotations.readOnlyHint, !isWrite(t.name, { action: 'set', command: 'RUN' }), `MCP catalog: ${t.name} readOnlyHint matches isWrite`);
  }
  for (const n of ['identify', 'set_mode', 'dmm_read', 'dmm_configure', 'dmm_log', 'scope_settings', 'scope_capture', 'scope_measure', 'screenshot', 'files_list', 'files_get', 'press_key', 'decoder_results', 'decoder_setup', 'interpret', 'generator_set', 'scpi']) {
    assert.ok(names.includes(n), `MCP catalog: has ${n}`);
  }
  assert.ok(CATALOG.find((t) => t.name === 'dmm_log')!._meta!['lz-openosc-desk/timeoutS'] > 600, 'MCP catalog: dmm_log outlasts its 600 s maximum');

  const err = (name: string, args: unknown) => { const r = validate(name, args); return 'error' in r ? r.error : null; };
  assert.equal(err('nope', {}), 'Unknown tool: nope', 'validate: unknown tool');
  assert.equal(err('identify', undefined), null, 'validate: no arguments for a tool without any');
  assert.equal(err('identify', { x: 1 }), 'unknown argument: x', 'validate: extra argument');
  assert.equal(err('identify', [1]), 'arguments must be an object', 'validate: an array');
  assert.equal(err('identify', 'x'), 'arguments must be an object', 'validate: a string');
  assert.equal(err('set_mode', {}), 'missing argument: mode', 'validate: missing required');
  assert.equal(err('set_mode', { mode: 3 }), 'mode must be a string', 'validate: wrong type');
  assert.equal(err('set_mode', { mode: 'gen' }), 'mode must be one of dmm, scope', 'validate: outside the enum');
  assert.equal(err('set_mode', { mode: 'dmm' }), null, 'validate: set_mode dmm');
  assert.equal(err('dmm_log', { count: 1.5 }), 'count must be an integer', 'validate: integer');
  assert.equal(err('dmm_log', { count: 0 }), 'count must be at least 1', 'validate: minimum');
  assert.equal(err('dmm_log', { count: 10001 }), 'count must be at most 10000', 'validate: maximum');
  assert.equal(err('dmm_log', { count: NaN }), 'count must be an integer', 'validate: NaN is no number');
  assert.equal(err('dmm_log', {}), 'give either count or duration_s', 'validate: dmm_log needs one limit');
  assert.equal(err('dmm_log', { count: 5, duration_s: 2 }), 'give either count or duration_s', 'validate: dmm_log not both');
  assert.equal(err('dmm_log', { duration_s: 2 }), null, 'validate: dmm_log by duration');
  assert.equal(err('scpi', { command: '*IDN?', allow_write: 'yes' }), 'allow_write must be a boolean', 'validate: boolean');
  assert.equal(err('files_get', { folder: 'LOGS', name: 'x'.repeat(129) }), 'name is longer than 128 characters', 'validate: maxLength');
  assert.equal(err('dmm_configure', {}), 'nothing to configure', 'validate: dmm_configure with nothing');
  assert.equal(err('dmm_configure', { auto: true, range_max: 2.5 }), 'auto:true and range_max exclude each other', 'validate: auto and a range');
  assert.equal(err('generator_set', { confirm: true }), 'nothing to set', 'validate: generator_set with only confirm');
  assert.equal(err('scope_settings', { action: 'set', channel: 3 }), 'channel must be one of 1, 2', 'validate: numeric enum');

  // Raw SCPI: queries free, writes with allow_write, the denylist always.
  const scpi = (c: string, w = false) => { const r = scpiAllowed(c, w); return 'error' in r ? r.error : r.query ? 'query' : 'write'; };
  assert.equal(scpi('*IDN?'), 'query', 'scpiAllowed: a query');
  assert.equal(scpi('tim:scal?'), 'query', 'scpiAllowed: a lower-case query');
  assert.equal(scpi('TIM:SCAL 0.001'), 'TIM:SCAL 0.001 changes the device: call again with allow_write:true', 'scpiAllowed: a write needs allow_write');
  assert.equal(scpi('TIM:SCAL 0.001', true), 'write', 'scpiAllowed: a write with allow_write');
  assert.equal(scpi('*CLS;TIM:SCAL?'), '*CLS;TIM:SCAL? changes the device: call again with allow_write:true', 'scpiAllowed: a write before a query is a write');
  assert.equal(scpi('TIM:SCAL?;CHAN1:SCAL?'), 'one query per call', 'scpiAllowed: two queries');
  assert.equal(scpi('*IDN?\nSYST:REC'), 'one command per call: no line breaks', 'scpiAllowed: a line break');
  assert.equal(scpi('*IDN?\r'), 'one command per call: no line breaks', 'scpiAllowed: a carriage return');
  assert.equal(scpi('  '), 'empty command', 'scpiAllowed: blank');
  assert.equal(scpi('SYST:MODE?'), 'query', 'scpiAllowed: SYST:MODE? reads');
  assert.equal(scpi('OUTP?'), 'query', 'scpiAllowed: OUTP? reads');
  assert.equal(scpi('CAP?'), 'query', 'scpiAllowed: CAP is not CAL');
  assert.equal(scpi('MMEM:CAT? "LOGS",0'), 'query', 'scpiAllowed: MMEM:CAT? is not MMEM:DEL');
  assert.equal(scpi('SYST:REM ON', true), 'write', 'scpiAllowed: SYST:REM is not SYST:REC');
  // Every denylist entry, short and long, any case, behind a colon and hidden after ';', with allow_write.
  const DENIED: [string, string][] = [
    ['MMEM:DEL "LOGS/A.CSV"', 'MMEMORY:DELETE "LOGS/A.CSV"'], ['MMEM:UPL "LOGS/A.CSV"', 'MMEMORY:UPLOAD "LOGS/A.CSV"'],
    ['SYST:REC', 'SYSTEM:RECOVERY'], ['SYST:CAL:FACT?', 'SYSTEM:CALIBRATION:FACTORY?'], ['SYST:CAL:FACT:FORM', 'SYSTEM:CALIBRATION:FACTORY:FORMAT'],
    ['CAL', 'CALIBRATION'], ['SYST:FIRM', 'SYSTEM:FIRMWARE'], ['SYST:UPD', 'SYSTEM:UPDATE'], ['*RST', '*rst'],
    ['SYST:MODE DMM', 'SYSTEM:MODE DMM'], ['SYST:KEY REL,2200', 'SYSTEM:KEY REL,2200'], ['OUTP ON', 'OUTPUT ON'], ['OUTP:STAR REST', 'OUTPUT:STARTUP RESTORE'],
  ];
  for (const [short, long] of DENIED) {
    for (const c of [short, long, short.toLowerCase(), long.toLowerCase(), `:${short}`, `*CLS;${short}`, `*CLS; ${long.toLowerCase()}`, `TIM:SCAL?;${short}`]) {
      assert.match(scpi(c, true), /^refused: /, `scpiAllowed: ${c} is refused`);
    }
  }
  // The firmware parser carries the path across ';' (scpi/parser.cpp): a short part after one resolves
  // under the previous header, so it is checked with that path too.
  for (const c of ['SYST:REM?;KEY REL,3000', 'SYST:REM ON;MODE DMM', 'MMEM:CAT? "LOGS",0;DEL "LOGS/A.CSV"', 'SYST:VERS?;REC', 'SYST:REM ON;CAL:FACT?', 'SOUR:FUNC SIN;:OUTP ON']) {
    assert.match(scpi(c, true), /^refused: /, `scpiAllowed: ${c} is refused (inherited path)`);
  }
  assert.deepEqual(scpiParts('SYST:REM?;KEY REL;:TIM:SCAL?;*CLS;OFFS 0').map((p) => p.header), ['SYST:REM', 'SYST:KEY', 'TIM:SCAL', '*CLS', 'TIM:OFFS'], 'scpiParts: path inheritance, root colon and common commands');
  // A '?' in the argument does not make a query, and ';' inside quotes does not split.
  assert.match(scpi('SYST:KEY REL,3000?', true), /^refused: /, 'scpiAllowed: SYST:KEY with a ? in its argument is a write');
  assert.equal(scpi('MMEM:DATA? "LOGS/A;B.CSV"'), 'query', 'scpiAllowed: a quoted ; stays in the argument');
  assert.equal(scpi('TIM:SCAL 0.001;OFFS 0', true), 'write', 'scpiAllowed: an inherited harmless write');
  assert.equal(isWrite('scpi', { command: 'SYST:KEY F1,3000?' }), true, 'isWrite: a ? in the argument is still a write');

  assert.deepEqual(['scope_settings', 'scope_settings', 'scpi', 'scpi', 'set_mode', 'dmm_read', 'interpret'].map((n, i) => isWrite(n, [{ action: 'get' }, { action: 'set' }, { command: '*IDN?' }, { command: 'RUN' }, { mode: 'dmm' }, {}, {}][i])),
    [false, true, false, true, true, false, false], 'isWrite: reads and writes');
  assert.match(writesBlocked(true) ?? '', /blocked/, 'writesBlocked: locked');
  assert.equal(writesBlocked(false), null, 'writesBlocked: unlocked');

  // The generator: output on only with confirm, nothing while locked.
  assert.match(generatorGate({ freq_hz: 1000 }, true) ?? '', /blocked/, 'generatorGate: locked blocks a frequency change');
  assert.match(generatorGate({ output: true, confirm: true }, true) ?? '', /blocked/, 'generatorGate: locked blocks even a confirmed output');
  assert.match(generatorGate({ output: true }, false) ?? '', /confirm:true/, 'generatorGate: output on needs confirm');
  assert.match(generatorGate({ output: true, confirm: false }, false) ?? '', /confirm:true/, 'generatorGate: confirm false is no confirm');
  assert.equal(generatorGate({ output: true, confirm: true }, false), null, 'generatorGate: confirmed output on');
  assert.equal(generatorGate({ output: false }, false), null, 'generatorGate: output off needs no confirm');
  assert.equal(generatorGate({ shape: 'SQU', freq_hz: 50 }, false), null, 'generatorGate: settings without output');

  // Panel keys, gated like the remote panel (src/panel.ts).
  const key = (a: Record<string, unknown>, fw = '0.21.19', locked = false) => { const r = pressKeyGate(a, openoscCaps('ZT703S', fw), locked); return 'error' in r ? r.error : r.cmd; };
  assert.equal(key({ key: 'F1' }), 'SYST:KEY F1', 'pressKeyGate: F1');
  assert.equal(key({ key: 'F1', long: true }), 'SYST:KEY F1,1500', 'pressKeyGate: F1 long');
  assert.equal(key({ key: 'REL' }), 'SYST:KEY REL', 'pressKeyGate: a short REL');
  assert.match(key({ key: 'REL', long: true, confirm: true }), /refused/, 'pressKeyGate: a long REL is refused, confirm or not');
  assert.match(key({ key: 'MODE' }), /confirm:true/, 'pressKeyGate: MODE needs confirm');
  assert.equal(key({ key: 'MODE', confirm: true }), 'SYST:KEY MODE', 'pressKeyGate: MODE confirmed');
  assert.match(key({ key: 'F1' }, '0.21.14'), /0\.21\.15/, 'pressKeyGate: no SYST:KEY before 0.21.15');
  assert.match(key({ key: 'F1' }, '0.21.19', true), /blocked/, 'pressKeyGate: locked');

  // Scope settings in seconds and volts, snapped to the firmware's steps.
  const s0 = useDev.getState().scope, st0 = useDev.getState().scopeStatus;
  const ed = (a: Record<string, unknown>, fw = '0.21.19') => scopeEdit(s0, { action: 'set', ...a }, openoscCaps('ZT703S', fw));
  const e1 = ed({ timebase_s: 1.1e-3 });
  assert.ok(!('error' in e1) && scopeView(e1.scope, st0, openoscCaps('ZT703S', '0.21.19')).timebase_s === 1e-3, 'scopeEdit: 1.1 ms/div snaps to 1 ms');
  assert.deepEqual('error' in e1 ? [] : e1.notes, ['timebase 0.0011 s snapped to 0.001 s'], 'scopeEdit: the snap is reported');
  const e2 = ed({ channel: 2, probe: 10, vdiv_v: 0.5, coupling: 'AC', channel_on: true });
  assert.ok(!('error' in e2), 'scopeEdit: a channel edit');
  if (!('error' in e2)) {
    assert.deepEqual([e2.scope.ch[1].vdivMv, e2.scope.ch[1].probe, e2.scope.ch[1].coup, e2.scope.ch[1].on], [50, 10, 'AC', true], 'scopeEdit: 0.5 V/div on a 10:1 probe is 50 mV at the input');
    assert.deepEqual(e2.scope.ch[0], s0.ch[0], 'scopeEdit: the other channel stays');
    assert.equal(scopeView(e2.scope, st0, openoscCaps('ZT703S', '0.21.19')).channels[1].vdiv_v, 0.5, 'scopeView: V/div at the probe tip');
  }
  const e3 = ed({ vdiv_v: 0.3 });
  assert.deepEqual('error' in e3 ? [] : [e3.scope.ch[0].vdivMv, e3.notes[0]], [200, 'CH1 V/div 0.3 V snapped to 0.2 V'], 'scopeEdit: 0.3 V/div snaps to the nearest step');
  assert.deepEqual(ed({ trigger_type: 'RUNT' }, '0.21.14'), { error: 'Pulse, Runt and Rise/fall triggers: Needs OpenOSC 0.21.19 or newer' }, 'scopeEdit: qualified triggers need 0.21.19');
  const e4 = ed({ trigger_type: 'PULS', trigger_source: 2, trigger_level_v: 1.5, sweep: 'NORM', trigger_pos_pct: 20 });
  assert.deepEqual('error' in e4 ? null : [e4.scope.trig.type, e4.scope.trig.src, e4.scope.trig.level, e4.scope.sweep, e4.scope.trig.pos], ['PULS', 2, 1.5, 'NORM', 20], 'scopeEdit: trigger settings');
  assert.deepEqual(ed({ vdiv_v: 0 }), { error: 'vdiv_v must be above 0' }, 'scopeEdit: zero V/div');

  assert.equal(rangeIndex([0.25, 2.5, 25, 250, 1000], 2.5), 1, 'rangeIndex: exact');
  assert.equal(rangeIndex([0.25, 2.5, 25, 250, 1000], 30), 2, 'rangeIndex: nearest on a log scale');
  assert.equal(rangeIndex([], 2.5), null, 'rangeIndex: none listed');

  // A capture: summary numbers and min/max points that keep a one-sample spike.
  const n = 100_000, v = new Float32Array(n);
  for (let i = 0; i < n; i++) v[i] = Math.sin(i / 100);
  v[54321] = 5;
  const fr: Frame = { ch: 1, seq: 1, xinc: 1e-6, xorig: -0.05, volts: v };
  const sum = frameSummary(fr, 1000);
  assert.deepEqual([sum.channel, sum.samples, sum.sample_rate, sum.max_v], [2, n, 1e6, 5], 'frameSummary: channel, count, rate, max');
  assert.ok('points' in sum && sum.points.v.length <= 1000 && sum.points.v.length > 900, 'frameSummary: at most the asked points');
  assert.ok('points' in sum && sum.points.v.includes(5), 'frameSummary: the spike survives decimation');
  assert.ok(!('points' in frameSummary(fr, 0)), 'frameSummary: 0 points is the summary only');
  const few = downsample({ ...fr, volts: Float32Array.from([1, 2, 3]) }, 10);
  assert.deepEqual([few.v, few.t.map((t) => +t.toFixed(7))], [[1, 2, 3], [-0.05, -0.049999, -0.049998]], 'downsample: a short record comes whole');

  const ls = logStats([{ t: 0, v: 1 }, { t: 1, v: null }, { t: 2, v: 3 }]);
  assert.deepEqual([ls.n, ls.valid, ls.overload_or_blank, ls.mean, ls.min, ls.max, ls.std], [3, 2, 1, 2, 1, 3, 1], 'logStats: OL counts as a sample, not a value');
  assert.ok(Number.isNaN(logStats([]).mean), 'logStats: nothing logged');
  assert.deepEqual([logDone({ count: 3 }, 2, 99), logDone({ count: 3 }, 3, 0), logDone({ duration_s: 5 }, 100, 4.9), logDone({ duration_s: 5 }, 0, 5)], [false, true, false, true], 'logDone: count or time');
  const bytes = Uint8Array.from({ length: 70000 }, (_, i) => (i * 7) & 255);
  assert.equal(toBase64(bytes), Buffer.from(bytes).toString('base64'), 'toBase64: over one 32 kB slice');

  // The log the panel shows: newest first, capped.
  let log: AgentLogEntry[] = [];
  for (let i = 0; i < LOG_MAX + 20; i++) log = withEntry(log, { at: i, tool: 'identify', args: {}, sent: [] });
  assert.deepEqual([log.length, log[0].at, log.at(-1)!.at], [LOG_MAX, LOG_MAX + 19, 20], 'withEntry: newest first, at most LOG_MAX');
  assert.deepEqual([agentActive(0, 1000), agentActive(1000, 1000 + SEEN_MS - 1), agentActive(1000, 1000 + SEEN_MS)], [false, true, false], 'agentActive: within the last minute');
}

// ---------------------------------------------------------------- agent tools, phase 2 (#101, #111)
{
  const names = CATALOG.map((t) => t.name);
  for (const n of ['fft', 'analyses', 'decode_uart', 'open_capture']) {
    const t = CATALOG.find((x) => x.name === n);
    assert.ok(t && t.annotations.readOnlyHint && !isWrite(n, {}), `MCP catalog: ${n} is a read`);
  }
  for (const n of ['fft', 'analyses', 'decode_uart']) assert.equal(CATALOG.find((t) => t.name === n)!._meta!['lz-openosc-desk/timeoutS'], 90, `MCP catalog: ${n} waits for a record fetch`);
  assert.ok(names.includes('open_capture') && !CATALOG.find((t) => t.name === 'open_capture')!._meta, 'MCP catalog: open_capture needs no device timeout');

  const err = (name: string, args: unknown) => { const r = validate(name, args); return 'error' in r ? r.error : null; };
  assert.equal(err('fft', { channel: 1 }), null, 'validate: fft with defaults');
  assert.equal(err('fft', { channel: 3 }), 'channel must be one of 1, 2', 'validate: fft channel 3');
  assert.equal(err('fft', { channel: 1, window: 'KAISER' }), 'window must be one of RECT, HANN, HAMM, BLACK', 'validate: fft window outside the enum');
  assert.equal(err('fft', { channel: 1, peaks: 0 }), 'peaks must be at least 1', 'validate: fft peaks 0');
  assert.equal(err('fft', { channel: 1, points: 2001 }), 'points must be at most 2000', 'validate: fft points');
  assert.equal(err('analyses', { channel: 1 }), 'missing argument: kind', 'validate: analyses needs a kind');
  assert.equal(err('analyses', { channel: 2, kind: 'thd' }), 'kind must be one of harmonics, ripple, ltc', 'validate: analyses kind');
  assert.equal(err('analyses', { channel: 2, kind: 'harmonics', n: 21 }), 'n must be at most 20', 'validate: analyses n');
  assert.equal(err('decode_uart', {}), null, 'validate: decode_uart with defaults');
  assert.equal(err('decode_uart', { baud: 38400 }), null, 'validate: a standard baud');
  assert.equal(err('decode_uart', { baud: 'auto' }), null, 'validate: auto baud');
  assert.match(err('decode_uart', { baud: 1234 }) ?? '', /^baud must be one of auto, 300, /, 'validate: baud 1234');
  assert.match(err('decode_uart', { baud: '9600' }) ?? '', /^baud must be one of/, 'validate: baud as a string');
  assert.equal(err('decode_uart', { bits: 10 }), 'bits must be at most 9', 'validate: data bits');
  assert.equal(err('decode_uart', { parity: 'E' }), 'parity must be one of none, even, odd', 'validate: parity words');
  assert.equal(err('decode_uart', { interpret: 'modbus' })?.startsWith('interpret must be one of sony9'), true, 'validate: interpret from PROTOCOLS');
  assert.equal(err('open_capture', {}), 'missing argument: path', 'validate: open_capture needs a path');
  assert.equal(err('open_capture', { path: '/x.json', text: 'x' }), 'unknown argument: text', 'validate: an agent cannot pass text');
  // What the renderer receives once main has read the file.
  const call = (args: unknown) => { const r = validateCall('open_capture', args); return 'error' in r ? r.error : null; };
  assert.equal(call({ text: '{}', name: 'a.json', protocol: 'visca' }), null, 'validateCall: open_capture as forwarded');
  assert.equal(call({ path: '/a.json' }), 'missing argument: text', 'validateCall: a path never reaches the renderer');
  assert.equal(validateCall('fft', { channel: 3 }).hasOwnProperty('error'), true, 'validateCall: other tools as validate');
  assert.deepEqual(logArgs('open_capture', { text: 'x'.repeat(5000), name: 'a.json' }), { text: '<5000 chars>', name: 'a.json' }, 'logArgs: the agent log keeps the length, not the file');
  assert.deepEqual(logArgs('interpret', { hex: 'ff' }), { hex: 'ff' }, 'logArgs: other tools as sent');
  assert.equal(logArgs('open_capture', null), null, 'logArgs: no arguments');

  // identify (#111): store defaults are not a device.
  type Ident = Parameters<typeof identifyResult>[0];
  const zt703: Ident = { link: 'connected', caps: openoscCaps('ZT703S', '0.21.19'), profile: 'DS1052', mode: 'scope', remote: true, idn: { model: 'DS1052', serial: 'S1', fw: '0.21.19' } };
  const on = identifyResult(zt703, true, 'ZOYI,DS1052,S1,0.21.19');
  assert.deepEqual(Object.keys(on), ['link', 'idn', 'model', 'serial', 'firmware', 'profile', 'instrument', 'view', 'remote', 'features'], 'identifyResult: the connected shape');
  assert.deepEqual([on.model, on.serial, on.firmware, on.profile, on.instrument, on.idn], ['ZT703S', 'S1', '0.21.19', 'DS1052', 'scope', 'ZOYI,DS1052,S1,0.21.19'], 'identifyResult: a connected ZT703S scope');
  assert.deepEqual(on.features, { dacCap: true, desktop: true, panelKeys: true, qualTrig: true, v022: false, v023: false, rcDec: false, cal: false, mean: false, buzz: false, loop: false }, 'identifyResult: features of 0.21.19');
  const zt706 = identifyResult({ ...zt703, caps: openoscCaps('ZT706S', '0.21.9'), profile: 'XDM1041', mode: 'dmm', idn: { model: 'XDM1041', serial: 'S2', fw: '0.21.9' } }, true, null);
  assert.deepEqual([zt706.model, zt706.profile, zt706.instrument, zt706.view, zt706.features?.panelKeys, zt706.features?.desktop], ['ZT706S', 'XDM1041', 'dmm', 'dmm', false, true], 'identifyResult: a connected ZT706S meter');
  const off = identifyResult({ ...zt703, link: 'disconnected', idn: null }, false, null);
  assert.deepEqual([off.model, off.profile, off.instrument, off.serial, off.firmware, off.features, off.idn], [null, null, null, null, null, null, null], 'identifyResult: disconnected is all null');
  assert.ok(!('last_seen' in off) && off.hint === 'Connect the device in the app (Connect button) first.', 'identifyResult: no last_seen without an earlier session, and the hint');
  const after = identifyResult({ ...zt703, link: 'disconnected' }, false, null);
  assert.deepEqual('last_seen' in after ? after.last_seen : null, { model: 'ZT703S', serial: 'S1', firmware: '0.21.19' }, 'identifyResult: last_seen from the earlier session');
  assert.equal(after.model, null, 'identifyResult: last_seen is not the model');
  const sw = identifyResult({ ...zt703, link: 'switching' }, false, null);
  assert.deepEqual([sw.link, sw.model, sw.profile], ['switching', null, null], 'identifyResult: switching gives nulls');
  assert.match(sw.hint ?? '', /switching/, 'identifyResult: switching says so');

  // topPeaks: both tones of a two-tone spectrum, one per window lobe.
  const amp = new Float32Array(200);
  for (let k = 1; k < 200; k++) amp[k] = 0.001 + Math.exp(-((k - 50) ** 2) / 4) + 0.1 * Math.exp(-((k - 120) ** 2) / 4);
  amp[54] = 0.3; // a side peak inside the first lobe
  const tp = topPeaks(amp, 10, 3, 6);
  assert.deepEqual(tp.slice(0, 2).map((p) => Math.round(p.hz)), [500, 1200], 'topPeaks: both tones, strongest first');
  assert.ok(tp.every((p) => Math.abs(p.hz - 540) > 15), 'topPeaks: a side peak 4 bins off is within the separation');
  assert.equal(topPeaks(amp, 10, 3, 1).some((p) => Math.round(p.hz / 10) === 54), true, 'topPeaks: without separation the side peak counts');
  assert.ok(Math.abs(tp[0].amp - 1.001) < 0.01, 'topPeaks: the level of a peak');

  // fft: a 1 kHz and a 5 kHz tone, 20 ms at 1 MSa/s.
  const two = frame(0, 20000, 1e-6, (t) => Math.sin(2 * Math.PI * 1000 * t) + 0.1 * Math.sin(2 * Math.PI * 5000 * t));
  const fv = fftView(two, { win: 'HANN', span: 'AUTO', vdiv: 0.5, peaks: 2, points: 300 });
  assert.ok(!('error' in fv), 'fftView: a two-tone record');
  if (!('error' in fv)) {
    assert.ok('hz' in fv.peak && Math.abs(fv.peak.hz - 1000) < 5 && Math.abs(fv.peak.dbv - -3.01) < 0.2, `fftView: the main peak 1 kHz at -3 dBV (${JSON.stringify(fv.peak)})`);
    assert.deepEqual(fv.peaks.map((p) => Math.round(p.hz / 100) * 100), [1000, 5000], 'fftView: the top peaks');
    assert.ok(Math.abs(fv.peaks[1].dbv - -23.01) < 0.5, 'fftView: the second tone 20 dB down');
    assert.ok(fv.spectrum && fv.spectrum.hz.length <= 300 && fv.spectrum.hz.at(-1)! <= fv.span_hz, 'fftView: at most the asked columns, inside the span');
    assert.equal(Math.max(...fv.spectrum!.dbv), fv.spectrum!.dbv[fv.spectrum!.hz.findIndex((h) => Math.abs(h - 1000) < 60)], 'fftView: the peak survives the columns');
    assert.deepEqual([fv.res_hz, fv.span_hz], [50, 50000], 'fftView: resolution and auto span');
    assert.ok(fv.notes.length === 0, `fftView: no warnings on a clean record (${fv.notes.join(' ')})`);
  }
  const tiny = fftView(frame(0, 32, 1e-6, () => 0), { win: 'HANN', span: 'FULL', vdiv: 1, peaks: 5, points: 0 });
  assert.match('error' in tiny ? tiny.error : '', /Too few samples/, 'fftView: too few samples');
  const small = fftView(frame(0, 4000, 1e-6, (t) => 0.01 * Math.sin(2 * Math.PI * 1000 * t)), { win: 'RECT', span: 'FULL', vdiv: 1, peaks: 1, points: 0 });
  assert.ok(!('error' in small) && small.notes.some((n) => /Signal small/.test(n)) && small.notes.some((n) => /Rect window/.test(n)) && small.spectrum === undefined, 'fftView: the panel notes as text, and no spectrum for points 0');
  const cols = spectrumColumns({ amp: Float32Array.from([9, 1, 2, 7, 3, 1]), binHz: 1, resHz: 1, topHz: 6 }, 5, 2);
  assert.deepEqual(cols.hz, [3, 4], 'spectrumColumns: the highest bin per column, DC left out');

  // analyses: a 1 kHz sine with 1 % third harmonic, shaped as plain JSON.
  const sine3 = frame(0, 50000, 1e-6, (t) => Math.sin(2 * Math.PI * 1000 * t) + 0.01 * Math.sin(2 * Math.PI * 3000 * t));
  const hv = harmonicsView(harmonicTable(sine3, 'BLACK', 10)!);
  assert.ok(Math.abs(hv.fundamental_hz - 1000) < 1 && Math.abs(hv.thd_pct! - 1) < 0.05, `harmonicsView: THD of 1 % (${hv.thd_pct})`);
  assert.ok(Math.abs(hv.harmonics[2].dbc! - -40) < 0.5 && hv.harmonics[0].dbc === 0, 'harmonicsView: the third harmonic at -40 dBc');
  const typed = (v: unknown): boolean => ArrayBuffer.isView(v) || (typeof v === 'object' && v !== null && Object.values(v).some(typed));
  const rv = rippleView(ripple(frame(0, 20000, 1e-6, (t) => 5 + 0.05 * Math.sin(2 * Math.PI * 1000 * t)), 1, false), false);
  const lv = ltcView(decodeLtc(sine3));
  for (const [what, v] of [['harmonics', hv], ['ripple', rv], ['ltc', lv]] as const) {
    assert.ok(!typed(v) && JSON.stringify(JSON.parse(JSON.stringify(v))) === JSON.stringify(v), `${what} view: JSON without typed arrays`);
  }
  assert.ok(Math.abs(rv.mean_v! - 5) < 1e-3 && Math.abs(rv.dominant_hz! - 1000) < 5 && rv.notes[0] === RIPPLE_AC_HINT, 'rippleView: mean, dominant frequency and the AC hint text');
  assert.equal(rippleView(ripple(sine3, 1, true), true).mean_v, null, 'rippleView: no mean when AC coupled');
  assert.equal(lv.note, LTC_NOTE['no-signal'], 'ltcView: the note as the panel words it (a sine has too few transitions)');
  assert.equal(harmonicsView({ ...harmonicTable(sine3)!, notes: ['clipped'] }).notes[0], HARMONIC_NOTE.clipped, 'harmonicsView: notes from the shared table');
  const many = { frames: Array.from({ length: 130 }, (_, i) => ({ t: i, tc: '00:00:00:00', drop: false, color: false, userBits: '00000000', ok: i !== 3, cont: i !== 70 })), note: null, samplesPerCell: 20, bitRate: 2000, fps: 25, fpsLabel: '25', direction: 'forward' as const };
  const lc = ltcView(many);
  assert.deepEqual([lc.frames_total, lc.frames.length, lc.frames[50].t, lc.omitted, lc.bad_frames, lc.continuity_errors], [130, 100, 80, 30, 1, 1], 'ltcView: first and last 50 frames, the counts over all');
  assert.ok(!('omitted' in ltcView({ ...many, frames: many.frames.slice(0, 100) })), 'ltcView: 100 frames come whole');

  // decode_uart: the arguments as the decoder's settings.
  assert.deepEqual(uartCfgFromArgs({}, 9600), { baud: 9600, bits: 8, parity: 'N', stop: 1, inverted: false }, 'uartCfgFromArgs: 8N1 idle high by default');
  assert.deepEqual(['none', 'even', 'odd'].map((parity) => uartCfgFromArgs({ parity }, 1).parity), ['N', 'E', 'O'], 'uartCfgFromArgs: parity');
  assert.deepEqual(uartCfgFromArgs({ bits: 7, stop: 2, inverted: true }, 38400), { baud: 38400, bits: 7, parity: 'N', stop: 2, inverted: true }, 'uartCfgFromArgs: bits, stop and polarity');
  const sq = Float32Array.from([0, 0, 5, 5, 5, 0]);
  assert.equal(lineLevel(sq, {}), null, 'lineLevel: Auto without arguments');
  assert.deepEqual(lineLevel(sq, { threshold_v: 1 }), { threshold: 1, hysteresis: 0.5 }, 'lineLevel: the hysteresis from the swing');
  assert.deepEqual(lineLevel(sq, { hysteresis_v: 0.2 }), { threshold: 2.5, hysteresis: 0.2 }, 'lineLevel: the threshold from the swing');
  // A VISCA command at 9600 8N1, decoded from a synthetic line and read as VISCA.
  const cmd = [0x81, 0x01, 0x04, 0x00, 0x02, 0xff], baud = 9600, dt = 1e-6, spb = 1 / (baud * dt);
  const bits = [1, 1, ...cmd.flatMap((b) => [0, ...Array.from({ length: 8 }, (_, i) => (b >> i) & 1), 1, 1]), 1, 1];
  const wire = Float32Array.from({ length: Math.ceil(bits.length * spb) }, (_, i) => 3.3 * bits[Math.floor(i / spb)]);
  const line = decodeLine({ line: 'CH1', volts: wire, dt }, uartCfgFromArgs({}, baud), lineLevel(wire, {}));
  const view = lineView(line, 8, 4);
  assert.deepEqual([view.bytes_total, view.bytes.map((b) => b.hex), view.errors], [6, ['81', '01', '04', '00'], { framing: 0, parity: 0, break: 0 }], 'lineView: bytes as hex, capped');
  const idle = { line: 'CH1', volts: new Float32Array(wire.length).fill(3.3), dt };
  assert.deepEqual(uartBaud({}, [idle, { ...line, line: 'CH2', volts: wire, dt }]), { baud: 9600, measured: 9602, measured_on: 'CH2' }, 'uartBaud: auto skips an idle first line');
  assert.match((uartBaud({}, [idle]) as { error: string }).error, /too few edges on CH1/, 'uartBaud: an idle line alone');
  assert.deepEqual(uartBaud({ baud: 38400 }, [idle]), { baud: 38400 }, 'uartBaud: a given rate');
  const pk = packetsView(interpret('visca', line.bytes, baud), 10);
  assert.deepEqual([pk.total, pk.packets[0].bytes, pk.packets[0].check, typeof pk.packets[0].t], [1, '81 01 04 00 02 ff', 'ok', 'number'], 'packetsView: the telegram');

  // open_capture: a capture written by toCapture, read back on the bridge side.
  const reply = [0x90, 0x41, 0xff].map((value, i) => ({ t: 0.01 + i * 0.001, value, line: 'CH2' }));
  const capBytes = [...line.bytes, ...reply];
  const text = toCapture(capBytes, { created: '2026-11-29T00:00:00.000Z', firmware: '0.21.19', protocol: 'visca', lines: [{ name: 'CH1', baud, frame: '8N1' }, { name: 'CH2', baud, frame: '8N1' }] });
  const cv = captureView(`﻿${text}`, 'visca.json');
  assert.ok(!('error' in cv), 'captureView: a capture of this app (with a BOM)');
  if (!('error' in cv)) {
    assert.deepEqual([cv.name, cv.bytes, cv.bytes_per_line, cv.protocol, cv.meta.firmware, cv.meta.lines[0]], ['visca.json', 9, { CH1: 6, CH2: 3 }, 'visca', '0.21.19', { name: 'CH1', baud: 9600, frame: '8N1' }], 'captureView: meta and byte counts');
    assert.ok('total' in cv && cv.total === 2 && cv.packets.map((k) => k.line).join() === 'CH1,CH2', 'captureView: command and reply from the file\'s protocol');
  }
  const asPelco = captureView(text, 'visca.json', 'pelcod');
  assert.equal(!('error' in asPelco) && asPelco.protocol, 'pelcod', 'captureView: an explicit protocol wins');
  const noProto = captureView(toCapture(capBytes, { created: 'x', lines: [{ name: 'CH1' }] }), 'n.json');
  assert.ok(!('error' in noProto) && noProto.protocol === null && !('packets' in noProto), 'captureView: no protocol, no telegrams');
  assert.match('error' in captureView('{"a":1}', 'x.json') ? 'bad' : '', /bad/, 'captureView: not a capture');
  assert.match((captureView(text, 'v.json', 'modbus') as { error?: string }).error ?? '', /Unknown protocol "modbus"/, 'captureView: an unknown protocol');
}

// --- firmware update (#88): CRC-32, the .OSC header, release checksums, the asset, MMEM:UPL ----------
{
  const te = new TextEncoder();
  assert.equal(crc32(te.encode('123456789')), 0xcbf43926, 'crc32: zlib check value');
  assert.equal(crc32(new Uint8Array(0)), 0, 'crc32: empty');

  // package_image.py: '<8s6I32s' header of 1024 bytes, header CRC at 64 over the header with it zero.
  const image = (o: { magic?: string; board?: number; version?: string; payload?: number } = {}) => {
    const payload = Uint8Array.from({ length: o.payload ?? 3000 }, (_, i) => (i * 7 + 3) & 0xff);
    const out = new Uint8Array(1024 + payload.length), v = new DataView(out.buffer);
    out.set(te.encode(o.magic ?? 'OPENOSC1'));
    [1, 1024, o.board ?? BOARD_IDS.ZT703S, 0x08010000, payload.length, crc32(payload)].forEach((x, i) => v.setUint32(8 + 4 * i, x, true));
    out.set(te.encode(o.version ?? '0.22.7'), 32);
    v.setUint32(64, crc32(out.subarray(0, 1024)), true);
    out.set(payload, 1024);
    return out;
  };
  const good = parseImage(image());
  assert.deepEqual([good.ok, good.version, good.board, good.payloadLen, good.problems], [true, '0.22.7', 'ZT703S', 3000, []], 'parseImage: a valid image');
  assert.equal(parseImage(image({ board: BOARD_IDS.ZT706S })).board, 'ZT706S', 'parseImage: ZT706S board id');
  const magic = parseImage(image({ magic: 'OPENOSC2' }));
  assert.deepEqual([magic.ok, magic.problems.length], [false, 1], 'parseImage: wrong magic');
  const board = parseImage(image({ board: 0x12345678 }));
  assert.ok(!board.ok && board.board === null && board.problems.some((p) => /board/.test(p)), 'parseImage: unknown board');
  const hdr = image(); hdr[40] ^= 1; // a version byte: the header CRC no longer fits
  assert.ok(parseImage(hdr).problems.includes('Header checksum is wrong'), 'parseImage: bad header CRC');
  const cut = parseImage(image().subarray(0, 3000));
  assert.ok(!cut.ok && cut.problems.some((p) => /Truncated/.test(p)), 'parseImage: truncated');
  const body = image(); body[2000] ^= 0xff;
  assert.ok(parseImage(body).problems.includes('Payload checksum is wrong'), 'parseImage: bad payload CRC');
  assert.equal(parseImage(new Uint8Array(10)).ok, false, 'parseImage: too short');

  // Format 2 (bve/OpenOSC 0.22.7 package_image.py bundle): 256-byte header, the format 1 image, resources.
  const pack = (o: { inner?: Uint8Array; res?: Uint8Array[]; board?: number } = {}) => {
    const inner = o.inner ?? image(), res = o.res ?? [Uint8Array.from({ length: 500 }, (_, i) => i & 0xff)];
    const out = new Uint8Array(256 + inner.length + res.reduce((n, r) => n + r.length, 0)), v = new DataView(out.buffer);
    out.set(te.encode('OPENOSC2'));
    [2, 256, o.board ?? BOARD_IDS.ZT703S, 256, inner.length, crc32(inner), res.length].forEach((x, i) => v.setUint32(8 + 4 * i, x, true));
    let at = 256 + inner.length;
    res.forEach((r, i) => { [1, at, r.length, crc32(r)].forEach((x, k) => v.setUint32(36 + 16 * i + 4 * k, x, true)); out.set(r, at); at += r.length; });
    out.set(inner, 256);
    v.setUint32(252, crc32(out.subarray(0, 252)), true);
    return out;
  };
  const p2 = parseImage(pack());
  assert.deepEqual([p2.ok, p2.format, p2.version, p2.board, p2.payloadLen, p2.problems], [true, 2, '0.22.7', 'ZT703S', 3000, []], 'parseImage: a format 2 package');
  assert.deepEqual([parseImage(image()).format, parseImage(pack({ res: [] })).ok], [1, true], 'parseImage: format 1 / a package without resources');
  const pBody = pack(); pBody[256 + 2000] ^= 0xff;
  assert.ok(!parseImage(pBody).ok && parseImage(pBody).problems.includes('Package image checksum is wrong'), 'parseImage: package image CRC');
  const pRes = pack(); pRes[pRes.length - 1] ^= 0xff;
  assert.ok(parseImage(pRes).problems.some((p) => /resource 0/.test(p)), 'parseImage: package resource CRC');
  assert.ok(parseImage(pack().subarray(0, 4000)).problems.length > 0, 'parseImage: truncated package');
  const pHdr = pack(); pHdr[200] = 1;
  assert.ok(parseImage(pHdr).problems.includes('Package header checksum is wrong'), 'parseImage: package header CRC');
  assert.ok(parseImage(pack({ board: BOARD_IDS.ZT706S })).problems.some((p) => /different boards/.test(p)), 'parseImage: package and image boards differ');

  // The v0.21.19 release body (bve/OpenOSC), its SHA-256 section verbatim.
  const NOTES = 'Fixes.\n\n## SHA-256\n\n```\n' +
    'd4cab101816a2c883d0f95ea78f6ba340b8e230ab4511521c5a72e80a382b336  OpenOSC-Firmware-ZT703S.OSC\n' +
    'b5f258f2f6ae7368124a8a52ee108cfc7df53e7f680595d93ab2324880f53054  OpenOSC-Firmware-ZT706S.OSC\n' +
    'a9b9a8c120b0a045fc14ed698d75bc3b826242c7a816dfe6112c5606d8ff5113  OpenOSC-Recovery-ZT703S.ZTK\n' +
    '51ed387d80c88c9d36bf34b495b3cef10c90b1cea03c7eb55bed55dc3aa151cc  OpenOSC-Recovery-ZT706S.ZTK\n```\n';
  const shas = parseShaBlock(NOTES);
  assert.equal(shas.size, 4, 'parseShaBlock: four lines incl. Recovery');
  assert.equal(shas.get('OpenOSC-Firmware-ZT703S.OSC'), 'd4cab101816a2c883d0f95ea78f6ba340b8e230ab4511521c5a72e80a382b336', 'parseShaBlock: ZT703S');
  assert.equal(shas.get('OpenOSC-Recovery-ZT706S.ZTK'), '51ed387d80c88c9d36bf34b495b3cef10c90b1cea03c7eb55bed55dc3aa151cc', 'parseShaBlock: Recovery line');
  assert.equal(parseShaBlock('Notes only\n```\nd4cab101816a2c883d0f95ea78f6ba340b8e230ab4511521c5a72e80a382b336  X.OSC\n```').size, 0, 'parseShaBlock: no SHA-256 section');

  const asset = (name: string, digest: string | null = null) => ({ name, size: 1, digest, browser_download_url: `https://github.com/bve/OpenOSC/releases/download/v/${name}` });
  const rel = (tag: string, pre: boolean, names: string[], notes = NOTES): Release => ({ tag, name: `OpenOSC ${tag}`, prerelease: pre, published_at: '2026-11-26T08:29:39Z', body: notes, assets: names.map((n) => asset(n)) });
  const r19 = rel('v0.21.19', false, ['OpenOSC-Recovery-ZT703S.ZTK', 'OpenOSC-Firmware-ZT706S.OSC', 'OpenOSC-Firmware-ZT703S.OSC', 'OpenOSC-Recovery-ZT706S.ZTK']);
  assert.equal(pickAsset(r19, 'ZT703S')?.name, 'OpenOSC-Firmware-ZT703S.OSC', 'pickAsset: ZT703S');
  assert.equal(pickAsset(r19, 'ZT706S')?.name, 'OpenOSC-Firmware-ZT706S.OSC', 'pickAsset: ZT706S');
  assert.equal(pickAsset(rel('v0.22.7', true, ['OpenOSC-Recovery-ZT703S-v0.22.7.ZTK', 'OpenOSC-Firmware-ZT703S-v0.22.7.OSC']), 'ZT703S')?.name, 'OpenOSC-Firmware-ZT703S-v0.22.7.OSC', 'pickAsset: versioned name (0.22.5+)');
  assert.equal(pickAsset(rel('x', false, ['OpenOSC-Recovery-ZT703S.ZTK', 'OpenOSC-Firmware-ZT703S.ZTK', 'OpenOSC-Firmware-ZT706S.OSC']), 'ZT703S'), null, 'pickAsset: never a .ZTK, never the other model');

  const a703 = pickAsset(r19, 'ZT703S')!;
  assert.deepEqual(expectedSha(r19, a703), { sha: 'd4cab101816a2c883d0f95ea78f6ba340b8e230ab4511521c5a72e80a382b336' }, 'expectedSha: from the notes');
  assert.deepEqual(expectedSha(r19, { ...a703, digest: 'sha256:D4CAB101816A2C883D0F95EA78F6BA340B8E230AB4511521C5A72E80A382B336' }), { sha: 'd4cab101816a2c883d0f95ea78f6ba340b8e230ab4511521c5a72e80a382b336' }, 'expectedSha: notes and digest agree');
  assert.ok('error' in expectedSha(r19, { ...a703, digest: `sha256:${'0'.repeat(64)}` }), 'expectedSha: notes and digest disagree');
  assert.deepEqual(expectedSha({ ...r19, body: '' }, { ...a703, digest: `sha256:${'a'.repeat(64)}` }), { sha: 'a'.repeat(64) }, 'expectedSha: digest only');
  assert.ok('error' in expectedSha({ ...r19, body: '' }, a703), 'expectedSha: none');
  assert.equal(defaultRelease([rel('v0.22.7', true, []), r19])?.tag, 'v0.21.19', 'defaultRelease: never a pre-release');
  assert.equal(defaultRelease([rel('v0.22.7', true, [])]), null, 'defaultRelease: only pre-releases');
  assert.equal(await sha256Hex(te.encode('abc')), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad', 'sha256Hex: FIPS 180 vector');

  assert.equal(deviceName('OpenOSC-Firmware-ZT703S.OSC'), 'OpenOSC-Firmware-ZT703S.OSC', 'deviceName: release name kept');
  assert.equal(deviceName('/home/u/retro go "x".osc'), 'retro_go__x_.OSC', 'deviceName: path, spaces and quotes');
  assert.ok(deviceName('A'.repeat(80) + '.osc').length <= 47, 'deviceName: the firmware 47-character limit');

  const last = (n: number) => { const p = uploadPlan(n); return p.length ? n - p.at(-1)! : 0; };
  assert.deepEqual([uploadPlan(0), last(0)], [[], 0], 'uploadPlan: 0 bytes');
  assert.deepEqual([uploadPlan(1), last(1)], [[0], 1], 'uploadPlan: 1 byte');
  assert.deepEqual([uploadPlan(512), last(512)], [[0], 512], 'uploadPlan: one full block');
  assert.deepEqual([uploadPlan(513), last(513)], [[0, 512], 1], 'uploadPlan: 513 bytes');
  const big = uploadPlan(1100716);
  assert.deepEqual([big.length, big[1], big.at(-1), last(1100716)], [2150, 512, 1100288, 428], 'uploadPlan: a 1.1 MB image');

  const line = uploadLine('A.OSC', 1024, Uint8Array.from({ length: 512 }, () => 0x3f));
  const head = 'MMEM:UPL:DATA "A.OSC",1024,#3512';
  assert.equal(new TextDecoder().decode(line.subarray(0, head.length)), head, 'uploadLine: #3512 header');
  assert.deepEqual([line.length, line[head.length], line.at(-1)], [head.length + 513, 0x3f, 0x0a], 'uploadLine: block then newline');
  assert.deepEqual([...uploadLine('B.OSC', 0, Uint8Array.from([0x0a]))], [...te.encode('MMEM:UPL:DATA "B.OSC",0,#11'), 0x0a, 0x0a], 'uploadLine: #11, a newline byte in the block');

  assert.deepEqual(parseUplEnd('1100716,3405691582'), { bytes: 1100716, crc: 3405691582 }, 'parseUplEnd: bytes,crc');
  assert.equal(parseUplEnd('NAN'), null, 'parseUplEnd: NAN');
  assert.equal(parseUplEnd('12,abc'), null, 'parseUplEnd: garbage');
  assert.equal(parseUplEnd('12,4294967296'), null, 'parseUplEnd: CRC over 32 bits');

  assert.deepEqual([-200, -221, -222, -113, -223, -161, -230, -224, 0].map((c) => uplError(c).action),
    ['retry', 'retryEnd', 'restart', 'abort', 'abort', 'abort', 'abort', 'abort', 'ok'], 'uplError: actions');
  assert.match(uplError(-230).text, /rejected/, 'uplError: -230 text');
  assert.match(uplError(errCode('')).text, /no reply/, 'uplError: no reply');
  assert.equal(errCode('-113,"Undefined header"'), -113, 'errCode');
  assert.equal(updatePath('-113,"Undefined header"'), 'B', 'updatePath: 0.21.19 has no MMEM:UPL');
  assert.equal(updatePath('-221,"Settings conflict"'), 'A', 'updatePath: anything else is path A');

  const base = { image: good, device: 'ZT703S' as const, newerOrSame: true, sha: { want: 'x', got: 'x' }, trusted: false };
  assert.deepEqual(assess(base), { blockers: [], warnings: [] }, 'assess: all fine');
  assert.equal(assess({ ...base, device: 'ZT706S' }).blockers.length, 1, 'assess: board ≠ device');
  assert.equal(assess({ ...base, sha: { want: 'x', got: 'y' } }).blockers.length, 1, 'assess: SHA mismatch');
  assert.equal(assess({ ...base, sha: null }).blockers.length, 1, 'assess: local file untrusted');
  assert.deepEqual(assess({ ...base, sha: null, trusted: true }), { blockers: [], warnings: [] }, 'assess: local file trusted');
  assert.equal(assess({ ...base, newerOrSame: false }).warnings.length, 1, 'assess: downgrade warns');
  assert.ok(/Recovery older than 0\.22\.7/.test(assess({ ...base, image: p2, recoveryReadsPackage: false }).warnings[0] ?? ''), 'assess: format 2 on an old Recovery warns');
  assert.deepEqual([assess({ ...base, image: p2, recoveryReadsPackage: true }).warnings, assess({ ...base, recoveryReadsPackage: false }).warnings], [[], []], 'assess: format 2 on a new Recovery, format 1 anywhere');
}

// --- firmware channels (#106): Official = bve/OpenOSC, LZ = larszu/OpenOSC lz-v<version>-<sha7> -----
{
  assert.deepEqual(parseLzTag('lz-v0.22.7-f471b83'), { version: '0.22.7', sha7: 'f471b83' }, 'parseLzTag: an lz tag');
  assert.equal(parseLzTag('v0.22.7'), null, 'parseLzTag: a mirrored bve tag');
  assert.equal(parseLzTag('lz-v0.22-abc'), null, 'parseLzTag: short version and sha');
  assert.equal(parseLzTag('lz-v0.22.7-F471B83'), null, 'parseLzTag: upper-case sha (git prints lower case)');

  // The lz-v0.22.7-f471b83 release (larszu/OpenOSC), body and asset names verbatim.
  const LZ_BODY = 'bve/OpenOSC main plus the patches carried on branch lz (SCPI firmware upload, bve/OpenOSC#148). Commit f471b83. **Not tested on hardware.**\n\n## SHA-256\n\n```\n' +
    '9d5357030b38f6d2b4ec4147817a9bd195d861945a88cd6d6b3e98d4807b58f7  OpenOSC-Recovery-ZT703S-v0.22.7.ZTK\n' +
    '254d58b1f75113143564b450da8d51348b573cbb333de9e63b3625ec2ead5bba  OpenOSC-Firmware-ZT703S-v0.22.7.OSC\n' +
    'fe164ee9186ded69400ecc3b519f7905fb083f0aab7f2821e16d447503055c33  OpenOSC-Recovery-ZT706S-v0.22.7.ZTK\n' +
    '4f4056d96f3c2a73c5bb7f587b5b3661ab09bc4b486649f00a3e5ef5cd86fb78  OpenOSC-Firmware-ZT706S-v0.22.7.OSC\n' +
    'd8eb21d4f8f508758510e60c707c53b902a85f04e38875a83d511eb04ec275c7  esp32c3-addon-v0.22.7.bin\n' +
    '27d05460544b86aeb4c422d3738becaf66b21c4e6143e453f6722f15aaba324f  esp32c3-addon-app-v0.22.7.bin\n' +
    '76aee01156ac594ec5ea858a8c898e082ecfc1bb4e4c5acc0f2ea7be4b103283  esp32c3-addon-recovery-v0.22.7.bin\n```\n';
  const LZ_ASSETS: [string, string][] = [
    ['esp32c3-addon-app-v0.22.7.bin', '27d05460544b86aeb4c422d3738becaf66b21c4e6143e453f6722f15aaba324f'],
    ['esp32c3-addon-recovery-v0.22.7.bin', '76aee01156ac594ec5ea858a8c898e082ecfc1bb4e4c5acc0f2ea7be4b103283'],
    ['esp32c3-addon-v0.22.7.bin', 'd8eb21d4f8f508758510e60c707c53b902a85f04e38875a83d511eb04ec275c7'],
    ['OpenOSC-Firmware-ZT703S-v0.22.7.OSC', '254d58b1f75113143564b450da8d51348b573cbb333de9e63b3625ec2ead5bba'],
    ['OpenOSC-Firmware-ZT706S-v0.22.7.OSC', '4f4056d96f3c2a73c5bb7f587b5b3661ab09bc4b486649f00a3e5ef5cd86fb78'],
    ['OpenOSC-Recovery-ZT703S-v0.22.7.ZTK', '9d5357030b38f6d2b4ec4147817a9bd195d861945a88cd6d6b3e98d4807b58f7'],
    ['OpenOSC-Recovery-ZT706S-v0.22.7.ZTK', 'fe164ee9186ded69400ecc3b519f7905fb083f0aab7f2821e16d447503055c33'],
    ['SHA256SUMS', '7ff00064f6ac7dce4615bcbfcb8ca43d43af4b14cce5edda66d3120e1e716f4d'],
  ];
  const mk = (tag: string, at: string, pre = true, body = LZ_BODY): Release => ({
    tag, name: `OpenOSC ${tag}`, prerelease: pre, published_at: at, body,
    assets: LZ_ASSETS.map(([name, sha]) => ({ name, size: 1, digest: `sha256:${sha}`, browser_download_url: `https://github.com/larszu/OpenOSC/releases/download/${tag}/${name}` })),
  });
  const lz7 = { ...mk('lz-v0.22.7-f471b83', '2026-11-29T13:15:06Z'), name: 'OpenOSC 0.22.7 lz f471b83 (larszu fork, not tested on hardware)' };
  assert.equal(parseShaBlock(lz7.body).size, 7, 'lz body: parseShaBlock reads all seven lines');
  const lzOsc = pickAsset(lz7, 'ZT703S');
  assert.equal(lzOsc?.name, 'OpenOSC-Firmware-ZT703S-v0.22.7.OSC', 'lz body: pickAsset ZT703S');
  assert.equal(pickAsset(lz7, 'ZT706S')?.name, 'OpenOSC-Firmware-ZT706S-v0.22.7.OSC', 'lz body: pickAsset ZT706S');
  assert.deepEqual(expectedSha(lz7, lzOsc!), { sha: '254d58b1f75113143564b450da8d51348b573cbb333de9e63b3625ec2ead5bba' }, 'lz body: notes and digest agree');
  assert.equal(recoveryAsset(lz7, 'ZT703S')?.name, 'OpenOSC-Recovery-ZT703S-v0.22.7.ZTK', 'recoveryAsset: ZT703S .ZTK, named only');
  assert.equal(recoveryAsset({ assets: lz7.assets.filter((a) => !a.name.endsWith('.ZTK')) }, 'ZT703S'), null, 'recoveryAsset: none');

  // larszu/OpenOSC as the API lists it: lz builds plus the mirrored bve tags, in no useful order.
  const mixed = [mk('v0.22.7', '2026-11-28T10:00:00Z', false), lz7, mk('lz-v0.22.6-0a1b2c3', '2026-11-20T09:00:00Z', false), mk('v0.22.8-rc1', '2026-11-30T09:00:00Z'), mk('lz-v0.22.8-9f8e7d6', '2026-11-30T12:00:00Z')];
  const lzList = channelReleases('lz', mixed);
  assert.deepEqual(lzList.map((r) => r.tag), ['lz-v0.22.8-9f8e7d6', 'lz-v0.22.7-f471b83', 'lz-v0.22.6-0a1b2c3'], 'channelReleases lz: only lz tags, newest first');
  assert.ok(lzList.every((r) => r.prerelease && /LZ [0-9a-f]{7} \(fork build, not tested on hardware\)$/.test(r.name)), 'channelReleases lz: all pre-releases with the untested label');
  assert.deepEqual(channelReleases('official', mixed).map((r) => r.tag)[0], 'lz-v0.22.8-9f8e7d6', 'channelReleases official: newest first, unfiltered');
  assert.equal(defaultFor('lz', mixed)?.tag, 'lz-v0.22.8-9f8e7d6', 'defaultFor lz: the newest lz build');
  assert.equal(defaultFor('official', [mk('v0.22.8-rc1', '2026-11-30T09:00:00Z'), mk('v0.21.19', '2026-11-26T08:29:39Z', false), mk('v0.21.18', '2026-11-20T08:00:00Z', false)])?.tag, 'v0.21.19', 'defaultFor official: the newest stable, never a pre-release');
  assert.equal(defaultFor('lz', [mk('v0.22.7', '2026-11-28T10:00:00Z', false)]), null, 'defaultFor lz: no lz build');

  const idn = { serial: 'ZT703S-001', fw: '0.22.7' };
  const lzRec = installRecord('lz', 'lz-v0.22.7-f471b83', 'ZT703S-001', '0.22.7');
  const bve = [mk('v0.22.7', '2026-11-28T10:00:00Z', false), mk('v0.21.19', '2026-11-26T08:29:39Z', false)];
  assert.deepEqual(lzRec, { serial: 'ZT703S-001', version: '0.22.7', channel: 'lz', tag: 'lz-v0.22.7-f471b83', sha7: 'f471b83' }, 'installRecord: lz');
  assert.equal(installedBuild(lzRec, idn, bve), 'LZ f471b83', 'installedBuild: remembered lz install wins over the same official version');
  assert.equal(installedBuild(lzRec, { ...idn, serial: 'OTHER' }, bve), 'Official', 'installedBuild: another device, a bve version');
  assert.equal(installedBuild(lzRec, { ...idn, fw: '0.21.19' }, bve), 'Official', 'installedBuild: updated elsewhere since, a bve version');
  assert.equal(installedBuild(installRecord('official', 'v0.22.7', 'ZT703S-001', '0.22.7'), idn, []), 'Official', 'installedBuild: remembered official install');
  assert.equal(installedBuild(null, { ...idn, fw: '0.22.99' }, bve), null, 'installedBuild: unknown build');
  assert.equal(installedBuild(lzRec, null, bve), null, 'installedBuild: no device');
  // No record (the first LZ .OSC goes on by hand in Recovery): a version both channels published is ambiguous.
  const lzs = channelReleases('lz', mixed);
  assert.equal(installedBuild(null, idn, bve, lzs), 'Official or LZ', 'installedBuild: no record, version in both channels');
  assert.equal(installedBuild(lzRec, { ...idn, serial: 'OTHER' }, bve, lzs), 'Official or LZ', 'installedBuild: another device, version in both channels');
  assert.equal(installedBuild(null, { ...idn, fw: '0.22.8' }, bve, lzs), 'LZ', 'installedBuild: no record, only an LZ build has the version');
  assert.equal(installedBuild(null, { ...idn, fw: '0.21.19' }, bve, lzs), 'Official', 'installedBuild: no record, only bve has the version');

  // One allowlist: the channels the renderer knows are exactly the keys main accepts.
  assert.deepEqual(Object.keys(REPOS), [...CHANNELS], 'REPOS: same keys as CHANNELS');
  assert.deepEqual([repoOf('official'), repoOf('lz')], ['bve/OpenOSC', 'larszu/OpenOSC'], 'repoOf: the two repos');
  for (const bad of ['evil/OpenOSC', 'constructor', '__proto__', 'toString', '', undefined, 1]) assert.throws(() => repoOf(bad as string), /unknown firmware channel/, `repoOf refuses ${String(bad)}`);

  // Storage: a working one remembers, a blocked one (throws) falls back to Official.
  const mem = new Map<string, string>();
  const store = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
  const blocked = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } };
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const useStorage = (s: object) => Object.defineProperty(globalThis, 'localStorage', { value: s, configurable: true, writable: true });
  useStorage(store);
  assert.equal(loadChannel(), 'official', 'loadChannel: nothing saved');
  saveChannel('lz');
  assert.deepEqual([loadChannel(), mem.get(CHANNEL_KEY)], ['lz', 'lz'], 'saveChannel: remembered');
  mem.set(CHANNEL_KEY, 'evil');
  assert.equal(loadChannel(), 'official', 'loadChannel: an unknown value');
  saveInstall('ZT703S-001', lzRec);
  assert.deepEqual(loadInstall('ZT703S-001'), lzRec, 'saveInstall/loadInstall: per serial');
  saveInstall('ZT703S-001', null);
  assert.equal(loadInstall('ZT703S-001'), null, 'saveInstall null: forgotten');
  useStorage(blocked);
  assert.equal(loadChannel(), 'official', 'loadChannel: blocked storage');
  saveChannel('lz'); saveInstall('x', lzRec);
  assert.equal(loadInstall('x'), null, 'blocked storage: nothing remembered, nothing thrown');
  if (prior) Object.defineProperty(globalThis, 'localStorage', prior); else delete (globalThis as { localStorage?: unknown }).localStorage;
}

// Games mode (issue #89): the Retro-Go library rules (src/games/library.ts, electron/games-library.json).
{
  assert.equal(CORES.length, 15, 'CORES: the 15 cores of retrogo-v0.3.0');
  assert.deepEqual(coresFor('.gb'), ['gb', 'tgbdual'], 'coresFor: .gb has two cores');
  assert.deepEqual(coresFor('Tetris.GBC'), ['gb', 'tgbdual'], 'coresFor: extension case is ignored');
  assert.deepEqual(coresFor('disk.dsk'), ['cpc', 'msx'], 'coresFor: .dsk is CPC and MSX');
  assert.deepEqual(coresFor('x.nes'), ['fceumm', 'nes'], 'coresFor: .nes has two cores');
  assert.deepEqual(coresFor('Sonic.Gen'), ['md'], 'coresFor: .gen');
  assert.deepEqual(coresFor('readme.txt'), [], 'coresFor: unknown extension');
  assert.deepEqual(coresFor('noext'), [], 'coresFor: no extension');

  assert.ok(safeGameName('Tetris (World) [!].gb'), 'safeGameName: a plain ROM name');
  for (const bad of ['../x.nes', 'a/b.nes', 'a\\b.nes', '._x.nes', '.hidden.nes', 'x..nes', 'x.nes.', 'x.nes ', 'a:b.nes', 'a"b.nes', '', 'x'.repeat(252) + '.nes']) {
    assert.ok(!safeGameName(bad), `safeGameName refuses ${JSON.stringify(bad.slice(0, 20))}`);
  }
  assert.ok(safeGameName('x'.repeat(251) + '.nes'), 'safeGameName: 255 characters (FAT long name)');
  for (const bad of [' x.nes', 'a*b.nes', 'a?b.nes', 'a|b.nes', 'a<b>.nes', 'a\u0001b.nes']) assert.ok(!safeGameName(bad), `safeGameName refuses ${JSON.stringify(bad)}`);
  // FatFs keeps UTF-8 long names: No-Intro and Unicode names go as they are.
  for (const ok of ['Pokémon - Red Version (USA, Europe).gb', 'Sonic #1 ~ Rev 1 (Japan) {x} $=@;.md', 'Super Mario Bros. 3 (USA).nes']) assert.ok(safeGameName(ok), `safeGameName takes ${ok}`);

  assert.deepEqual(romProblems('Zelda.gb', 32768), [], 'romProblems: fine');
  assert.equal(romProblems('Zelda.txt', 1).length, 1, 'romProblems: no core');
  assert.equal(romProblems('._Zelda.gb', 4096).length, 1, 'romProblems: AppleDouble');
  assert.equal(romProblems('Zelda.gb', 0).length, 1, 'romProblems: empty');
  assert.equal(romProblems('Zelda.gb', ROM_MAX + 1).length, 1, 'romProblems: too large');
  assert.equal(CORE_MAX, 16 << 20, 'CORE_MAX: the 16 MB ceiling');

  assert.deepEqual(biosCheck('msx.rom', 32768), { ok: true, systems: ['MSX'] }, 'biosCheck: MSX');
  assert.deepEqual(biosCheck('ODYSSEY2.ROM', 1024), { ok: true, systems: ['Videopac and Odyssey²', 'Philips Videopac+'] }, 'biosCheck: case ignored, shared by Videopac+');
  assert.deepEqual(biosCheck('videopac-vpp.bin', 2560), { ok: true, systems: ['Philips Videopac+'] }, 'biosCheck: 2.5 KiB');
  assert.ok(!biosCheck('msx.rom', 16384).ok, 'biosCheck: wrong size refused');
  assert.ok(!biosCheck('odyssey2-vdc.bin', 1024).ok, 'biosCheck: 512 B file refused at 1 KiB');
  assert.ok(!biosCheck('bios.bin', 8192).ok, 'biosCheck: unknown name refused');
  assert.equal(BIOS.flatMap((b) => b.files).filter((f) => f.name === 'colecovision.rom')[0].size, 8192, 'BIOS: ColecoVision 8 KiB');

  assert.equal(destPath('roms', 'Zelda.gb'), 'openosc/games/roms/Zelda.gb', 'destPath: roms');
  assert.equal(destPath('cores', 'gb.rgc'), 'openosc/games/cores/gb.rgc', 'destPath: cores');
  assert.equal(destPath('bios', 'msx.rom'), 'openosc/games/bios/msx.rom', 'destPath: bios');
  assert.equal(destPath('saves', 'x.sav'), null, 'destPath: saves are Retro-Go\'s');
  assert.equal(destPath('controls', 'gb.cfg'), null, 'destPath: controls are Retro-Go\'s');
  assert.equal(destPath('roms', '../x.nes'), null, 'destPath: unsafe name');
  assert.equal(destPath('../roms', 'x.nes'), null, 'destPath: unknown kind');

  // From the SHA256SUMS asset of openosc-v0.21.19-retrogo-v0.3.0.
  const SUMS = [
    'e4ed9691054b61b4a4521038bd462a1f1439071b5eeb68c206628aa426ae20df  a2600.rgc',
    'ddb6cee3d52e30a5d14c4538c9c9dfd604b40e2af5a247d0fb4342a836826fb1  gb.rgc',
    '6455abb8fc8ec5dcf7f4f907553db4cb64b9505ef58b3f24b409c517da80efdf  openosc-retro-go-zt703s.osc',
    '66d0ea9ad3360e18e2420baf8ea1d694be255492d4f04075baccd309ce5a355e *tgbdual.rgc',
    '278b87d792cadb403c344d996a35bc7a72368d2ff0dcca856da761f31e70b806  build.json',
    '',
  ].join('\n');
  const sums = parseShaSums(SUMS + 'not a checksum line\r\n');
  assert.equal(sums.size, 5, 'parseShaSums: five lines, junk skipped');
  assert.equal(sums.get('gb.rgc'), 'ddb6cee3d52e30a5d14c4538c9c9dfd604b40e2af5a247d0fb4342a836826fb1', 'parseShaSums: gb.rgc');
  assert.equal(sums.get('tgbdual.rgc'), '66d0ea9ad3360e18e2420baf8ea1d694be255492d4f04075baccd309ce5a355e', 'parseShaSums: binary-mode star');
  assert.equal(parseShaSums('E4ED9691054B61B4A4521038BD462A1F1439071B5EEB68C206628AA426AE20DF  A.rgc\r\n').get('A.rgc'), 'e4ed9691054b61b4a4521038bd462a1f1439071b5eeb68c206628aa426ae20df', 'parseShaSums: CRLF, upper-case hex');

  const gb = { name: 'gb.rgc', size: 39792, digest: 'sha256:ddb6cee3d52e30a5d14c4538c9c9dfd604b40e2af5a247d0fb4342a836826fb1', browser_download_url: 'https://github.com/x' };
  assert.deepEqual(expectedCoreSha(sums, gb), { sha: 'ddb6cee3d52e30a5d14c4538c9c9dfd604b40e2af5a247d0fb4342a836826fb1' }, 'expectedCoreSha: sums and digest agree');
  assert.ok('error' in expectedCoreSha(sums, { ...gb, digest: `sha256:${'0'.repeat(64)}` }), 'expectedCoreSha: sums and digest disagree');
  assert.deepEqual(expectedCoreSha(sums, { ...gb, digest: null }), { sha: sums.get('gb.rgc') }, 'expectedCoreSha: sums only');
  assert.deepEqual(expectedCoreSha(new Map(), gb), { sha: 'ddb6cee3d52e30a5d14c4538c9c9dfd604b40e2af5a247d0fb4342a836826fb1' }, 'expectedCoreSha: digest only');
  assert.ok('error' in expectedCoreSha(new Map(), { ...gb, digest: null }), 'expectedCoreSha: none');

  const empty = libraryStatus({ cores: [], roms: [], bios: [] });
  assert.equal(empty.systems.filter((s) => s.installed).length, 0, 'libraryStatus: nothing installed');
  assert.deepEqual([empty.missingBios, empty.orphanRoms], [[], []], 'libraryStatus: no core, no BIOS needed');
  const st = libraryStatus({
    cores: [{ name: 'GB.RGC', size: 39792 }, { name: 'msx.rgc', size: 47952 }],
    roms: [{ name: 'Zelda.gbc', size: 1 << 20 }, { name: 'Sonic.md', size: 1 << 20 }, { name: 'Game.dsk', size: 368640 }],
    bios: [{ name: 'msx.rom', size: 32768 }, { name: 'msx2.rom', size: 16384 }],
  });
  const sys = (id: string) => st.systems.find((s) => s.core.id === id)!;
  assert.deepEqual([!!sys('gb').installed, sys('gb').roms, !!sys('tgbdual').installed, sys('tgbdual').roms], [true, 1, false, 1], 'libraryStatus: core and ROM counts');
  assert.deepEqual([sys('cpc').roms, sys('msx').roms], [1, 1], 'libraryStatus: .dsk counts for both');
  assert.deepEqual(st.orphanRoms, ['Sonic.md'], 'libraryStatus: no Mega Drive core');
  assert.deepEqual(st.bios.filter((b) => b.needed).map((b) => [b.set.system, b.complete]), [['MSX', true], ['MSX2', false], ['MSX2+', false]], 'libraryStatus: only the installed cores\' BIOS');
  assert.ok(st.missingBios.includes('msx2.rom (MSX2)'), 'libraryStatus: wrong size counts as missing');
  assert.equal(st.bios.find((b) => b.set.system === 'MSX2')!.files[0].state, 'wrong size', 'libraryStatus: wrong size');
  assert.ok(!st.missingBios.some((m) => m.includes('cpc6128')), 'libraryStatus: no CPC core, no CPC BIOS');

  // A real drive listing also holds folders and dot files (.DS_Store, .Trashes): Retro-Go lists neither.
  const real = [{ name: 'Zelda.gbc', size: 1 << 20, dir: false }, { name: 'old', size: 0, dir: true }, { name: '.DS_Store', size: 6148, dir: false }, { name: 'sub.gb', size: 0, dir: true }];
  assert.deepEqual(romFiles(real).map((e) => e.name), ['Zelda.gbc'], 'romFiles: plain files without a leading dot');
  const st2 = libraryStatus({ cores: [{ name: 'gb.rgc', size: 39792 }], roms: real, bios: [] });
  assert.deepEqual([st2.orphanRoms, st2.systems.find((s) => s.core.id === 'gb')!.roms], [[], 1], 'libraryStatus: folders and dot files are neither ROMs nor orphans');
  assert.ok(!libraryStatus({ cores: [{ name: 'gb.rgc', size: 0, dir: true }], roms: [], bios: [] }).systems.find((s) => s.core.id === 'gb')!.installed, 'libraryStatus: a folder named gb.rgc is no core');
  assert.equal(retroGoImageName('ZT703S'), 'openosc-retro-go-zt703s.osc', 'retroGoImageName: ZT703S asset');
  assert.equal(retroGoImageName('ZT706S'), 'openosc-retro-go-zt706s.osc', 'retroGoImageName: ZT706S asset');
  // The Retro-Go package header carries '0.21.19+RG0.3.0'; *IDN? of the running build says 0.21.19.
  assert.ok(runsImage('0.21.19', '0.21.19+RG0.3.0'), 'runsImage: build metadata of the package');
  assert.ok(runsImage('0.22.5', '0.22.5'), 'runsImage: same version');
  assert.ok(!runsImage('0.22.5', '0.21.19+RG0.3.0'), 'runsImage: still the old firmware');
  assert.ok(!runsImage('', '0.21.19+RG0.3.0'), 'runsImage: no answer');
  assert.ok(!runsImage('0.21.1', '0.21.19'), 'runsImage: no prefix match');
}

// ---------------------------------------------------------------- decoder setup (DEC:* writes, #104)
{
  const from = (edits: Partial<DecSettings>, base: DecSettings = SETUP_DEFAULTS) => setupCommands(base, { ...base, ...edits });
  const preset = (id: string) => presetEdits(SETUP_PRESETS.find((p) => p.id === id)!);
  // Each preset from the firmware's defaults: only the lines that differ, the protocol last.
  const WANT: Record<string, string[]> = {
    sony9: ['DEC:UART:BAUD 38400', 'DEC:UART:PAR ODD', 'DEC:PROT RS485'],
    visca: ['DEC:UART:BAUD 9600', 'DEC:PROT RS232'],
    'pelcod-2400': ['DEC:UART:BAUD 2400', 'DEC:PROT RS485'],
    'pelcod-4800': ['DEC:UART:BAUD 4800', 'DEC:PROT RS485'],
    'pelcod-9600': ['DEC:UART:BAUD 9600', 'DEC:PROT RS485'],
    tsl31: ['DEC:UART:BAUD 38400', 'DEC:UART:PAR EVEN', 'DEC:PROT RS485'],
    dmx: ['DEC:PROT DMX512'],
    probel: ['DEC:UART:BAUD 38400', 'DEC:PROT RS485'],
    panaptz: ['DEC:UART:BAUD 9600', 'DEC:PROT RS485'],
    ascii: ['DEC:UART:BAUD 9600', 'DEC:PROT RS232'],
    midi: ['DEC:UART:BAUD 31250', 'DEC:PROT UART'],
  };
  assert.deepEqual(SETUP_PRESETS.map((p) => p.id), Object.keys(WANT), 'SETUP_PRESETS: the listed ones');
  for (const p of SETUP_PRESETS) assert.deepEqual(from(presetEdits(p)), WANT[p.id], `setupCommands: preset ${p.id} from the defaults`);
  for (const p of SETUP_PRESETS) assert.deepEqual(validateSetup({ ...SETUP_DEFAULTS, ...presetEdits(p) }), [], `validateSetup: preset ${p.id} is valid`);

  const sony = { ...SETUP_DEFAULTS, ...preset('sony9') };
  assert.deepEqual(from(preset('sony9'), sony), [], 'setupCommands: nothing when nothing changed');
  assert.deepEqual(from({ parity: 'EVEN' }, sony), ['DEC:UART:PAR EVEN'], 'setupCommands: a change while on sends no DEC:PROT');
  assert.deepEqual(from({ on: false, baud: 9600 }, sony), ['DEC:PROT OFF', 'DEC:UART:BAUD 9600'], 'setupCommands: switching off goes first');
  assert.deepEqual(from({ on: true }, { ...sony, on: false }), ['DEC:PROT RS485'], 'setupCommands: switching on the kept protocol');
  assert.deepEqual(from({ protocol: 'UART', baud: 9600 }, sony), ['DEC:UART:BAUD 9600', 'DEC:PROT UART'], 'setupCommands: another protocol, its own fields only');
  assert.deepEqual(from({ protocol: 'I2C', baud: 9600 }, sony), ['DEC:PROT I2C'], 'setupCommands: a field the protocol does not use is not sent');
  assert.deepEqual(from({ rs485Thr: 0.2, thr1: -1.5, hystMode: 'MAN', hyst: 0.05 }, sony), ['DEC:THR:CHAN1 -1.5', 'DEC:HYST:MODE MAN', 'DEC:HYST 0.05', 'DEC:RS485:THR 0.2'], 'setupCommands: volts in decimal, firmware order');
  const spi = { ...SETUP_DEFAULTS, protocol: 'SPI' as const, on: true };
  assert.deepEqual(from({ spiPause: 2.5e-7, spiMode: 3 }, spi), ['DEC:SPI:MODE 3', 'DEC:SPI:PAUS 250NS'], 'setupCommands: times in ns, never in exponent notation');
  assert.deepEqual(from({ stop: 1.5 }, sony), ['DEC:UART:STOP 1.5'], 'setupCommands: stop bits 1.5');

  // CAN FD: the data rate is never below the nominal one, so the order depends on the direction.
  const can = { ...SETUP_DEFAULTS, protocol: 'CAN' as const, on: true }; // 500k nominal, 2M FD
  assert.deepEqual(from({ canBitrate: 1_000_000, fdBitrate: 5_000_000 }, can), ['DEC:CAN:FD:BITR 5000000', 'DEC:CAN:BITR 1000000'], 'setupCommands: CAN raising sets FD first');
  const fast = { ...can, canBitrate: 1_000_000, fdBitrate: 5_000_000 };
  assert.deepEqual(from({ canBitrate: 125_000, fdBitrate: 500_000 }, fast), ['DEC:CAN:BITR 125000', 'DEC:CAN:FD:BITR 500000'], 'setupCommands: CAN lowering sets nominal first');
  assert.deepEqual(from({ canSample: 87.5 }, can), ['DEC:CAN:SAMP 87.5'], 'setupCommands: sample point in %');
  assert.deepEqual(validateSetup({ ...can, fdBitrate: 250_000 }), ['FD data bit rate: not below the nominal bit rate'], 'validateSetup: FD below nominal (-221)');

  // validateSetup: what the firmware would refuse with -222, per field.
  const bad = (e: Partial<DecSettings>, base: DecSettings = sony) => validateSetup({ ...base, ...e });
  assert.deepEqual(bad({ baud: 49 }), ['Baud: 50 to 20000000, whole numbers'], 'validateSetup: baud 49');
  assert.deepEqual(bad({ baud: 20_000_001 }), ['Baud: 50 to 20000000, whole numbers'], 'validateSetup: baud over 20M');
  assert.deepEqual(bad({ baud: 9600.5 }), ['Baud: 50 to 20000000, whole numbers'], 'validateSetup: a fractional baud');
  assert.deepEqual(bad({ stop: 3 }), ['Stop bits: 1, 1.5 or 2'], 'validateSetup: stop 3');
  assert.deepEqual(bad({ stop: 1.25 }), ['Stop bits: 1, 1.5 or 2'], 'validateSetup: stop 1.25');
  assert.deepEqual(bad({ rs485Thr: 0.0005 }), ['Differential threshold (V): -400 to 400, 1 mV steps'], 'validateSetup: between two mV');
  assert.deepEqual(bad({ rs232Thr: 26 }, { ...SETUP_DEFAULTS, ...preset('visca') }), ['Threshold (V): -25 to 25, 1 mV steps'], 'validateSetup: RS-232 threshold ±25 V');
  assert.deepEqual(bad({ canSample: 75.05 }, can), ['Sample point (%): 10 to 90, 0.1 % steps'], 'validateSetup: sample point step');
  assert.deepEqual(bad({ spiPause: 0.2 }, spi), ['Pause: 1 ns to 100 ms in 1 ns steps'], 'validateSetup: SPI pause over 100 ms');
  assert.deepEqual(bad({ parity: 'SPACE' as never }), ['Parity: one of NONE, EVEN, ODD, MARK, SPAC'], 'validateSetup: an unknown keyword');
  assert.deepEqual(bad({ baud: NaN }), ['Baud: 50 to 20000000, whole numbers'], 'validateSetup: a value that did not parse');
  assert.deepEqual(validateSetup({ ...SETUP_DEFAULTS, on: true }), ['Choose a protocol to switch the decoder on'], 'validateSetup: on without a protocol');
  assert.deepEqual(validateSetup(SETUP_DEFAULTS), [], 'validateSetup: the defaults, off');
  const baud = FIELDS.UART.find((x) => x.key === 'baud')!, thr = FIELDS.RS485.find((x) => x.key === 'rs485Thr')!, pause = FIELDS.SPI.find((x) => x.key === 'spiPause')!;
  assert.equal(parseFieldInput(baud, '38.4K'), 38400, 'parseFieldInput: 38.4K');
  assert.equal(parseFieldInput(baud, '38.4k'), 38400, 'parseFieldInput: 38.4k');
  assert.deepEqual(bad({ baud: parseFieldInput(baud, '38.4K')! }), [], 'validateSetup: 38.4K parsed is a valid baud');
  assert.equal(parseFieldInput(baud, 'fast'), null, 'parseFieldInput: no number');
  assert.equal(parseFieldInput(thr, '200 mV'), 0.2, 'parseFieldInput: 200 mV');
  assert.equal(parseFieldInput(pause, '10 us'), 1e-5, 'parseFieldInput: 10 us');
  assert.equal(argText(pause, 1e-5), '10000NS', 'argText: 10 µs');
  // A hair off a whole count passes validateSetup; the firmware's 8-ulp tolerance would not, so it goes out whole.
  assert.deepEqual([bad({ baud: 38400.01 }), argText(baud, 38400.01)], [[], '38400'], 'argText: a count is sent rounded');

  // parseSetupReplies: the queries' replies (short keywords, V with 3 decimals, s with 9) round trip.
  const qs = setupQueries('RS485');
  assert.deepEqual(qs.slice(0, 3), ['DEC:STAT?', 'DEC:PROT?', 'DEC:THR:CHAN1?'], 'setupQueries: switch first, then the fields');
  const replies: Record<string, string> = {
    'DEC:STAT?': '1', 'DEC:PROT?': 'RS485', 'DEC:THR:CHAN1?': '1.650', 'DEC:THR:CHAN2?': '-0.250', 'DEC:HYST:MODE?': 'MAN', 'DEC:HYST?': '0.050',
    'DEC:UART:BAUD?': '38400', 'DEC:UART:BITS?': '8', 'DEC:UART:PAR?': 'ODD', 'DEC:UART:STOP?': '1.5', 'DEC:UART:BITO?': 'LSBF',
    'DEC:RS485:SOUR?': 'CHAN2', 'DEC:RS485:POL?': 'INV', 'DEC:RS485:THR?': '0.200',
  };
  const read = parseSetupReplies(SETUP_DEFAULTS, qs, qs.map((q) => replies[q]));
  assert.deepEqual(
    [read.on, read.protocol, read.thr1, read.thr2, read.hystMode, read.hyst, read.baud, read.parity, read.stop, read.rs485Source, read.rs485Polarity, read.rs485Thr],
    [true, 'RS485', 1.65, -0.25, 'MAN', 0.05, 38400, 'ODD', 1.5, 'CHAN2', 'INV', 0.2], 'parseSetupReplies: every kind');
  assert.deepEqual(setupCommands(read, read), [], 'parseSetupReplies: a read is its own settings');
  assert.deepEqual(setupCommands(SETUP_DEFAULTS, read).slice(-1), ['DEC:PROT RS485'], 'parseSetupReplies → setupCommands: the protocol last');
  const sent = setupCommands(SETUP_DEFAULTS, read), back = parseSetupReplies(SETUP_DEFAULTS, ['DEC:STAT?', ...sent.map((c) => `${c.split(' ')[0]}?`)], ['1', ...sent.map((c) => c.split(' ')[1])]);
  assert.deepEqual(setupCommands(back, read), [], 'round trip: the sent arguments read back to the same settings');
  const off = parseSetupReplies(sony, ['DEC:STAT?', 'DEC:PROT?', 'DEC:UART:BAUD?'], ['0', 'OFF', 'NAN']);
  assert.deepEqual([off.on, off.protocol, off.baud], [false, 'RS485', 38400], 'parseSetupReplies: off keeps the protocol known before, NAN keeps the value');
  assert.equal(parseSetupReplies(SETUP_DEFAULTS, ['DEC:PROT?'], ['CAN']).protocol, 'CAN', 'parseSetupReplies: CAN (also after CANFD)');
  assert.deepEqual([asProtocol('dmx512'), asProtocol('OFF'), asProtocol('NAN')], ['DMX512', null, null], 'asProtocol');

  assert.deepEqual(shownFields({ ...spi, spiWord: 'MAN' }).map((x) => x.key).filter((k) => k.startsWith('spiP')), ['spiPoint'], 'shownFields: SPI manual start shows the point');
  assert.ok(!shownFields(sony).some((x) => x.key === 'hyst'), 'shownFields: no band in auto hysteresis');
  assert.ok(!FIELDS.RS232.some((x) => x.key === 'thr1' || x.key === 'uartPolarity'), 'FIELDS: RS-232 has its own threshold and a fixed polarity');
  assert.ok(!FIELDS.DMX512.some((x) => x.key === 'baud'), 'FIELDS: DMX512 framing is fixed');

  assert.deepEqual(['sony9', 'visca', 'tsl31', 'tsl', 'dmx', 'tsl5', 'pelcop', 'probel', 'unknown'].map((id) => presetForProtocol(id)?.id ?? null),
    ['sony9', 'visca', 'tsl31', 'tsl31', 'dmx', null, null, 'probel', null], 'presetForProtocol: ids');
  assert.deepEqual([undefined, 2400, 4800, 9600, 19200].map((b) => presetForProtocol('pelcod', b)?.id), ['pelcod-2400', 'pelcod-2400', 'pelcod-4800', 'pelcod-9600', 'pelcod-2400'], 'presetForProtocol: Pelco-D by line rate');
  for (const p of PROTOCOLS) assert.ok(presetForProtocol(p.id) === null || presetForProtocol(p.id)!.values.baud === undefined || presetForProtocol(p.id, p.defaultBaud)!.values.baud === p.defaultBaud, `presetForProtocol: ${p.id} at its standard rate`);

  // The probe: a number means DEC: settings; 0.21.19 answers NAN and queues -113.
  assert.deepEqual(['115200', ' 9600\r', 'NAN', '-113,"Undefined header"', ''].map(probeSupports), [true, true, false, false, false], 'probeSupports');
  assert.match(setupError(-222), /range/, 'setupError: -222');
  assert.match(setupError(-221), /CAN FD/, 'setupError: -221');
  assert.match(setupError(-113), /Analyze -> Decoder/, 'setupError: -113');
  assert.ok([-104, -108, -109, -224].every((c) => !setupError(c).startsWith('device error')), 'setupError: every DEC: error has words');
  assert.equal(setupError(-999), 'device error -999', 'setupError: an unknown code');

  // decoder_setup's arguments: routed per protocol, refused where a protocol has no such setting.
  const args = (a: Record<string, unknown>) => { const r = setupFromArgs(a); return 'error' in r ? r.error : r.edits; };
  assert.deepEqual(args({ preset: 'sony9' }), presetEdits(SETUP_PRESETS[0]), 'setupFromArgs: a preset');
  assert.deepEqual(args({ protocol: 'RS485', baud: 38400, parity: 'odd' }), { protocol: 'RS485', on: true, baud: 38400, parity: 'ODD' }, 'setupFromArgs: framing, keywords upper case');
  assert.deepEqual(args({ protocol: 'CANFD', bitrate: 250000, fd_bitrate: 1000000 }), { protocol: 'CAN', on: true, canBitrate: 250000, fdBitrate: 1000000 }, 'setupFromArgs: CANFD is the CAN decoder');
  assert.deepEqual(args({ protocol: 'LIN', baud: 9600, source: 'CHAN2' }), { protocol: 'LIN', on: true, linBaud: 9600, channel: 'CHAN2' }, 'setupFromArgs: LIN baud and source');
  assert.deepEqual(args({ protocol: 'SPI', data_bits: 12, hysteresis_v: 0.1 }), { protocol: 'SPI', on: true, spiBits: 12, hystMode: 'MAN', hyst: 0.1 }, 'setupFromArgs: SPI bits, manual hysteresis');
  assert.deepEqual(args({ on: false }), { on: false }, 'setupFromArgs: switch off');
  assert.equal(args({}), 'give a protocol or a preset (or on:false to switch the decoder off)', 'setupFromArgs: nothing to do');
  assert.equal(args({ protocol: 'RS232', polarity: 'NORM' }), 'polarity does not apply to RS232', 'setupFromArgs: RS-232 polarity is fixed');
  assert.equal(args({ protocol: 'DMX512', baud: 9600 }), 'baud does not apply to DMX512', 'setupFromArgs: DMX512 framing is fixed');
  assert.equal(args({ preset: 'visca', protocol: 'RS485' }), 'preset visca is for RS232, not RS485', 'setupFromArgs: preset and protocol disagree');
  assert.equal(args({ protocol: 'UART', hysteresis_v: 0.1, hysteresis_auto: true }), 'hysteresis_v and hysteresis_auto:true exclude each other', 'setupFromArgs: both hysteresis modes');
  const err = (a: unknown) => { const r = validate('decoder_setup', a); return 'error' in r ? r.error : null; };
  assert.equal(err({ protocol: 'RS485', baud: 49 }), 'baud must be at least 50', 'validate decoder_setup: baud 49 by the schema');
  assert.equal(err({ protocol: 'RS485', stop_bits: 3 }), 'stop_bits must be one of 1, 1.5, 2', 'validate decoder_setup: stop 3 by the schema');
  assert.equal(err({ protocol: 'OFF' }), `protocol must be one of UART, RS232, RS485, DMX512, I2C, SPI, LIN, CAN, RS422, CANFD`, 'validate decoder_setup: OFF is on:false');
  assert.equal(err({ protocol: 'DMX512', parity: 'EVEN' }), 'parity does not apply to DMX512', 'validate decoder_setup: the cross rule');
  assert.equal(err({ preset: 'dmx' }), null, 'validate decoder_setup: a preset alone');
  const tool = CATALOG.find((t) => t.name === 'decoder_setup')!;
  for (const a of SETUP_ARGS) assert.ok(a in tool.inputSchema.properties, `decoder_setup: declares ${a}`);
  assert.equal(isWrite('decoder_setup', { preset: 'dmx' }), true, 'isWrite: decoder_setup is a write (blocked by the lock)');
  assert.equal(tool.annotations.readOnlyHint, false, 'decoder_setup: not read-only');
}

// --- standalone stdio MCP server (#101): finding the port, the busy message, the Web Serial adapter, PNG
{
  const zt = (vendorId: string, productId: string, path = '/dev/cu.usbmodem1101') => ({ path, vendorId, productId });
  assert.equal(findZt703s([zt('0483', '572a')])?.path, '/dev/cu.usbmodem1101', 'findZt703s: lower case (macOS, Linux)');
  assert.equal(findZt703s([{ path: 'COM1' }, zt('0483', '572A', 'COM3')])?.path, 'COM3', 'findZt703s: upper case (Windows), a port without IDs skipped');
  assert.equal(findZt703s([zt('0483', '5740'), zt('1a86', '572a'), { path: '/dev/ttyS0' }]), null, 'findZt703s: no match');
  assert.equal(findZt703s([zt('0483', '572a', '/dev/ttyACM0'), zt('0483', '572a', '/dev/ttyACM1')])?.path, '/dev/ttyACM0', 'findZt703s: two devices, the first');
  assert.equal(findZt703s([]), null, 'findZt703s: nothing plugged in');

  assert.equal(busyMessage(new Error('Error: Resource busy, cannot open /dev/cu.usbmodem1101')), BUSY_TEXT, 'busyMessage: macOS');
  assert.equal(busyMessage(new Error('Error Resource temporarily unavailable Cannot lock port')), BUSY_TEXT, 'busyMessage: Linux with lock:true');
  assert.equal(busyMessage(new Error('Opening COM3: Access denied')), BUSY_TEXT, 'busyMessage: Windows');
  assert.equal(busyMessage(Object.assign(new Error('open failed'), { code: 'EBUSY' })), BUSY_TEXT, 'busyMessage: an EBUSY code');
  assert.equal(busyMessage('Error: Resource busy'), BUSY_TEXT, 'busyMessage: a bare string');
  assert.equal(busyMessage(new Error('Error: No such file or directory, cannot open /dev/cu.usbmodem1101')), null, 'busyMessage: a missing port is not busy');
  assert.equal(busyMessage(null), null, 'busyMessage: no error');
  assert.match(BUSY_TEXT, /^The ZT703S is in use \(LZ OpenOSC Desk has it open\)\. Use the app's MCP server \(Agent access\) or close the app\.$/, 'busyMessage: the text');

  assert.equal(portArg(['--port', '/dev/cu.usbmodem1101']), '/dev/cu.usbmodem1101', 'portArg: --port path');
  assert.equal(portArg(['--port=COM3']), 'COM3', 'portArg: --port=path');
  assert.equal(portArg([]), undefined, 'portArg: none');
  assert.ok(typeof portArg(['--port']) === 'object' && typeof portArg(['--port', '--x']) === 'object', 'portArg: no path is an error');

  assert.deepEqual(stdioTools().map((t) => t.name), CATALOG.map((t) => t.name), 'stdio: the tool list is the CATALOG');

  // The adapter over a fake `serialport` object: open, both streams, close; never more than that.
  const fake = () => {
    const e = new EventEmitter() as EventEmitter & NodeSerial & { wrote: string[]; calls: string[] };
    e.isOpen = false; e.wrote = []; e.calls = [];
    e.open = (cb) => { e.calls.push('open'); e.isOpen = true; queueMicrotask(() => cb(null)); };
    e.close = (cb) => { e.calls.push('close'); e.isOpen = false; queueMicrotask(() => cb(null)); };
    e.write = (d, cb) => { e.wrote.push(new TextDecoder().decode(d)); queueMicrotask(() => cb(null)); return true; };
    return e;
  };
  const devs: ReturnType<typeof fake>[] = [];
  const opener = (path: string, baud: number) => { assert.equal([path, baud].join(), '/dev/x,115200'); const d = fake(); devs.push(d); return d; };
  const port = nodePort('/dev/x', { usbVendorId: 0x0483, usbProductId: 0x572a }, opener);
  await port.open({ baudRate: 115200 });
  const w = port.writable!.getWriter();
  await w.write(new TextEncoder().encode('*IDN?\n'));
  const r = port.readable!.getReader();
  devs[0].emit('data', Buffer.from('OpenOSC\n'));
  assert.equal(new TextDecoder().decode((await r.read()).value), 'OpenOSC\n', 'NodePort: data events become the readable');
  assert.deepEqual(devs[0].wrote, ['*IDN?\n'], 'NodePort: the writable writes to the port');
  devs[0].emit('close');
  assert.equal((await r.read()).done, true, 'NodePort: a closed port ends the readable (src/link.ts sees the loss)');
  await port.close();
  await port.close();
  assert.deepEqual(devs[0].calls, ['open', 'close'], 'NodePort: open and close once; DTR/RTS never set');
  const busyPort = nodePort('/dev/x', { usbVendorId: 0x0483, usbProductId: 0x572a }, () => { throw new Error('Cannot lock port'); });
  await assert.rejects(busyPort.open({ baudRate: 115200 }), /Cannot lock port/);
  assert.equal(busyMessage(busyPort.lastError), BUSY_TEXT, 'NodePort: keeps the open error for the exit message');

  // navigator.serial over SerialPort.list(): new port objects each time (a profile switch looks for a new one).
  const serial = nodeSerial(async () => [{ path: '/dev/ttyS0' }, zt('0483', '572A', '/dev/ttyACM0')], opener);
  const [a] = await serial.getPorts(), [b] = await serial.getPorts();
  assert.ok(a !== b && matches(a as unknown as SerialPort), 'nodeSerial: a fresh port that src/link.ts matches');
  assert.equal(serial.ports.length, 2, 'nodeSerial: remembers each port made');
  const none = nodeSerial(async () => [], opener);
  assert.deepEqual(await none.getPorts(), [], 'nodeSerial: nothing plugged in');
  await assert.rejects(none.requestPort(), (e: Error) => e.name === 'NotFoundError' && /No port selected/.test(e.message), 'nodeSerial: requestPort says what Chromium says');
  const fixed = nodeSerial(async () => [], opener, '/dev/x');
  const [f] = await fixed.getPorts();
  assert.ok((f as NodePort).path === '/dev/x' && matches(f as unknown as SerialPort), 'nodeSerial: --port is used without a listing');

  // BMP → PNG: the firmware's RGB565 top-down screen, and a 24-bit bottom-up file.
  const bmp565 = (w: number, h: number, px: number[]) => {
    const b = new Uint8Array(66 + px.length * 2), v = new DataView(b.buffer);
    b.set([0x42, 0x4d]); v.setUint32(10, 66, true); v.setUint32(14, 40, true); v.setInt32(18, w, true); v.setInt32(22, -h, true);
    v.setUint16(26, 1, true); v.setUint16(28, 16, true); v.setUint32(30, 3, true);
    v.setUint32(54, 0xf800, true); v.setUint32(58, 0x07e0, true); v.setUint32(62, 0x001f, true);
    px.forEach((p, i) => v.setUint16(66 + i * 2, p, true));
    return b;
  };
  const p565 = bmpPixels(bmp565(2, 2, [0xf800, 0x07e0, 0x001f, 0xffff]));
  assert.ok(!('error' in p565));
  assert.deepEqual([...(p565 as { rgb: Uint8Array }).rgb], [255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255], 'bmpPixels: RGB565, top-down, white stays 255');
  const b24 = new Uint8Array(54 + 2 * 8), v24 = new DataView(b24.buffer); // 2x2, rows padded to 8 bytes, bottom row first
  b24.set([0x42, 0x4d]); v24.setUint32(10, 54, true); v24.setUint32(14, 40, true); v24.setInt32(18, 2, true); v24.setInt32(22, 2, true);
  v24.setUint16(26, 1, true); v24.setUint16(28, 24, true);
  b24.set([0, 0, 255, 0, 255, 0], 54); // bottom: red, green (stored BGR)
  b24.set([255, 0, 0, 1, 2, 3], 62); // top: blue, (3,2,1)
  assert.deepEqual([...(bmpPixels(b24) as { rgb: Uint8Array }).rgb], [0, 0, 255, 3, 2, 1, 255, 0, 0, 0, 255, 0], 'bmpPixels: 24-bit, bottom-up');
  assert.deepEqual(bmpPixels(new Uint8Array(10)), { error: 'not a BMP' }, 'bmpPixels: not a BMP');
  const trunc = bmp565(2, 2, [0, 0]);
  assert.deepEqual(bmpPixels(trunc), { error: 'BMP is truncated' }, 'bmpPixels: truncated');
  const lines = pngScanlines(p565 as { width: number; height: number; rgb: Uint8Array });
  assert.deepEqual([...lines.subarray(0, 7)], [0, 255, 0, 0, 0, 255, 0], 'pngScanlines: filter byte 0, then the row');
  const png = pngFile(2, 2, new Uint8Array(deflateSync(lines)));
  const dv = new DataView(png.buffer);
  assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 'pngFile: the signature');
  assert.deepEqual([dv.getUint32(16), dv.getUint32(20), png[24], png[25]], [2, 2, 8, 2], 'pngFile: IHDR 2x2, 8-bit RGB');
  const idatLen = dv.getUint32(33);
  assert.deepEqual([...inflateSync(png.subarray(41, 41 + idatLen))], [...lines], 'pngFile: IDAT inflates to the scanlines');
  const viaStream = await bmpToPngBytes(bmp565(2, 2, [0xf800, 0x07e0, 0x001f, 0xffff]));
  const sv = new DataView(viaStream.buffer, viaStream.byteOffset);
  assert.deepEqual([...inflateSync(viaStream.subarray(41, 41 + sv.getUint32(33)))], [...lines], 'bmpToPngBytes: CompressionStream gives zlib data');
}

// A bundled example's bytes, as the panel opens it.
function exOf(name: string) {
  const r = fromCapture(readFileSync(new URL(`../examples/${name}`, import.meta.url), 'utf8'));
  assert.ok('bytes' in r, name);
  return r.bytes;
}

// --- LANC (src/protocol/lanc.ts): frames between sync gaps, bit-complemented bytes, state table ---
{
  // One LANC frame on the wire as a normal-polarity UART reads it: every value bit-complemented,
  // start bits 1.3 ms apart (1.04 ms character + ~260 µs idle), frames one field apart.
  const wire = (frames: number[][], period = 0.020, t0 = 0.001, line = 'CH1'): SerialByte[] =>
    frames.flatMap((v, k) => v.map((x, i) => ({ t: t0 + k * period + i * 0.0013, value: x ^ 0xFF, line })));
  // Camera status: byte 4 the status code, byte 5 guide 3 (real-time counter mm:ss in bytes 6-7).
  const stby = [0, 0, 0, 0, 0xB4, 0x30, 0x12, 0x00], recSt = [0, 0, 0, 0, 0xA4, 0x30, 0x13, 0x00];
  const zoom = [0x28, 0x08, 0, 0, 0xB4, 0x30, 0x12, 0x00], rec = [0x18, 0x33, 0, 0, 0xB4, 0x30, 0x12, 0x00];
  const frames = [stby, zoom, zoom, zoom, rec, rec, rec, recSt];
  const cap = wire(frames);
  const ps = parseLanc(cap);
  assert.deepEqual(ps.map((p) => [p.kind, p.name, p.check]), [
    ['data', 'Status: cam standby', 'ok'], ...Array(3).fill(['command', 'Zoom tele, speed 4', 'ok']),
    ...Array(3).fill(['command', 'Start/stop (REC toggle)', 'ok']), ['data', 'Status: cam rec', 'ok'],
  ], 'lanc: frames, names and checks');
  // The XOR: 0x28 arrives as 0xD7; the packet carries the LANC value, the tooltip the wire byte.
  assert.deepEqual([cap[8].value, ps[1].bytes[0], ps[1].bytes[1], /on the wire \(normal-polarity UART\) D7 F7/.test(ps[1].info ?? '')], [0xD7, 0x28, 0x08, true], 'lanc: bytes are bit-complemented on the wire');
  assert.match(ps[1].detail, /^Camera special: Zoom tele, speed 4 · status cam standby · time 00:12$/, 'lanc: detail');
  const [st] = lancState(ps);
  assert.deepEqual([st.frames, st.okFrames, st.lastCommand, st.zoom, st.lastZoom, st.record, st.status, st.counter, st.fieldHz, st.standard],
    [8, 8, 'Start/stop (REC toggle)', 'stopped', 'Zoom tele, speed 4', 'recording', 'cam rec', 'time 00:13', 50, '50 Hz (PAL/625)'], 'lanc state: fields');
  assert.ok(st.period && Math.abs(st.period.median - 0.020) < 1e-9 && Math.abs(st.period.min - 0.020) < 1e-9, 'lanc state: frame period 20 ms');
  // Both commands are held for 3 frames, under the 5 the decoder asks for: a finding each.
  assert.deepEqual(st.short.map((r) => [r.name, r.frames]), [['Zoom tele, speed 4', 3], ['Start/stop (REC toggle)', 3]], 'lanc state: commands under 5 frames');
  const rows = lancRows(st), repeats = rows.find((r) => r.field === 'Command repeats')!;
  assert.deepEqual([LANC_REPEAT, repeats.finding, /Zoom tele, speed 4: 3 frames; Start\/stop \(REC toggle\): 3 frames \(under 5/.test(repeats.value), rows.find((r) => r.field === 'Field rate')!.value],
    [5, true, true, '50.0 Hz · 50 Hz (PAL/625)'], 'lanc rows: the repeats < 5 frames finding and the field rate');
  // Held for 5 frames (between status frames): no finding. A run at the record's edge is cut, not short.
  const held = lancState(parseLanc(wire([stby, ...Array(5).fill(zoom), stby, rec, rec])))[0];
  assert.deepEqual([held.short.length, held.runs.map((r) => [r.frames, r.cut])], [0, [[5, false], [2, true]]], 'lanc state: 5 frames pass, an edge run is cut');

  // The record starts inside a frame: the first burst has 5 bytes and is bad, the rest stay OK.
  const cut = parseLanc([...wire([zoom.slice(3)], 0.020, 0), ...wire(frames, 0.020, 0.012)]);
  assert.deepEqual([cut[0].check, cut[0].err, cut.slice(1).every((p) => p.check === 'ok')], ['bad', 'incomplete frame (record cut)', true], 'lanc: a cut first frame is bad');
  // Back-to-back bytes (a 9600 stream of another protocol) are no LANC frame; nor is a burst
  // without its sync gap. Pasted hex has no timing: 'none'.
  const tight = parseLanc(frames.flatMap((v, k) => v.map((x, i) => ({ t: k * 0.02 + i * (10 / 9600), value: x ^ 0xFF, line: 'A' }))));
  assert.match(tight[1].err ?? '', /^byte spacing 1\.04 ms: LANC start bits are 1\.2-1\.4 ms apart$/, 'lanc: back-to-back bytes are bad');
  const merged = parseLanc(wire([[...zoom, ...rec]], 0.020));
  assert.deepEqual(merged.map((p) => [p.name, p.check, p.err]), [['Zoom tele, speed 4', 'bad', 'no sync gap: 16 bytes in one burst, a LANC frame is 8'], ['Start/stop (REC toggle)', 'bad', 'no sync gap: 16 bytes in one burst, a LANC frame is 8']], 'lanc: a missing sync gap');
  const pasted = parseHex(`${hexOf(zoom.map((x) => x ^ 0xFF))} | ${hexOf(rec.map((x) => x ^ 0xFF))}`);
  assert.ok('bytes' in pasted);
  assert.deepEqual(interpret('lanc', pasted.bytes).map((p) => [p.name, p.check]), [['Zoom tele, speed 4', 'none'], ['Start/stop (REC toggle)', 'none']], 'lanc: pasted hex names commands, untimed');
  // Pasted without the |: no timing, so no missing gap either; cut into frames of 8, unchecked.
  const run = parseHex(hexOf([...zoom, ...rec].map((x) => x ^ 0xFF)));
  assert.ok('bytes' in run);
  assert.deepEqual(interpret('lanc', run.bytes).map((p) => [p.name, p.check, p.err]), [['Zoom tele, speed 4', 'none', undefined], ['Start/stop (REC toggle)', 'none', undefined]], 'lanc: pasted frames without | are not "no sync gap"');
  // One frame only: no period, and the note says why.
  const one = lancState(parseLanc(wire([zoom])))[0];
  assert.deepEqual([one.period, one.fieldHz, one.note, lancRows(one).find((r) => r.field === 'Frame period')!.value], [null, null, LANC_SHORT_NOTE, LANC_SHORT_NOTE], 'lanc state: a record shorter than a field');
  assert.equal(LANC_SHORT_NOTE, 'LANC needs a record of at least 20 ms (one field) to see the frame sync', 'lanc: short-record note text');
  // 60 Hz: 16.7 ms period.
  assert.deepEqual([lancState(parseLanc(wire(frames, 1 / 60)))[0].standard], ['60 Hz (NTSC/525)'], 'lanc state: 60 Hz field rate');

  // Command and status tables.
  assert.deepEqual([lancCommand(0x28, 0x1E), lancCommand(0x28, 0x10), lancCommand(0x28, 0x39), lancCommand(0x28, 0x34), lancCommand(0x1E, 0x09), lancCommand(0x18, 0x30), lancCommand(0x28, 0x47), lancCommand(0x38, 0x10), lancCommand(0x18, 0x01)],
    ['Zoom wide, speed 7', 'Zoom wide, speed 0', 'Zoom tele, fast', 'Zoom tele, speed 2 (no digital zoom)', 'Zoom tele, speed 4', 'Stop', 'Focus near', 'Command 0x38 0x10', 'Command 0x18 0x01'], 'lanc: command names');
  assert.deepEqual([lancData(0x20, 0x34, 0x12).text, lancData(0x40, 0x01, 0x92).text, lancData(0x51, 0x45, 0x41).text, lancData(0x80, 1, 2).text],
    ['counter 1234', 'hours -01, frame 12', 'remain 1:45', 'guide 8: 01 02'], 'lanc: bytes 6-7 by guide code');
  // Guide 3 and guide 4 frames together give the full real-time counter.
  const tc = lancState(parseLanc(wire([[0, 0, 0, 0, 0x06, 0x30, 0x56, 0x34], [0, 0, 0, 0, 0x06, 0x40, 0x01, 0x24], [0, 0, 0, 0, 0x06, 0x30, 0x57, 0x34]])))[0];
  assert.deepEqual([tc.counter, tc.status, tc.record, tc.lastCommand, tc.zoom], ['01:34:57:24', 'play', 'not recording', null, 'stopped'], 'lanc state: counter from guides 3 and 4');

  // Identify at 9600: LANC first, above Sony 9-pin, and said why.
  const id = identifyProtocol(cap, 9600);
  const at = (x: string) => id.candidates.findIndex((c) => c.id === x);
  assert.deepEqual([id.verdict, id.candidates[0].id, at('lanc') < at('sony9'), id.candidates[0].reason, id.candidates[0].baudNote],
    ['ok', 'lanc', true, '64 of 64 bytes in 8 frame-synced LANC (Control-L) telegrams', undefined], 'lanc identify: ranks first at 9600');
  // A timed back-to-back stream at 9600 (VISCA bytes, 8 per telegram) scores 0 as LANC.
  const viscaTimed = Array.from({ length: 4 }, (_, k) => [0x81, 0x01, 0x04, 0x07, 0x02, 0xFF, 0x90, 0x41].map((value, i) => ({ t: k * 0.02 + i * (10 / 9600), value, line: 'A' }))).flat();
  assert.equal(identifyProtocol(viscaTimed, 9600).candidates.find((c) => c.id === 'lanc')?.score, 0, 'lanc identify: timed back-to-back bytes are not LANC');
  // The bundled example: identified as LANC, zoom then REC, both held 6 frames; the other examples
  // never read as LANC.
  const lancEx = exOf('lanc-zoom-rec.json'), exSt = lancState(parseLanc(lancEx))[0];
  assert.deepEqual([identifyProtocol(lancEx, 9600).candidates[0].id, exSt.runs.map((r) => [r.name, r.frames]), exSt.short.length, exSt.record, exSt.counter, exSt.standard],
    ['lanc', [['Zoom tele, speed 4', 6], ['Start/stop (REC toggle)', 6]], 0, 'recording', '01:03:52:12', '50 Hz (PAL/625)'], 'lanc example: identify and state');
  for (const name of ['sony9-play-status.json', 'visca-zoom.json', 'dmx-breaks.json', 'probel-connect.json', 'panasonic-ptz.json']) {
    assert.notEqual(identifyProtocol(exOf(name)).candidates[0].id, 'lanc', `lanc identify: ${name} is not LANC`);
  }
}

// --- ASCII lines (src/protocol/asciiline.ts): terminators, command/reply pairing, command table ---
{
  const codes = (s: string) => [...s].map((c) => c.charCodeAt(0));
  // detectTerminator on bare bytes; idle(i): a pause follows byte i.
  const after = (...at: number[]) => (i: number) => at.includes(i);
  assert.deepEqual([
    detectTerminator(codes('PWR ON\rPWR?\r')),
    detectTerminator(codes('OK\nERR\n')),
    detectTerminator(codes('Out2 In1 All\r\nVer 1.23\r\n')),
    detectTerminator([0x02, ...codes('PON'), 0x03, 0x02, ...codes('QPW'), 0x03]),
    detectTerminator(codes('O1#P50#'), after(2)),
    detectTerminator(codes('1*2!3*4!'), after(3)),
    detectTerminator(codes('[POW1][INP2]'), after(5)),
    detectTerminator(codes('ABC')),
  ], ['CR', 'LF', 'CRLF', 'ETX', '#', '!', ']', null], 'ascii: detectTerminator for each kind, none for plain text');
  // CR not always followed by LF reads as CR; a printable mark without a pause after it is no terminator.
  assert.deepEqual([detectTerminator(codes('A\r\nB\rC\r')), detectTerminator(codes('1*2!3*4!x')), detectTerminator(codes('O1#P50#'))],
    ['CR', null, null], 'ascii: CRLF only when every CR has its LF; # and ! only before a pause or the end');

  // Timed lines: each string sent back to back at 9600 8N1 from t0.
  const BYTE = 10 / 9600;
  const tx = (line: string, t0: number, s: string): SerialByte[] => codes(s).map((value, i) => ({ t: t0 + i * BYTE, value, line }));
  const endOf = (t0: number, s: string) => t0 + s.length * BYTE;
  const join = (...v: SerialByte[][]) => v.flat().sort((a, b) => a.t - b.t);

  // The override beats detection: '!' commands sent back to back with no pause read as one
  // unterminated line, the user's '!' cuts them.
  const burst = tx('CH1', 0, '1*2!3*4!');
  assert.deepEqual([parseAscii(burst).map((p) => [p.name, p.check, p.err]), parseAscii(burst, 9600, '!').map((p) => [p.name, p.check])],
    [[['1*2!3*4!', 'bad', 'no terminator']], [['1*2!', 'none'], ['3*4!', 'none']]], 'ascii: the terminator override beats detection');
  // Non-printables shown as <0D>; a control byte mid-line, or a framing error, makes the line bad.
  const bell = parseAscii(join(tx('CH1', 0, 'A\x07B\r'), tx('CH1', 0.5, 'OK\r')));
  const fe = tx('CH1', 0, 'PWR\r'); fe[1].err = 'framing';
  const par = tx('CH1', 0, 'PWR\r'); par[2].err = 'parity';
  assert.deepEqual([showBytes([0x41, 0x0D, 0x0A, 0x7F]), bell.map((p) => [p.detail, p.check, p.err]), parseAscii(join(fe, tx('CH1', 0.5, 'X\r')))[0].err, parseAscii(par)[0].check],
    ['A<0D><0A><7F>', [['A<07>B<0D>', 'bad', 'control byte <07> at byte 2'], ['OK<0D>', 'none', undefined]], 'framing error at byte 2', 'bad'], 'ascii: <0D> display, control byte and line errors are bad');

  // ETX lines framed as STX text ETX: the leading STX is framing, not a bad control byte; the text
  // gate passes; a STX inside the text still is one.
  const etx = join(tx('CH1', 0, '\x02PON\x03'), tx('CH1', 0.2, '\x02QPW\x03'), tx('CH1', 0.4, '\x02P\x02F\x03'));
  assert.deepEqual([parseAscii(etx).map((p) => [p.name, p.check, p.err]), asciiPlausible(etx)],
    [[['PON', 'none', undefined], ['QPW', 'none', undefined], ['P<02>F', 'bad', 'control byte <02> at byte 3']], true], 'ascii: STX/ETX lines are well-formed');

  // Pairing. 'B' is the controller (it speaks after the pauses), 'A' the device: the line name does
  // not decide. PWR ON answered 5 ms after its end, INPUT 3 never, PWR? answered 30 ms after.
  const talk = join(
    tx('B', 0, 'PWR ON\r'), tx('A', endOf(0, 'PWR ON\r') + 0.005, 'PWR=1\r\n'),
    tx('B', 0.3, 'INPUT 3\r'),
    tx('B', 2.0, 'PWR?\r'), tx('A', endOf(2.0, 'PWR?\r') + 0.030, 'PWR=1\r\n'),
  );
  const ps = parseAscii(talk);
  assert.deepEqual(ps.map((p) => [p.line, p.kind, p.name, p.check]),
    [['B', 'command', 'PWR ON', 'none'], ['A', 'reply', 'PWR=1', 'none'], ['B', 'command', 'INPUT 3', 'none'], ['B', 'command', 'PWR?', 'none'], ['A', 'reply', 'PWR=1', 'none']], 'ascii: the controller is the wire that speaks after the pauses');
  const near = (a: number | null, b: number) => a !== null && Math.abs(a - b) < 1e-9;
  const tm = asciiPairing(ps, talk);
  assert.deepEqual(tm.pairs.map((p) => [p.cmd.name, p.reply?.name ?? null, p.state]), [['PWR ON', 'PWR=1', 'answered'], ['INPUT 3', null, 'unanswered'], ['PWR?', 'PWR=1', 'answered']], 'ascii pairing: commands with their replies, past 1 s unanswered');
  assert.ok(near(tm.pairs[0].replyS, 0.005) && near(tm.pairs[2].replyS, 0.030), 'ascii pairing: reply time from the command end');
  assert.deepEqual([ASCII_REPLY_S, tm.packets.filter((p) => /no reply within 1000 ms/.test(p.info ?? '')).map((p) => p.name)], [1, ['INPUT 3']], 'ascii pairing: the unanswered command is marked in the packet table');
  // A custom timeout of 20 ms: the 30 ms reply is late, its command unanswered; the reply pairs with nothing.
  const tight = asciiPairing(ps, talk, { replyS: 0.020 });
  assert.deepEqual(tight.pairs.map((p) => p.state), ['answered', 'unanswered', 'unanswered'], 'ascii pairing: a custom reply timeout');
  // The capture ends 200 ms after a command: pending, not unanswered.
  const cut = join(talk, tx('B', 3.0, 'MUTE\r'));
  assert.deepEqual(asciiPairing(parseAscii(cut), cut).pairs.at(-1)!.state, 'pending', 'ascii pairing: a command the capture ended on is pending');
  // One wire alone has no controller: its lines are data, nothing is paired.
  assert.deepEqual([controllerLine([{ line: 'A', t: 0, end: 1 }]), parseAscii(tx('CH1', 0, 'X\r'))[0].kind], [null, 'data'], 'ascii: one wire has no controller');

  // The command table: shapes with digits collapsed, distinct reply shapes, min/max reply time.
  assert.deepEqual([collapseDigits('1*2!'), collapseDigits('3*4!'), collapseDigits('Ver 1.23.0004')], ['#*#!', '#*#!', 'Ver #.#.#'], 'ascii: collapseDigits');
  const table = asciiCommandTable(tm.pairs);
  assert.deepEqual(table.map((r) => [r.pattern, r.count, r.replies, r.unanswered]), [['INPUT #', 1, [], 1], ['PWR ON', 1, ['PWR=#'], 0], ['PWR?', 1, ['PWR=#'], 0]], 'ascii table: rows');
  assert.ok(near(table[1].minReplyMs, 5) && near(table[1].maxReplyMs, 5) && table[0].minReplyMs === null, 'ascii table: reply times in ms');
  // Many different replies to one poll keep the first REPLIES_MAX shapes.
  const poll = join(...Array.from({ length: 8 }, (_, k) => [tx('B', k, 'ST\r'), tx('A', endOf(k, 'ST\r') + 0.01 + k * 0.001, `${'x'.repeat(k + 1)}\r`)]).flat());
  const pollRow = asciiCommandTable(asciiPairing(parseAscii(poll), poll).pairs)[0];
  assert.deepEqual([pollRow.count, pollRow.replies.length, REPLIES_MAX], [8, 5, 5], 'ascii table: replies capped');
  assert.ok(near(pollRow.minReplyMs, 10) && near(pollRow.maxReplyMs, 17), 'ascii table: min and max over the pairs');
  assert.deepEqual([parseReplyMs('250', 1000), parseReplyMs('x', 1000), parseReplyMs('1', 1000), parseReplyMs('', 700)], [250, 1000, 10, 700], 'ascii: reply timeout field');

  // The bundled example: ASCII first; 1*2! three times as one shape, Q unanswered.
  const ex = exOf('ascii-switcher.json'), exPs = parseAscii(ex);
  const exId = identifyProtocol(ex, 9600);
  assert.deepEqual([exId.verdict, exId.candidates[0].id, exId.candidates[0].reason], ['ok', 'ascii', '76 of 76 bytes in 9 terminated ASCII line (RS-232) telegrams'], 'ascii identify: the example ranks ASCII first');
  const exRows = asciiCommandTable(asciiPairing(exPs, ex).pairs);
  assert.deepEqual(exRows.map((r) => [r.pattern, r.count, r.replies, r.unanswered]), [['#*#!', 3, ['Out# In# All'], 0], ['Q', 1, [], 1], ['V', 1, ['Ver #.#.#'], 0]], 'ascii example: command table');
  // ASCII inside a specific protocol never outranks it: Panasonic PTZ ('#' commands, STX/ETX
  // replies) and TSL 5.0 (DLE/STX framed, binary header around the text).
  assert.equal(identifyProtocol(exOf('panasonic-ptz.json')).candidates[0].id, 'panaptz', 'ascii identify: Panasonic PTZ stays first');
  const tsl5 = (index: number, text: string) => {
    const t = codes(text);
    return hexOf([0xFE, 0x02, 10 + t.length, 0, 0, 0, 0, 0, index, 0, 0xC9, 0, t.length, 0, ...t]);
  };
  const tslHex = [tsl5(1, 'CAM 1 PREVIEW'), tsl5(2, 'CAM 2 PROGRAM'), tsl5(3, 'VT 1'), tsl5(1, 'CAM 1 PREVIEW')].join(' | ');
  const tslBytes = (() => { const r = parseHex(tslHex); assert.ok('bytes' in r); return r.bytes; })();
  assert.deepEqual([parseTsl5(tslBytes).every((p) => p.check === 'ok'), identifyProtocol(tslBytes).candidates[0].id, asciiPlausible(tslBytes)], [true, 'tsl5', false], 'ascii identify: TSL 5.0 stays first, its binary header fails the text gate');
  // Binary with a stray 0D reads as no text; packets survive JSON.
  assert.equal(asciiPlausible(tx('CH1', 0, '\x81\x01\x04\x00\x02\xFF\r')), false, 'ascii: binary is not plausible text');
  assert.deepEqual(JSON.parse(JSON.stringify(exPs)), exPs, 'ascii: packets are JSON-serialisable');
}

// --- MIDI (src/protocol/midi.ts, midistate.ts, #131): status bytes, running status, real time,
// MTC, MSC, clock tempo and the per-line state ----------------------------------------------------
{
  const BYTE = 10 / MIDI_LINE.baud;
  // Bytes back to back from t0 at the 31250 character time; pasted hex has no timing.
  const timed = (v: number[], t0 = 0, line = 'CH1'): SerialByte[] => v.map((value, i) => ({ t: t0 + i * BYTE, value, line }));
  const pasted = (hex: string) => { const r = parseHex(hex); assert.ok('bytes' in r, hex); return r.bytes; };
  const midi = (hex: string) => parseMidi(pasted(hex));
  const row = (rows: { field: string; value: string; finding: boolean }[], f: string) => rows.find((r) => r.field === f);

  // Running status: one status byte, three notes; the left-out status is said in the tooltip.
  const run = midi('90 3C 64 40 64 43 64');
  assert.deepEqual(run.map((p) => [p.name, p.detail, p.check, p.bytes.length]), [
    ['Note On', 'ch 1 · C4 (60) · velocity 100', 'none', 3], ['Note On', 'ch 1 · E4 (64) · velocity 100', 'none', 2], ['Note On', 'ch 1 · G4 (67) · velocity 100', 'none', 2],
  ], 'midi: running status');
  assert.match(run[1].info ?? '', /^running status 90h/, 'midi: running status in the tooltip');
  // A clock byte inside a Note On: both come out, the note whole, the clock on its own.
  const inNote = parseMidi(timed([0x90, 0xF8, 0x3C, 0x64]));
  assert.deepEqual(inNote.map((p) => [p.name, hexOf(p.bytes), p.check]), [['Note On', '90 3C 64', 'none'], ['Timing Clock', 'F8', 'none']], 'midi: real time inside a message');
  // Running status survives real time: F8 between two running-status notes.
  assert.deepEqual(midi('90 3C 64 F8 40 64').map((p) => p.name), ['Note On', 'Timing Clock', 'Note On'], 'midi: running status across a clock byte');
  // Note On velocity 0 is a Note Off.
  assert.deepEqual(midi('90 3C 00').map((p) => [p.name, p.detail]), [['Note Off', 'ch 1 · C4 (60) · velocity 0 (Note On, velocity 0)']], 'midi: Note On velocity 0 reads as Note Off');

  // Pitch Bend: 14 bits LSB first, centre 2000h.
  assert.deepEqual([pitchBend(0x00, 0x40), pitchBend(0x00, 0x00), pitchBend(0x7F, 0x7F)], [0, -8192, 8191], 'midi: pitch bend centre and extremes');
  assert.deepEqual(midi('E1 00 40 7F 7F 00 00').map((p) => p.detail), ['ch 2 · 0 (raw 2000h)', 'ch 2 · +8191 (raw 3FFFh)', 'ch 2 · -8192 (raw 0000h)'], 'midi: pitch bend in the packet list');
  // Controllers and Program Change, 1-based with the raw value.
  assert.deepEqual(midi('B0 07 64 40 7F 7B 00 C9 05').map((p) => [p.name, p.detail]), [
    ['CC 7 Volume', 'ch 1 · Volume = 100'], ['CC 64 Sustain', 'ch 1 · Sustain = 127'], ['CC 123 All Notes Off', 'ch 1 · All Notes Off = 0'], ['Program Change', 'ch 10 · program 6 (raw 5)'],
  ], 'midi: controller names and program change');

  // Errors: a data byte with no status before it; a SysEx cut by a status byte or the record end.
  const orphan = midi('3C 64 90 3C 64');
  assert.deepEqual(orphan.map((p) => [p.name, p.check, p.err]), [['Data bytes', 'bad', '2 data bytes with no running status'], ['Note On', 'none', undefined]], 'midi: data bytes without status are bad');
  const cut = midi('F0 41 10 42 90 3C 64');
  assert.deepEqual(cut.map((p) => [p.name, p.check, p.err]), [['SysEx', 'bad', 'SysEx not closed by F7 before the next status byte'], ['Note On', 'none', undefined]], 'midi: SysEx without F7 is bad');
  assert.deepEqual(midi('F0 00 20 33 01').map((p) => [p.detail, p.err]), [['manufacturer 00 20 33 · 5 bytes, no F7', 'SysEx not closed by F7 (record ends)']], 'midi: SysEx cut by the record end, 3-byte ID');
  assert.deepEqual(midi('F0 41 10 F8 42 F7').map((p) => [p.name, p.detail, p.check]), [['Timing Clock', '', 'none'], ['SysEx', 'manufacturer 41 · 5 bytes', 'none']], 'midi: real time inside a SysEx');

  // MTC quarter frames: eight pieces give 01:02:03:04, the rate from piece 7 bits 1-2, each code.
  const qf = (h: number, m: number, sec: number, f: number, rate: number) =>
    [f & 0xF, f >> 4, sec & 0xF, sec >> 4, m & 0xF, m >> 4, h & 0xF, (h >> 4) | (rate << 1)].map((d, n) => (n << 4) | d);
  const qfHex = (v: number[]) => v.map((d) => `F1 ${hx(d)}`).join(' ');
  for (const [code, rate, text] of [[0, '24', '01:02:03:04'], [1, '25', '01:02:03:04'], [2, '29.97 DF', '01:02:03;04'], [3, '30', '01:02:03:04']] as const) {
    const st = midiState(midi(qfHex(qf(17, 2, 3, 4, code))))[0];
    assert.deepEqual([st.mtc?.time.h, st.mtc?.time.rate, st.mtc?.direction, row(midiRows(st), 'Time code')?.value],
      [17, rate, 'forward', `${text.replace(/^01/, '17')} @ ${rate} fps (quarter frames, forward)`], `midi: quarter frames assemble, rate code ${code}`);
  }
  // Backward (pieces 7..0) assembles too; a piece out of sequence is bad and restarts the assembly.
  assert.deepEqual(midiState(midi(qfHex(qf(1, 0, 0, 10, 1).reverse())))[0].mtc?.direction, 'backward', 'midi: backward quarter frames');
  const skip = midi(qfHex(qf(1, 0, 0, 0, 1)).replace('F1 20 ', ''));
  assert.deepEqual([skip.filter((p) => p.check === 'bad').map((p) => p.err), midiState(skip)[0].mtc],
    [['quarter frame piece 3 after piece 1: out of sequence'], null], 'midi: an out-of-order quarter frame is flagged');
  // Full frame: rate in bits 5-6 of the hours byte.
  assert.deepEqual(midi('F0 7F 7F 01 01 41 1E 3B 1D F7').map((p) => [p.name, p.detail]), [['MTC Full Frame', '01:30:59;29 @ 29.97 DF fps']], 'midi: MTC full frame');

  // Continuity, timed at 25 fps (a quarter frame every 10 ms): two frames per eight pieces fits,
  // a 2-second jump and a frozen time are findings.
  const mtcRun = (frames: number[]) => frames.flatMap((f, c) => qf(1, 0, Math.floor(f / 25), f % 25, 1).flatMap((d, n) => timed([0xF1, d], (8 * c + n) * 0.010)));
  const ok = midiState(parseMidi(mtcRun([0, 2, 4, 6])))[0];
  assert.deepEqual([ok.jumps.length, ok.freezes.length, row(midiRows(ok), 'MTC continuity')], [0, 0, { field: 'MTC continuity', value: '4 assembled times, continuous', finding: false }], 'midi: continuous MTC');
  const jumpy = midiState(parseMidi(mtcRun([0, 2, 52, 52])))[0];
  assert.deepEqual([jumpy.jumps.map((j) => [j.from, j.to, j.frames]), jumpy.freezes.map((j) => j.to), row(midiRows(jumpy), 'MTC continuity')?.finding],
    [[['01:00:00:02', '01:00:02:02', 50]], ['01:00:02:02'], true], 'midi: MTC jump and freeze are findings');

  // MSC GO for cue 12.5, all-call, lighting.
  const go = [0xF0, 0x7F, 0x7F, 0x02, 0x01, 0x01, 0x31, 0x32, 0x2E, 0x35, 0xF7];
  assert.deepEqual([mscOf(go)?.command, mscOf(go)?.cue, mscOf(go)?.format], ['GO', { number: '12.5' }, 'Lighting'], 'midi: MSC GO with Q number');
  assert.deepEqual(parseMidi(timed(go)).map((p) => [p.name, p.detail]), [['MSC GO', 'GO Q 12.5 · Lighting · device all-call']], 'midi: MSC in the packet list');
  assert.equal(mscOf([0xF0, 0x7F, 0x01, 0x02, 0x10, 0x01, 0x31, 0x00, 0x32, 0xF7])?.text, 'GO Q 1 · list 2', 'midi: MSC Q list after 00');
  // STANDBY_+ carries a Q_list only, OPEN_CUE_PATH a Q_path only, SET_CLOCK a time then a Q_list.
  assert.deepEqual([[0x11, [0x35]], [0x1D, [0x37]], [0x18, [0x21, 0x02, 0x03, 0x04, 0x00, 0x39]]].map(([c, d]) => mscOf([0xF0, 0x7F, 0x01, 0x02, 0x10, c as number, ...(d as number[]), 0xF7])?.text),
    ['STANDBY_+ list 5', 'OPEN_CUE_PATH path 7', 'SET_CLOCK list 9 at 01:02:03:04'], 'midi: MSC cue fields by command');

  // Clock tempo: 24 per quarter note, 20.833 ms apart is 120 BPM; pasted hex has no timing.
  const clocks = Array.from({ length: 25 }, (_, k) => timed([0xF8], k * 60 / (120 * 24))).flat();
  const tempo = midiState(parseMidi(clocks))[0];
  assert.ok(tempo.tempo && Math.abs(tempo.tempo.bpm - 120) < 1e-6, 'midi: tempo from the clock spacing is 120 BPM');
  assert.deepEqual([row(midiRows(tempo), 'Clock tempo')?.value, row(midiRows(midiState(midi('F8 F8 F8 F8'))[0]), 'Clock tempo')?.value],
    ['120.0 BPM (25 clocks)', 'no timing (pasted hex)'], 'midi: tempo row, timed and pasted');

  // Notes held and the last program, per channel; Note Off (either form) releases.
  const held = midiState(midi('C0 04 90 3C 64 40 64 43 64 80 40 00 90 3C 00 C0 07 91 30 50'))[0];
  assert.deepEqual(held.channels.map((c) => [c.ch, c.program, c.notes]), [[1, 7, [67]], [2, null, [48]]], 'midi state: notes held and last program');
  assert.equal(row(midiRows(held), 'Channel 1')?.value, 'program 8 · notes held G4 (67)', 'midi rows: channel line');

  // The bundled example: identified as MIDI at 31250; its state is the one make-captures writes.
  const exBytes = (name: string) => { const r = fromCapture(readFileSync(new URL(`../examples/${name}`, import.meta.url), 'utf8')); assert.ok('bytes' in r, name); return r; };
  const ex = exBytes('midi-show.json');
  const exId = identifyProtocol(ex.bytes, 31250), exSt = midiState(parseMidi(ex.bytes))[0];
  assert.deepEqual([exId.verdict, exId.candidates[0].id, exSt.channels.map((c) => [c.program, c.notes, c.cc]), exSt.bad, exSt.msc, exSt.transport, exSt.mtc?.time.rate, exSt.jumps.length],
    ['ok', 'midi', [[5, [67, 72], { 7: 100, 64: 127 }]], 0, 'GO Q 12.5 · Lighting', 'Start', '25', 0], 'midi example: identify and state');
  assert.ok(exSt.tempo && Math.abs(exSt.tempo.bpm - 120) < 0.5, 'midi example: 120 BPM');
  // The other examples still rank their own protocol first, at their own line rate.
  for (const name of ['sony9-play-status.json', 'visca-zoom.json', 'probel-connect.json', 'panasonic-ptz.json', 'lanc-zoom-rec.json', 'dmx-breaks.json', 'rdm-device-info.json', 'ascii-switcher.json']) {
    const c = exBytes(name);
    assert.equal(identifyProtocol(c.bytes, c.meta.lines[0].baud).candidates[0].id, c.meta.protocol, `midi identify: ${name} still ranks ${c.meta.protocol} first`);
  }
  // An idle MIDI line (clock and active sensing only) and random bytes at 31250 do not read as MIDI.
  const idle = identifyProtocol(Array.from({ length: 40 }, (_, k) => timed([k % 2 ? 0xFE : 0xF8], k * 0.01)).flat(), 31250);
  assert.equal(idle.candidates.find((c) => c.id === 'midi')?.score, 0, 'midi identify: a clock-only line scores 0');
  let seed = 4321;
  const noise = Array.from({ length: 400 }, (_, k) => { seed = (seed * 1103515245 + 12345) >>> 0; return { t: k * BYTE, value: seed >>> 24, line: 'N' }; });
  assert.ok((identifyProtocol(noise, 31250).candidates.find((c) => c.id === 'midi')?.score ?? 0) < 0.5, 'midi identify: random bytes score under 0.5');
}

// --- X-Y: CH1 → x over 10 divisions, CH2 → y over 8 (the meter's ui/scope/xy.cpp); 0 V at its offset ----
{
  const W = 1000, H = 800;
  const px = (a: ReturnType<typeof xyAxis>, v: number) => a.at + v * a.perV;
  near(px(xyAxis(1, 0, W, 10), 0), 500, 1e-9, 'xy: 0 V, no offset → centre');
  near(px(xyAxis(1, 0, W, 10), 2), 700, 1e-9, 'xy: CH1 +2 V at 1 V/div → two divisions right');
  near(H - px(xyAxis(1, 0, H, 8), 1), 300, 1e-9, 'xy: CH2 +1 V at 1 V/div → one division up');
  near(px(xyAxis(10, 0, W, 10), 20), 700, 1e-9, 'xy: probe ×10 (10 V/div) scales');
  near(px(xyAxis(1, 1, W, 10), 0), 600, 1e-9, 'xy: +1 div offset puts 0 V one division right');
  const ax = xyAxis(0.5, 0, W, 10), ay = xyAxis(0.5, 0, H, 8);
  const slopes = [-1.3, -0.4, 0.2, 0.9, 1.7].map((v) => (H - px(ay, v) - H / 2) / (px(ax, v) - W / 2));
  assert.ok(slopes.every((k) => Math.abs(k - slopes[0]) < 1e-9) && slopes[0] < 0, 'xy: one sine on both → a line through the centre, rising right (y down on canvas)');

  const f = (ch: 0 | 1, seq: number, n = 4): Frame => ({ ch, seq, xinc: 1, xorig: 0, volts: new Float32Array(n) });
  const a = f(0, 7), b = f(1, 7);
  assert.deepEqual(xyPair([b, a]), [a, b], 'xyPair: same acquisition → [CH1, CH2]');
  assert.equal(xyPair([a, f(1, 8)]), null, 'xyPair: two acquisitions → none');
  assert.equal(xyPair([a]), null, 'xyPair: one channel → none');
  assert.equal(xyPair([a, f(1, 7, 5)]), null, 'xyPair: different lengths → none');
  assert.equal(xyPair([{ ...a, lo: a.volts, hi: a.volts }, b]), null, 'xyPair: PEAK buckets → none');
}

// --- RS-422: no decoder of its own in the firmware (bve/OpenOSC docs/DECODER_RS485_DMX512.md, "RS-422"):
// every choice of it runs the RS-485 decoder on CH1 − CH2, or on the host one pair or each line vs GND ---
{
  const ids = DEC_CHOICES.map((c) => c.id);
  assert.deepEqual(ids.slice(ids.indexOf('RS485'), ids.indexOf('RS485') + 2), ['RS485', 'RS422'], 'decoder choices: RS-422 right after RS-485');
  assert.deepEqual(DEC_CHOICES.find((c) => c.id === 'RS422')?.label, 'RS-422', 'decoder choices: RS-422 by name');
  assert.equal(choiceProtocol('RS422'), 'RS485', 'RS-422 runs the RS-485 decoder');
  assert.deepEqual(choiceEdits('RS422'), { protocol: 'RS485', on: true, rs485Source: 'DIFF', rs485Thr: 0 }, 'RS-422: differential CH1 − CH2, polarity kept');
  assert.deepEqual(choiceEdits('RS485'), { protocol: 'RS485', on: true }, 'RS-485: its own settings kept (a receiver RO is allowed)');
  assert.deepEqual([choiceOf('RS485', true), choiceOf('RS485', false), choiceOf('UART', true), choiceOf(null, true)], ['RS422', 'RS485', 'UART', null], 'choiceOf');
  // Every preset named RS-422 is flagged and sets up the pair.
  for (const p of SETUP_PRESETS.filter((x) => /RS-422[,)]/.test(x.label))) {
    assert.equal(p.rs422, true, `preset ${p.id} is an RS-422 one`);
    assert.deepEqual([p.protocol, p.values.rs485Source], ['RS485', 'DIFF'], `preset ${p.id}: RS-485 decoder on the pair`);
  }
  assert.match(RS422_HINT, /^RS-422 = differential like RS-485; one pair per direction$/, 'the hint');
  // Agent: protocol RS422 is the RS-485 decoder on the pair, with its framing.
  const r = setupFromArgs({ protocol: 'RS422', baud: 38400, parity: 'odd' });
  assert.ok('edits' in r && r.edits.protocol === 'RS485' && r.edits.rs485Source === 'DIFF' && r.edits.baud === 38400 && r.edits.parity === 'ODD', `setupFromArgs RS422: ${JSON.stringify(r)}`);
  const own = setupFromArgs({ protocol: 'RS422', source: 'chan1' });
  assert.ok('edits' in own && own.edits.rs485Source === 'CHAN1', 'setupFromArgs RS422: an explicit source wins');
  assert.ok('edits' in setupFromArgs({ protocol: 'RS422', preset: 'sony9' }), 'an RS-422 preset with protocol RS422 agrees');
  // Host decode: the line choices onto the sources.
  assert.deepEqual(LINE_CHOICES.filter((c) => c.rs422).map((c) => [c.id, lineMode(c.id)]), [['rs422-duplex', 'duplex'], ['rs422-pair', 'pair']], 'RS-422: full duplex vs GND, or one pair');
  assert.equal(lineMode('rs485'), 'pair', 'RS-485 is the pair');
  assert.deepEqual([lineChoice('duplex'), lineChoice('pair'), lineChoice('CH2'), lineChoice('rs485'), lineChoice('x'), lineChoice(undefined)], ['rs422-duplex', 'rs422-pair', 'CH2', 'rs485', null, null], 'lineChoice: old modes map to RS-422');
  const v = (x: number[]) => Float32Array.from(x);
  const fr = [{ ch: 0 as const, seq: 1, xinc: 1e-6, volts: v([3, -3]) }, { ch: 1 as const, seq: 1, xinc: 1e-6, volts: v([-3, 3]) }];
  assert.deepEqual(lineSources(fr, lineMode('rs422-pair')).map((x) => [x.line, [...x.volts]]), [['CH1-CH2', [6, -6]]], 'RS-422 one pair: CH1 − CH2');
  assert.deepEqual(lineSources(fr, lineMode('rs422-duplex')).map((x) => x.line), ['CH1', 'CH2'], 'RS-422 full duplex: each line');
  // Wiring diagnosis: on a single-ended line "swapped" means the probe is on the B wire.
  const cfg = { baud: 38400, bits: 8, parity: 'O' as const, stop: 1 as const, inverted: false };
  assert.match(fixText(cfg, { inverted: true }, undefined, false), /^The probe is on the B \(−\) wire, or the line is inverted: .*RS-422: probe A \(\+\) against ground/, 'fixText single-ended');
  assert.match(fixText(cfg, { inverted: true }), /^Data\+ and Data− are swapped/, 'fixText pair (default)');
}

// --- Retro-Go builds from both sources (issue #89): bve's and the user's fork, the one for the device's
// firmware offered first; the download allowlist names exactly these four repos and the app's own ---
{
  assert.deepEqual(Object.values(RETROGO_REPOS), ['bve/OpenOSC-RetroGo', 'larszu/OpenOSC-RetroGo'], 'RETROGO_REPOS');
  assert.equal(retroGoRepoOf('lz'), 'larszu/OpenOSC-RetroGo', 'retroGoRepoOf lz');
  for (const bad of ['evil', '__proto__', '', undefined]) assert.throws(() => retroGoRepoOf(bad as string), /unknown Retro-Go source/, `retroGoRepoOf refuses ${String(bad)}`);
  for (const ok of [
    'https://api.github.com/repos/larszu/OpenOSC-RetroGo/releases?per_page=30',
    'https://api.github.com/repos/bve/OpenOSC-RetroGo/releases?per_page=30',
    'https://github.com/larszu/OpenOSC-RetroGo/releases/download/lz-openosc-v0.22.5-retrogo-v0.3.0/gb.rgc',
    'https://github.com/bve/OpenOSC/releases/download/v0.22.15/OpenOSC-Firmware-ZT703S-v0.22.15.OSC',
    'https://api.github.com/repos/larszu/OpenOSC/releases?per_page=30',
    'https://api.github.com/repos/larszu/lz-openosc-desk/releases?per_page=30', // the app's own updates
    'https://release-assets.githubusercontent.com/github-production-release-asset/1/abc?sig=x',
  ]) assert.equal(allowedUrl(ok), true, `allowedUrl: ${ok}`);
  for (const bad of [
    'https://github.com/evil/OpenOSC-RetroGo/releases/download/x/gb.rgc', 'https://api.github.com/repos/larszu/OpenOSC-RetroGoX/releases',
    'https://api.github.com/repos/larszu/OpenOSC-RetroGo/../../evil/x/releases', 'http://github.com/larszu/OpenOSC-RetroGo/releases/download/a/b',
    'https://user@github.com/larszu/OpenOSC-RetroGo/releases/download/a/b', 'https://github.com/larszu/OpenOSC-RetroGo/archive/main.zip',
    'https://example.com/larszu/OpenOSC-RetroGo/releases/', 'not a url',
  ]) assert.equal(allowedUrl(bad), false, `allowedUrl refuses ${bad}`);

  assert.deepEqual(parseRetroGoTag('openosc-v0.21.19-retrogo-v0.3.0'), { openosc: '0.21.19', retrogo: '0.3.0', fork: false }, 'parseRetroGoTag bve');
  assert.deepEqual(parseRetroGoTag('lz-openosc-v0.22.5-retrogo-v0.3.0'), { openosc: '0.22.5', retrogo: '0.3.0', fork: true }, 'parseRetroGoTag fork');
  assert.equal(parseRetroGoTag('v0.22.5'), null, 'parseRetroGoTag: a plain firmware tag');
  const rel = (source: 'official' | 'lz', tag: string) => ({ source, tag });
  const builds = retroGoBuilds([
    rel('official', 'openosc-v0.21.18-retrogo-v0.3.0'), rel('lz', 'lz-openosc-v0.22.5-retrogo-v0.3.0'), rel('official', 'openosc-v0.21.19-retrogo-v0.3.0'),
    rel('lz', 'openosc-v0.21.19-retrogo-v0.3.0'), // a mirror of bve's tag in the fork: not the fork's build
    rel('official', 'lz-openosc-v0.22.9-retrogo-v0.3.0'), // a fork tag in bve's repo: not taken
    rel('lz', 'lz-openosc-v0.21.19-retrogo-v0.3.1'), rel('official', 'openosc-v0.21.10-retrogo-v0.3.0'), rel('lz', 'notes'),
  ]);
  assert.deepEqual(builds.map((b) => `${b.source} ${b.openosc}/${b.retrogo}`), ['lz 0.22.5/0.3.0', 'official 0.21.19/0.3.0', 'lz 0.21.19/0.3.1', 'official 0.21.18/0.3.0', 'official 0.21.10/0.3.0'], 'retroGoBuilds: newest OpenOSC first, bve before the fork on a tie');
  assert.deepEqual(retroGoBuilds([]), [], 'retroGoBuilds: no releases (the fork before its first build)');
  const pick = (fw: string | undefined) => { const p = pickBuild(builds, fw); return p && `${p.build.source} ${p.build.openosc} ${p.match}`; };
  assert.equal(pick('0.22.5'), 'lz 0.22.5 true', 'pickBuild: the fork has the device version');
  assert.equal(pick('0.21.19'), 'official 0.21.19 true', 'pickBuild: both have it, bve first');
  assert.equal(pick('0.22.15'), 'lz 0.22.5 false', 'pickBuild: none for the device, the newest');
  assert.equal(pick(undefined), 'lz 0.22.5 false', 'pickBuild: no device, the newest');
  assert.equal(pickBuild([], '0.22.5'), null, 'pickBuild: nothing published');

  const rec = { source: 'lz' as const, tag: 'lz-openosc-v0.22.5-retrogo-v0.3.0', openosc: '0.22.5' };
  assert.equal(retroGoState(rec, { serial: 'S', fw: '0.22.5' }), 'match', 'retroGoState: still that version');
  assert.equal(retroGoState(rec, { serial: 'S', fw: '0.22.15' }), 'replaced', 'retroGoState: another firmware since');
  assert.equal(retroGoState(null, { serial: 'S', fw: '0.22.5' }), 'unknown', 'retroGoState: nothing recorded');
  const mem = new Map<string, string>();
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { value: { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) }, configurable: true, writable: true });
  saveRetroGo('S1', rec);
  assert.deepEqual([loadRetroGo('S1'), loadRetroGo('S2')], [rec, null], 'saveRetroGo/loadRetroGo: per serial');
  saveRetroGo('S1', null);
  assert.equal(loadRetroGo('S1'), null, 'saveRetroGo null: forgotten');
  mem.set('lz-openosc-desk.retrogo-installs', '{"S1":{"source":"evil","tag":"x","openosc":"1"}}');
  assert.equal(loadRetroGo('S1'), null, 'loadRetroGo: a record of an unknown source is ignored');
  if (prior) Object.defineProperty(globalThis, 'localStorage', prior); else delete (globalThis as { localStorage?: unknown }).localStorage;

  // Keyless update is upstream (bve/OpenOSC PR #148): official from 0.22.8, every LZ build.
  assert.equal(KEYLESS_SINCE, '0.22.8', 'KEYLESS_SINCE');
  assert.deepEqual(['v0.22.7', 'v0.22.8', 'v0.22.15', 'v0.21.19', 'v1.0.0', 'nightly'].map((t) => keylessRelease('official', t)), [false, true, true, false, true, false], 'keylessRelease official');
  assert.deepEqual(['lz-v0.22.15-64029f5', 'v0.22.15'].map((t) => keylessRelease('lz', t)), [true, false], 'keylessRelease lz: its own tags only');
}

// --- Reference waveforms: the app's own scope CSV back into R1/R2 frames ---------------------------------
{
  const wave = (ch: 0 | 1, n: number, xorig: number, xinc: number, v: (i: number) => number): Frame =>
    ({ ch, seq: 1, xorig, xinc, volts: Float32Array.from({ length: n }, (_, i) => v(i)) });
  const ref = (csv: string) => {
    const r = refsFromCsv(csv);
    if ('error' in r) assert.fail(`refused: ${r.error}`);
    return r.refs;
  };
  const c1 = wave(0, 100, -5e-4, 1e-5, (i) => Math.sin(i / 7)), c2 = wave(1, 100, -5e-4, 1e-5, (i) => 2 * Math.cos(i / 5));
  const [r1, r2] = ref(scopeCsv([c1, c2]));
  assert.ok(r1 && r2 && r1.ch === 0 && r2.ch === 1, 'two-channel export: R1 from CH1_V, R2 from CH2_V');
  near(r1.xorig, -5e-4, 1e-12, 'ref xorig: the first time');
  near(r1.xinc, 1e-5, 1e-11, 'ref xinc: (last − first) / (n − 1)');
  assert.ok(r1.volts.every((v, i) => Math.abs(v - c1.volts[i]) < 1e-4) && r2.volts.every((v, i) => Math.abs(v - c2.volts[i]) < 1e-4), 'ref volts: the columns');
  assert.ok(!r1.lo && !r1.hi, 'short file: samples, no buckets');
  const only2 = ref(scopeCsv([c2]));
  assert.ok(only2[0] === null && only2[1]?.ch === 1, 'CH2-only export: R1 untouched (null), R2 filled');
  // ZT702S (one input): a two-channel file fills R1 only, R2 keeps what it held.
  const caps = useDev.getState().caps;
  for (const [m, skipped] of [['ZT702S', true], ['ZT703S', false]] as const) {
    useDev.setState({ caps: openoscCaps(m, '0.23.31') });
    scopeData.refs = [null, null];
    assert.deepEqual(loadRefCsv(scopeCsv([c1, c2])), { skipped });
    assert.deepEqual(scopeData.refs.map((r) => r?.ch ?? null), skipped ? [0, null] : [0, 1], `${m}: refs loaded`);
  }
  useDev.setState({ caps });
  scopeData.refs = [null, null];

  for (const [csv, what] of [
    ['time,CH1_V\n0,1\n1,2\n', 'foreign header'],
    ['time_s,CH3_V\n0,1\n1,2\n', 'unknown channel column'],
    ['time_s\n0\n1\n', 'no channel column'],
    ['time_s,CH1_V\n0,1\n1,x\n', 'non-numeric cell'],
    ['time_s,CH1_V\n0,1\n1\n', 'short row'],
    ['time_s,CH1_V\n0,1\n', 'one row'],
    ['', 'empty file'],
  ] as const) {
    assert.ok('error' in refsFromCsv(csv), `refused: ${what}`);
  }

  // A full 512K record: every sample kept, a one-sample spike and dip included.
  const N = 524288, spike = 300001, dip = 7;
  const big = wave(0, N, -0.01, 2e-8, (i) => (i === spike ? 5 : i === dip ? -5 : 0.1 * Math.sin(i / 50)));
  const text = scopeCsv([big]), t = performance.now();
  const [b1] = ref(text);
  const ms = performance.now() - t;
  console.log(`refsFromCsv: ${N} rows (${(text.length / 1e6).toFixed(1)} MB) in ${ms.toFixed(0)} ms`);
  assert.ok(b1 && !b1.lo && b1.volts.length === N, '512K rows → 512K samples, no buckets');
  near(b1.xinc, 2e-8, 1e-14, 'sample interval kept');
  assert.deepEqual([b1.volts[spike], b1.volts[dip]], [5, -5], 'a one-sample spike and dip at their samples');
  assert.ok(ms < 1500, `512K rows load in ${ms.toFixed(0)} ms (≤ ~1 s)`);
  // Owner bench 0.39.0: 10 MHz square, 122 880 rows at 5 ns (±307 µs): it must read back as a square, 10 high then
  // 10 low, not min/max buckets wider than half a period.
  const sq = wave(0, 122880, -3.072e-4, 5e-9, (i) => (i % 20 < 10 ? 0.3 : 0));
  const [s1] = ref(scopeCsv([sq])), mid = Math.round(-s1!.xorig / s1!.xinc);
  assert.deepEqual(Array.from(s1!.volts.subarray(mid, mid + 20), (v) => +v.toFixed(2)), Array.from(sq.volts.subarray(mid, mid + 20), (v) => +v.toFixed(2)), '10 MHz square at 5 ns: a period reads back sample for sample');
}

{ // Trace interpolation (the meter's kernels): samples kept, flat stays flat, a 5-points-a-period sine
  // (GitHub #34: 20 MHz at 100 MSa/s) within bounds per mode, narrower kernels where the taps run out.
  const P = 5, n = 60, sine = Float32Array.from({ length: n }, (_, i) => Math.sin((2 * Math.PI * i) / P + 0.3));
  const worst = (mode: (typeof INTERPS)[number]) => {
    let e = 0;
    for (let i = 10; i < n - 10; i++) for (let j = 0; j < 32; j++) e = Math.max(e, Math.abs(interpAt(sine, i, j / 32, mode) - Math.sin((2 * Math.PI * (i + j / 32)) / P + 0.3)));
    return e;
  };
  const err = { linear: worst('linear'), sinc: worst('sinc'), spline: worst('spline') };
  console.log(`interpolation: worst error on 5 points a period ${Object.entries(err).map(([k, v]) => `${k} ${(100 * v).toFixed(1)} %`).join(', ')}`);
  assert.ok(err.sinc < 0.02 && err.spline < 0.08 && err.linear > 0.15, `sine error bounds: ${JSON.stringify(err)}`);
  for (const m of INTERPS) for (let i = 0; i < n - 1; i++) near(interpAt(sine, i, 0, m), sine[i], 1e-6, `${m} keeps sample ${i}`);
  const flat = new Float32Array(20).fill(0.7);
  for (const m of INTERPS) for (let i = 0; i < 19; i++) near(interpAt(flat, i, 0.37, m), 0.7, 1e-6, `${m} flat at ${i}`);
  // Sample 2: too few taps before for Sinc (needs 3), enough for Spline; sample 0 and the last gap: Linear.
  near(interpAt(sine, 2, 0.4, 'sinc'), interpAt(sine, 2, 0.4, 'spline'), 1e-12, 'Sinc narrows to Spline near the start');
  near(interpAt(sine, n - 4, 0.4, 'sinc'), interpAt(sine, n - 4, 0.4, 'spline'), 1e-12, 'Sinc narrows to Spline near the end');
  near(interpAt(sine, 0, 0.4, 'sinc'), interpAt(sine, 0, 0.4, 'linear'), 1e-12, 'first gap: Linear');
  near(interpAt(sine, n - 2, 0.4, 'spline'), interpAt(sine, n - 2, 0.4, 'linear'), 1e-12, 'last gap: Linear');
  assert.notEqual(interpAt(sine, 20, 0.4, 'sinc'), interpAt(sine, 20, 0.4, 'spline'), 'Sinc is not Spline in the middle');
}

{ // WS2812 pixels as the meter's table shows them: LED number in decimal, GRB on the wire → #RRGGBB.
  const ev = (kind: string, id: string, hex: string) => ({ start: 0, kind, id, hex, ascii: '', flags: '', extra: {} });
  assert.deepEqual(ws2812Led(ev('ws2812_led', '000C', 'FF 10 0a')), { led: 12, rgb: '#10FF0A' }, 'G R B → #RRGGBB, LED 0x0C = 12');
  assert.equal(ws2812Led(ev('ws2812_led', '0001', 'FF 10')), null, 'a partial pixel stays raw');
  assert.equal(ws2812Led(ev('uart_data', '', 'FF 10 0A')), null, 'only WS2812 pixels');
  assert.ok(decMatch(ev('ws2812_led', '000C', 'FF 10 0A'), '#10ff0a', false) && decMatch(ev('ws2812_led', '000C', 'FF 10 0A'), 'led 12', false), 'filter by colour and LED');
  assert.equal(sbusChannels(ev('sbus_frame', '', '03E0 00AC 0713')), '992 172 1811', 'SBUS channels in decimal');
  assert.equal(sbusChannels(ev('sbus_fragment', '', '03E0')), null, 'only whole SBUS frames');
  assert.ok(decMatch(ev('sbus_frame', '', '03E0 00AC'), '992', false), 'filter by a decimal channel value');
}

{ // Persistence: the meter's levels and fade (ui/scope/persistence.cpp), clipped spans, fixed memory.
  const s = useDev.getState().scope; // CH1 1 V/div, offset 0: 0 V is row 128, 1 V 32 rows up
  const flat = (v: number, ch: 0 | 1 = 0): Frame => ({ ch, seq: 0, xinc: 1e-3, xorig: 0, volts: new Float32Array(1024).fill(v) });
  const rowOf = (grid: Float32Array, r: number) => grid.subarray(r * PERSIST_COLS, (r + 1) * PERSIST_COLS);
  const hits = (grid: Float32Array) => grid.reduce((n, v) => n + (v ? 1 : 0), 0);
  const p = newPersistence(), g = p.grids[0];
  addRecord(p, [flat(0)], s, 'linear', 0, 1000, 0.2);
  assert.equal(hits(g), PERSIST_COLS, 'a flat line fills one row');
  assert.ok(rowOf(g, 128).every((v) => v === 1), 'at 0 V: row 128, one hit a column');
  addRecord(p, [flat(2)], s, 'linear', 500, 1000, 0.2);
  near(g[128 * PERSIST_COLS + 10], 0.5, 1e-6, 'setting 1 s: halved after 0.5 s running');
  near(g[64 * PERSIST_COLS + 10], 1, 1e-6, 'the new record at full weight (2 V: row 64)');
  addRecord(p, [flat(2)], s, 'linear', 0, 1000, 0.2);
  near(g[128 * PERSIST_COLS + 10], 0.5, 1e-6, 'no running time (stopped): no fade');
  addRecord(p, [flat(2)], s, 'linear', 500, 1000, 0.2);
  assert.equal(g[128 * PERSIST_COLS + 10], 0, 'a trace seen once is gone at the setting');
  assert.equal(p.records, 4, 'four records counted');
  clearPersistence(p);
  assert.ok(hits(g) === 0 && p.records === 0 && p.max[0] === 0, 'clear empties the grid and the count');
  addRecord(p, [flat(0)], s, 'linear', 0, Infinity, 0.2);
  addRecord(p, [flat(2)], s, 'linear', 3.6e6, Infinity, 0.2);
  near(g[128 * PERSIST_COLS + 10], 1, 0, 'Infinite: an hour later, full weight');
  clearPersistence(p);
  addRecord(p, [flat(5)], s, 'linear', 0, Infinity, 0.2);
  assert.equal(hits(g), 0, 'a signal past the top adds nothing (no bar along the edge)');
  const tall: Frame = { ...flat(0), lo: new Float32Array(1024).fill(-1), hi: new Float32Array(1024).fill(9) };
  addRecord(p, [tall], s, 'linear', 0, Infinity, 0.2);
  assert.ok(rowOf(g, 0).every((v) => v === 1) && rowOf(g, 160).every((v) => v === 1) && rowOf(g, 161).every((v) => !v), 'a span past the top is cut at it: rows 0…160 (−1 V)');
  clearPersistence(p);
  const sparse: Frame = { ch: 1, seq: 0, xinc: 1e-3, xorig: 0, volts: Float32Array.of(0, 1, 0), win: { first: 0, end: 3, interval: 1e-3, start: 0, len: 3 } };
  addRecord(p, [sparse], s, 'linear', 0, Infinity, 0.2);
  const g2 = p.grids[1], col = (x: number) => { const r: number[] = []; for (let y = 0; y < PERSIST_ROWS; y++) if (g2[y * PERSIST_COLS + x]) r.push(y); return r; };
  assert.ok(Array.from({ length: 680 }, (_, x) => col(x + 1).length > 0).every(Boolean), 'a 3-sample frame fills the columns between samples');
  assert.ok(col(170).includes(112), 'half way up the joined line at column 170 (0.5 V: row 112)');
  assert.equal(hits(g), 0, 'CH2 hits stay in its own grid');
  const out = new Uint32Array(PERSIST_COLS * PERSIST_ROWS), grid = new Float32Array(PERSIST_COLS * PERSIST_ROWS);
  grid[0] = 1e6; grid[1] = 1; grid[2] = 0.3;
  colourize(grid, 1e6, 0x0000ff, out);
  const alpha = (i: number) => out[i] >>> 24;
  assert.equal(alpha(0), 255, 'the peak opaque');
  assert.ok(alpha(1) >= 48 && alpha(1) < 64, `one hit beside a million still shows (${alpha(1)})`);
  assert.equal(alpha(2), 48, 'a faded cell at the floor');
  assert.ok(out[3] === 0 && (out[0] & 0xffffff) === 0x0000ff, 'empty transparent, the colour kept');
  clearPersistence(p);
  for (let i = 0; i < 200; i++) addRecord(p, [flat((i % 2) * 2)], s, 'linear', 16, 250, 0.2);
  const steady = g[64 * PERSIST_COLS + 10];
  assert.ok(steady > 4 && steady < 8 && p.max[0] === steady, `250 ms at a record every 16 ms: a steady weight (${steady}), neither piling up nor gone`);
}

// --- plot handles: what can be dragged, where its tag sits, and the patch for a drag --------
{
  const base = useDev.getState().scope;
  type Sc = typeof base;
  const ch = (p: Partial<Sc['ch'][0]> = {}) => ({ on: true, coup: 'DC' as const, probe: 1, vdivMv: 1000, offsetDiv: 0, shiftDiv: 0, ...p });
  const sc = (c0 = {}, c1 = {}, trig: Partial<Sc['trig']> = {}): Sc => ({
    ...base, ch: [ch(c0), ch({ on: false, ...c1 })],
    trig: { ...base.trig, type: 'EDGE', src: 1, slope: 'POS', level: 0, pos: 50, lvLow: -1, lvHigh: 1, ...trig },
  });
  const ids = (s: Sc, zoomed = false, xy = false) => plotHandles(s, zoomed, xy).map((h) => h.id);
  const at = (s: Sc, id: string) => plotHandles(s, false, false).find((h) => h.id === id)!.at;

  // Stacking order: later is on top (level over position, CH2 over CH1).
  assert.deepEqual(ids(sc()), ['pos', 'ch0', 'level']);
  assert.deepEqual(ids(sc({}, { on: true })), ['pos', 'ch0', 'ch1', 'level']);
  assert.deepEqual(ids(sc({}, {}, { type: 'RUNT' })), ['pos', 'ch0', 'lvHigh', 'lvLow']);
  assert.deepEqual(ids(sc({}, {}, { type: 'VID' })), ['pos', 'ch0'], 'video: no level');
  assert.deepEqual(ids(sc({}, {}, { src: 2 })), ['pos', 'ch0'], 'source channel off: no level');
  assert.deepEqual(ids(sc({ on: false }, { on: true })), ['pos', 'ch1'], 'channel off: no zero tag');
  assert.deepEqual(ids(sc(), true), [], 'zoomed: none');
  assert.deepEqual(ids(sc(), false, true), [], 'X-Y: none');

  near(plotHandles(sc({}, {}, { type: 'RUNT', lvLow: -1, lvHigh: 3 }), false, false).at(-1)!.mid!, 0.375, 1e-9, 'band: the two grab areas meet halfway');
  near(at(sc(), 'pos'), 0.5, 1e-9, 'position at 50 %');
  near(at(sc({ offsetDiv: 1 }), 'ch0'), 0.375, 1e-9, 'zero tag one division up');
  near(at(sc({ offsetDiv: 1 }, {}, { level: 1 }), 'level'), 0.25, 1e-9, 'level tag two divisions up');
  near(at(sc({}, {}, { level: 100 }), 'level'), 0, 0, 'off screen: clamped with its tag');

  const level = (s: Sc, dy: number, from = s.trig.level) => dragPatch(s, 'level', from, 0, dy).trig!.level;
  near(level(sc(), -1 / 8), 1, 1e-9, 'one division up at 1 V/div');
  near(level(sc(), -2), 4, 1e-9, 'stops at the top of the screen');
  near(level(sc({ offsetDiv: 1.5, shiftDiv: 0.5 }), -2), 3, 1e-9, 'limit follows the analog offset, not the meter view shift');
  near(level(sc({ offsetDiv: 1.5, shiftDiv: 0.5 }), 2), -5, 1e-9, 'lower limit likewise');
  near(level(sc(), -0.0063), 0.04, 1e-9, 'snapped to the slider step');

  const offs = (s: Sc, dy: number) => dragPatch(s, 'ch0', s.ch[0].offsetDiv, 0, dy).ch![0].offsetDiv;
  near(offs(sc(), -1 / 8), 1, 1e-9, 'channel one division up');
  near(offs(sc(), -0.0101), 0.1, 1e-9, 'channel snapped to 0.05 div');
  near(offs(sc({ shiftDiv: 0.5 }), -2), 4.5, 1e-9, 'channel limit moves with the view shift');
  near(offs(sc({ shiftDiv: 0.5 }), 2), -3.5, 1e-9, 'lower channel limit');

  const pos = (dx: number, from = 50) => dragPatch(sc(), 'pos', from, dx, 0).trig!.pos;
  near(pos(-0.1), 40, 0, 'one division left');
  near(pos(0.0033), 50.5, 0, 'snapped to 0.5 %');
  near(pos(-2), 0, 0, 'left limit');
  near(pos(2), 100, 0, 'right limit');

  const band = sc({}, {}, { type: 'RUNT' });
  near(dragPatch(band, 'lvLow', -1, 0, -1).trig!.lvLow, 1 - 1 / 25, 1e-9, 'low stays below high');
  near(dragPatch(band, 'lvHigh', 1, 0, 1).trig!.lvHigh, -1 + 1 / 25, 1e-9, 'high stays above low');

  // Changed from the meter or the keys after the press: the patch must not undo it.
  const later = sc({}, { on: true, coup: 'AC' }, { slope: 'NEG', level: 0.5 });
  assert.equal(dragPatch(later, 'ch0', 0, 0, -1 / 8).ch![1].coup, 'AC');
  assert.equal(dragPatch(later, 'pos', 50, 0.1, 0).trig!.slope, 'NEG');
  near(dragPatch(later, 'level', 0, 0, -1 / 8).trig!.level, 1, 1e-9, 'from the press value, not the current one');
}

// --- Saved settings against the connected device: hidden or capped where shown, the saved copy keeps them -------
{
  const one = openoscCaps('ZT702S', '0.23.31'), two = openoscCaps('ZT703S', '0.23.31');
  const saved = parsePrefs(JSON.stringify({ scopeMeas: ['0:freq', '1:vpp', '2:rms'] })).scopeMeas!;
  assert.deepEqual(shownMeasPicks(one, saved), ['0:freq'], 'one input: the CH2 and MATH picks are not shown');
  const ticked = toggleMeasPick(one, saved, '0:amp');
  assert.deepEqual(ticked, ['0:freq', '0:amp', '1:vpp', '2:rms'], 'a tick on one input keeps the hidden picks saved');
  assert.deepEqual(shownMeasPicks(two, ticked), ticked, 'and a two-input device shows them again');
  assert.deepEqual(toggleMeasPick(one, saved, '0:freq'), ['1:vpp', '2:rms'], 'unticking a shown pick leaves the hidden ones');
  const full = ['0:freq', '0:amp', '0:vpp', '0:duty', '0:rms', '0:mean', '0:max'] as const;
  assert.ok(full.length < MEAS_MAX && full.every((p) => MEAS_PICKS.includes(p)), 'fixture: one short of MEAS_MAX on CH1');
  assert.deepEqual(toggleMeasPick(one, [...full.slice(1), '1:vpp', '2:rms'], '0:min'), [...full.slice(1), '0:min', '1:vpp'].sort((a, b) => MEAS_PICKS.indexOf(a) - MEAS_PICKS.indexOf(b)), 'hidden picks fill the room left under MEAS_MAX');
  assert.deepEqual(toggleMeasPick(one, [...full, '1:vpp', '2:rms'], '0:min'), [...full, '0:min'].sort((a, b) => MEAS_PICKS.indexOf(a) - MEAS_PICKS.indexOf(b)), 'and give way to new ones at MEAS_MAX');
  const xySteps = timebaseSteps(two, true); // the meter's knob read back 200 ms under X-Y: a step down is 100 ms
  assert.deepEqual([stepAt(xySteps, 0.2), xySteps[stepAt(xySteps, 0.2) - 1], stepAt(xySteps, 1e-3)], [xySteps.length, 0.1, xySteps.indexOf(1e-3)], 'off-list timebase steps from where it would sit');
  const stop = 10e6, max = bodeMaxHz(two.gen!, 1); // a saved Stop above this device's sine
  near(bodeSweepPlan({ start: 10, stop, custom: true, ppd: 10, count: 50 }, max).at(-1)!, max, 1e-6, 'saved Stop over the ceiling: the plan ends at the nearest offered value');
}

// --- PNG text rows: greedy wrap to the image width (a fake measure: one pixel per character) ---------------------
{
  const g = { measureText: (s: string) => ({ width: s.length }) as TextMetrics };
  assert.deepEqual(wrap(g, ['ab', 'cd', 'ef'], ' · ', 7), ['ab · cd', 'ef'], 'parts join while they fit, the rest starts a line');
  assert.deepEqual(wrap(g, ['a', 'toolongpart', 'b'], ' ', 5), ['a', 'toolongpart', 'b'], 'a part wider than the image gets its own line');
  assert.deepEqual(wrap(g, ['a', 'b', 'c'], ' ', 100), ['a b c'], 'everything fits: one line');
  assert.deepEqual(wrap(g, [], ' ', 100), [], 'no parts, no line');
}

// --- Bode result cells: the tiles and the PNG text read the same values ------------------------------------------
{
  const fc = 1000, lowPass = Array.from({ length: 41 }, (_, i) => {
    const f = 10 * 10 ** (i / 10);
    return { f, db: -10 * Math.log10(1 + (f / fc) ** 2), ph: -Math.atan(f / fc) * 180 / Math.PI };
  });
  const res = bodeResults(lowPass), cells = sweepCells(res, lowPass.length, 50);
  const f2 = cells.find((c) => c.label.startsWith('f2'))!;
  assert.ok(res.f2 !== null && Math.abs(res.f2 - fc) / fc < 0.02, 'fixture: the −3 dB point near 1 kHz');
  assert.equal(f2.value, '997 Hz', 'f2 tile reads the −3 dB point');
  assert.equal(cells.find((c) => c.label.startsWith('f1'))!.value, '—', 'a low-pass has no f1: a dash');
  assert.equal(cells.find((c) => c.label === 'Points')!.value, '41 / 50', 'points measured over planned');
  assert.equal(cells.length, 8, 'the eight Sweep tiles');
  assert.ok(cells.map(cellText).includes('f2 (−3 dB vs passband) 997 Hz'), 'PNG text: label then value');
  const late = sweepCells(bodeResults(lowPass.slice(20)), 21, 21).find((c) => c.label.startsWith('f2'))!;
  assert.equal(cellText(late), 'f2 (no passband: start lower) —', 'a sweep started on the slope says why there is no f2');
  const notchSweep = Array.from({ length: 50 }, (_, i) => {
    const f = 15_000 * (40_000 / 15_000) ** (i / 49), x = f / 27_000;
    return { f, db: 20 * Math.log10(Math.abs(1 - x ** 2) / Math.hypot(1 - x ** 2, x / 2)), ph: 0 };
  });
  const notchCells = sweepCells(bodeResults(notchSweep), notchSweep.length, 50).map(cellText);
  assert.ok(notchCells.includes('f1 (no passband: start lower) —'), 'truncated notch: the first result tile and PNG explain the missing low passband');
  assert.ok(notchCells.includes('f2 (no passband: stop higher) —'), 'truncated notch: the second result tile and PNG explain the missing high passband');
  assert.ok(notchCells.includes('Notch width —'), 'truncated notch: never report a fabricated bandwidth');
  const z = zCells([], null, 25);
  assert.deepEqual(z.map((c) => c.value), ['—', '—', '0 / 0', '0 / 25'], 'impedance cells with no points');
}

// --- Bode references: this app's CSVs read back, the stored copy, normalising --------------------------------------
{
  const sweep = [{ f: 10, db: 0, ph: 0 }, { f: 100, db: -3.25, ph: -40.5 }, { f: 1000, db: -6.5, ph: -81 }];
  const back = refFromCsv('points', sweepCsv(sweep));
  assert.ok('pts' in back, 'the Sweep export reads back');
  if ('pts' in back) assert.deepEqual(back.pts, sweep.map((p) => ({ f: p.f, v: p.db, ph: p.ph })), 'f, dB and phase as exported');
  const zs = [100, 1000].map((f) => impedance({ f, db: -6, ph: -30 }, 100));
  const zBack = refFromCsv('zPoints', zCsv(zs));
  assert.ok('pts' in zBack && zBack.pts.length === 2, 'the Impedance export reads back (extra columns ignored)');
  if ('pts' in zBack) near(zBack.pts[0].v, zs[0].z, zs[0].z * 1e-5, '|Z| from the file, not recomputed with an R');
  assert.ok('error' in refFromCsv('zPoints', sweepCsv(sweep)), 'a Sweep CSV refused in Impedance');
  assert.ok('error' in refFromCsv('points', zCsv(zs)), 'an Impedance CSV refused in Sweep');
  assert.ok('error' in refFromCsv('points', 'hello\n1,2,3\n'), 'another file refused');
  assert.ok('error' in refFromCsv('points', 'freq_hz,gain_db,phase_deg\nx,y,z\n'), 'a header with no valid row refused');
  const skipped = refFromCsv('points', 'freq_hz,gain_db,phase_deg\n100,-1,-10\nbad,row,here\n,,\n10,0,0\n');
  assert.ok('pts' in skipped && skipped.pts.map((p) => p.f).join() === '10,100', 'bad rows skipped, points sorted by frequency');
  const wrapped = refFromCsv('points', 'freq_hz,gain_db,phase_deg\n10,0,170\n20,0,-175\n');
  assert.ok('pts' in wrapped && wrapped.pts[1].ph === 185, 'a ref phase made continuous');

  // stored copy
  const saved: BodeSaved = {
    refs: { points: [{ pts: back.pts!, source: { time: 1 } }, null], zPoints: [null, { pts: [{ f: 10, v: 5, ph: -80 }], source: { file: 'cap.csv' } }] },
    last: { zPoints: { pts: sweep, ran: { start: 10, stop: 1000, n: 3, ppd: null }, r: 100, time: 2 } },
  };
  assert.deepEqual(parseSaved(savedJson(saved)), saved, 'the stored copy round-trips');
  assert.deepEqual(parseSaved('{oops'), NO_SAVED, 'unreadable: nothing kept');
  assert.deepEqual(parseSaved(JSON.stringify({ schema: 99, refs: saved.refs })), NO_SAVED, 'another schema: nothing kept');
  const broken = JSON.parse(savedJson(saved));
  broken.refs.points[0].source = null;
  broken.last.zPoints.r = -1;
  const partial = parseSaved(JSON.stringify(broken));
  assert.equal(partial.refs.points[0], null, 'a ref without a source dropped');
  assert.deepEqual(partial.refs.zPoints, saved.refs.zPoints, 'the other slots kept');
  assert.equal(partial.last.zPoints?.r, undefined, 'a bad R dropped, the sweep kept');

  // normalise: log-f interpolation, a through correction, a narrower ref, phase a whole turn apart
  const through = [{ f: 10, v: -0.5, ph: 0 }, { f: 100_000, v: -0.5, ph: 0 }];
  near(normalise([{ f: 1000, db: -3.5, ph: -45 }], through)[0].db, -3, 1e-12, 'through −0.5 dB, live −3.5 dB: −3 dB');
  const slope = [{ f: 100, v: 0, ph: 0 }, { f: 10_000, v: -40, ph: 0 }];
  near(normalise([{ f: 1000, db: 0, ph: 0 }], slope)[0].db, 20, 1e-9, 'interpolated in log f: half way at 1 kHz');
  const live = [10, 100, 1000, 10_000, 100_000].map((f) => ({ f, db: 0, ph: 0 }));
  assert.deepEqual(normalise(live, slope).map((p) => p.f), [100, 1000, 10_000], 'points outside the ref dropped');
  const turned = normalise([{ f: 1000, db: 0, ph: -95 }], [{ f: 100, v: 0, ph: -450 }, { f: 10_000, v: 0, ph: -450 }]);
  near(turned[0].ph, -5, 1e-9, 'unwrapped 360° apart: −5°, not +355°');
  assert.ok(Math.abs(wrap180(-365)) === 5, 'fixture: wrap180 brings −365° to −5°');
}

// --- Bode storage: last sweep kept at the end, restore as live, refs written; last block (subscribes for good) ------
{
  const disk = new Map<string, string>();
  let full = false; // a quota error on the next writes
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (k: string) => disk.get(k) ?? null, setItem: (k: string, v: string) => { if (full) throw new Error('quota'); disk.set(k, v); } } });
  const st = useDev.getState, three = [{ f: 10, db: 0, ph: 0 }, { f: 100, db: -1, ph: -10 }, { f: 1000, db: -3, ph: -45 }];
  const ran = { start: 10, stop: 1000, n: 3, ppd: 1 };
  useDev.setState({ bodeSaved: NO_SAVED, bodeRestored: {}, bodeNorm: null, bodeR: 220, workspace: { bode: 'impedance' } });
  loadBodeSaved();
  st().patch('bode', { running: true, zPoints: [], ran: { zPoints: ran } });
  st().patch('bode', { zPoints: three });
  st().patch('bode', { running: false });
  const kept = st().bodeSaved.last.zPoints;
  assert.deepEqual([kept?.pts, kept?.ran, kept?.r], [three, ran, 220], 'a finished sweep is kept with its plan and R');
  assert.deepEqual(parseSaved(disk.get('openosc-panel.bode') ?? null).last.zPoints?.pts, three, 'and written to storage');
  assert.equal(st().bodeSaved.last.points, undefined, 'only the workspace swept');

  st().set({ bodeR: 1000 });
  st().patch('bode', { zPoints: [], ran: {} });
  restoreLast('zPoints');
  assert.deepEqual([st().bode.zPoints, st().bode.ran.zPoints, st().bodeR, st().bodeRestored.zPoints], [three, ran, 220, kept?.time], 'restore: points, plan, R and the time tag');
  st().patch('bode', { running: true });
  assert.equal(st().bodeRestored.zPoints, undefined, 'a new sweep clears the tag');
  st().patch('bode', { running: false, zPoints: [] });
  assert.deepEqual(st().bodeSaved.last.zPoints?.pts, three, 'a sweep ending with no point keeps the earlier one');
  st().patch('bode', { running: true });
  restoreLast('zPoints');
  assert.deepEqual(st().bode.zPoints, [], 'no restore while a sweep runs');
  st().patch('bode', { running: false });

  keepBodeRef('points', 1, [{ f: 10, v: -1, ph: 0 }]);
  st().set({ bodeNorm: 1 });
  assert.equal(parseSaved(disk.get('openosc-panel.bode') ?? null).refs.points[1]?.pts[0].v, -1, 'a kept ref is written');
  clearBodeRef('points', 0);
  assert.equal(st().bodeNorm, 1, 'clearing the other slot leaves normalise on');
  clearBodeRef('points', 1);
  assert.deepEqual([st().bodeSaved.refs.points[1], st().bodeNorm], [null, null], 'clearing the chosen slot turns normalise off');
  full = true;
  keepBodeRef('points', 0, [{ f: 10, v: -2, ph: 0 }]);
  assert.deepEqual([st().bodeUnstored, !!st().error], [true, true], 'a failed write: flagged and told');
  full = false;
  clearBodeRef('points', 0);
  assert.equal(st().bodeUnstored, false, 'the next good write clears the flag');
  const stored = disk.get('openosc-panel.bode') ?? null;
  useDev.setState({ bodeSaved: NO_SAVED });
  useDev.setState({ bodeSaved: parseSaved(stored) });
  assert.deepEqual(st().bodeSaved.last.zPoints?.pts, three, 'a reload reads the kept sweep back');
}

passed('check-logic');
