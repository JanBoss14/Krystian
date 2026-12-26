#!/bin/bash
cd "$(dirname "$0")" || exit 1
if ! command -v node >/dev/null; then
  echo "Brakuje programu Node.js. Pobierz wersję LTS z https://nodejs.org, zainstaluj i uruchom ten plik ponownie."
  open https://nodejs.org
else
  node scripts/wdroz.mjs
fi
read -r -p "Naciśnij Enter, aby zamknąć."
