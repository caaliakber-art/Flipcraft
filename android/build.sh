#!/bin/bash
# Builds the SDU Monthly Communique APK with Ubuntu's packaged Android tools:
#   sudo apt-get install aapt apksigner zipalign dalvik-exchange android-sdk-platform-23 openjdk-17-jdk
# Usage: KEYSTORE=/path/sdu-communique.jks KS_PASS=... ./build.sh
set -euo pipefail
cd "$(dirname "$0")"
JAR=/usr/lib/android-sdk/platforms/android-23/android.jar
rm -rf build && mkdir -p build/gen build/classes build/dex
aapt package -f -m -J build/gen -M AndroidManifest.xml -S res -I "$JAR"
javac --release 8 -nowarn -encoding UTF-8 -classpath "$JAR" -d build/classes \
  $(find src build/gen -name '*.java')
dalvik-exchange --dex --min-sdk-version=23 --output=build/dex/classes.dex build/classes
aapt package -f -M AndroidManifest.xml -S res -I "$JAR" -F build/unsigned.apk
(cd build/dex && aapt add ../unsigned.apk classes.dex >/dev/null)
zipalign -f -p 4 build/unsigned.apk build/aligned.apk
apksigner sign --ks "$KEYSTORE" --ks-pass env:KS_PASS --ks-key-alias sdu-communique \
  --out build/SDU-Monthly-Communique.apk build/aligned.apk
apksigner verify --verbose build/SDU-Monthly-Communique.apk
