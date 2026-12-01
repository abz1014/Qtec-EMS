#!/usr/bin/env sh
# Cross-builds the collector for windows/amd64, linux/amd64 and linux/arm64 into dist/.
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
for target in windows/amd64 linux/amd64 linux/arm64; do
  os=${target%/*}
  arch=${target#*/}
  ext=""
  [ "$os" = windows ] && ext=".exe"
  out="dist/collector-${os}-${arch}${ext}"
  echo "build: ${out} (version ${version})"
  GOOS=$os GOARCH=$arch go build -trimpath -ldflags "$ldflags" -o "$out" ./cmd/collector
done
echo "build: done."
