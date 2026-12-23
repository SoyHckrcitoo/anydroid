/* AnyDroid UI */
(function () {
  'use strict';
  var core = window.AnyDroidCore;
  var $ = function (id) { return document.getElementById(id); };
  var dropzone = $('dropzone'), fileInput = $('fileInput');
  var current = null;
  var currentFile = null; /* {name,size,blob,crc} */
  var iconUrl = null;
  var WARN_SIZE = 128 * 1024 * 1024;
  var CHUNK = 8 * 1024 * 1024;
  var BIG_CHUNK = 16 * 1024 * 1024;

  function log(msg) {
    var li = document.createElement('li');
    li.textContent = msg;
    $('log').appendChild(li);
  }
  function showError(msg) {
    var box = $('errorBox');
    box.hidden = false;
    box.textContent = msg;
    $('workTitle').textContent = 'Algo ha fallado';
  }
  function setProgress(done, total, label) {
    var wrap = $('progressWrap');
    if (!wrap) return;
    wrap.hidden = false;
    var pct = total ? Math.min(100, Math.round(done / total * 100)) : 100;
    $('progressBar').style.width = pct + '%';
    $('progressText').textContent = label + ' ' + pct + '% (' +
      core.humanBytes(done) + ' de ' + core.humanBytes(total) + ')';
  }
  function hideProgress() { if ($('progressWrap')) $('progressWrap').hidden = true; }
  function reset() {
    current = null;
    currentFile = null;
    hideProgress();
    $('work').hidden = true;
    $('result').hidden = true;
    $('log').innerHTML = '';
    $('errorBox').hidden = true;
    $('downloads').innerHTML = '';
    fileInput.value = '';
    if (iconUrl) { URL.revokeObjectURL(iconUrl); iconUrl = null; }
  }
  $('resetBtn').addEventListener('click', reset);

  dropzone.addEventListener('click', function () { fileInput.click(); });
  dropzone.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); }
  });
  ['dragenter', 'dragover'].forEach(function (ev) {
    dropzone.addEventListener(ev, function (e) { e.preventDefault(); dropzone.classList.add('drag'); });
  });
  ['dragleave', 'drop'].forEach(function (ev) {
    dropzone.addEventListener(ev, function (e) { e.preventDefault(); dropzone.classList.remove('drag'); });
  });
  dropzone.addEventListener('drop', function (e) {
    var f = e.dataTransfer.files && e.dataTransfer.files[0];
    if (f) handleFile(f);
  });
  fileInput.addEventListener('change', function () {
    if (fileInput.files[0]) handleFile(fileInput.files[0]);
  });
  $('demoBtn').addEventListener('click', function () {
    var demo = core.buildDemoApk();
    handleBytes(demo.bytes, demo.name);
  });

  function handleFile(file) {
    if (!/\.(apk|apks|xapk|apkm)$/i.test(file.name)) {
      reset();
      $('work').hidden = false;
      showError('Ese archivo no es una APK. Elige un .apk, .apks, .xapk o .apkm.');
      return;
    }
    if (file.size > WARN_SIZE) {
      var seguir = window.confirm(
        '⚠️ APK grande: ' + file.name + ' pesa ' + core.humanBytes(file.size) + '.\n\n' +
        'Los paquetes llevaran la APK COMPLETA, pero procesar y descargar un archivo asi ' +
        'puede crashear el navegador, sobre todo en moviles o con poca RAM.\n\n' +
        'Para evitarlo se hara por partes: lectura trozo a trozo con progreso y ZIP ' +
        '(ZIP64 si pasa de 4 GB) montado sin copiar la APK entera en memoria. ' +
        'Aun asi, el riesgo no desaparece del todo.\n\n' +
        'Aceptar: seguir con la APK completa.\n' +
        'Cancelar: no procesarla.');
      if (!seguir) {
        reset();
        $('work').hidden = false;
        $('workTitle').textContent = 'Cancelado';
        log('Aviso de APK grande cancelado: no se ha procesado nada.');
        return;
      }
    }
    reset();
    $('work').hidden = false;
    $('workTitle').textContent = 'Analizando ' + file.name + '…';
    currentFile = { name: file.name, size: file.size, blob: file, crc: null };
    var bytes;
    try {
      bytes = new Uint8Array(file.size);
    } catch (err) {
      showError('La APK pesa ' + core.humanBytes(file.size) + ' y el navegador no puede reservar esa memoria de una vez. Prueba en un PC con mas RAM.');
      return;
    }
    var crc = 0, offset = 0;
    var chunkSize = file.size > WARN_SIZE ? BIG_CHUNK : CHUNK;
    log('Leyendo la APK por partes: ' + core.humanBytes(file.size) + '. Todo ocurre en tu navegador.');
    (function next() {
      if (offset >= file.size) {
        hideProgress();
        currentFile.crc = crc;
        analyze(bytes, file.name);
        return;
      }
      var end = Math.min(file.size, offset + chunkSize);
      file.slice(offset, end).arrayBuffer().then(function (buf) {
        var chunk = new Uint8Array(buf);
        bytes.set(chunk, offset);
        crc = core.crc32Update(crc, chunk);
        offset = end;
        setProgress(offset, file.size, 'Leyendo la APK completa por partes…');
        setTimeout(next, 0);
      }).catch(function (err) {
        hideProgress();
        showError('No se pudo leer el archivo: ' + err.message);
      });
    })();
  }

  function handleBytes(bytes, name) {
    reset();
    currentFile = { name: name, size: bytes.length, blob: null, crc: core.crc32(bytes) };
    $('work').hidden = false;
    $('workTitle').textContent = 'Analizando ' + name + '…';
    log('Archivo leido: ' + core.humanBytes(bytes.length) + '. Todo ocurre en tu navegador.');
    analyze(bytes, name);
  }

  function analyze(bytes, name) {
    core.analyzeApk(bytes, name, log).then(function (analysis) {
      current = analysis;
      $('workTitle').textContent = 'Analisis completo';
      render(analysis);
      $('result').scrollIntoView({ behavior: 'smooth', block: 'start' });
    }).catch(function (err) {
      showError(err.message || String(err));
    });
  }

  function fact(label, value) {
    if (value === null || value === undefined || value === '') return '';
    return '<div><dt>' + escapeHtml(label) + '</dt><dd>' + escapeHtml(String(value)) + '</dd></div>';
  }
  function escapeHtml(s) {
    return s.replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function render(a) {
    $('result').hidden = false;
    $('appName').textContent = a.appName;
    var meta = [];
    if (a.manifest.packageName) meta.push(a.manifest.packageName);
    if (a.manifest.versionName) meta.push('v' + a.manifest.versionName);
    meta.push(core.humanBytes(a.size));
    $('appMeta').textContent = meta.join(' · ');
    $('scoreNum').textContent = a.score;

    var fb = $('appIconFallback');
    fb.textContent = a.appName.charAt(0).toUpperCase();
    fb.hidden = false;
    $('appIcon').hidden = true;
    if (a.iconEntry) {
      a.zip.extract(a.iconEntry).then(function (data) {
        var type = /\.webp$/i.test(a.iconEntry.name) ? 'image/webp' : 'image/png';
        iconUrl = URL.createObjectURL(new Blob([data], { type: type }));
        var img = $('appIcon');
        img.src = iconUrl;
        img.alt = 'Icono de ' + a.appName;
        img.hidden = false;
        fb.hidden = true;
      }).catch(function () { /* sin icono, se queda la letra */ });
    }

    var v = $('verdict');
    v.className = 'verdict ' + a.verdict.level;
    $('verdictTitle').textContent = a.verdict.title;
    $('verdictDetail').textContent = a.verdict.detail;

    var androidVer = function (sdk) {
      var map = { 21: '5.0', 22: '5.1', 23: '6.0', 24: '7.0', 25: '7.1', 26: '8.0', 27: '8.1', 28: '9', 29: '10', 30: '11', 31: '12', 32: '12L', 33: '13', 34: '14', 35: '15', 36: '16' };
      return sdk ? ('Android ' + (map[sdk] || '') + ' (API ' + sdk + ')').replace('  ', ' ') : null;
    };
    $('facts').innerHTML =
      fact('Motor', a.engine.name) +
      fact('Paquete', a.manifest.packageName) +
      fact('Version', a.manifest.versionName ? a.manifest.versionName + (a.manifest.versionCode ? ' (' + a.manifest.versionCode + ')' : '') : null) +
      fact('Android minimo', androidVer(a.manifest.minSdk)) +
      fact('Android objetivo', androidVer(a.manifest.targetSdk)) +
      fact('Arquitecturas nativas', a.abis.length ? a.abis.join(', ') : 'Ninguna (solo DEX)') +
      fact('Librerias nativas', a.libs.length) +
      fact('Clases DEX', a.totals.dexClasses ? a.totals.dexClasses.toLocaleString('es') : null) +
      fact('Archivos en la APK', a.totals.files.toLocaleString('es')) +
      fact('Parte web', a.webRoot ? a.webFiles.length + ' archivos · ' + core.humanBytes(a.webBytes) : 'No detectada') +
      fact('Firmada', a.signed ? 'Si' : 'No consta') +
      fact('Actividad principal', a.manifest.launcherActivity);

    fillList('blockersWrap', 'blockers', a.blockers);
    var notes = a.notes.slice();
    if (a.splitNote) notes.unshift(a.splitNote);
    fillList('notesWrap', 'notes', notes);

    var perms = a.manifest.permissions;
    $('permsWrap').hidden = !perms.length;
    $('permsCount').textContent = perms.length;
    $('perms').innerHTML = perms.map(function (p) {
      return '<li>' + escapeHtml(p.replace('android.permission.', '')) + '</li>';
    }).join('');

    buildDownloads(a);
  }

  function fillList(wrapId, listId, items) {
    $(wrapId).hidden = !items.length;
    $(listId).innerHTML = items.map(function (t) { return '<li>' + escapeHtml(t) + '</li>'; }).join('');
  }

  function download(name, blobOrBytes) {
    var blob = (blobOrBytes instanceof Blob) ? blobOrBytes
      : new Blob([blobOrBytes], { type: 'application/zip' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
  }

  function addButton(label, primary, make) {
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn' + (primary ? '' : ' ghost');
    btn.textContent = label;
    btn.addEventListener('click', function () {
      btn.disabled = true;
      var old = btn.textContent;
      btn.textContent = 'Generando…';
      Promise.resolve().then(make).then(function (out) {
        var blob = out.blob || (out.parts ? new Blob(out.parts, { type: 'application/zip' }) : null);
        download(out.name, blob || out.bytes);
        log('Descargado: ' + out.name + ' (' + core.humanBytes(out.size || out.bytes.length) + ').');
      }).catch(function (err) {
        showError('No se pudo generar la descarga: ' + err.message);
      }).then(function () {
        btn.disabled = false;
        btn.textContent = old;
      });
    });
    $('downloads').appendChild(btn);
  }

  function buildDownloads(a) {
    $('downloads').innerHTML = '';
    if (a.webRoot) {
      addButton('App de escritorio (Windows/Linux/Mac)', true, function () {
        return core.buildElectronZip(a, log);
      });
      addButton('Version web jugable', false, function () {
        return core.buildWebZip(a, log);
      });
    }
    function apkPart() {
      return (currentFile && currentFile.blob)
        ? { data: currentFile.blob, size: currentFile.size, crc: currentFile.crc }
        : null;
    }
    addButton('Paquete Linux con la APK completa (Waydroid)', !a.webRoot, function () {
      return core.buildRuntimeBundle(a, 'linux', apkPart());
    });
    addButton('Paquete Windows con la APK completa (emulador oficial)', false, function () {
      return core.buildRuntimeBundle(a, 'windows', apkPart());
    });
    addButton('Informe de compatibilidad (JSON)', false, function () {
      return {
        name: a.slug + '-informe-anydroid.json',
        bytes: core.utf8Encode(JSON.stringify(core.reportObject(a), null, 2))
      };
    });
  }
})();
