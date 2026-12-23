/* AnyDroid UI */
(function () {
  'use strict';
  var core = window.AnyDroidCore;
  var $ = function (id) { return document.getElementById(id); };
  var dropzone = $('dropzone'), fileInput = $('fileInput');
  var current = null;
  var iconUrl = null;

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
  function reset() {
    current = null;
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
    if (file.size > 600 * 1024 * 1024) {
      reset();
      $('work').hidden = false;
      showError('La APK pesa ' + core.humanBytes(file.size) + ' y el conversor web trabaja en memoria: el limite practico son unos 500 MB. Para juegos enormes hara falta la herramienta de escritorio.');
      return;
    }
    file.arrayBuffer().then(function (buf) {
      handleBytes(new Uint8Array(buf), file.name);
    }).catch(function (err) {
      reset();
      $('work').hidden = false;
      showError('No se pudo leer el archivo: ' + err.message);
    });
  }

  function handleBytes(bytes, name) {
    reset();
    $('work').hidden = false;
    $('workTitle').textContent = 'Analizando ' + name + '…';
    log('Archivo leido: ' + core.humanBytes(bytes.length) + '. Todo ocurre en tu navegador.');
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

  function download(name, bytes) {
    var url = URL.createObjectURL(new Blob([bytes], { type: 'application/zip' }));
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
        download(out.name, out.bytes);
        log('Descargado: ' + out.name + ' (' + core.humanBytes(out.bytes.length) + ').');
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
    addButton('Paquete Linux (Waydroid)', !a.webRoot, function () {
      return core.buildRuntimeBundle(a, 'linux');
    });
    addButton('Paquete Windows (emulador oficial)', false, function () {
      return core.buildRuntimeBundle(a, 'windows');
    });
    addButton('Informe de compatibilidad (JSON)', false, function () {
      return {
        name: a.slug + '-informe-anydroid.json',
        bytes: core.utf8Encode(JSON.stringify(core.reportObject(a), null, 2))
      };
    });
  }
})();
