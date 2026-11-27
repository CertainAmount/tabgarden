#!/usr/bin/env bash
# Compare the browser code served by https://tabgarden.com with the files in this repository.
# The site copies src/common.js, src/tools/*.js and src/style.css unchanged to /assets/.
set -u
BASE=${1:-https://tabgarden.com}
fail=0
for f in src/common.js src/style.css src/tools/*.js; do
  url="$BASE/assets/${f#src/}"
  a=$(sha256sum "$f" | cut -d' ' -f1)
  b=$(curl -fsS "$url" | sha256sum | cut -d' ' -f1)
  if [ "$a" = "$b" ]; then echo "same      $url"; else echo "DIFFERENT $url"; fail=1; fi
done
exit $fail
