#!/usr/bin/env bash
# Verifies that a built Android artifact contains the nitro Promise race fix
# (patches/react-native-nitro-modules+0.33.2.patch, upstream nitro PR #1398).
#
# Without the fix, JSIConverter<Promise<ArrayBuffer>>::toJSI in libQuickCrypto.so
# reads the Promise state without locking -> SIGSEGV in ArrayBuffer::toJSI.
# With the fix, the inlined isPending()/isResolved() call recursive_mutex::lock().
#
# Usage: scripts/verify-nitro-promise-fix.sh <app.apk | app.aab | libQuickCrypto.so> [unstripped libQuickCrypto.so]
#
# Release APK/AAB libraries are stripped, so the check disassembles the unstripped
# copy Gradle leaves in android/app/build/intermediates/merged_native_libs, after
# confirming its GNU BuildId matches the shipped library (same BuildId = same code;
# it is also the BuildId Play Console / Sentry print in native crash reports).
set -euo pipefail

INPUT="${1:?usage: $0 <apk|aab|libQuickCrypto.so>}"
ABI="${ABI:-arm64-v8a}"

NDK_DIR="${ANDROID_NDK_HOME:-$(ls -d "${ANDROID_HOME:-$HOME/Library/Android/sdk}"/ndk/* 2>/dev/null | sort -V | tail -1)}"
BIN="$(ls -d "$NDK_DIR"/toolchains/llvm/prebuilt/*/bin 2>/dev/null | head -1)"
NM="$BIN/llvm-nm"
READELF="$BIN/llvm-readelf"
OBJDUMP="$BIN/llvm-objdump"
[[ -x "$NM" && -x "$OBJDUMP" && -x "$READELF" ]] || { echo "NDK llvm tools not found (set ANDROID_NDK_HOME)"; exit 2; }

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

case "$INPUT" in
  *.so) SO="$INPUT" ;;
  *.apk) unzip -q -o "$INPUT" "lib/$ABI/libQuickCrypto.so" -d "$WORK"; SO="$WORK/lib/$ABI/libQuickCrypto.so" ;;
  *.aab) unzip -q -o "$INPUT" "base/lib/$ABI/libQuickCrypto.so" -d "$WORK"; SO="$WORK/base/lib/$ABI/libQuickCrypto.so" ;;
  *) echo "unsupported input: $INPUT"; exit 2 ;;
esac

build_id() { "$READELF" -n "$1" | awk '/Build ID/ && !f {print $3; f=1}'; }
SHIPPED_ID="$(build_id "$SO")"
echo "shipped libQuickCrypto.so BuildId: $SHIPPED_ID"

if [[ "$SO" != *.so || "$INPUT" != *.so ]] || ! "$NM" "$SO" >/dev/null 2>&1 || [[ -z "$("$NM" "$SO" 2>/dev/null | head -1)" ]]; then
  UNSTRIPPED="${2:-android/app/build/intermediates/merged_native_libs/release/mergeReleaseNativeLibs/out/lib/$ABI/libQuickCrypto.so}"
  [[ -f "$UNSTRIPPED" ]] || { echo "unstripped lib not found: $UNSTRIPPED (pass it as 2nd arg)"; exit 2; }
  UNSTRIPPED_ID="$(build_id "$UNSTRIPPED")"
  if [[ "$UNSTRIPPED_ID" != "$SHIPPED_ID" ]]; then
    echo "BuildId mismatch: unstripped $UNSTRIPPED_ID != shipped $SHIPPED_ID (stale build dir?)"; exit 2
  fi
  SO="$UNSTRIPPED"
fi

# Mangled name of JSIConverter<std::shared_ptr<Promise<std::shared_ptr<ArrayBuffer>>>>::toJSI
SYM='_ZN7margelo5nitro12JSIConverterINSt6__ndk110shared_ptrINS0_7PromiseINS3_INS0_11ArrayBufferEEEEEEEvE5toJSIERN8facebook3jsi7RuntimeERKS8_'

LINE="$("$NM" -D -S --defined-only "$SO" 2>/dev/null | awk -v s="$SYM" '$4==s && !f {print; f=1}')"
[[ -n "$LINE" ]] || LINE="$("$NM" -S --defined-only "$SO" | awk -v s="$SYM" '$4==s && !f {print; f=1}')"
[[ -n "$LINE" ]] || { echo "toJSI symbol not found in $SO"; exit 2; }

START=$((16#$(awk '{print $1}' <<<"$LINE")))
SIZE=$((16#$(awk '{print $2}' <<<"$LINE")))
STOP=$((START + SIZE))

LOCKS="$("$OBJDUMP" -d --no-show-raw-insn \
  --start-address="$(printf '0x%x' "$START")" --stop-address="$(printf '0x%x' "$STOP")" "$SO" \
  | grep -cE 'bl\s.*(recursive_mutex4lock|pthread_mutex_lock)' || true)"

printf 'toJSI @ 0x%x (%d bytes): %s mutex lock call(s)\n' "$START" "$SIZE" "$LOCKS"
if [[ "$LOCKS" -gt 0 ]]; then
  echo "OK: nitro Promise race fix is compiled into $INPUT"
else
  echo "FAIL: Promise state is read without a lock; patch NOT in this build"
  exit 1
fi
