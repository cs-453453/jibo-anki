#!/usr/bin/env bash
set -euo pipefail

project="$(cd "$(dirname "$0")/.." && pwd)"
upstream="$(cd "$1" && pwd)"
target=armv7-unknown-linux-musleabihf
protoc="$(command -v protoc)"
zig="$(command -v zig || python3 -c 'from pathlib import Path; import ziglang; print(Path(ziglang.__file__).with_name("zig"))')"
test -x "$zig"
cd "$upstream"
mkdir -p out/rslib/proto out/pylib/anki out/ts/lib/generated
mkdir -p jibo-port
cp "$project/native/"* jibo-port/
python3 - <<'PY'
from pathlib import Path
manifest = Path("Cargo.toml")
text = manifest.read_text()
if '"jibo-port"' not in text:
    marker = 'members = ['
    if marker not in text:
        raise SystemExit("Anki's workspace layout changed")
    manifest.write_text(text.replace(marker, marker + '\n  "jibo-port",', 1))
PY
if [[ -f ../upstream.json && ! -e .git ]]; then
    python3 -c 'import json; print(json.load(open("../upstream.json"))["commit"][:12], end="")' > out/buildhash
else
    git rev-parse --short=12 HEAD | tr -d '\n' > out/buildhash
fi
mkdir -p out/jibo-toolchain
cat > out/jibo-toolchain/cc <<SCRIPT
#!/usr/bin/env bash
args=()
for arg in "\$@"; do
    case "\$arg" in
        --target=armv7-unknown-linux-musleabihf) ;;
        *) args+=("\$arg") ;;
    esac
done
exec "$zig" cc -target arm-linux-musleabihf -mcpu=cortex_a9 "\${args[@]}"
SCRIPT
cat > out/jibo-toolchain/ar <<SCRIPT
#!/bin/sh
exec "$zig" ar "\$@"
SCRIPT
chmod +x out/jibo-toolchain/{cc,ar}
export CC_armv7_unknown_linux_musleabihf="$upstream/out/jibo-toolchain/cc"
export AR_armv7_unknown_linux_musleabihf="$upstream/out/jibo-toolchain/ar"
export PROTOC_BINARY="$protoc"
export CARGO_PROFILE_RELEASE_STRIP=symbols
export CARGO_PROFILE_RELEASE_DEBUG=0
export CARGO_NET_GIT_FETCH_WITH_CLI=true
rustup target add "$target"
host="$(rustc -vV | sed -n 's/^host: //p')"
linker="$(rustc --print sysroot)/lib/rustlib/$host/bin/rust-lld"
cargo rustc --release --target "$target" --package jibo-anki-core "${@:2}" -- \
    -C linker="$linker" -C linker-flavor=ld.lld
