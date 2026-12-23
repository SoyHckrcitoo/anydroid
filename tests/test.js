/* Tests de AnyDroid core. Ejecutar: node tests/test.js */
'use strict';
const fs = require('fs');
const path = require('path');
const core = require('../core.js');

let passed = 0, failed = 0;
function check(name, cond, extra) {
  if (cond) { passed++; console.log('  ok  ' + name); }
  else { failed++; console.log('FAIL  ' + name + (extra ? ' -> ' + extra : '')); }
}

async function main() {
  /* 1. ZIP ida y vuelta */
  const w = new core.ZipWriter();
  w.add('hola.txt', 'Hola AnyDroid');
  w.add('carpeta/datos.bin', new Uint8Array([1, 2, 3, 250, 251]));
  w.add('../fuera.txt', 'sin escape');
  const zipBytes = w.build();
  const z = new core.ZipReader(zipBytes);
  check('zip: 3 entradas', z.entries.length === 3, z.entries.length);
  check('zip: sin path traversal', z.has('fuera.txt') && !z.has('../fuera.txt'));
  const hola = await z.extractByName('hola.txt');
  check('zip: contenido', core.utf8Decode(hola) === 'Hola AnyDroid');
  check('zip: crc', core.crc32(core.utf8Encode('123456789')) === 0xcbf43926);

  /* 2. APK de ejemplo web */
  const demo = core.buildDemoApk();
  const a = await core.analyzeApk(demo.bytes, demo.name, () => {});
  check('demo: raiz web detectada', a.webRoot === 'assets/public/', a.webRoot);
  check('demo: motor Capacitor', a.engine.id === 'capacitor', a.engine.id);
  check('demo: veredicto convertible', a.verdict.level === 'convertible', a.verdict.level);
  check('demo: puntuacion alta', a.score >= 80, a.score);

  const webZip = await core.buildWebZip(a, () => {});
  const wz = new core.ZipReader(Buffer.concat(webZip.parts.map(x=>Buffer.from(x))));
  check('web zip: index en raiz', wz.has('index.html'));
  check('web zip: puente incluido', wz.has('anydroid-bridge.js'));
  check('web zip: lanzadores', wz.has('anydroid-iniciar.bat') && wz.has('anydroid-iniciar.sh'));
  const indexHtml = core.utf8Decode(await wz.extractByName('index.html'));
  check('web zip: puente inyectado', indexHtml.includes('anydroid-bridge.js'));

  const elZip = await core.buildElectronZip(a, () => {});
  const ez = new core.ZipReader(Buffer.concat(elZip.parts.map(x=>Buffer.from(x))));
  check('electron zip: main + package + app', ez.has('main.js') && ez.has('package.json') && ez.has('app/index.html'));
  const pkg = JSON.parse(core.utf8Decode(await ez.extractByName('package.json')));
  check('electron zip: scripts dist', !!pkg.scripts['dist:win'] && !!pkg.scripts['dist:linux']);

  /* 3. APK nativa sintetica (Unity ARM) */
  const nw = new core.ZipWriter();
  nw.add('classes.dex', makeDex(['Lcom/unity3d/player/UnityPlayer;', 'com/google/android/gms/ads/AdView']));
  nw.add('lib/arm64-v8a/libunity.so', makeElf(183));
  nw.add('lib/arm64-v8a/libil2cpp.so', makeElf(183));
  nw.add('assets/bin/Data/data.unity3d', new Uint8Array(100));
  const na = await core.analyzeApk(nw.build(), 'juego-unity.apk', () => {});
  check('unity: motor detectado', na.engine.id === 'unity', na.engine.id);
  check('unity: veredicto runtime', na.verdict.level === 'runtime', na.verdict.level);
  check('unity: ABI arm64', na.abis.includes('arm64-v8a'));
  check('unity: maquina AArch64', na.libs[0].machine === 'AArch64', na.libs[0].machine);
  check('unity: bloqueo Play Services', na.blockers.some(b => b.includes('Play Services')));
  check('unity: sin raiz web', !na.webRoot);

  const linuxBundle = await core.buildRuntimeBundle(na, 'linux');
  const lz = new core.ZipReader(Buffer.concat(linuxBundle.parts.map(x=>Buffer.from(x))));
  check('bundle linux: apk + script + informe', lz.has('app.apk') && lz.has('jugar.sh') && lz.has('anydroid-informe.json'));
  const winBundle = await core.buildRuntimeBundle(na, 'windows');
  const winz = new core.ZipReader(Buffer.concat(winBundle.parts.map(x=>Buffer.from(x))));
  check('bundle windows: apk + bat', winz.has('app.apk') && winz.has('jugar.bat'));

  /* 4. APK real del workspace (MoonClient Bedrock), si existe */
  const realPath = path.join(__dirname, '..', '..', 'goals',
    'moonclient-cliente-y-launcher-premium-de-minecraft', 'files', 'MoonClient-Bedrock-0.1.0.apk');
  if (fs.existsSync(realPath)) {
    const bytes = new Uint8Array(fs.readFileSync(realPath));
    const ra = await core.analyzeApk(bytes, 'MoonClient-Bedrock-0.1.0.apk', () => {});
    console.log('  info real: paquete=' + ra.manifest.packageName +
      ' version=' + ra.manifest.versionName +
      ' minSdk=' + ra.manifest.minSdk + ' targetSdk=' + ra.manifest.targetSdk +
      ' permisos=' + ra.manifest.permissions.length +
      ' clases=' + ra.totals.dexClasses +
      ' launcher=' + ra.manifest.launcherActivity +
      ' motor=' + ra.engine.id + ' veredicto=' + ra.verdict.level);
    check('real: paquete leido del manifest binario', !!ra.manifest.packageName, ra.manifest.packageName);
    check('real: version leida', !!ra.manifest.versionName, ra.manifest.versionName);
    check('real: clases DEX > 0', ra.totals.dexClasses > 0, ra.totals.dexClasses);
    check('real: firmada', ra.signed === true);
  } else {
    console.log('  info: sin APK real en el workspace, se salta ese test');
  }

  /* 5. Errores claros */
  let threw = false;
  try { await core.analyzeApk(core.utf8Encode('esto no es una apk'), 'x.apk', () => {}); }
  catch (e) { threw = true; }
  check('error: archivo invalido rechazado', threw);

  /* 6. Paquete dividido .apks */
  const sw = new core.ZipWriter();
  sw.add('base.apk', demo.bytes);
  sw.add('split_config.es.apk', demo.bytes);
  const sa = await core.analyzeApk(sw.build(), 'demo.apks', () => {});
  check('apks: analiza base.apk', sa.webRoot === 'assets/public/' && !!sa.splitNote);

  console.log('\n' + passed + ' ok, ' + failed + ' fallos');
  process.exit(failed ? 1 : 0);
}

function makeElf(machine) {
  const b = new Uint8Array(64);
  b[0] = 0x7f; b[1] = 0x45; b[2] = 0x4c; b[3] = 0x46;
  b[4] = 2; b[5] = 1;
  new DataView(b.buffer).setUint16(18, machine, true);
  return b;
}
function makeDex(strings) {
  /* DEX minimo valido para el parser: cabecera + string_ids + datos */
  const header = 112;
  const idsOff = header;
  let dataOff = idsOff + strings.length * 4;
  const parts = [];
  const offsets = [];
  for (const s of strings) {
    offsets.push(dataOff);
    const enc = core.utf8Encode(s);
    const item = new Uint8Array(1 + enc.length + 1);
    item[0] = s.length;
    item.set(enc, 1);
    parts.push(item);
    dataOff += item.length;
  }
  const buf = new Uint8Array(dataOff);
  const view = new DataView(buf.buffer);
  buf.set(core.utf8Encode('dex\n035\0'), 0);
  view.setUint32(32, dataOff, true);      // file_size
  view.setUint32(36, header, true);       // header_size
  view.setUint32(56, strings.length, true); // string_ids_size
  view.setUint32(60, idsOff, true);       // string_ids_off
  view.setUint32(96, 7, true);            // class_defs_size
  offsets.forEach((off, i) => view.setUint32(idsOff + i * 4, off, true));
  let p = idsOff + strings.length * 4;
  for (const item of parts) { buf.set(item, p); p += item.length; }
  return buf;
}

main().catch(err => { console.error(err); process.exit(1); });
