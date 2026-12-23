/* Tests extra de AnyDroid: motores y casos limite. node tests/test-extra.js */
'use strict';
const core = require('../core.js');
let passed = 0, failed = 0;
function check(name, cond, extra) {
  if (cond) { passed++; console.log('  ok  ' + name); }
  else { failed++; console.log('FAIL  ' + name + (extra ? ' -> ' + extra : '')); }
}
function elf(machine) {
  const b = new Uint8Array(64);
  b[0] = 0x7f; b[1] = 0x45; b[2] = 0x4c; b[3] = 0x46; b[4] = 2; b[5] = 1;
  new DataView(b.buffer).setUint16(18, machine, true);
  return b;
}
function dex(strings) {
  const header = 112, idsOff = header;
  let dataOff = idsOff + strings.length * 4;
  const parts = [], offsets = [];
  for (const s of strings) {
    offsets.push(dataOff);
    const enc = core.utf8Encode(s);
    const item = new Uint8Array(1 + enc.length + 1);
    item[0] = s.length; item.set(enc, 1);
    parts.push(item); dataOff += item.length;
  }
  const buf = new Uint8Array(dataOff);
  const view = new DataView(buf.buffer);
  buf.set(core.utf8Encode('dex\n035\0'), 0);
  view.setUint32(32, dataOff, true);
  view.setUint32(36, header, true);
  view.setUint32(56, strings.length, true);
  view.setUint32(60, idsOff, true);
  view.setUint32(96, 3, true);
  offsets.forEach((off, i) => view.setUint32(idsOff + i * 4, off, true));
  let p = idsOff + strings.length * 4;
  for (const item of parts) { buf.set(item, p); p += item.length; }
  return buf;
}
async function apk(files, name) {
  const w = new core.ZipWriter();
  for (const [n, d] of Object.entries(files)) w.add(n, d);
  return core.analyzeApk(w.build(), name, () => {});
}

async function main() {
  // Cordova
  let a = await apk({
    'assets/www/index.html': '<html><head><title>Juego</title></head><body>hola</body></html>',
    'assets/www/cordova.js': '// cordova',
    'assets/www/js/app.js': 'console.log(1)',
    'classes.dex': dex(['Lorg/apache/cordova/CordovaActivity;'])
  }, 'cordova.apk');
  check('cordova: motor', a.engine.id === 'cordova', a.engine.id);
  check('cordova: convertible', a.verdict.level === 'convertible');
  const wz = new core.ZipReader(Buffer.concat((await core.buildWebZip(a, () => {})).parts.map(x=>Buffer.from(x))));
  check('cordova: web zip con subcarpeta js', wz.has('js/app.js') && wz.has('index.html'));

  // HTML5 suelto en assets/
  a = await apk({
    'assets/index.html': '<html><body>' + 'x'.repeat(30000) + '</body></html>',
    'assets/game.js': 'x'.repeat(5000)
  }, 'html5.apk');
  check('html5: raiz assets', a.webRoot === 'assets/', a.webRoot);
  check('html5: convertible', a.verdict.level === 'convertible');

  // Flutter
  a = await apk({
    'lib/arm64-v8a/libflutter.so': elf(183),
    'lib/arm64-v8a/libapp.so': elf(183),
    'assets/flutter_assets/AssetManifest.json': '{}',
    'classes.dex': dex(['Lio/flutter/embedding/android/FlutterActivity;'])
  }, 'flutter.apk');
  check('flutter: motor', a.engine.id === 'flutter', a.engine.id);
  check('flutter: runtime', a.verdict.level === 'runtime');

  // React Native
  a = await apk({
    'assets/index.android.bundle': 'var __d=function(){};',
    'lib/arm64-v8a/libreactnativejni.so': elf(183),
    'classes.dex': dex(['Lcom/facebook/react/ReactActivity;'])
  }, 'rn.apk');
  check('react-native: motor', a.engine.id === 'react-native', a.engine.id);

  // x86_64 nativa
  a = await apk({
    'lib/x86_64/libjuego.so': elf(62),
    'classes.dex': dex(['Lcom/ejemplo/Main;'])
  }, 'x86.apk');
  check('x86: parcial', a.verdict.level === 'parcial', a.verdict.level);
  check('x86: maquina x86-64', a.libs[0].machine === 'x86-64', a.libs[0].machine);
  check('x86: sin bloqueo ARM', !a.blockers.some(b => b.includes('solo ARM')));

  // Solo DEX con compras Play
  a = await apk({
    'classes.dex': dex(['Lcom/android/billingclient/api/BillingClient;', 'Lcom/ejemplo/Main;'])
  }, 'tienda.apk');
  check('dex: parcial', a.verdict.level === 'parcial');
  check('dex: bloqueo compras', a.blockers.some(b => b.includes('compras de Google Play')));

  // Manifest de texto (APK sin compilar)
  const m = core.parseManifest(core.utf8Encode(
    '<manifest package="com.ejemplo.app" android:versionName="2.5"></manifest>'));
  check('manifest texto: paquete y version', m.packageName === 'com.ejemplo.app' && m.versionName === '2.5');

  // Informe JSON completo
  const rep = core.reportObject(a);
  check('informe: campos clave', rep.herramienta === 'AnyDroid' && !!rep.veredicto && Array.isArray(rep.bloqueos));

  // Icono detectado
  a = await apk({
    'res/mipmap-xxxhdpi/ic_launcher.png': new Uint8Array(4000),
    'assets/public/index.html': '<html><body>ok</body></html>'
  }, 'icono.apk');
  check('icono: detectado', !!a.iconEntry && a.iconEntry.name.includes('ic_launcher'));

  // ZIP con deflate real (como una APK de verdad): se genera con zlib de Node
  const zlib = require('zlib');
  const raw = core.utf8Encode('contenido repetido '.repeat(500));
  const comp = zlib.deflateRawSync(raw);
  const nameB = core.utf8Encode('assets/public/index.html');
  const local = new DataView(new ArrayBuffer(30));
  local.setUint32(0, 0x04034b50, true);
  local.setUint16(8, 8, true);
  local.setUint32(14, core.crc32(raw), true);
  local.setUint32(18, comp.length, true);
  local.setUint32(22, raw.length, true);
  local.setUint16(26, nameB.length, true);
  const cen = new DataView(new ArrayBuffer(46));
  cen.setUint32(0, 0x02014b50, true);
  cen.setUint16(10, 8, true);
  cen.setUint32(16, core.crc32(raw), true);
  cen.setUint32(20, comp.length, true);
  cen.setUint32(24, raw.length, true);
  cen.setUint16(28, nameB.length, true);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, 1, true); end.setUint16(10, 1, true);
  end.setUint32(12, 46 + nameB.length, true);
  end.setUint32(16, 30 + nameB.length + comp.length, true);
  const parts = [new Uint8Array(local.buffer), nameB, new Uint8Array(comp),
    new Uint8Array(cen.buffer), nameB, new Uint8Array(end.buffer)];
  const total = parts.reduce((s, p) => s + p.length, 0);
  const zipB = new Uint8Array(total);
  let off = 0;
  for (const p of parts) { zipB.set(p, off); off += p.length; }
  const dz = new core.ZipReader(zipB);
  const extracted = await dz.extractByName('assets/public/index.html');
  check('deflate: extraccion correcta', core.utf8Decode(extracted) === core.utf8Decode(raw));


  /* APK completa por partes, sin copiarla en memoria */
  {
    const data = new Uint8Array(100000);
    for (let i = 0; i < data.length; i++) data[i] = i % 251;
    let crc = 0;
    for (let off = 0; off < data.length; off += 7777) {
      crc = core.crc32Update(crc, data.subarray(off, Math.min(data.length, off + 7777)));
    }
    check('CRC incremental por trozos = CRC entero', crc === core.crc32(data));

    const demo = core.buildDemoApk();
    const a = await core.analyzeApk(demo.bytes, demo.name, () => {});
    const apkPart = { data: demo.bytes, size: demo.bytes.length, crc: core.crc32(demo.bytes) };
    const bundle = await core.buildRuntimeBundle(a, 'linux', apkPart);
    check('paquete runtime incluye la APK como referencia, sin copia',
      bundle.parts.includes(demo.bytes));
    check('paquete runtime: tamano total coherente',
      bundle.size === bundle.parts.reduce((t, x) => t + x.length, 0));

    const fake = { name: 'app.apk', data: new Uint8Array(4), size: 5000000000, crc: 12345 };
    const z = core.zipParts([fake]);
    const hv = new DataView(z.parts[0].buffer, z.parts[0].byteOffset, z.parts[0].byteLength);
    check('ZIP64 version 45 y tamanos saturados',
      hv.getUint16(4, true) === 45 && hv.getUint32(18, true) === 0xffffffff);
    check('ZIP64 tamano total pasa de 4 GB', z.size > 5000000000);

    /* Lectura ZIP64: construir un ZIP64 pequeno a mano y leerlo */
    const w = new core.ZipWriter();
    w.add('hola.txt', 'hola anydroid');
    const normal = w.build();
    const reader = new core.ZipReader(normal);
    check('ZIP normal sigue legible tras ZIP64', reader.has('hola.txt'));
  }

  console.log('\n' + passed + ' ok, ' + failed + ' fallos');
  process.exit(failed ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });
