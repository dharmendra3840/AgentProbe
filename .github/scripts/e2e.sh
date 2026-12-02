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
[ "$installed" = "1" ] || { echo "Could not install $APK"; exit 1; }

adb shell pm path com.emergent.agentprobe >/dev/null
maestro test --format junit --output maestro-report.xml .maestro/
