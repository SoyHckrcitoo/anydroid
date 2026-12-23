/* Tests AnyDroid v0.3.0: XAPK completo (splits+OBB) y .exe funcional.
   Ejecutar: node tests/test-xapk-exe.js */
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
  view.setUint32(96, 5, true);
  offsets.forEach((off, i) => view.setUint32(idsOff + i * 4, off, true));
  let p = idsOff + strings.length * 4;
  for (const item of parts) { buf.set(item, p); p += item.length; }
  return buf;
}
function zipOf(files) {
  const w = new core.ZipWriter();
  for (const [n, d] of Object.entries(files)) w.add(n, d);
  return w.build();
}
function partsToBuffer(parts) {
  return Buffer.concat(parts.map(x => Buffer.from(x.buffer || x, x.byteOffset || 0, x.byteLength || x.length)));
}

async function main() {
  /* XAPK sintetico: Unity nativo, libunity solo en el split ARM64, OBB con expansions */
  const baseApk = zipOf({
    'classes.dex': dex(['Lcom/unity3d/player/UnityPlayer;', 'Lcom/ejemplo/juego/Main;']),
    'assets/bin/Data/data.unity3d': new Uint8Array(2048),
    'AndroidManifest.xml': core.utf8Encode('<manifest package="com.ejemplo.juego"></manifest>')
  });
  const abiSplit = zipOf({
    'lib/arm64-v8a/libunity.so': elf(183),
    'lib/arm64-v8a/libil2cpp.so': elf(183),
    'AndroidManifest.xml': core.utf8Encode('<manifest package="com.ejemplo.juego"></manifest>')
  });
  const esSplit = zipOf({ 'resources.arsc': new Uint8Array(512) });
  const obbName = 'main.42.com.ejemplo.juego.obb';
  const obbData = core.utf8Encode('datos-del-juego-'.repeat(200));
  const xapk = zipOf({
    'manifest.json': JSON.stringify({
      package_name: 'com.ejemplo.juego',
      name: 'Juego Ejemplo',
      version_code: 42,
      version_name: '1.2.3',
      expansions: [{
        file: obbName,
        install_path: 'Android/obb/com.ejemplo.juego/' + obbName
      }]
    }),
    'icon.png': new Uint8Array(4096),
    'base.apk': baseApk,
    'config.arm64_v8a.apk': abiSplit,
    'config.es.apk': esSplit,
    [obbName]: obbData
  });

  const a = await core.analyzeApk(xapk, 'juego-ejemplo.xapk', () => {});
  check('xapk: formato xapk', a.packageInfo.format === 'xapk', a.packageInfo.format);
  check('xapk: base bien elegida', a.packageInfo.apks[0].name === 'base.apk' &&
    a.packageInfo.apks[0].role === 'base', JSON.stringify(a.packageInfo.apks.map(x => x.name)));
  check('xapk: 3 APK + 1 OBB', a.packageInfo.apks.length === 3 && a.packageInfo.obbs.length === 1,
    a.packageInfo.apks.length + '/' + a.packageInfo.obbs.length);
  check('xapk: roles de split', a.packageInfo.apks[1].role === 'abi' &&
    a.packageInfo.apks[2].role === 'idioma',
    a.packageInfo.apks.map(x => x.role).join(','));
  check('xapk: abis fusionadas desde el split', a.abis.includes('arm64-v8a'), a.abis.join(','));
  check('xapk: libunity fusionada', a.libs.some(l => l.name === 'libunity.so' && l.machine === 'AArch64'));
  check('xapk: motor Unity y veredicto runtime', a.engine.id === 'unity' && a.verdict.level === 'runtime',
    a.engine.id + '/' + a.verdict.level);
  check('xapk: nombre/paquete/version desde manifest.json',
    a.appName === 'Juego Ejemplo' && a.manifest.packageName === 'com.ejemplo.juego' &&
    a.manifest.versionName === '1.2.3' && a.manifest.versionCode === 42,
    a.appName + '/' + a.manifest.packageName + '/' + a.manifest.versionName);
  check('xapk: install_path del OBB', a.packageInfo.obbs[0].installPath ===
    'Android/obb/com.ejemplo.juego/' + obbName, a.packageInfo.obbs[0].installPath);
  check('xapk: tamano = contenedor original', a.size === xapk.length, a.size + ' vs ' + xapk.length);
  check('xapk: splitNote dice que splits+OBB van incluidos',
    !!a.splitNote && a.splitNote.includes('sí van incluidos'), a.splitNote);
  check('xapk: icono de la raiz', !!a.iconEntry && a.iconEntry.name === 'icon.png' && a.iconZip !== a.zip);
  const rep = core.reportObject(a);
  check('xapk: informe con formato/APKs/OBBs', rep.formato === 'xapk' &&
    rep.apksDentro.length === 3 && rep.obbs.length === 1 &&
    rep.obbs[0].rutaInstalacion.endsWith(obbName));

  /* .exe real con el stub compilado */
  const stubB64 = require('../stub.js');
  const stubBytes = new Uint8Array(Buffer.from(stubB64, 'base64'));
  check('stub: empieza por MZ', stubBytes[0] === 0x4d && stubBytes[1] === 0x5a);
  const exe = await core.buildWindowsExe(a, null, stubBytes, () => {});
  const exeBuf = partsToBuffer(exe.parts);
  check('exe xapk: nombre y modo android', exe.name === 'juego-ejemplo.exe' && exe.mode === 'android', exe.name);
  check('exe xapk: empieza por MZ y tamano coherente',
    exeBuf[0] === 0x4d && exeBuf[1] === 0x5a && exeBuf.length === exe.size);
  check('exe xapk: stub intacto al principio',
    exeBuf.subarray(0, stubBytes.length).equals(Buffer.from(stubBytes)));
  const payload = new core.ZipReader(new Uint8Array(exeBuf.subarray(stubBytes.length)));
  check('exe xapk: anydroid.cfg es la primera entrada', payload.entries[0].name === 'anydroid.cfg',
    payload.entries[0].name);
  check('exe xapk: payload con apks/ y obb/',
    payload.has('apks/base.apk') && payload.has('apks/config.arm64_v8a.apk') &&
    payload.has('apks/config.es.apk') && payload.has('obb/' + obbName),
    payload.entries.map(e => e.name).join(','));
  const cfg = core.utf8Decode(await payload.extractByName('anydroid.cfg'));
  check('exe xapk: cfg correcto', cfg.includes('mode=android') &&
    cfg.includes('package=com.ejemplo.juego') &&
    cfg.includes('apk=apks/base.apk') &&
    cfg.includes('apk=apks/config.arm64_v8a.apk') &&
    cfg.includes('obb=obb/' + obbName + '|Android/obb/com.ejemplo.juego/' + obbName), cfg);
  const payloadObb = await payload.extractByName('obb/' + obbName);
  check('exe xapk: OBB integro en el payload',
    core.utf8Decode(payloadObb) === core.utf8Decode(obbData));
  const payloadBase = await payload.extractByName('apks/base.apk');
  check('exe xapk: base.apk integra (no el contenedor renombrado)',
    payloadBase.length === baseApk.length && payloadBase.length !== xapk.length);

  /* Bundle Windows/Linux con contenedor */
  const win = await core.buildRuntimeBundle(a, 'windows', null, () => {});
  const wz = new core.ZipReader(new Uint8Array(partsToBuffer(win.parts)));
  check('bundle windows xapk: apks/ + obb/, sin app.apk renombrada',
    wz.has('apks/base.apk') && wz.has('apks/config.arm64_v8a.apk') &&
    wz.has('obb/' + obbName) && !wz.has('app.apk'),
    wz.entries.map(e => e.name).join(','));
  const bat = core.utf8Decode(await wz.extractByName('jugar.bat'));
  check('bundle windows xapk: bat con install-multiple y push del OBB',
    bat.includes('install-multiple -r -g') && bat.includes('adb push') &&
    bat.includes('/sdcard/Android/obb/com.ejemplo.juego/' + obbName), bat);
  const lin = await core.buildRuntimeBundle(a, 'linux', null, () => {});
  const lz = new core.ZipReader(new Uint8Array(partsToBuffer(lin.parts)));
  const sh = core.utf8Decode(await lz.extractByName('jugar.sh'));
  check('bundle linux xapk: waydroid base + aviso adb splits/OBB',
    lz.has('apks/base.apk') && sh.includes('waydroid app install "apks/base.apk"') &&
    sh.includes('install-multiple') && sh.includes('Aviso honesto'), sh);

  /* .exe de la demo web */
  const demo = core.buildDemoApk();
  const da = await core.analyzeApk(demo.bytes, demo.name, () => {});
  check('demo: formato apk', da.packageInfo.format === 'apk');
  const demoExe = await core.buildWindowsExe(da,
    { data: demo.bytes, size: demo.bytes.length, crc: core.crc32(demo.bytes) },
    stubBytes, () => {});
  const demoBuf = partsToBuffer(demoExe.parts);
  const demoPayload = new core.ZipReader(new Uint8Array(demoBuf.subarray(stubBytes.length)));
  const demoCfg = core.utf8Decode(await demoPayload.extractByName('anydroid.cfg'));
  check('exe demo web: mode=web y web/index.html dentro',
    demoExe.mode === 'web' && demoCfg.includes('mode=web') && demoCfg.includes('webroot=web') &&
    demoPayload.has('web/index.html') && demoPayload.has('web/anydroid-bridge.js'),
    demoCfg + ' | ' + demoPayload.entries.map(e => e.name).join(','));
  const demoIndex = core.utf8Decode(await demoPayload.extractByName('web/index.html'));
  check('exe demo web: puente inyectado', demoIndex.includes('anydroid-bridge.js'));

  /* APK unica nativa: .exe lleva la APK como referencia Blob, sin copiar */
  const native = zipOf({
    'classes.dex': dex(['Lcom/ejemplo/Main;']),
    'lib/arm64-v8a/libjuego.so': elf(183)
  });
  const na = await core.analyzeApk(native, 'nativa.apk', () => {});
  const nativeExe = await core.buildWindowsExe(na,
    { data: native, size: native.length, crc: core.crc32(native) }, stubBytes, () => {});
  check('exe nativa: APK unica como referencia sin copia', nativeExe.parts.includes(native));

  /* Deteccion APKS (toc.pb + splits/) y APKM (info.json) */
  const apks = zipOf({ 'toc.pb': new Uint8Array(16), 'splits/base.apk': demo.bytes, 'splits/split_config.es.apk': esSplit });
  const apksA = await core.analyzeApk(apks, 'demo.apks', () => {});
  check('apks: formato por toc.pb/splits y base en splits/',
    apksA.packageInfo.format === 'apks' && apksA.packageInfo.apks[0].name === 'splits/base.apk',
    apksA.packageInfo.format + '/' + apksA.packageInfo.apks[0].name);
  const apkm = zipOf({
    'info.json': JSON.stringify({ apk_title: 'Demo APKM', package_name: 'com.anydroid.demo', version_name: '9.9' }),
    'base.apk': demo.bytes
  });
  const apkmA = await core.analyzeApk(apkm, 'demo.apkm', () => {});
  check('apkm: formato por info.json y nombre de info.json',
    apkmA.packageInfo.format === 'apkm' && apkmA.appName === 'Demo APKM',
    apkmA.packageInfo.format + '/' + apkmA.appName);

  /* Stub invalido: error claro, no un .exe falso */
  let threw = false;
  try { await core.buildWindowsExe(da, null, new Uint8Array([1, 2, 3]), () => {}); }
  catch (e) { threw = /stub/.test(e.message); }
  check('exe: stub invalido rechazado', threw);

  console.log('\n' + passed + ' ok, ' + failed + ' fallos');
  process.exit(failed ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });
