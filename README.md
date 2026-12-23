# AnyDroid

**Como AnyPS5, pero para APK.** AnyDroid analiza una APK en tu navegador
(el archivo nunca sale de tu dispositivo) y la convierte en app de
Windows y Linux cuando la app lo permite, sin emulador. Cuando no se
puede, te lo dice claro y te prepara el paquete con runtime.

Hecho por [SoyHckrcitoo](https://youtube.com/@soyhckrcitoo) ·
[Discord](https://discord.gg/N5BPNCdPkS) · MoontopiaSMP `MoontopiaSMP.aternos.me:43691`

## Qué hace de verdad

| Tipo de app | Resultado |
| --- | --- |
| Capacitor / Cordova / Ionic | ✅ Sin emulador: se extrae la web y se empaqueta con Electron |
| Juegos HTML5 (Construct, RPG Maker, Phaser…) | ✅ Sin emulador: versión web jugable + app de escritorio |
| Kotlin/Java puro, sin librerías nativas | ⚠️ Paquete con runtime; candidata a capa de compatibilidad nativa |
| React Native / Flutter | ⚠️ Paquete con runtime |
| Unity / Unreal / Godot (ARM) | ⚠️ Paquete con runtime (Waydroid en Linux, emulador oficial en Windows) |
| Play Services / compras de Play | ⚠️ Arranca, pero esas funciones no existen en PC |

## La verdad técnica

AnyPS5 funciona porque la PS5 usa el mismo procesador x86-64 que un PC:
solo hay que reenlazar el ejecutable y reimplementar las librerías del
sistema. En Android, la mayoría de apps mezclan código Kotlin/Java que
llama a las APIs de Android con librerías ARM. Convertir eso a nativo
exige una capa de compatibilidad que reimplemente Android entero, como
Wine hace con Windows. Eso es un proyecto de años, no un botón.

AnyDroid hace hoy lo que sí es real:

1. **Analiza** cualquier APK a fondo en local: manifest binario, DEX,
   librerías nativas y su arquitectura, motor, permisos y bloqueos
   (Play Services, compras, Play Integrity, ARM…).
2. **Convierte sin emulador** las apps web: extrae su parte web tal cual
   y genera la versión web jugable y el proyecto Electron listo para
   compilar tu `.exe` portable / AppImage / `.dmg` con un comando.
3. **Empaqueta el resto** para ejecutarlo en PC con el mejor runtime
   disponible, con un informe de compatibilidad honesto.

## Uso

Abre la web, suelta tu APK (`.apk`, `.apks`, `.xapk`, `.apkm`) y descarga
la conversión. Todo ocurre en tu navegador; puedes desconectar internet
después de cargar la página.

También puedes servirlo tú mismo: es HTML/CSS/JS sin dependencias.

```bash
python3 -m http.server 8000
# abre http://localhost:8000
```

## Desarrollo

```bash
node tests/test.js   # 28 tests: ZIP, manifest binario, DEX, ELF, motores, bundles
```

- `core.js` — análisis y conversión (sin dependencias, funciona en Node).
- `app.js` — interfaz.
- `index.html` / `style.css` — la web.

## Legal

Proyecto independiente, sin afiliación con Google, Android ni AnyPS5.
Android es una marca de Google LLC. AnyDroid no incluye ni distribuye
ninguna app: usa solo APKs tuyas o que tengas derecho a usar.

Licencia MIT.

## APKs enormes

Los paquetes llevan la APK completa siempre, aunque pese GB. Si pasa de
128 MB, la web avisa de que puede crashear el navegador y, si aceptas,
la procesa por partes: lectura trozo a trozo con progreso, CRC
incremental, extraccion archivo a archivo y ZIP/ZIP64 montado por
partes sin copiar la APK entera en memoria.
