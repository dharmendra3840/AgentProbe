#!/usr/bin/env bash
# Installs the APK on the booted emulator and runs every Maestro flow.
#
# android-emulator-runner hands over as soon as the emulator reports booted,
# but the package manager can still be starting, and on hosted runners adb
# sometimes reports the device "offline" for a few seconds after boot. Both
# made `adb install` fail outright. This waits for a usable device and retries
# the install before giving up.
set -euo pipefail

APK="$1"

adb wait-for-device
for _ in $(seq 1 90); do
  booted="$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r' || true)"
  if [ "$booted" = "1" ] && adb shell pm path android >/dev/null 2>&1; then
    break
  fi
  sleep 2
done

installed=0
for attempt in 1 2 3 4; do
  if adb install -r "$APK"; then
    installed=1
    break
  fi
  echo "adb install failed (attempt $attempt); waiting for the device and retrying"
  sleep 10
  adb reconnect offline || true
  adb wait-for-device
done
[ "$installed" = "1" ] || { echo "::error title=E2E install::Could not install $APK"; exit 1; }

adb shell pm path com.emergent.agentprobe >/dev/null
status=0
maestro test --format junit --output maestro-report.xml .maestro/ || status=$?

# Turn each failed flow into a job annotation. Annotations are readable from
# the public API without signing in, unlike the log and the debug artifact,
# so a failure can be diagnosed from its run page alone.
if [ -f maestro-report.xml ]; then
  python3 - <<'PY' || true
import xml.etree.ElementTree as ET
root = ET.parse("maestro-report.xml").getroot()
for case in root.iter("testcase"):
    for bad in list(case.findall("failure")) + list(case.findall("error")):
        detail = (bad.get("message") or bad.text or "failed").strip().replace("\n", " ")[:900]
        print(f"::error title=Maestro flow {case.get('name')}::{detail}")
    if not case.findall("failure") and not case.findall("error"):
        print(f"::notice title=Maestro flow {case.get('name')}::passed")
PY
else
  echo "::error title=E2E::Maestro wrote no report (exit $status)"
fi
exit "$status"
