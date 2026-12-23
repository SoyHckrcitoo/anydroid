# Stub .exe de AnyDroid

Lanzador Windows real en C (Win32 GUI, sin ventana de consola). El `.exe`
que descarga el usuario es este stub con un ZIP payload anexado al final
(overlay, entradas *stored* sin comprimir). Al abrirlo:

1. Localiza el payload en su propio ejecutable (EOCD + ZIP64), lee
   `anydroid.cfg` y extrae todo en streaming a
   `%LOCALAPPDATA%\AnyDroid\<slug>-<crc del cfg>\`, saneando rutas y
   verificando el CRC32 de cada archivo. Si ya estaba extraído con el mismo
   payload, no repite la extracción.
2. **mode=web** (la APK era web por dentro): sirve `web/` solo en
   `127.0.0.1` con puerto efímero, abre el navegador por defecto y la
   ventana queda abierta; cerrarla para el servidor. Sin emulador.
3. **mode=android** (app nativa): busca `adb` (PATH, Android SDK,
   BlueStacks `HD-Adb.exe`, LDPlayer, MuMu, Nox), intenta conectar con los
   puertos locales conocidos (58526, 5555, 62001, 21503, 7555) y, si hay
   emulador de Android Studio con un AVD, lo arranca y espera. Con un
   dispositivo visible instala con `adb install -r -g` o
   `install-multiple -r -g` (base + splits de un XAPK/APKS/APKM), copia los
   OBB a `/sdcard/Android/obb/<paquete>/` y abre la app. Si falta adb o no
   hay emulador arrancado, lo dice claro y guía a instalar el runtime
   oficial gratuito; al reejecutar el `.exe` funciona.

Honestidad: en modo android **no hay conversión nativa ARM**. El juego corre
en el runtime Android del PC. El `.exe` es un instalador/lanzador real que
hace todo el trabajo, no un port mágico.

El `.exe` va **sin firmar**: Windows SmartScreen avisará de «editor
desconocido» → *Más información* → *Ejecutar de todas formas*. Firmarlo
exige un certificado de pago.

## Formato del payload

Primera entrada: `anydroid.cfg`, texto `clave=valor`:

```ini
mode=web|android
app=Nombre visible
slug=nombre-corto
package=com.ejemplo.app
activity=com.ejemplo.app.MainActivity
webroot=web
apk=apks/base.apk
apk=apks/config.arm64_v8a.apk
obb=obb/main.42.com.ejemplo.app.obb|Android/obb/com.ejemplo.app/main.42.com.ejemplo.app.obb
```

## Recompilar

Requiere mingw-w64 (`gcc-mingw-w64-x86-64`):

```bash
bash stub/build-stub.sh
```

Compila `anydroid-stub.exe` (PE32+ GUI x86-64, icono propio vía `windres`) y
regenera `../stub.js` con el stub en base64, que es lo que carga la web bajo
demanda. `stub.js` no se edita a mano.
