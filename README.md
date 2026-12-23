# AnyDroid

**Como AnyPS5, pero para APK.** AnyDroid analiza una APK o un XAPK en tu
navegador (el archivo nunca sale de tu dispositivo) y te da **siempre un
`.exe` funcional de Windows**: sin emulador si la app es web por dentro, y
si es nativa el `.exe` la instala y la abre en el runtime Android de tu PC.
Cuando algo no se puede convertir de verdad, te lo dice claro.

**v0.3.0**: XAPK/APKS/APKM completos (splits + OBB incluidos) y `.exe`
funcional siempre, generado en el navegador.

Hecho por [SoyHckrcitoo](https://youtube.com/@soyhckrcitoo) ·
[Discord](https://discord.gg/N5BPNCdPkS) · MoontopiaSMP `MoontopiaSMP.aternos.me:43691`

## Qué hace de verdad

| Tipo de app | Resultado |
| --- | --- |
| Capacitor / Cordova / Ionic | ✅ `.exe` sin emulador: abre la web de la APK en tu navegador |
| Juegos HTML5 (Construct, RPG Maker, Phaser…) | ✅ `.exe` sin emulador + versión web jugable |
| Kotlin/Java puro, sin librerías nativas | ⚠️ `.exe` que lo instala en tu runtime Android |
| React Native / Flutter | ⚠️ `.exe` con runtime |
| Unity / Unreal / Godot (ARM) | ⚠️ `.exe` con runtime, splits y OBB incluidos |
| Play Services / compras de Play | ⚠️ Arranca, pero esas funciones no existen en PC |

## XAPK, APKS y APKM completos

AnyDroid detecta el formato por contenido: XAPK (`manifest.json` con
`package_name`), APKM (`info.json`), APKS (`toc.pb` o `splits/`) o paquete
dividido genérico. Analiza la APK base (nunca un `config.*`/`split_*`),
fusiona las librerías de los splits ABI y pequeños —un Unity en XAPK suele
llevar `libunity.so` solo en el split ARM64— y mapea cada OBB a su
`install_path` (`Android/obb/<paquete>/…`).

Los splits y los OBB **sí van incluidos** en el `.exe` y en los paquetes:
se instalan todos juntos con `adb install-multiple -r -g` y cada OBB se
copia a su ruta con `adb push`. Nunca se mete el contenedor renombrado a
`.apk`, que es lo que no instala en ningún sitio.

## El .exe funcional

Es un lanzador Windows real (C/Win32, sin ventana de consola) con tu app
dentro como payload ZIP anexado. Al abrirlo se extrae a
`%LOCALAPPDATA%\AnyDroid\…` verificando CRCs y:

- **App web**: sirve la web solo en `127.0.0.1` y la abre en tu navegador.
  Cerrar la ventanita para el servidor. Sin emulador ni runtime.
- **App nativa**: busca `adb` (PATH, Android SDK, BlueStacks, LDPlayer,
  MuMu, Nox), prueba los puertos locales conocidos y, si hay emulador de
  Android Studio con un AVD, lo arranca. Con un Android visible instala la
  APK (base + splits + OBB) y la abre. Si falta el runtime, te guía a
  instalar el oficial gratuito; al reejecutar el `.exe` funciona.

Honestidad: en apps nativas **no hay conversión nativa ARM**. El juego
corre en el runtime Android del PC; el `.exe` hace todo el trabajo de
instalarlo y abrirlo, pero no es un port mágico.

El `.exe` va **sin firmar**: SmartScreen puede avisar de «editor
desconocido» → *Más información* → *Ejecutar de todas formas*. Firmarlo
exige un certificado de pago.

## La verdad técnica

AnyPS5 funciona porque la PS5 usa el mismo procesador x86-64 que un PC:
solo hay que reenlazar el ejecutable y reimplementar las librerías del
sistema. En Android, la mayoría de apps mezclan código Kotlin/Java que
llama a las APIs de Android con librerías ARM. Convertir eso a nativo
exige una capa de compatibilidad que reimplemente Android entero, como
Wine hace con Windows. Eso es un proyecto de años, no un botón.

AnyDroid hace hoy lo que sí es real:

1. **Analiza** cualquier APK/XAPK a fondo en local: manifest binario, DEX,
   librerías nativas y su arquitectura, motor, permisos, splits, OBB y
   bloqueos (Play Services, compras, Play Integrity, ARM…).
2. **Convierte sin emulador** las apps web: `.exe` directo, versión web
   jugable y proyecto Electron listo para compilar.
3. **Da un `.exe` funcional también para las nativas**, que las instala y
   abre en el runtime Android del PC, más los paquetes para Waydroid
   (Linux) y emulador oficial (Windows), con un informe honesto.

## Uso

Abre la web, suelta tu APK o XAPK (`.apk`, `.xapk`, `.apks`, `.apkm`) y
descarga el `.exe` o el paquete que quieras. Todo ocurre en tu navegador;
puedes desconectar internet después de cargar la página.

También puedes servirlo tú mismo: es HTML/CSS/JS sin dependencias.

```bash
python3 -m http.server 8000
# abre http://localhost:8000
```

## Desarrollo

```bash
node tests/test.js           # ZIP, manifest binario, DEX, ELF, motores, bundles
node tests/test-extra.js     # motores y casos límite, ZIP64, APK completa por partes
node tests/test-xapk-exe.js  # XAPK completo (splits+OBB) y .exe generado
bash stub/build-stub.sh      # recompila el stub y regenera stub.js (mingw-w64)
```

- `core.js` — análisis y conversión (sin dependencias, funciona en Node).
- `app.js` — interfaz. `index.html` / `style.css` — la web.
- `stub/` — lanzador Windows en C (`anydroid-stub.c`), icono y script de
  compilación. Ver `stub/README.md`.
- `stub.js` — el stub compilado en base64, generado por `build-stub.sh`;
  la web lo carga bajo demanda al pedir el `.exe`. No editar a mano.

## APKs enormes

Los paquetes y el `.exe` llevan la APK completa siempre, aunque pese GB.
Si pasa de 128 MB, la web avisa de que puede crashear el navegador y, si
aceptas, la procesa por partes: lectura trozo a trozo con progreso, CRC
incremental, extracción archivo a archivo y ZIP/ZIP64 montado por partes
sin copiar la APK entera en memoria. En XAPK enormes, cada APK interna y
cada OBB se extraen secuencialmente para meterlos en el `.exe`/paquete:
eso sí ocupa memoria del tamaño de la pieza mayor, así que con juegos de
varios GB hace falta RAM de sobra en el PC.

## Legal

Proyecto independiente, sin afiliación con Google, Android ni AnyPS5.
Android es una marca de Google LLC. AnyDroid no incluye ni distribuye
ninguna app: usa solo APKs tuyas o que tengas derecho a usar.

Licencia MIT.
