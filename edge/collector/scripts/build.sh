#!/usr/bin/env sh
# Cross-builds the collector (windows/amd64, linux/amd64, linux/arm64) and the
# emssim simulator and the apihost API service wrapper (windows/amd64) into dist/.
set -eu
cd "$(dirname "$0")/.."

if [ ! -d cmd/collector ]; then
  echo "build: no cmd/collector yet - nothing to build."
  exit 0
fi

version=$(git describe --tags --always --dirty 2>/dev/null || echo dev)
ldflags="-s -w -X main.version=${version}"
mkdir -p dist
export CGO_ENABLED=0
for target in collector:windows/amd64 collector:linux/amd64 collector:linux/arm64 emssim:windows/amd64 apihost:windows/amd64; do
  cmd=${target%%:*}
  plat=${target#*:}
  os=${plat%/*}
  arch=${plat#*/}
  [ -d "cmd/${cmd}" ] || continue
  ext=""
  [ "$os" = windows ] && ext=".exe"
  out="dist/${cmd}-${os}-${arch}${ext}"
  echo "build: ${out} (version ${version})"
  GOOS=$os GOARCH=$arch go build -trimpath -ldflags "$ldflags" -o "$out" "./cmd/${cmd}"
done
echo "build: done."
