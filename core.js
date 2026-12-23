/* AnyDroid core: analisis y conversion de APK en local.
   Sin dependencias. Funciona en navegador y en Node (para tests).
   Nada de lo que se analiza sale del dispositivo. */
(function (global) {
  'use strict';

  var TE = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;
  var TD = typeof TextDecoder !== 'undefined' ? new TextDecoder('utf-8') : null;

  function utf8Encode(str) {
    if (TE) return TE.encode(str);
    var out = [];
    for (var i = 0; i < str.length; i++) {
      var c = str.charCodeAt(i);
      if (c < 0x80) out.push(c);
      else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
      else if (c >= 0xd800 && c < 0xdc00 && i + 1 < str.length) {
        var cp = 0x10000 + ((c - 0xd800) << 10) + (str.charCodeAt(++i) - 0xdc00);
        out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
      } else out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
    }
    return new Uint8Array(out);
  }
  function utf8Decode(bytes) {
    if (TD) return TD.decode(bytes);
    var s = '';
    for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    try { return decodeURIComponent(escape(s)); } catch (e) { return s; }
  }
  function concatBytes(parts) {
    var total = 0, i;
    for (i = 0; i < parts.length; i++) total += parts[i].length;
    var out = new Uint8Array(total), off = 0;
    for (i = 0; i < parts.length; i++) { out.set(parts[i], off); off += parts[i].length; }
    return out;
  }
  function sanitizePath(name) {
    return String(name || '')
      .replace(/\\/g, '/')
      .split('/')
      .filter(function (p) { return p && p !== '.' && p !== '..'; })
      .join('/');
  }
  function slugify(str) {
    return String(str || 'app').toLowerCase()
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'app';
  }
  function humanBytes(n) {
    if (!isFinite(n)) return '?';
    var units = ['B', 'KB', 'MB', 'GB'], i = 0;
    while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
    return (i === 0 ? String(Math.round(n)) : n.toFixed(n >= 100 ? 0 : 1)) + ' ' + units[i];
  }

  /* CRC32 por partes + ZIP/ZIP64 por partes (sin compresion, sin copiar el juego) */
  var CRC_T = null;
  function crcTable() {
    if (!CRC_T) {
      CRC_T = new Int32Array(256);
      for (var n = 0; n < 256; n++) { var c = n; for (var k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1); CRC_T[n] = c; }
    }
    return CRC_T;
  }
  /* CRC incremental: crc empieza en 0, se alimenta trozo a trozo y no guarda nada. */
  function crc32Update(crc, bytes) {
    var t = crcTable(), c = (crc ^ -1) | 0;
    for (var i = 0; i < bytes.length; i++) c = (c >>> 8) ^ t[(c ^ bytes[i]) & 255];
    return (c ^ -1) >>> 0;
  }
  function crc32(bytes) { return crc32Update(0, bytes); }

  var ZIP64_LIMIT = 0xffffffff;
  function u64(view, off, value) {
    view.setUint32(off, value >>> 0, true);
    view.setUint32(off + 4, Math.floor(value / 4294967296), true);
  }
  /* entries: {name, data(Uint8Array|Blob), size, crc}. Devuelve las partes del ZIP
     SIN concatenar: el juego viaja como referencia (Blob del archivo original),
     asi un juego de varios GB nunca se copia entero en memoria. ZIP64 cuando
     un archivo o el paquete pasa de 4 GB. */
  function zipParts(entries) {
    var parts = [], central = [], offset = 0, total = 0;
    var now = new Date();
    var dt = ((now.getHours() & 31) << 11) | ((now.getMinutes() & 63) << 5) | ((now.getSeconds() >> 1) & 31);
    var dd = (((Math.max(1980, now.getFullYear()) - 1980) & 127) << 9) | (((now.getMonth() + 1) & 15) << 5) | (now.getDate() & 31);
    entries.forEach(function (f) {
      var nb = utf8Encode(f.name);
      var size = f.size;
      var big = size >= ZIP64_LIMIT;
      var version = big ? 45 : 20;
      var extra = null;
      if (big) {
        extra = new DataView(new ArrayBuffer(20));
        extra.setUint16(0, 0x0001, true); extra.setUint16(2, 16, true);
        u64(extra, 4, size); u64(extra, 12, size);
      }
      var l = new DataView(new ArrayBuffer(30));
      l.setUint32(0, 0x04034b50, true); l.setUint16(4, version, true); l.setUint16(6, 0x800, true);
      l.setUint16(10, dt, true); l.setUint16(12, dd, true); l.setUint32(14, f.crc, true);
      l.setUint32(18, big ? ZIP64_LIMIT : size, true);
      l.setUint32(22, big ? ZIP64_LIMIT : size, true);
      l.setUint16(26, nb.length, true);
      l.setUint16(28, extra ? 20 : 0, true);
      parts.push(new Uint8Array(l.buffer), nb);
      if (extra) parts.push(new Uint8Array(extra.buffer));
      parts.push(f.data);
      /* Central: el extra ZIP64 lleva solo los campos saturados, en orden:
         tamano sin comprimir, comprimido y desplazamiento local. */
      var bigOffset = offset >= ZIP64_LIMIT;
      var cExtraFields = (big ? 2 : 0) + (bigOffset ? 1 : 0);
      var cExtra = null;
      if (cExtraFields) {
        cExtra = new DataView(new ArrayBuffer(4 + cExtraFields * 8));
        cExtra.setUint16(0, 0x0001, true); cExtra.setUint16(2, cExtraFields * 8, true);
        var p = 4;
        if (big) { u64(cExtra, p, size); u64(cExtra, p + 8, size); p += 16; }
        if (bigOffset) u64(cExtra, p, offset);
      }
      var c = new DataView(new ArrayBuffer(46));
      c.setUint32(0, 0x02014b50, true);
      c.setUint16(4, (big || bigOffset) ? 45 : 20, true);
      c.setUint16(6, (big || bigOffset) ? 45 : 20, true);
      c.setUint16(8, 0x800, true); c.setUint16(12, dt, true); c.setUint16(14, dd, true);
      c.setUint32(16, f.crc, true);
      c.setUint32(20, big ? ZIP64_LIMIT : size, true);
      c.setUint32(24, big ? ZIP64_LIMIT : size, true);
      c.setUint16(28, nb.length, true);
      c.setUint16(30, cExtra ? cExtra.buffer.byteLength : 0, true);
      c.setUint32(42, bigOffset ? ZIP64_LIMIT : offset, true);
      central.push(new Uint8Array(c.buffer), nb);
      if (cExtra) central.push(new Uint8Array(cExtra.buffer));
      offset += 30 + nb.length + (extra ? 20 : 0) + size;
    });
    var cdSize = 0;
    central.forEach(function (part) { cdSize += part.length; });
    var need64 = entries.length >= 0xffff || cdSize >= ZIP64_LIMIT || offset >= ZIP64_LIMIT;
    parts = parts.concat(central);
    if (need64) {
      var z = new DataView(new ArrayBuffer(56));
      z.setUint32(0, 0x06064b50, true);
      u64(z, 4, 44);
      z.setUint16(12, 45, true); z.setUint16(14, 45, true);
      u64(z, 24, entries.length); u64(z, 32, entries.length);
      u64(z, 40, cdSize); u64(z, 48, offset);
      var loc = new DataView(new ArrayBuffer(20));
      loc.setUint32(0, 0x07064b50, true);
      u64(loc, 8, offset + cdSize);
      loc.setUint32(16, 1, true);
      parts.push(new Uint8Array(z.buffer), new Uint8Array(loc.buffer));
    }
    var e = new DataView(new ArrayBuffer(22));
    e.setUint32(0, 0x06054b50, true);
    e.setUint16(8, need64 ? 0xffff : entries.length, true);
    e.setUint16(10, need64 ? 0xffff : entries.length, true);
    e.setUint32(12, need64 ? ZIP64_LIMIT : cdSize, true);
    e.setUint32(16, need64 ? ZIP64_LIMIT : offset, true);
    parts.push(new Uint8Array(e.buffer));
    total = offset + cdSize + (need64 ? 76 : 0) + 22;
    return { parts: parts, size: total };
  }
  function ZipWriter() { this.files = []; }
  ZipWriter.prototype.add = function (name, data) {
    var clean = sanitizePath(name); if (!clean) return;
    if (typeof data === 'string') data = utf8Encode(data);
    this.files.push({ name: clean, data: data, size: data.length, crc: crc32(data) });
  };
  /* data puede ser el Blob del archivo original: no se lee ni se copia. */
  ZipWriter.prototype.addPart = function (name, data, size, crc) {
    var clean = sanitizePath(name); if (!clean) return;
    this.files.push({ name: clean, data: data, size: size, crc: crc });
  };
  ZipWriter.prototype.buildParts = function () { return zipParts(this.files); };
  ZipWriter.prototype.build = function () { return concatBytes(zipParts(this.files).parts); };


  /* ---------- ZIP lectura ---------- */
  function ZipReader(bytes) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.entries = [];
    this.byName = Object.create(null);
    this._parse();
  }
  ZipReader.prototype._parse = function () {
    var v = this.view, len = this.bytes.length;
    if (len < 22) throw new Error('El archivo es demasiado pequeno para ser un APK/ZIP.');
    var eocd = -1;
    var start = Math.max(0, len - 22 - 65536);
    for (var i = len - 22; i >= start; i--) {
      if (v.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('No es un APK valido: no se encontro el indice ZIP.');
    var count = v.getUint16(eocd + 10, true);
    var cdOffset = v.getUint32(eocd + 16, true);
    var cdSize = v.getUint32(eocd + 12, true);
    if (count === 0xffff || cdOffset === 0xffffffff || cdSize === 0xffffffff) {
      /* ZIP64: localizador justo antes del EOCD, registro ZIP64 antes de el */
      var loc = eocd - 20;
      if (loc < 0 || v.getUint32(loc, true) !== 0x07064b50) {
        throw new Error('APK ZIP64 danada: falta el localizador ZIP64.');
      }
      var z64 = v.getUint32(loc + 8, true) + v.getUint32(loc + 12, true) * 4294967296;
      if (z64 + 56 > len || v.getUint32(z64, true) !== 0x06064b50) {
        throw new Error('APK ZIP64 danada: falta el registro ZIP64.');
      }
      var u64 = function (off) { return v.getUint32(off, true) + v.getUint32(off + 4, true) * 4294967296; };
      count = u64(z64 + 32);
      cdSize = u64(z64 + 40);
      cdOffset = u64(z64 + 48);
    }
    var p = cdOffset;
    for (var n = 0; n < count; n++) {
      if (p + 46 > len || v.getUint32(p, true) !== 0x02014b50) break;
      var method = v.getUint16(p + 10, true);
      var crc = v.getUint32(p + 16, true);
      var compSize = v.getUint32(p + 20, true);
      var size = v.getUint32(p + 24, true);
      var nameLen = v.getUint16(p + 28, true);
      var extraLen = v.getUint16(p + 30, true);
      var commentLen = v.getUint16(p + 32, true);
      var localOffset = v.getUint32(p + 42, true);
      if (size === 0xffffffff || compSize === 0xffffffff || localOffset === 0xffffffff) {
        /* Extra ZIP64: solo los campos saturados, en orden tamano, comprimido, offset */
        var xp = p + 46 + nameLen, xEnd = xp + extraLen;
        while (xp + 4 <= xEnd) {
          var xid = v.getUint16(xp, true), xlen = v.getUint16(xp + 2, true);
          if (xid === 0x0001) {
            var q = xp + 4;
            var read64 = function () { var val = v.getUint32(q, true) + v.getUint32(q + 4, true) * 4294967296; q += 8; return val; };
            if (size === 0xffffffff) size = read64();
            if (compSize === 0xffffffff) compSize = read64();
            if (localOffset === 0xffffffff) localOffset = read64();
            break;
          }
          xp += 4 + xlen;
        }
      }
      var nameBytes = this.bytes.subarray(p + 46, p + 46 + nameLen);
      var name = utf8Decode(nameBytes);
      var entry = {
        name: name, method: method, crc: crc,
        compressedSize: compSize, size: size, localOffset: localOffset
      };
      this.entries.push(entry);
      if (!this.byName[name]) this.byName[name] = entry;
      p += 46 + nameLen + extraLen + commentLen;
    }
    if (!this.entries.length) throw new Error('La APK no contiene archivos legibles.');
  };
  ZipReader.prototype.has = function (name) { return !!this.byName[name]; };
  ZipReader.prototype.get = function (name) { return this.byName[name] || null; };
  ZipReader.prototype.list = function (prefix) {
    return this.entries.filter(function (e) { return e.name.indexOf(prefix) === 0; });
  };
  ZipReader.prototype.extract = function (entry) {
    var self = this;
    return Promise.resolve().then(function () {
      var v = self.view, p = entry.localOffset;
      if (p + 30 > self.bytes.length || v.getUint32(p, true) !== 0x04034b50) {
        throw new Error('Entrada ZIP danada: ' + entry.name);
      }
      var nameLen = v.getUint16(p + 26, true);
      var extraLen = v.getUint16(p + 28, true);
      var dataStart = p + 30 + nameLen + extraLen;
      var comp = self.bytes.subarray(dataStart, dataStart + entry.compressedSize);
      if (entry.method === 0) return new Uint8Array(comp);
      if (entry.method === 8) {
        if (typeof DecompressionStream === 'undefined') {
          throw new Error('Tu navegador no soporta descompresion ZIP. Usa Chrome, Edge o Firefox actualizados.');
        }
        var ds = new DecompressionStream('deflate-raw');
        var stream = new Blob([comp]).stream().pipeThrough(ds);
        return new Response(stream).arrayBuffer().then(function (buf) { return new Uint8Array(buf); });
      }
      throw new Error('Metodo de compresion ZIP no soportado (' + entry.method + ') en ' + entry.name);
    });
  };
  ZipReader.prototype.extractByName = function (name) {
    var e = this.get(name);
    if (!e) return Promise.resolve(null);
    return this.extract(e);
  };

  /* ---------- AndroidManifest.xml binario (AXML) ---------- */
  function parseStringPool(bytes, view, chunkOff, headerSize, chunkSize) {
    var stringCount = view.getUint32(chunkOff + 8, true);
    var flags = view.getUint32(chunkOff + 16, true);
    var stringsStart = view.getUint32(chunkOff + 20, true);
    var isUtf8 = (flags & 0x100) !== 0;
    var strings = [];
    for (var i = 0; i < stringCount; i++) {
      var off = view.getUint32(chunkOff + headerSize + i * 4, true);
      var p = chunkOff + stringsStart + off;
      try {
        if (isUtf8) {
          var readLen8 = function (q) {
            var a = bytes[q];
            if (a & 0x80) return { len: ((a & 0x7f) << 8) | bytes[q + 1], next: q + 2 };
            return { len: a, next: q + 1 };
          };
          var r1 = readLen8(p);          /* longitud en caracteres */
          var r2 = readLen8(r1.next);    /* longitud en bytes */
          strings.push(utf8Decode(bytes.subarray(r2.next, r2.next + r2.len)));
        } else {
          var len16 = view.getUint16(p, true); p += 2;
          if (len16 & 0x8000) { len16 = ((len16 & 0x7fff) << 16) | view.getUint16(p, true); p += 2; }
          var s = '';
          for (var j = 0; j < len16; j++) s += String.fromCharCode(view.getUint16(p + j * 2, true));
          strings.push(s);
        }
      } catch (e) { strings.push(''); }
    }
    return strings;
  }

  function parseManifest(bytes) {
    var result = {
      packageName: null, versionCode: null, versionName: null,
      minSdk: null, targetSdk: null, maxSdk: null,
      label: null, iconRef: null, debuggable: false,
      permissions: [], features: [], activities: [], services: [], receivers: [],
      launcherActivity: null, mainActivity: null, usesCleartext: null
    };
    if (!bytes || bytes.length < 8) return result;
    var view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (view.getUint16(0, true) !== 0x0003) {
      /* Puede ser XML de texto (APK sin compilar): intento basico */
      var text = utf8Decode(bytes);
      var m = text.match(/package\s*=\s*"([^"]+)"/);
      if (m) result.packageName = m[1];
      m = text.match(/android:versionName\s*=\s*"([^"]+)"/);
      if (m) result.versionName = m[1];
      return result;
    }
    var strings = [];
    var stack = [];
    var currentActivity = null;
    var p = view.getUint16(2, true); /* headerSize del archivo */
    if (p < 8) p = 8;
    while (p + 8 <= bytes.length) {
      var type = view.getUint16(p, true);
      var headerSize = view.getUint16(p + 2, true);
      var chunkSize = view.getUint32(p + 4, true);
      if (chunkSize < 8 || p + chunkSize > bytes.length + 8) break;
      if (type === 0x0001) {
        strings = parseStringPool(bytes, view, p, headerSize, chunkSize);
      } else if (type === 0x0102) { /* start element */
        var nameIdx = view.getUint32(p + 20, true);
        var elName = strings[nameIdx] || '';
        var attrStart = view.getUint16(p + 24, true);
        var attrSize = view.getUint16(p + 26, true);
        var attrCount = view.getUint16(p + 28, true);
        var attrs = {};
        for (var i = 0; i < attrCount; i++) {
          var ap = p + 16 + attrStart + i * attrSize;
          if (ap + 20 > p + chunkSize) break;
          var aName = strings[view.getUint32(ap + 4, true)] || '';
          var rawIdx = view.getUint32(ap + 8, true);
          var dataType = bytes[ap + 15];
          var data = view.getUint32(ap + 16, true);
          var value;
          if (rawIdx !== 0xffffffff && strings[rawIdx] !== undefined) value = strings[rawIdx];
          else if (dataType === 0x03) value = strings[data];
          else if (dataType === 0x12) value = data !== 0;
          else if (dataType === 0x10 || dataType === 0x11) value = data | 0;
          else if (dataType === 0x01) value = '@' + data.toString(16);
          else value = data;
          attrs[aName] = value;
        }
        var parent = stack.length ? stack[stack.length - 1] : null;
        if (elName === 'manifest') {
          result.packageName = attrs.package || null;
          result.versionCode = (attrs.versionCode !== undefined) ? attrs.versionCode : null;
          result.versionName = (attrs.versionName !== undefined) ? String(attrs.versionName) : null;
        } else if (elName === 'uses-sdk') {
          result.minSdk = attrs.minSdkVersion !== undefined ? attrs.minSdkVersion : null;
          result.targetSdk = attrs.targetSdkVersion !== undefined ? attrs.targetSdkVersion : null;
          result.maxSdk = attrs.maxSdkVersion !== undefined ? attrs.maxSdkVersion : null;
        } else if (elName === 'uses-permission' || elName === 'uses-permission-sdk-23') {
          if (attrs.name) result.permissions.push(String(attrs.name));
        } else if (elName === 'uses-feature') {
          if (attrs.name) result.features.push(String(attrs.name));
        } else if (elName === 'application') {
          if (attrs.label && String(attrs.label).charAt(0) !== '@') result.label = String(attrs.label);
          if (attrs.icon) result.iconRef = String(attrs.icon);
          result.debuggable = attrs.debuggable === true;
          if (attrs.usesCleartextTraffic !== undefined) result.usesCleartext = !!attrs.usesCleartextTraffic;
        } else if (elName === 'activity' || elName === 'activity-alias') {
          currentActivity = { name: attrs.name ? String(attrs.name) : '', exported: attrs.exported };
          result.activities.push(currentActivity.name);
        } else if (elName === 'service') {
          if (attrs.name) result.services.push(String(attrs.name));
        } else if (elName === 'receiver') {
          if (attrs.name) result.receivers.push(String(attrs.name));
        } else if (elName === 'action' && currentActivity && parent === 'intent-filter') {
          if (attrs.name === 'android.intent.action.MAIN') currentActivity._main = true;
        } else if (elName === 'category' && currentActivity && parent === 'intent-filter') {
          if (attrs.name === 'android.intent.category.LAUNCHER') currentActivity._launcher = true;
        }
        stack.push(elName);
      } else if (type === 0x0103) { /* end element */
        var endName = strings[view.getUint32(p + 20, true)] || '';
        if ((endName === 'activity' || endName === 'activity-alias') && currentActivity) {
          if (currentActivity._main && currentActivity._launcher) result.launcherActivity = currentActivity.name;
          else if (currentActivity._main && !result.mainActivity) result.mainActivity = currentActivity.name;
          currentActivity = null;
        }
        stack.pop();
      }
      p += chunkSize;
    }
    if (!result.launcherActivity) result.launcherActivity = result.mainActivity;
    return result;
  }

  /* ---------- DEX ---------- */
  function readUleb128(bytes, p) {
    var result = 0, shift = 0;
    while (p < bytes.length) {
      var b = bytes[p++];
      result |= (b & 0x7f) << shift;
      if (!(b & 0x80)) break;
      shift += 7;
    }
    return { value: result, next: p };
  }
  function parseDex(bytes, collectStrings) {
    var out = { valid: false, classes: 0, methods: 0, fields: 0, strings: 0, stringList: [] };
    if (!bytes || bytes.length < 112) return out;
    var magic = utf8Decode(bytes.subarray(0, 4));
    if (magic !== 'dex\n') return out;
    var view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    out.valid = true;
    out.version = utf8Decode(bytes.subarray(4, 7));
    out.strings = view.getUint32(56, true);
    out.fields = view.getUint32(80, true);
    out.methods = view.getUint32(88, true);
    out.classes = view.getUint32(96, true);
    if (collectStrings) {
      var idsOff = view.getUint32(60, true);
      var limit = Math.min(out.strings, 200000);
      for (var i = 0; i < limit; i++) {
        try {
          var off = view.getUint32(idsOff + i * 4, true);
          var r = readUleb128(bytes, off);
          var end = r.next;
          while (end < bytes.length && bytes[end] !== 0) end++;
          out.stringList.push(utf8Decode(bytes.subarray(r.next, end)));
        } catch (e) { /* string corrupta: se salta */ }
      }
    }
    return out;
  }

  /* ---------- ELF (.so) ---------- */
  var ELF_MACHINES = { 3: 'x86', 40: 'ARM', 62: 'x86-64', 183: 'AArch64', 243: 'RISC-V' };
  function parseElfMachine(bytes) {
    if (!bytes || bytes.length < 20) return null;
    if (!(bytes[0] === 0x7f && bytes[1] === 0x45 && bytes[2] === 0x4c && bytes[3] === 0x46)) return null;
    var little = bytes[5] !== 2;
    var view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    var machine = view.getUint16(18, little);
    return ELF_MACHINES[machine] || ('machine-' + machine);
  }

  /* ---------- Analisis completo ---------- */
  var WEB_ROOTS = [
    'assets/public/', 'assets/www/', 'assets/html/', 'assets/web/',
    'assets/dist/', 'assets/app/', 'assets/'
  ];
  var ENGINE_RULES = [
    { id: 'flutter', name: 'Flutter', test: function (c) { return c.hasLib('libflutter.so') || c.hasPrefix('assets/flutter_assets/'); } },
    { id: 'unity', name: 'Unity', test: function (c) { return c.hasLib('libunity.so') || c.hasPrefix('assets/bin/Data/'); } },
    { id: 'unreal', name: 'Unreal Engine', test: function (c) { return c.hasLib('libUE4.so') || c.hasLib('libUnreal.so'); } },
    { id: 'godot', name: 'Godot', test: function (c) { return c.libNames.some(function (n) { return n.indexOf('libgodot') === 0; }); } },
    { id: 'react-native', name: 'React Native', test: function (c) { return c.has('assets/index.android.bundle') || c.libNames.some(function (n) { return n.indexOf('libreactnative') === 0 || n.indexOf('libhermes') === 0; }); } },
    { id: 'xamarin', name: 'Xamarin / .NET MAUI', test: function (c) { return c.hasLib('libmonodroid.so') || c.hasPrefix('assemblies/'); } },
    { id: 'cocos', name: 'Cocos2d-x', test: function (c) { return c.libNames.some(function (n) { return n.indexOf('libcocos') === 0; }) || c.dexHas('org/cocos2dx'); } },
    { id: 'libgdx', name: 'libGDX', test: function (c) { return c.dexHas('com/badlogic/gdx'); } },
    { id: 'gamemaker', name: 'GameMaker', test: function (c) { return c.hasLib('libyoyo.so'); } },
    { id: 'capacitor', name: 'Capacitor (web)', test: function (c) { return c.has('assets/capacitor.config.json') || c.has('assets/capacitor.plugins.json'); } },
    { id: 'cordova', name: 'Cordova / Ionic (web)', test: function (c) { return c.has('assets/www/cordova.js') || c.has('assets/www/cordova_plugins.js'); } }
  ];

  function baseNameOf(name) {
    var parts = String(name || '').split('/');
    return parts[parts.length - 1];
  }
  function isConfigApk(name) {
    var b = baseNameOf(name).toLowerCase();
    return /^config\./.test(b) || /^split_config/.test(b) || /^split_.*\.apk$/.test(b);
  }
  function splitRole(name) {
    var b = baseNameOf(name).toLowerCase();
    if (/(arm64|armeabi|v8a|v7a|x86|mips)/.test(b)) return 'abi';
    if (/(xxxhdpi|xxhdpi|xhdpi|hdpi|mdpi|ldpi|tvdpi|nodpi|dpi)/.test(b)) return 'densidad';
    if (/^config\.[a-z]{2,3}(-[a-z]{2})?\.apk$/.test(b) ||
        /(^|[._-])(es|en|fr|de|it|pt|ja|ko|zh|ru|ar|hi|nl|pl|tr|uk|vi|th|id|ms|sv|da|fi|no|cs|el|he|hu|ro|sk|bg|hr|sr|sl|lt|lv|et|ca|eu|gl)([._-]|$)/.test(b)) return 'idioma';
    if (!/^config\./.test(b) && !/^split_config/.test(b)) return 'asset-pack';
    return 'otro';
  }
  var ABI_MACHINE = { 'arm64-v8a': 'AArch64', 'armeabi-v7a': 'ARM', 'armeabi': 'ARM', 'x86': 'x86', 'x86_64': 'x86-64' };

  function analyzeApk(bytes, fileName, log, opts) {
    log = log || function () {};
    opts = opts || {};
    var zip = new ZipReader(bytes);
    var splitNote = null;

    /* .xapk / .apks / .apkm: ZIP con varias APK (base + splits) y quiza OBB */
    var innerApks = zip.entries.filter(function (e) { return /\.apk$/i.test(e.name); });
    if (!zip.has('AndroidManifest.xml') && innerApks.length) {
      return analyzeContainer(zip, bytes, fileName, innerApks, log);
    }

    log('APK abierta: ' + zip.entries.length + ' archivos, ' + humanBytes(bytes.length) + '.');
    var manifestP = zip.extractByName('AndroidManifest.xml').then(function (mb) {
      if (!mb) { log('Aviso: no hay AndroidManifest.xml.'); return parseManifest(null); }
      var m = parseManifest(mb);
      log('Manifest leido: ' + (m.packageName || 'paquete desconocido') +
        (m.versionName ? ' v' + m.versionName : '') + '.');
      return m;
    });

    var dexEntries = zip.entries.filter(function (e) { return /^classes\d*\.dex$/.test(e.name); });
    var dexP = Promise.all(dexEntries.map(function (e, idx) {
      return zip.extract(e).then(function (b) { return parseDex(b, idx === 0); });
    }));

    var libEntries = zip.entries.filter(function (e) { return /^lib\/[^/]+\/[^/]+\.so$/.test(e.name); });
    var libsP = Promise.all(libEntries.slice(0, 200).map(function (e) {
      var parts = e.name.split('/');
      return zip.extract(e).then(function (b) {
        return { path: e.name, abi: parts[1], name: parts[2], size: e.size, machine: parseElfMachine(b.subarray(0, 64)) };
      }).catch(function () {
        return { path: e.name, abi: parts[1], name: parts[2], size: e.size, machine: null };
      });
    }));

    return Promise.all([manifestP, dexP, libsP]).then(function (all) {
      var manifest = all[0], dexes = all[1], libs = all[2];
      /* Librerias que viven en los splits (tipico: libunity.so solo en el
         split ARM64 de un XAPK): sin fusionarlas el veredicto sale mal. */
      if (opts.extraLibs && opts.extraLibs.length) {
        var seenLib = {};
        libs.forEach(function (l) { seenLib[l.path] = true; });
        opts.extraLibs.forEach(function (l) {
          if (!seenLib[l.path]) { libs.push(l); seenLib[l.path] = true; }
        });
      }
      var dexStrings = dexes.length ? dexes[0].stringList : [];
      var dexText = null;
      var ctx = {
        has: function (n) { return zip.has(n); },
        hasPrefix: function (p) { return zip.list(p).length > 0; },
        libNames: libs.map(function (l) { return l.name; }),
        hasLib: function (n) { return libs.some(function (l) { return l.name === n; }); },
        dexHas: function (needle) {
          if (dexText === null) dexText = dexStrings.join('\n');
          return dexText.indexOf(needle) >= 0;
        }
      };

      /* Raiz web */
      var webRoot = null;
      for (var i = 0; i < WEB_ROOTS.length; i++) {
        if (zip.has(WEB_ROOTS[i] + 'index.html')) { webRoot = WEB_ROOTS[i]; break; }
      }
      var webFiles = webRoot ? zip.list(webRoot).filter(function (e) { return !/\/$/.test(e.name); }) : [];
      var webBytes = webFiles.reduce(function (s, e) { return s + e.size; }, 0);
      /* Una carpeta assets/ con un index suelto de ayuda no cuenta como app web
         si hay mucho codigo nativo y casi nada de web. */
      if (webRoot === 'assets/' && webBytes < 20000 && libs.length > 3) webRoot = null;

      var engine = null;
      for (var j = 0; j < ENGINE_RULES.length; j++) {
        if (ENGINE_RULES[j].test(ctx)) { engine = ENGINE_RULES[j]; break; }
      }
      if (!engine && webRoot) engine = { id: 'webview', name: 'WebView / HTML5' };
      if (!engine) engine = { id: 'native', name: libs.length ? 'Nativa (Kotlin/Java + C/C++)' : 'Kotlin/Java (solo DEX)' };

      var abis = [];
      libs.forEach(function (l) { if (abis.indexOf(l.abi) < 0) abis.push(l.abi); });
      var hasX86 = abis.indexOf('x86_64') >= 0 || abis.indexOf('x86') >= 0;
      var armOnly = libs.length > 0 && !hasX86;

      var blockers = [], notes = [];
      if (ctx.dexHas('com/google/android/gms')) blockers.push('Usa Google Play Services: en PC no existe tal cual, esas funciones fallaran o pediran cuenta de Google.');
      if (ctx.dexHas('com/android/billingclient') || ctx.dexHas('com/google/android/gms/billing')) blockers.push('Usa compras de Google Play: no funcionaran fuera de Play Store.');
      if (ctx.dexHas('playcore') || ctx.dexHas('com/google/android/play/core/integrity')) blockers.push('Usa Play Integrity / verificacion de Play: puede negarse a arrancar fuera de un Android certificado.');
      if (ctx.dexHas('firebase')) notes.push('Usa Firebase: la parte de red puede funcionar si la app no exige Play Services para ello.');
      if (armOnly) blockers.push('Librerias nativas solo ARM (' + abis.join(', ') + '): un PC x86-64 no puede ejecutarlas sin traduccion.');
      if (manifest.permissions.some(function (p) { return /CAMERA|RECORD_AUDIO|ACCESS_FINE_LOCATION|BODY_SENSORS/.test(p); })) {
        notes.push('Pide camara/micro/ubicacion: en PC dependera de los permisos del sistema y del runtime.');
      }
      if (splitNote) notes.push(splitNote);

      var verdict, score;
      if (webRoot) {
        verdict = {
          level: 'convertible',
          title: 'Convertible sin emulador',
          detail: 'La app es web por dentro (' + engine.name + '). AnyDroid extrae su parte web y la empaqueta como app de escritorio de verdad: sin emulador y sin runtime Android.'
        };
        score = blockers.length ? 78 : 92;
      } else if (!libs.length) {
        verdict = {
          level: 'parcial',
          title: 'Solo codigo DEX: necesita capa Android',
          detail: 'No hay librerias nativas, pero el codigo Kotlin/Java llama a las APIs de Android (pantallas, botones, sensores). Convertirlo a nativo exige reimplementar esas APIs, como AnyPS5 reimplementa las de PS5. Hoy AnyDroid te genera el paquete de escritorio con runtime; la conversion nativa es el trabajo en curso.'
        };
        score = 45;
      } else if (hasX86) {
        verdict = {
          level: 'parcial',
          title: 'Tiene librerias x86: conversion parcial posible',
          detail: 'Parte del codigo nativo ya es x86, pero sigue llamando a APIs de Android. Hoy se empaqueta con runtime; es de las candidatas buenas para la capa de compatibilidad.'
        };
        score = 38;
      } else {
        verdict = {
          level: 'runtime',
          title: 'Necesita runtime Android',
          detail: 'Motor ' + engine.name + ' con librerias ARM. Ninguna web puede convertir eso a un .exe nativo de forma general: haria falta recompilar desde el codigo fuente o traducir ARM + APIs de Android. AnyDroid te genera el paquete para ejecutarla en PC con runtime (Waydroid en Linux, emulador oficial en Windows), sin enganarte.'
        };
        score = 18;
      }
      if (blockers.length && verdict.level !== 'convertible') score = Math.max(5, score - blockers.length * 4);

      /* Icono */
      var iconEntry = null;
      var iconCandidates = zip.entries.filter(function (e) {
        return /(ic_launcher|icon|logo)[^/]*\.(png|webp)$/i.test(e.name) && e.size > 500;
      }).sort(function (a, b) { return b.size - a.size; });
      if (iconCandidates.length) iconEntry = iconCandidates[0];

      var appName = manifest.label ||
        (manifest.packageName ? manifest.packageName.split('.').pop() : null) ||
        fileName.replace(/\.(apk|apks|xapk|apkm)$/i, '');
      appName = appName.replace(/[-_]+/g, ' ').trim();
      appName = appName.charAt(0).toUpperCase() + appName.slice(1);

      var totals = {
        dexClasses: dexes.reduce(function (s, d) { return s + d.classes; }, 0),
        dexMethods: dexes.reduce(function (s, d) { return s + d.methods; }, 0),
        dexFiles: dexEntries.length,
        assets: zip.list('assets/').length,
        resources: zip.list('res/').length,
        files: zip.entries.length
      };
      log('Motor detectado: ' + engine.name + '. Veredicto: ' + verdict.title + '.');

      return {
        fileName: fileName,
        originalBytes: bytes,
        originalName: fileName,
        size: bytes.length,
        zip: zip,
        manifest: manifest,
        appName: appName,
        slug: slugify(appName),
        engine: engine,
        webRoot: webRoot,
        webFiles: webFiles,
        webBytes: webBytes,
        libs: libs,
        abis: abis,
        hasX86: hasX86,
        armOnly: armOnly,
        blockers: blockers,
        notes: notes,
        verdict: verdict,
        score: score,
        iconEntry: iconEntry,
        iconZip: zip,
        totals: totals,
        splitNote: splitNote,
        packageInfo: {
          format: 'apk',
          apks: [{ name: fileName, size: bytes.length, role: 'base', entry: null }],
          obbs: [],
          expansions: [],
          containerManifest: null
        },
        containerZip: null,
        signed: zip.entries.some(function (e) { return /^META-INF\/.*\.(RSA|DSA|EC)$/i.test(e.name); }) ||
          zip.has('META-INF/MANIFEST.MF')
      };
    });
  }

  /* Paquete dividido completo: XAPK (manifest.json), APKM (info.json),
     APKS (toc.pb o splits/) o dividido generico. Se analiza la APK base,
     se fusionan las librerias de los splits ABI/pequenos y los OBB quedan
     mapeados a su ruta de instalacion: splits+OBB SI van en el .exe y en
     los paquetes, nunca se tira nada. */
  function analyzeContainer(zip, bytes, fileName, innerApks, log) {
    var ext = (fileName.match(/\.([a-z0-9]+)$/i) || [])[1];
    ext = ext ? ext.toLowerCase() : '';
    function readJson(name) {
      return zip.extractByName(name).then(function (b) {
        if (!b) return null;
        try { return JSON.parse(utf8Decode(b)); } catch (e) { return null; }
      }).catch(function () { return null; });
    }
    return Promise.all([readJson('manifest.json'), readJson('info.json')]).then(function (jsons) {
      var manifestJson = jsons[0], infoJson = jsons[1];
      var format;
      if (manifestJson && manifestJson.package_name) format = 'xapk';
      else if (infoJson) format = 'apkm';
      else if (zip.has('toc.pb') || zip.list('splits/').length) format = 'apks';
      else if (ext === 'xapk' || ext === 'apks' || ext === 'apkm') format = ext;
      else format = 'dividido';
      var containerManifest = manifestJson || infoJson || null;
      var containerPkg = (containerManifest &&
        (containerManifest.package_name || containerManifest.packageName || containerManifest.package)) || null;

      /* APK base: nunca un config/split; base.apk, luego <paquete>.apk,
         luego la mayor que no sea config. */
      var nonConfig = innerApks.filter(function (e) { return !isConfigApk(e.name); });
      var pool = nonConfig.length ? nonConfig : innerApks;
      var base = pool.filter(function (e) { return baseNameOf(e.name).toLowerCase() === 'base.apk'; })[0] ||
        (containerPkg && pool.filter(function (e) {
          return baseNameOf(e.name).toLowerCase() === (containerPkg + '.apk').toLowerCase();
        })[0]) ||
        pool.slice().sort(function (a, b) { return b.size - a.size; })[0];

      var apks = [{ name: base.name, size: base.size, role: 'base', entry: base }];
      innerApks.forEach(function (e) {
        if (e !== base) apks.push({ name: e.name, size: e.size, role: splitRole(e.name), entry: e });
      });

      var expansions = [];
      if (manifestJson && Array.isArray(manifestJson.expansions)) {
        expansions = manifestJson.expansions.map(function (x) {
          return {
            file: x && x.file ? String(x.file) : '',
            installPath: x && x.install_path ? sanitizePath(String(x.install_path)) : null
          };
        }).filter(function (x) { return x.file; });
      }
      var obbEntries = zip.entries.filter(function (e) { return /\.obb$/i.test(e.name); });

      log('Paquete ' + format.toUpperCase() + ' detectado: ' + apks.length + ' APK dentro (base: ' +
        base.name + ')' + (obbEntries.length ? ' y ' + obbEntries.length + ' OBB' : '') + '.');

      /* Escanear splits ABI y splits pequenos (<32 MB) leyendo su indice ZIP
         para fusionar abis/libs. Los splits enormes de assets no se abren. */
      var extraLibs = [];
      var chain = Promise.resolve();
      apks.slice(1).forEach(function (apk) {
        if (apk.role !== 'abi' && apk.size >= 32 * 1024 * 1024) return;
        chain = chain.then(function () {
          return zip.extract(apk.entry).then(function (splitBytes) {
            var sz = new ZipReader(splitBytes);
            sz.entries.forEach(function (e) {
              var m = e.name.match(/^lib\/([^/]+)\/([^/]+\.so)$/);
              if (m) {
                extraLibs.push({
                  path: e.name, abi: m[1], name: m[2], size: e.size,
                  machine: ABI_MACHINE[m[1]] || null, fromSplit: apk.name
                });
              }
            });
          }).catch(function (err) {
            log('Aviso: no se pudo escanear el split ' + apk.name + ' (' + err.message + ').');
          });
        });
      });

      return chain.then(function () {
        if (extraLibs.length) {
          log('Librerias encontradas en los splits: ' +
            extraLibs.map(function (l) { return l.name + ' (' + l.abi + ')'; }).join(', ') + '.');
        }
        return zip.extract(base);
      }).then(function (inner) {
        return analyzeApk(inner, base.name, log, { extraLibs: extraLibs });
      }).then(function (res) {
        var pkg = res.manifest.packageName || containerPkg;
        if (!res.manifest.packageName && containerPkg) res.manifest.packageName = containerPkg;
        var cm = containerManifest || {};
        if (!res.manifest.versionName && (cm.version_name || cm.versionName)) {
          res.manifest.versionName = String(cm.version_name || cm.versionName);
        }
        if ((res.manifest.versionCode === null || res.manifest.versionCode === undefined) &&
            (cm.version_code !== undefined || cm.versionCode !== undefined)) {
          res.manifest.versionCode = cm.version_code !== undefined ? cm.version_code : cm.versionCode;
        }
        var containerName = cm.name || cm.apk_title || cm.title || cm.app_name || null;
        if (!res.manifest.label && containerName) {
          res.appName = String(containerName).trim();
          res.slug = slugify(res.appName);
        } else if (!res.manifest.label && baseNameOf(base.name).toLowerCase() === 'base.apk') {
          var stem = fileName.replace(/\.(apk|apks|xapk|apkm)$/i, '').replace(/[-_]+/g, ' ').trim();
          if (stem) {
            res.appName = stem.charAt(0).toUpperCase() + stem.slice(1);
            res.slug = slugify(res.appName);
          }
        }

        var obbs = obbEntries.map(function (e) {
          var bn = baseNameOf(e.name);
          var exp = expansions.filter(function (x) {
            return x.file === e.name || baseNameOf(x.file) === bn;
          })[0];
          var installPath = (exp && exp.installPath) ||
            (pkg ? 'Android/obb/' + pkg + '/' + bn : 'Android/obb/' + bn);
          return { name: e.name, size: e.size, installPath: sanitizePath(installPath), entry: e };
        });

        res.packageInfo = {
          format: format,
          apks: apks,
          obbs: obbs,
          expansions: expansions,
          containerManifest: containerManifest
        };
        res.containerZip = zip;
        res.originalBytes = bytes;
        res.originalName = fileName;
        res.fileName = fileName;
        res.size = bytes.length;
        var splitCount = apks.length - 1;
        res.splitNote = 'Es un paquete ' + format.toUpperCase() + ' con ' + apks.length + ' APK (base' +
          (splitCount ? ' + ' + splitCount + ' splits' : '') + ')' +
          (obbs.length ? ' y ' + obbs.length + ' OBB' : '') +
          '. Los splits y los OBB sí van incluidos en el .exe y en los paquetes: se instalan ' +
          'todos juntos (install-multiple) y cada OBB se copia a su ruta en Android/obb/.';
        var iconEntry = zip.get('icon.png') || zip.get('icon.jpg') || zip.get('icon.webp');
        if (iconEntry) { res.iconEntry = iconEntry; res.iconZip = zip; }
        return res;
      });
    });
  }

  /* ---------- Puente para apps web (Capacitor/Cordova) ---------- */
  var BRIDGE_JS = [
    '/* Puente AnyDroid: sustitutos minimos para que una app Capacitor/Cordova',
    '   no se rompa al correr como web/escritorio. Las funciones nativas reales',
    '   (camara, GPS...) no existen aqui: devuelven promesas vacias. */',
    '(function () {',
    '  if (!window.cordova) {',
    '    window.cordova = { platformId: "browser", version: "anydroid",',
    '      plugins: {}, exec: function (ok) { if (ok) ok(); } };',
    '    document.addEventListener("DOMContentLoaded", function () {',
    '      document.dispatchEvent(new Event("deviceready"));',
    '    });',
    '  }',
    '  if (!window.Capacitor) {',
    '    var pluginProxy = new Proxy({}, { get: function (t, prop) {',
    '      if (prop === "then") return undefined;',
    '      return function () { return Promise.resolve({}); };',
    '    } });',
    '    window.Capacitor = {',
    '      platform: "web", isNativePlatform: function () { return false; },',
    '      getPlatform: function () { return "web"; },',
    '      Plugins: new Proxy({}, { get: function () { return pluginProxy; } }),',
    '      registerPlugin: function () { return pluginProxy; },',
    '      convertFileSrc: function (u) { return u; }',
    '    };',
    '  }',
    '  if (!window.device) window.device = { platform: "browser", model: "PC", version: "AnyDroid" };',
    '})();',
    ''
  ].join('\n');

  function injectBridge(html) {
    if (html.indexOf('anydroid-bridge.js') >= 0) return html;
    var tag = '<script src="anydroid-bridge.js"></script>';
    if (/<\/head>/i.test(html)) return html.replace(/<\/head>/i, tag + '</head>');
    if (/<body[^>]*>/i.test(html)) return html.replace(/<body[^>]*>/i, function (m) { return m + tag; });
    return tag + html;
  }

  function extractWebFiles(analysis, log) {
    log = log || function () {};
    var zip = analysis.zip, root = analysis.webRoot;
    var files = analysis.webFiles;
    var out = [];
    /* Uno a uno, cediendo el turno entre archivos: descomprimir todo a la
       vez es lo que congela o crashea la pestana con APKs grandes. */
    var chain = Promise.resolve();
    files.forEach(function (entry, idx) {
      chain = chain.then(function () {
        return zip.extract(entry).then(function (data) {
          out.push({ name: entry.name.slice(root.length), data: data });
        }).catch(function (err) {
          log('Aviso: no se pudo extraer ' + entry.name + ' (' + err.message + ').');
        }).then(function () {
          if ((idx + 1) % 50 === 0 || idx + 1 === files.length) {
            log('Extrayendo web por partes: ' + (idx + 1) + '/' + files.length + ' archivos.');
          }
          return new Promise(function (resolve) { setTimeout(resolve, 0); });
        });
      });
    });
    return chain.then(function () {
      return out.filter(function (f) { return f && f.name; });
    });
  }

  function readmeWeb(analysis) {
    return [
      analysis.appName + ' — convertido con AnyDroid',
      '========================================',
      '',
      'Esto es la parte web real de la APK (' + (analysis.manifest.packageName || 'paquete desconocido') + '),',
      'extraida tal cual. No es un emulador: es la propia app corriendo en el navegador.',
      '',
      'Como jugar / usar:',
      '  Windows: doble clic en anydroid-iniciar.bat',
      '  Linux/macOS: bash anydroid-iniciar.sh',
      '  O sirve esta carpeta con cualquier servidor estatico y abre index.html.',
      '',
      'Avisos honestos:',
      '- Las funciones nativas (camara, GPS, compras de Play, notificaciones push)',
      '  no existen fuera de Android: el puente de AnyDroid evita que la app se rompa,',
      '  pero no las inventa.',
      '- Si la app necesita internet o cuenta, seguira necesitandolos.',
      '- Usa solo APKs tuyas o que tengas derecho a usar.',
      ''
    ].join('\n');
  }

  function buildWebZip(analysis, log) {
    return extractWebFiles(analysis, log).then(function (files) {
      var w = new ZipWriter();
      var hasBridge = false;
      files.forEach(function (f) {
        if (f.name === 'index.html') {
          var html = injectBridge(utf8Decode(f.data));
          w.add('index.html', html);
        } else {
          if (f.name === 'anydroid-bridge.js') hasBridge = true;
          w.add(f.name, f.data);
        }
      });
      if (!hasBridge) w.add('anydroid-bridge.js', BRIDGE_JS);
      w.add('LEEME-ANYDROID.txt', readmeWeb(analysis));
      w.add('anydroid-iniciar.bat',
        '@echo off\r\ncd /d %~dp0\r\necho Sirviendo ' + analysis.appName + ' en http://localhost:8765\r\n' +
        'start http://localhost:8765\r\npython -m http.server 8765 || py -m http.server 8765 || npx --yes serve -l 8765 .\r\npause\r\n');
      w.add('anydroid-iniciar.sh',
        '#!/usr/bin/env bash\ncd "$(dirname "$0")"\necho "Sirviendo ' + analysis.appName + ' en http://localhost:8765"\n' +
        '(xdg-open http://localhost:8765 >/dev/null 2>&1 || open http://localhost:8765 >/dev/null 2>&1) &\n' +
        'python3 -m http.server 8765 || npx --yes serve -l 8765 .\n');
      var built = w.buildParts();
      return { name: analysis.slug + '-web-anydroid.zip', parts: built.parts, size: built.size };
    });
  }

  function buildElectronZip(analysis, log) {
    return extractWebFiles(analysis, log).then(function (files) {
      var w = new ZipWriter();
      var hasBridge = false;
      files.forEach(function (f) {
        if (f.name === 'index.html') w.add('app/index.html', injectBridge(utf8Decode(f.data)));
        else {
          if (f.name === 'anydroid-bridge.js') hasBridge = true;
          w.add('app/' + f.name, f.data);
        }
      });
      if (!hasBridge) w.add('app/anydroid-bridge.js', BRIDGE_JS);
      var pkg = analysis.manifest.packageName || ('com.anydroid.' + analysis.slug);
      w.add('package.json', JSON.stringify({
        name: analysis.slug,
        version: analysis.manifest.versionName || '1.0.0',
        description: analysis.appName + ' convertido desde APK con AnyDroid',
        main: 'main.js',
        scripts: {
          start: 'electron .',
          'dist:win': 'electron-builder --win',
          'dist:linux': 'electron-builder --linux',
          'dist:mac': 'electron-builder --mac'
        },
        devDependencies: { electron: '^33.0.0', 'electron-builder': '^25.0.0' },
        build: {
          appId: pkg,
          productName: analysis.appName,
          files: ['main.js', 'app/**/*', 'package.json'],
          win: { target: 'portable' },
          linux: { target: ['AppImage'], category: 'Game' },
          mac: { target: 'dmg' }
        }
      }, null, 2));
      w.add('main.js', [
        'const { app, BrowserWindow, shell } = require("electron");',
        'const path = require("path");',
        'function createWindow() {',
        '  const win = new BrowserWindow({',
        '    width: 430, height: 860, autoHideMenuBar: true,',
        '    title: ' + JSON.stringify(analysis.appName) + ',',
        '    webPreferences: { contextIsolation: true, nodeIntegration: false }',
        '  });',
        '  win.loadFile(path.join(__dirname, "app", "index.html"));',
        '  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: "deny" }; });',
        '}',
        'app.whenReady().then(createWindow);',
        'app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });',
        'app.on("activate", () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });',
        ''
      ].join('\n'));
      w.add('LEEME-ANYDROID.txt', [
        analysis.appName + ' — app de escritorio generada por AnyDroid',
        '========================================================',
        '',
        'Es la parte web real de la APK empaquetada con Electron. Sin emulador.',
        '',
        'Probar ahora (necesita Node.js):',
        '  npm install',
        '  npm start',
        '',
        'Crear el ejecutable:',
        '  Windows: npm run dist:win    -> dist/*.exe portable',
        '  Linux:   npm run dist:linux  -> dist/*.AppImage',
        '  macOS:   npm run dist:mac    -> dist/*.dmg',
        '',
        'El ejecutable se compila en tu PC porque una web no puede firmar ni',
        'compilar binarios de tu sistema desde el navegador. El codigo que va',
        'dentro es el de la propia app, sin tocar.',
        ''
      ].join('\n'));
      w.add('.gitignore', 'node_modules/\ndist/\n');
      var built = w.buildParts();
      return { name: analysis.slug + '-escritorio-anydroid.zip', parts: built.parts, size: built.size };
    });
  }

  function reportObject(analysis) {
    var pi = analysis.packageInfo || { format: 'apk', apks: [], obbs: [], expansions: [] };
    return {
      herramienta: 'AnyDroid',
      archivo: analysis.originalName,
      formato: pi.format,
      apksDentro: pi.apks.map(function (a) { return { nombre: a.name, bytes: a.size, rol: a.role }; }),
      obbs: pi.obbs.map(function (o) { return { nombre: o.name, bytes: o.size, rutaInstalacion: o.installPath }; }),
      expansiones: pi.expansions,
      tamanoBytes: analysis.size,
      app: analysis.appName,
      paquete: analysis.manifest.packageName,
      version: analysis.manifest.versionName,
      versionCode: analysis.manifest.versionCode,
      minSdk: analysis.manifest.minSdk,
      targetSdk: analysis.manifest.targetSdk,
      actividadPrincipal: analysis.manifest.launcherActivity,
      motor: analysis.engine.name,
      raizWeb: analysis.webRoot,
      abis: analysis.abis,
      libreriasNativas: analysis.libs.map(function (l) { return { nombre: l.name, abi: l.abi, arquitectura: l.machine, bytes: l.size }; }),
      permisos: analysis.manifest.permissions,
      totales: analysis.totals,
      veredicto: analysis.verdict,
      puntuacionCompatibilidad: analysis.score,
      bloqueos: analysis.blockers,
      notas: analysis.notes,
      notaPaqueteDividido: analysis.splitNote
    };
  }

  function safeFileName(name, fallback) {
    var clean = baseNameOf(String(name || '')).replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^\.+/, '');
    return clean || fallback || 'archivo';
  }
  function uniqueFileName(name, used) {
    if (!used[name]) { used[name] = true; return name; }
    var dot = name.lastIndexOf('.');
    var stem = dot > 0 ? name.slice(0, dot) : name;
    var ext = dot > 0 ? name.slice(dot) : '';
    for (var i = 2; ; i++) {
      var candidate = stem + '-' + i + ext;
      if (!used[candidate]) { used[candidate] = true; return candidate; }
    }
  }
  function cfgValue(v) {
    return String(v === null || v === undefined ? '' : v).replace(/[\r\n|]+/g, ' ').trim();
  }
  function launcherActivity(analysis) {
    var pkg = analysis.manifest.packageName || '';
    var act = analysis.manifest.launcherActivity || '';
    if (!act) return '';
    if (act.charAt(0) === '.') return pkg + act;
    if (act.indexOf('.') < 0) return pkg + '.' + act;
    return act;
  }
  function isContainer(analysis) {
    return !!(analysis.packageInfo && analysis.packageInfo.format !== 'apk' && analysis.containerZip);
  }
  /* Extrae secuencialmente cada APK interna a apks/ y cada OBB a obb/ en el
     ZipWriter. Devuelve los nombres usados, en orden base primero. Nunca se
     mete el contenedor renombrado a .apk: eso no instala en ningun sitio. */
  function addContainerParts(analysis, w, log) {
    log = log || function () {};
    var pi = analysis.packageInfo;
    var usedApk = {}, usedObb = {};
    var apkNames = pi.apks.map(function (a) { return uniqueFileName(safeFileName(a.name, 'base.apk'), usedApk); });
    var obbNames = pi.obbs.map(function (o) { return uniqueFileName(safeFileName(o.name, 'datos.obb'), usedObb); });
    var chain = Promise.resolve();
    pi.apks.forEach(function (a, i) {
      chain = chain.then(function () {
        return analysis.containerZip.extract(a.entry).then(function (data) {
          w.add('apks/' + apkNames[i], data);
          log('Incluida APK ' + (i + 1) + '/' + pi.apks.length + ': ' + a.name +
            ' (' + a.role + ', ' + humanBytes(a.size) + ').');
        });
      });
    });
    pi.obbs.forEach(function (o, i) {
      chain = chain.then(function () {
        return analysis.containerZip.extract(o.entry).then(function (data) {
          w.add('obb/' + obbNames[i], data);
          log('Incluido OBB: ' + o.name + ' -> /sdcard/' + o.installPath + '.');
        });
      });
    });
    return chain.then(function () { return { apkNames: apkNames, obbNames: obbNames }; });
  }

  /* .exe funcional SIEMPRE: stub Win32 real + ZIP payload anexado (overlay).
     - App web: el .exe sirve la web en 127.0.0.1 y abre el navegador, sin
       emulador ni runtime Android.
     - App nativa: el .exe lleva la APK (o base+splits+OBB del XAPK/APKS/APKM)
       y la instala y abre en el runtime Android del PC (emulador oficial,
       BlueStacks, LDPlayer...). NO es conversion nativa ARM: eso no existe
       de forma general y AnyDroid no lo finge.
     apkPart: {data,size,crc} con la APK unica completa como Blob, sin copiar. */
  function buildWindowsExe(analysis, apkPart, stubBytes, log) {
    log = log || function () {};
    if (!stubBytes || stubBytes.length < 2 || stubBytes[0] !== 0x4d || stubBytes[1] !== 0x5a) {
      return Promise.reject(new Error('Falta el lanzador .exe de AnyDroid (stub invalido). Recarga la pagina e intentalo otra vez.'));
    }
    var pkg = analysis.manifest.packageName || '';
    var w = new ZipWriter();
    var cfg = [
      'mode=' + (analysis.webRoot ? 'web' : 'android'),
      'app=' + cfgValue(analysis.appName),
      'slug=' + cfgValue(analysis.slug),
      'package=' + cfgValue(pkg),
      'activity=' + cfgValue(launcherActivity(analysis))
    ];
    var finish = function () {
      w.add('anydroid.cfg', cfg.join('\n') + '\n');
      /* anydroid.cfg tiene que ser la primera entrada del payload */
      w.files.unshift(w.files.pop());
      var payload = w.buildParts();
      log('Generado ' + analysis.slug + '.exe (' +
        humanBytes(stubBytes.length + payload.size) + '): lanzador Windows + ' +
        (analysis.webRoot ? 'tu app web dentro, sin emulador.' : 'tu APK completa dentro.'));
      return {
        name: analysis.slug + '.exe',
        parts: [stubBytes].concat(payload.parts),
        size: stubBytes.length + payload.size,
        mode: analysis.webRoot ? 'web' : 'android',
        type: 'application/octet-stream'
      };
    };
    if (analysis.webRoot) {
      cfg.push('webroot=web');
      return extractWebFiles(analysis, log).then(function (files) {
        var hasBridge = false;
        files.forEach(function (f) {
          if (f.name === 'index.html') w.add('web/index.html', injectBridge(utf8Decode(f.data)));
          else {
            if (f.name === 'anydroid-bridge.js') hasBridge = true;
            w.add('web/' + f.name, f.data);
          }
        });
        if (!hasBridge) w.add('web/anydroid-bridge.js', BRIDGE_JS);
        return finish();
      });
    }
    if (isContainer(analysis)) {
      return addContainerParts(analysis, w, log).then(function (names) {
        names.apkNames.forEach(function (n) { cfg.push('apk=apks/' + n); });
        analysis.packageInfo.obbs.forEach(function (o, i) {
          cfg.push('obb=obb/' + names.obbNames[i] + '|' + sanitizePath(o.installPath));
        });
        return finish();
      });
    }
    var singleName = safeFileName(analysis.slug + '.apk', 'app.apk');
    if (apkPart) w.addPart('apks/' + singleName, apkPart.data, apkPart.size, apkPart.crc);
    else w.add('apks/' + singleName, analysis.originalBytes);
    cfg.push('apk=apks/' + singleName);
    return Promise.resolve(finish());
  }

  /* Paquete con runtime (ZIP). apkPart: {data,size,crc} con la APK unica
     COMPLETA como Blob original, sin copiarla en memoria. En contenedores
     XAPK/APKS/APKM van base+splits en apks/ y los OBB en obb/, extraidos. */
  function buildRuntimeBundle(analysis, platform, apkPart, log) {
    log = log || function () {};
    var w = new ZipWriter();
    var pkg = analysis.manifest.packageName || 'paquete.desconocido';
    var act = launcherActivity(analysis);
    var container = isContainer(analysis);
    var prepare;
    if (container) {
      prepare = addContainerParts(analysis, w, log);
    } else if (apkPart) {
      w.addPart('app.apk', apkPart.data, apkPart.size, apkPart.crc);
      prepare = Promise.resolve({ apkNames: [], obbNames: [] });
    } else {
      w.add('app.apk', analysis.originalBytes);
      prepare = Promise.resolve({ apkNames: [], obbNames: [] });
    }
    return prepare.then(function (names) {
      var pi = analysis.packageInfo || { apks: [], obbs: [] };
      var multi = container && names.apkNames.length > 1;
      var baseApkPath = container ? 'apks/' + names.apkNames[0] : 'app.apk';
      w.add('anydroid-informe.json', JSON.stringify(reportObject(analysis), null, 2));
      var contenido = container
        ? 'Dentro van base + splits en apks/ (' + names.apkNames.join(', ') + ')' +
          (names.obbNames.length ? ' y los OBB en obb/ (' + names.obbNames.join(', ') + ')' : '') +
          ', extraidos del paquete original. Nada se ha tirado.'
        : 'app.apk es tu archivo completo, sin modificar.';
      if (platform === 'linux') {
        var sh = [
          '#!/usr/bin/env bash',
          'cd "$(dirname "$0")"',
          'if ! command -v waydroid >/dev/null 2>&1; then',
          '  echo "Falta Waydroid (runtime Android para Linux, gratuito y de codigo abierto)."',
          '  echo "Instalalo siguiendo https://docs.waydro.id/usage/install-on-desktops"',
          '  echo "y vuelve a ejecutar este script."',
          '  exit 1',
          'fi',
          'waydroid session start >/dev/null 2>&1 || true',
          'sleep 3',
          'echo "Instalando ' + analysis.appName + ' (APK base)..."',
          'waydroid app install "' + baseApkPath + '" || echo "Aviso: Waydroid no acepto la APK base."'
        ];
        if (container && (multi || names.obbNames.length)) {
          sh.push(
            'if command -v adb >/dev/null 2>&1; then',
            '  echo "Instalando splits y OBB con adb (hace falta un dispositivo/emulador visible)..."');
          if (multi) {
            sh.push('  adb install-multiple -r -g ' +
              names.apkNames.map(function (n) { return '"apks/' + n + '"'; }).join(' ') +
              ' || echo "Aviso honesto: adb no pudo instalar los splits (sin dispositivo visible?). La app puede fallar o faltarle datos."');
          }
          pi.obbs.forEach(function (o, i) {
            var dir = o.installPath.split('/').slice(0, -1).join('/');
            sh.push('  adb shell mkdir -p "/sdcard/' + dir + '"');
            sh.push('  adb push "obb/' + names.obbNames[i] + '" "/sdcard/' + o.installPath +
              '" || echo "Aviso honesto: no se pudo copiar el OBB ' + names.obbNames[i] + '."');
          });
          sh.push('else',
            '  echo "Aviso honesto: sin adb no se pueden instalar los splits ni copiar los OBB en Waydroid desde este script."',
            '  echo "Instala las Platform Tools (https://developer.android.com/tools/releases/platform-tools), conecta adb a tu runtime y reejecuta."',
            '  echo "Mientras tanto solo esta instalada la APK base: la app puede fallar o faltarle datos."',
            'fi');
        }
        sh.push('echo "Abriendo..."', 'waydroid app launch ' + pkg, '');
        w.add('jugar.sh', sh.join('\n'));
        w.add('LEEME-ANYDROID.txt', [
          analysis.appName + ' en Linux — paquete AnyDroid',
          '===========================================',
          '',
          'Veredicto: ' + analysis.verdict.title,
          analysis.verdict.detail,
          '',
          contenido,
          '',
          'Como jugar:',
          '  1. Instala Waydroid: https://docs.waydro.id/usage/install-on-desktops',
          '  2. bash jugar.sh',
          '',
          'Waydroid corre Android en un contenedor sobre tu kernel Linux: rinde',
          'mucho mejor que un emulador clasico, pero no es conversion nativa.',
          'AnyDroid no incluye Waydroid ni la app.',
          ''
        ].join('\n'));
        var builtLinux = w.buildParts();
        return { name: analysis.slug + '-linux-anydroid.zip', parts: builtLinux.parts, size: builtLinux.size };
      }
      var bat = [
        '@echo off',
        'cd /d %~dp0',
        'where adb >nul 2>nul',
        'if errorlevel 1 (',
        '  echo Falta adb. Instala Android Studio o las Platform Tools de Google:',
        '  echo https://developer.android.com/tools/releases/platform-tools',
        '  echo Arranca un emulador Android y vuelve a ejecutar este archivo.',
        '  echo O usa el .exe de AnyDroid, que busca adb y el emulador el solo.',
        '  pause',
        '  exit /b 1',
        ')',
        'echo Dispositivos Android visibles:',
        'adb devices',
        'echo Instalando ' + analysis.appName + '...'
      ];
      if (multi) {
        bat.push('adb install-multiple -r -g ' +
          names.apkNames.map(function (n) { return '"apks\\' + n + '"'; }).join(' '));
      } else {
        bat.push('adb install -r -g "' + baseApkPath.replace(/\//g, '\\') + '"');
      }
      bat.push('if errorlevel 1 (',
        '  echo La instalacion ha fallado: mira el error de adb justo encima.',
        '  echo Suele ser que no hay emulador arrancado o que la app no es compatible.',
        '  pause',
        '  exit /b 1',
        ')');
      if (container) {
        pi.obbs.forEach(function (o, i) {
          var dir = o.installPath.split('/').slice(0, -1).join('/');
          bat.push('echo Copiando OBB ' + names.obbNames[i] + ' a /sdcard/' + o.installPath + '...');
          bat.push('adb shell mkdir -p "/sdcard/' + dir + '"');
          bat.push('adb push "obb\\' + names.obbNames[i] + '" "/sdcard/' + o.installPath + '"');
        });
      }
      bat.push('echo Abriendo...');
      if (act) bat.push('adb shell am start -n ' + pkg + '/' + act);
      else bat.push('adb shell monkey -p ' + pkg + ' -c android.intent.category.LAUNCHER 1');
      bat.push('pause', '');
      w.add('jugar.bat', bat.join('\r\n'));
      w.add('LEEME-ANYDROID.txt', [
        analysis.appName + ' en Windows — paquete AnyDroid',
        '=============================================',
        '',
        'Veredicto: ' + analysis.verdict.title,
        analysis.verdict.detail,
        '',
        contenido,
        '',
        'Como jugar:',
        '  1. Instala Android Studio (gratis) y crea un emulador, o usa el',
        '     emulador oficial de Google Play Games para PC si la app esta alli.',
        '  2. Arranca el emulador.',
        '  3. Doble clic en jugar.bat: instala tu APK' + (multi ? ' con todos sus splits' : '') + ' y la abre.',
        '',
        'Esto es runtime/emulador, no conversion nativa, y AnyDroid no lo',
        'disfraza de otra cosa.',
        ''
      ].join('\r\n'));
      var builtWin = w.buildParts();
      return { name: analysis.slug + '-windows-anydroid.zip', parts: builtWin.parts, size: builtWin.size };
    });
  }

  /* APK de ejemplo (app web) para probar sin tener ninguna a mano */
  function buildDemoApk() {
    var game = [
      '<!DOCTYPE html><html lang="es"><head><meta charset="utf-8">',
      '<meta name="viewport" content="width=device-width,initial-scale=1">',
      '<title>Atrapa la estrella</title>',
      '<style>body{margin:0;font-family:system-ui;background:#0b1020;color:#fff;text-align:center}',
      'h1{font-size:20px;margin:16px}#score{font-size:28px;font-weight:700}',
      '#field{position:relative;height:70vh;margin:12px;background:#141b36;border-radius:16px;overflow:hidden}',
      '#star{position:absolute;font-size:44px;background:none;border:0;cursor:pointer}</style></head>',
      '<body><h1>Atrapa la estrella</h1><div id="score">0</div><div id="field">',
      '<button id="star" aria-label="estrella">&#11088;</button></div>',
      '<p>Mini juego HTML5 dentro de una APK de ejemplo de AnyDroid.</p>',
      '<script>var s=0,f=document.getElementById("field"),b=document.getElementById("star");',
      'function move(){b.style.left=Math.random()*(f.clientWidth-60)+"px";',
      'b.style.top=Math.random()*(f.clientHeight-60)+"px";}',
      'b.onclick=function(){s++;document.getElementById("score").textContent=s;move();};move();',
      '</' + 'script></body></html>'
    ].join('\n');
    var w = new ZipWriter();
    w.add('assets/public/index.html', game);
    w.add('assets/capacitor.config.json', JSON.stringify({ appId: 'com.anydroid.demo', appName: 'Atrapa la estrella', webDir: 'public' }));
    w.add('classes.dex', utf8Encode('dex\n035\0demo'));
    return { name: 'atrapa-la-estrella-demo.apk', bytes: w.build() };
  }

  var api = {
    ZipReader: ZipReader, ZipWriter: ZipWriter,
    parseManifest: parseManifest, parseDex: parseDex, parseElfMachine: parseElfMachine,
    analyzeApk: analyzeApk, buildWebZip: buildWebZip, buildElectronZip: buildElectronZip,
    buildRuntimeBundle: buildRuntimeBundle, buildWindowsExe: buildWindowsExe,
    reportObject: reportObject,
    buildDemoApk: buildDemoApk, humanBytes: humanBytes, slugify: slugify,
    crc32: crc32, crc32Update: crc32Update, zipParts: zipParts,
    utf8Encode: utf8Encode, utf8Decode: utf8Decode
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.AnyDroidCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
