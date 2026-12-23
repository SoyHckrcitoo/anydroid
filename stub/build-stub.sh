#!/usr/bin/env bash
# Compila el stub Win32 de AnyDroid y regenera ../stub.js (base64).
# Requiere mingw-w64:  sudo apt install gcc-mingw-w64-x86-64
set -euo pipefail
cd "$(dirname "$0")"

CC="${CC:-x86_64-w64-mingw32-gcc}"
WINDRES="${WINDRES:-x86_64-w64-mingw32-windres}"

ICON_OBJ=""
if [ -f anydroid.ico ]; then
  "$WINDRES" icon.rc -O coff -o icon.o
  ICON_OBJ="icon.o"
else
  echo "Aviso: falta anydroid.ico, se compila sin icono propio."
fi
# -mwindows: subsistema GUI, sin ventana de consola negra.
"$CC" -O2 -s -mwindows -Wall -Wextra -Wno-unused-parameter \
  anydroid-stub.c $ICON_OBJ -o anydroid-stub.exe \
  -lws2_32 -lcomctl32 -lshell32
rm -f icon.o

file anydroid-stub.exe
ls -l anydroid-stub.exe

# stub.js: el stub en base64 para que la web lo cargue bajo demanda.
# NO editar stub.js a mano: se regenera aqui.
python3 - <<'PY'
import base64
data = open('anydroid-stub.exe', 'rb').read()
b64 = base64.b64encode(data).decode('ascii')
chunks = [b64[i:i+100] for i in range(0, len(b64), 100)]
lines = []
lines.append('/* Generado por stub/build-stub.sh: lanzador Windows de AnyDroid en base64.')
lines.append('   No editar a mano. Fuente: stub/anydroid-stub.c */')
lines.append('(function (global) {')
lines.append("  'use strict';")
lines.append('  var b64 =')
for i, c in enumerate(chunks):
    sep = ' +' if i < len(chunks) - 1 else ';'
    lines.append('    ' + repr(c).replace("'", '"') + sep)
lines.append('  global.AnyDroidStubBase64 = b64;')
lines.append("  if (typeof module !== 'undefined' && module.exports) module.exports = b64;")
lines.append("})(typeof window !== 'undefined' ? window : globalThis);")
open('../stub.js', 'w', encoding='utf-8').write('\n'.join(lines) + '\n')
print('stub.js regenerado: %d bytes de stub, %d de base64' % (len(data), len(b64)))
PY
ls -l ../stub.js
