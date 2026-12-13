#!/bin/sh
# Run in Ubuntu under WSL 2.
set -eu
cd "$(dirname "$0")/.."
pkg-config --exists fuse3
GOOS=windows GOARCH=amd64 CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o native/host.exe native/host_windows.go native/transfers_windows.go
GOOS=windows GOARCH=amd64 CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o native/tunnel.exe native/tunnel.go
cc -O2 -D_FILE_OFFSET_BITS=64 native/projectfs.c -o native/projectfs $(pkg-config --cflags --libs fuse3)
