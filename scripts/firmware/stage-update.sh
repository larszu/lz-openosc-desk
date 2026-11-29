#!/bin/bash
# Stage an OpenOSC firmware update on a ZT703S that already runs OpenOSC (macOS).
# Verifies the .OSC file, reboots the instrument into Recovery over SCPI (SYST:REC), waits for the
# Recovery USB drive, copies the file to /openosc/UPDATE/, reads it back and ejects the drive.
# The install itself stays a deliberate act at the device: UPDATE FIRMWARE → file → F3.
#
# Usage: scripts/firmware/stage-update.sh <firmware.OSC> <sha256>
set -euo pipefail
fw="${1:?firmware .OSC file}"; want="${2:?expected SHA-256}"
fail() { echo "✗ $*" >&2; exit 1; }

[[ -f "$fw" ]] || fail "file not found: $fw"
[[ "$(shasum -a 256 "$fw" | cut -d' ' -f1)" == "$want" ]] || fail "SHA-256 mismatch for $fw"
echo "✓ checksum ok: $(basename "$fw")"

port=$(ls /dev/cu.usbmodem* 2>/dev/null | head -1) || true
[[ -n "${port:-}" ]] || fail "no OpenOSC USB port found"
if lsof "$port" >/dev/null 2>&1; then fail "$port is in use (desktop app or a test?) — close it first"; fi

before=$(ls /Volumes)
python3 - "$port" <<'EOF'
import sys, time, serial
p = serial.Serial(sys.argv[1], 115200, timeout=2)
p.reset_input_buffer(); p.write(b'*IDN?\n'); time.sleep(0.3)
idn = p.read(200).decode(errors='replace').strip()
if not idn.startswith('OpenOSC'): sys.exit(f'unexpected *IDN? reply: {idn!r}')
print('✓ device:', idn)
p.write(b'SYST:REC\n'); time.sleep(0.5)
EOF
echo "… instrument restarts into Recovery, waiting for its USB drive (up to 60 s)"

vol=""
for _ in $(seq 60); do
  sleep 1
  for v in /Volumes/*; do
    grep -qxF "$(basename "$v")" <<<"$before" && continue
    [[ -d "$v/openosc/UPDATE" ]] && { vol="$v"; break 2; }
  done
done
[[ -n "$vol" ]] || fail "no Recovery drive with openosc/UPDATE appeared"
diskutil info "$vol" | grep -q "Protocol:.*USB" || fail "$vol is not a USB drive"
echo "✓ Recovery drive: $vol"

dest="$vol/openosc/UPDATE/$(basename "$fw")"
COPYFILE_DISABLE=1 /bin/cp -X "$fw" "$dest"
sync
cmp -s "$fw" "$dest" || fail "read-back of the copied file differs"
dot_clean -m "$vol" 2>/dev/null || true
echo "✓ copied and verified: $dest"
diskutil eject "$vol" >/dev/null && echo "✓ drive ejected"
echo
echo "At the instrument: UPDATE FIRMWARE → $(basename "$fw") → F3. When done: START APPLICATION."
