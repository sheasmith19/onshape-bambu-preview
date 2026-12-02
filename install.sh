#!/bin/zsh
set -eu
umask 077

here="${0:A:h}"
destination="$HOME/Library/Application Support/Onshape Bambu Preview"
agents="$HOME/Library/LaunchAgents"
name="com.local.onshape-bambu-preview"
plist="$agents/$name.plist"
node_bin="${ONSHAPE_BAMBU_NODE:-$(command -v node)}"
domain="gui/$(id -u)"

mkdir -p "$destination" "$agents"
chmod 700 "$destination"
for file in bridge.mjs onshape.mjs bambu.mjs; do
  install -m 600 "$here/$file" "$destination/$file"
done
install -m 600 "$here/README.md" "$destination/README.md"

"$node_bin" --input-type=module - "$destination" "$plist" "$node_bin" "$name" <<'JS'
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
const [dir, plist, node, name] = process.argv.slice(2);
const xml = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const line = (value) => '<string>' + xml(value) + '</string>';
const config = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
  '<plist version="1.0"><dict>',
  '<key>Label</key>' + line(name),
  '<key>ProgramArguments</key><array>' + line(node) + line(join(dir, 'bridge.mjs')) + '</array>',
  '<key>RunAtLoad</key><true/>',
  '<key>WorkingDirectory</key>' + line(dir),
  '<key>StandardOutPath</key>' + line(join(dir, 'helper.log')),
  '<key>StandardErrorPath</key>' + line(join(dir, 'helper.log')),
  '</dict></plist>',
].join('\n');
writeFileSync(plist, config, { mode: 0o600 });
JS
if /bin/launchctl print "$domain/$name" >/dev/null 2>&1; then
  /bin/launchctl bootout "$domain/$name"
fi
for attempt in 1 2 3 4 5; do
  if /bin/launchctl print "$domain/$name" >/dev/null 2>&1 ||
     /bin/launchctl bootstrap "$domain" "$plist" 2>"$destination/install-error.log"; then
    break
  fi
  if [[ "$attempt" == 5 ]]; then
    cat "$destination/install-error.log" >&2
    exit 1
  fi
  sleep 1
done
"$node_bin" "$destination/bridge.mjs" --menu-urls > "$destination/Onshape menu URLs.txt"
/bin/chmod 600 "$destination/Onshape menu URLs.txt"
printf '%s\n' 'Installed Onshape Bambu Preview.' 'Open the private Onshape menu URLs.txt file in the installation folder to register the Onshape action.'
