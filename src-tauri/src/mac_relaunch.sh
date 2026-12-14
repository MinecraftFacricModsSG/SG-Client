# Relaunch only after the previous application has terminated.
# Arguments are passed separately by Rust, never interpolated into shell code.
pid="$1"
bundle="$2"
case "$pid" in ''|*[!0-9]*|0|1) exit 1;; esac
case "$bundle" in /*.app) ;; *) exit 1;; esac
remaining=120
while /bin/kill -0 "$pid" 2>/dev/null; do
  [ "$remaining" -gt 0 ] || exit 1
  remaining=$((remaining - 1))
  /bin/sleep 0.25
done
# Allow LaunchServices to finish removing the old running application.
 /bin/sleep 1
[ -d "$bundle/Contents/MacOS" ] || exit 1
exec /usr/bin/open "$bundle"
