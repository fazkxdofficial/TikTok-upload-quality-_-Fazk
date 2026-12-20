#!/usr/bin/env bash
# Build the Fazk Quality Uploader APK without Gradle:
#   aapt2 -> javac -> d8 -> zipalign -> apksigner
#
# Override any path with the environment variables documented in README.md.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT="$(cd "$HERE/.." && pwd)"

WEB_ROOT="${FAZK_WEB_ROOT:-$PROJECT}"
BUILD="${FAZK_BUILD_DIR:-/data/data/com.termux/files/usr/tmp/opencode/fazk-build}"
ANDROID_JAR="${ANDROID_JAR:-/storage/emulated/0/Download/LinkFast/tools/android.jar}"
KEYSTORE="${FAZK_KEYSTORE:-$HERE/debug.keystore}"
OUT_APK="${FAZK_OUT_APK:-$PROJECT/Upload full quality_fazkXD.apk}"
VERSION_CODE=1
VERSION_NAME="1.0.0"
STAGE="$HERE/assets/www"

for tool in aapt2 javac jar d8 zipalign zip apksigner keytool; do
  command -v "$tool" >/dev/null 2>&1 || { echo "Missing build tool: $tool" >&2; exit 1; }
done
[ -f "$ANDROID_JAR" ] || { echo "android.jar not found at $ANDROID_JAR (set ANDROID_JAR)" >&2; exit 1; }

echo "[1/8] staging web assets from $WEB_ROOT"
for f in index.html style.css app.js patcher.js worker.js icon.png manifest.webmanifest; do
  [ -f "$WEB_ROOT/$f" ] || { echo "Missing web asset: $WEB_ROOT/$f" >&2; exit 1; }
done
[ -d "$WEB_ROOT/vendor" ] || { echo "Missing web assets: $WEB_ROOT/vendor" >&2; exit 1; }
rm -rf "$HERE/assets"
mkdir -p "$STAGE/vendor"
for f in index.html style.css app.js patcher.js worker.js icon.png manifest.webmanifest; do
  cp "$WEB_ROOT/$f" "$STAGE/$f"
done
cp -R "$WEB_ROOT/vendor/." "$STAGE/vendor/"

rm -rf "$BUILD"
mkdir -p "$BUILD/gen" "$BUILD/classes" "$BUILD/dex"

echo "[2/8] aapt2 compile resources"
aapt2 compile --dir "$HERE/res" -o "$BUILD/res.zip"

echo "[3/8] aapt2 link manifest + assets"
aapt2 link -o "$BUILD/base.apk" \
  -I "$ANDROID_JAR" \
  --manifest "$HERE/AndroidManifest.xml" \
  -A "$HERE/assets" \
  --java "$BUILD/gen" \
  --min-sdk-version 23 \
  --target-sdk-version 34 \
  --version-code "$VERSION_CODE" \
  --version-name "$VERSION_NAME" \
  "$BUILD/res.zip"

echo "[4/8] javac"
if ! command -v mapfile >/dev/null 2>&1; then
  # bash < 4 (e.g. macOS default): fall back to a plain list
  SOURCES=()
  while IFS= read -r -d '' f; do SOURCES+=("$f"); done < <(find "$HERE/java" "$BUILD/gen" -name '*.java' -print0)
else
  mapfile -d '' SOURCES < <(find "$HERE/java" "$BUILD/gen" -name '*.java' -print0)
fi
javac --release 8 -Xlint:-options -encoding UTF-8 \
  -classpath "$ANDROID_JAR" \
  -d "$BUILD/classes" "${SOURCES[@]}"

echo "[5/8] jar + d8 (dex)"
jar cf "$BUILD/classes.jar" -C "$BUILD/classes" .
d8 --release --lib "$ANDROID_JAR" --min-api 23 --output "$BUILD/dex" "$BUILD/classes.jar"

echo "[6/8] package classes.dex"
( cd "$BUILD/dex" && zip -q -j "$BUILD/base.apk" classes.dex )

echo "[7/8] zipalign"
zipalign -f -p 4 "$BUILD/base.apk" "$BUILD/aligned.apk"

echo "[8/8] sign"
if [ ! -f "$KEYSTORE" ]; then
  mkdir -p "$(dirname "$KEYSTORE")"
  keytool -genkeypair -keystore "$KEYSTORE" -storepass android -keypass android \
    -alias androiddebugkey -dname "CN=Fazk Quality Uploader, OU=fazk, O=fazk, L=Local, C=US" \
    -keyalg RSA -keysize 2048 -validity 10000 >/dev/null 2>&1
fi
apksigner sign --ks "$KEYSTORE" --ks-pass pass:android --key-pass pass:android \
  --ks-key-alias androiddebugkey --out "$OUT_APK" "$BUILD/aligned.apk"
apksigner verify --print-certs "$OUT_APK" | head -n 4

echo "Built: $OUT_APK"
ls -lh "$OUT_APK"
