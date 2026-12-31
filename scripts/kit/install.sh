#!/bin/sh
# Installs or updates ViperOnCall for this user. Needs no administrator rights. Your configuration is kept.
#   ./install.sh [--ai claude|cursor]
set -eu
here=$(CDPATH= cd "$(dirname "$0")" && pwd)
target=$HOME/.local/share/viper-oncall/app
bin=$HOME/.local/bin
node=$(command -v node || true)
if [ -z "$node" ] || ! "$node" -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=15)?0:1)'; then
    echo "Node 22.15 or newer is needed. Install it from your company catalogue or https://nodejs.org and run this again." >&2
    exit 1
fi
mkdir -p "$(dirname "$target")" "$bin"
rm -rf "$target.new"
cp -R "$here/app" "$target.new"
printf '%s\n' "$node" > "$target.new/node-path"
# Only the program is replaced. Configuration and results are in other folders.
rm -rf "$target.old"
if [ -d "$target" ]; then mv "$target" "$target.old"; fi
mv "$target.new" "$target"
rm -rf "$target.old"
printf '#!/bin/sh\nexec "%s/launcher" "$@"\n' "$target" > "$bin/viper-oncall"
chmod +x "$bin/viper-oncall"
if [ "$(uname)" = Darwin ]; then
    # An icon that opens the desk in a Terminal window. Closing the window stops it.
    bundle="$HOME/Applications/ViperOnCall.app"
    mkdir -p "$bundle/Contents/MacOS"
    printf '#!/bin/sh\nexec "%s/viper-oncall"\n' "$bin" > "$target/ViperOnCall.command"
    printf '#!/bin/sh\nexec /usr/bin/open -a Terminal "%s/ViperOnCall.command"\n' "$target" > "$bundle/Contents/MacOS/start"
    chmod +x "$target/ViperOnCall.command" "$bundle/Contents/MacOS/start"
    cat > "$bundle/Contents/Info.plist" <<'P'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>start</string>
<key>CFBundleIdentifier</key><string>local.viper-oncall</string>
<key>CFBundleName</key><string>ViperOnCall</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>LSUIElement</key><true/>
</dict></plist>
P
    echo "Application: $bundle"
fi
"$bin/viper-oncall" setup "$@"
echo
echo "Check:  $bin/viper-oncall check"
echo "Start:  $bin/viper-oncall"
echo "Try it without any access:  $bin/viper-oncall demo"
