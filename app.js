const ui = Object.fromEntries(
  [...document.querySelectorAll('[id]')].map(element => [element.id, element]),
);
const batchSize = 1024 * 1024;
const partSize = 500_000_000;
const chunkSize = 16 * 1024;
const downloads = [];
let peer;
let channel;
let role;
let receiving;
let acknowledgement;
let pairing;
let connectionTimer;
const signalingUrl = 'https://simple-localshare-pairing.bintanggtps18.workers.dev';
const connectionError = 'Koneksi lokal tidak terbentuk. Gunakan Wi‑Fi yang sama, hindari jaringan tamu, dan pastikan kedua halaman tetap terbuka.';

function status(message, stage) {
  if (stage) ui.stage.textContent = stage;
  ui.status.textContent = message;
}

function progress(message, fraction = 0) {
  ui['progress-label'].textContent = message;
  ui.progress.value = fraction;
  ui.speed.textContent = '';
}

function transferProgress(transfer, direction, bytes) {
  const now = performance.now();
  if (bytes !== transfer.size && now - transfer.updated < 250) return;
  transfer.updated = now;
  progress(direction + ' ' + transfer.name, transfer.size ? bytes / transfer.size : 1);
  const rate = bytes / Math.max(now - transfer.started, 1) / 1000;
  const unit = rate >= 1 ? 'MB/dtk' : 'KB/dtk';
  const label = direction === 'Mengirim' ? 'Upload' : 'Download';
  const count = Math.ceil(transfer.size / partSize);
  const part = Math.max(1, Math.ceil(bytes / partSize));
  const seconds = bytes ? Math.ceil((transfer.size - bytes) / (bytes * 1000 / Math.max(now - transfer.started, 1))) : 0;
  const remaining = seconds > 0 ? ' · ~' + (seconds < 60 ? seconds + ' dtk' : Math.ceil(seconds / 60) + ' mnt') : '';
  ui.speed.textContent = (bytes / 1e6).toFixed(1) + ' / ' + (transfer.size / 1e6).toFixed(1) +
    ' MB · ' + label + ': ' + (rate >= 1 ? rate.toFixed(1) : (rate * 1000).toFixed(0)) +
    ' ' + unit + (count > 1 ? ' · Bagian ' + part + ' dari ' + count : '') + remaining;
}

function fail(error) {
  reset();
  ui.retry.hidden = false;
  status(error.message, 'Koneksi belum berhasil');
}

function reset() {
  ui.retry.hidden = true;
  pairing?.abort();
  pairing = undefined;
  clearTimeout(connectionTimer);
  const previous = peer;
  peer = undefined;
  channel?.close();
  previous?.close();
  channel = undefined;
  receiving?.writer?.abort().catch(() => {});
  receiving = undefined;
  ui['save-options'].hidden = true;
  acknowledgement?.reject(new Error('Koneksi terputus.'));
  ui.pairing.hidden = true;
  ui.incoming.hidden = true;
  ui.outgoing.hidden = true;
  ui.upload.hidden = true;
  ui['file-count'].hidden = role !== 'sender';
  ui.transfer.hidden = downloads.length === 0;
  ui.remote.value = '';
  ui.local.textContent = '';
  ui.apply.disabled = false;
  ui.send.disabled = false;
  progress('');
}

function makePeer() {
  if (!window.RTCPeerConnection) throw new Error('Browser ini belum mendukung WebRTC.');
  // Host candidates only. There is no STUN or TURN service.
  const current = new RTCPeerConnection({ iceServers: [] });
  current.onconnectionstatechange = () => {
    if (current === peer && current.connectionState === 'failed') {
      fail(new Error(connectionError));
    }
  };
  return current;
}

async function localDescription(current, description) {
  await current.setLocalDescription(description);
  if (current.iceGatheringState !== 'complete') {
    await new Promise((resolve, reject) => {
      const finish = error => {
        clearTimeout(timeout);
        current.removeEventListener('icegatheringstatechange', check);
        error ? reject(error) : resolve();
      };
      const check = () => {
        if (current.iceGatheringState === 'complete') finish();
      };
      const timeout = setTimeout(() => finish(new Error('Pencarian koneksi lokal habis waktu.')), 10000);
      current.addEventListener('icegatheringstatechange', check);
      check();
    });
  }
  const { type, sdp } = current.localDescription;
  if (!/^a=candidate:.* typ host\b/m.test(sdp)) {
    throw new Error('Browser tidak menemukan jalur lokal. Pastikan Wi‑Fi aktif dan akses jaringan lokal browser diizinkan jika diminta.');
  }
  return { type, sdp };
}

async function signal(action, payload, controller) {
  let response;
  try {
    response = await fetch(signalingUrl + '/' + action, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]),
    });
  } catch {
    throw new Error('Server pairing tidak bisa dijangkau. Periksa koneksi internet.');
  }
  if (response.status === 404) throw new Error('Kode tidak ditemukan atau sudah kedaluwarsa.');
  if (response.status === 409) throw new Error('Kode sudah digunakan. Buat kode baru di iPhone.');
  if (!response.ok) throw new Error('Server pairing gagal memproses permintaan.');
  return response.json();
}

function waitForConnection(current) {
  if (channel?.readyState === 'open') return;
  status('Biarkan halaman ini tetap terbuka.', 'Mencoba koneksi lokal');
  clearTimeout(connectionTimer);
  connectionTimer = setTimeout(() => {
    if (current === peer && channel?.readyState !== 'open') fail(new Error(connectionError));
  }, 18000);
}

function attachChannel(current, dataChannel) {
  channel = dataChannel;
  dataChannel.binaryType = 'arraybuffer';
  dataChannel.onopen = () => {
    if (current !== peer) return;
    clearTimeout(connectionTimer);
    ui.pairing.hidden = true;
    ui.transfer.hidden = false;
    ui.upload.hidden = role !== 'sender';
    status('Transfer bisa dimulai.', 'Terhubung');
    progress(role === 'receiver' ? 'Menunggu file dari iPhone.' : 'Siap mengirim file.');
  };
  dataChannel.onclose = () => {
    if (current === peer) fail(new Error('Koneksi ditutup.'));
  };
  dataChannel.onmessage = async event => {
    if (current !== peer) return;
    try {
      await handleMessage(event.data, dataChannel);
    } catch (error) {
      if (current === peer) fail(error);
    }
  };
}

function selectRole(selectedRole) {
  role = selectedRole;
  ui['file-count'].hidden = true;
  ui.roles.hidden = true;
  ui.connection.hidden = false;
  ui['switch-role'].hidden = false;
  ui['pair-title'].textContent = role === 'sender' ? 'Kirim dari iPhone' : 'Terima di PC';
}

async function startSender() {
  reset();
  selectRole('sender');
  const controller = new AbortController();
  pairing = controller;
  try {
    const current = makePeer();
    peer = current;
    status('Menyiapkan koneksi untuk perangkat ini.', 'Membuat kode');
    attachChannel(current, current.createDataChannel('localshare'));
    const offer = await localDescription(current, await current.createOffer());
    const { code, secret } = await signal('create', { offer }, controller);
    if (controller.signal.aborted) return;
    ui.local.textContent = code.slice(0, 4) + ' ' + code.slice(4);
    ui.pairing.hidden = false;
    ui.outgoing.hidden = false;
    status('Kode siap digunakan di PC.', 'Menunggu PC');
    while (!controller.signal.aborted) {
      const { answer } = await signal('poll', { code, secret }, controller);
      if (controller.signal.aborted) return;
      if (answer) {
        waitForConnection(current);
        await current.setRemoteDescription(answer);
        return;
      }
      await new Promise(resolve => setTimeout(resolve, 1500));
    }
  } catch (error) {
    if (!controller.signal.aborted) fail(error);
  }
}

function startReceiver() {
  reset();
  selectRole('receiver');
  ui.pairing.hidden = false;
  ui.incoming.hidden = false;
  status('Gunakan kode dari halaman pengirim.', 'Menunggu kode');
  ui.remote.focus();
}

async function join(event) {
  event.preventDefault();
  const code = ui.remote.value.replace(/[\s-]/g, '').toUpperCase();
  if (!/^[2-9A-HJ-NP-Z]{8}$/.test(code)) {
    status('Masukkan 8 karakter kode dari iPhone.');
    return;
  }
  pairing?.abort();
  const controller = new AbortController();
  pairing = controller;
  ui.apply.disabled = true;
  status('Sedang mencari perangkat pengirim.', 'Memeriksa kode');
  try {
    const { offer } = await signal('offer', { code }, controller);
    if (controller.signal.aborted) return;
    status('Menyiapkan sambungan ke iPhone.', 'Kode cocok');
    const current = makePeer();
    peer = current;
    current.ondatachannel = event => {
      if (current === peer) attachChannel(current, event.channel);
    };
    await current.setRemoteDescription(offer);
    const answer = await localDescription(current, await current.createAnswer());
    await signal('answer', { code, answer }, controller);
    if (current === peer) waitForConnection(current);
  } catch (error) {
    if (controller.signal.aborted) return;
    if (peer) {
      fail(error);
    } else {
      status(error.message, 'Periksa kode');
      ui.apply.disabled = false;
    }
  }
}

async function checksum(buffer) {
  const hash = await crypto.subtle.digest('SHA-256', buffer);
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}

async function chooseDestination(useDisk) {
  const file = receiving;
  const activeChannel = channel;
  if (!file || file.ready) return;
  ui['save-options'].hidden = true;
  try {
    if (useDisk) {
      const suggestedName = file.name.replace(/[<>:"/\\|?*]/g, '_').replace(/^\.+|[. ]+$/g, '') || 'file';
      const handle = await window.showSaveFilePicker({ suggestedName });
      const writer = await handle.createWritable();
      if (receiving !== file) {
        await writer.abort();
        return;
      }
      file.writer = writer;
      file.savedName = handle.name;
      file.handle = handle;
    }
    file.ready = true;
    file.started = performance.now();
    activeChannel.send(JSON.stringify({ type: 'ready' }));
    progress('Menerima ' + file.name);
  } catch (error) {
    if (receiving !== file) return;
    if (useDisk && !file.writer) {
      ui['save-options'].hidden = false;
      progress(error.name === 'AbortError' ? 'Pilih lokasi untuk melanjutkan.' : 'Lokasi tidak bisa ditulis. Pilih lokasi lain atau unduh lewat browser.');
    } else {
      fail(error);
    }
  }
}

async function handleMessage(data, activeChannel) {
  const file = receiving;
  if (typeof data !== 'string') {
    if (role !== 'receiver' || !(data instanceof ArrayBuffer) || !file?.ready || file.busy ||
        !data.byteLength || data.byteLength > chunkSize || file.bytes + data.byteLength > file.partEnd ||
        file.pending + data.byteLength > batchSize) throw new Error('Potongan file tidak valid.');
    file.chunks.push(data);
    file.pending += data.byteLength;
    file.bytes += data.byteLength;
    return;
  }
  const message = JSON.parse(data);
  if (role === 'sender' && acknowledgement?.type === message.type) {
    acknowledgement.resolve();
    return;
  }
  if (role === 'receiver' && message.type === 'file' && !file &&
      typeof message.name === 'string' && message.name.length <= 255 &&
      Number.isSafeInteger(message.size) && message.size >= 0) {
    receiving = {
      name: message.name || 'file', size: message.size, bytes: 0, partEnd: 0,
      pending: 0, chunks: [], parts: [], updated: 0,
    };
    if (typeof window.showSaveFilePicker === 'function') {
      progress('Pilih cara menyimpan ' + receiving.name);
      ui['save-options'].hidden = false;
    } else {
      await chooseDestination(false);
    }
    return;
  }
  if (role !== 'receiver' || !file?.ready || file.busy) throw new Error('Pesan transfer tidak valid.');
  if (message.type === 'part' && file.bytes === file.partEnd && !file.pending &&
      file.bytes < file.size && message.size === Math.min(partSize, file.size - file.bytes)) {
    file.partEnd += message.size;
    return;
  }
  if (message.type === 'verify' && file.pending && message.bytes === file.bytes) {
    file.busy = true;
    const block = new Blob(file.chunks);
    if (await checksum(await block.arrayBuffer()) !== message.hash) throw new Error('Data file tidak cocok. Kirim ulang file.');
    if (receiving !== file) return;
    if (file.writer) await file.writer.write(block);
    else file.parts.push(block);
    if (receiving !== file) return;
    file.chunks = [];
    file.pending = 0;
    file.busy = false;
    transferProgress(file, 'Menerima', file.bytes);
    activeChannel.send(JSON.stringify({ type: 'verified' }));
    return;
  }
  if (message.type === 'end' && file.size === file.bytes && !file.pending) {
    file.busy = true;
    const item = document.createElement('li');
    if (file.writer) {
      await file.writer.close();
      if (receiving !== file) return;
      downloads.push({ name: file.savedName, handle: file.handle });
      item.textContent = 'Tersimpan di disk: ' + file.savedName;
    } else {
      const blob = new Blob(file.parts, { type: 'application/octet-stream' });
      const url = URL.createObjectURL(blob);
      downloads.push({ name: file.name, blob });
      const link = document.createElement('a');
      link.href = url;
      link.download = file.name;
      link.textContent = 'Unduh ' + file.name;
      item.append(link);
    }
    ui.downloads.append(item);
    ui.zip.hidden = downloads.length < 2;
    receiving = undefined;
    activeChannel.send(JSON.stringify({ type: 'saved' }));
    progress(file.writer ? 'File terverifikasi dan tersimpan.' : 'File terverifikasi dan siap diunduh.', 1);
    return;
  }
  throw new Error('Pesan transfer tidak valid.');
}

async function sendAndWait(activeChannel, message, type, timeout = 30000) {
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('PC belum mengonfirmasi. Periksa halaman penerima.')), timeout);
      acknowledgement = {
        type,
        resolve: () => { clearTimeout(timer); resolve(); },
        reject: error => { clearTimeout(timer); reject(error); },
      };
      try {
        activeChannel.send(JSON.stringify(message));
      } catch (error) {
        acknowledgement.reject(error);
      }
    });
  } finally {
    if (channel === activeChannel) acknowledgement = undefined;
  }
}

async function waitForBuffer(activeChannel) {
  const deadline = Date.now() + 30000;
  while (activeChannel.bufferedAmount > 512 * 1024) {
    if (activeChannel.readyState !== 'open' || Date.now() >= deadline) {
      throw new Error('Transfer terhenti.');
    }
    await new Promise(resolve => setTimeout(resolve, 30));
  }
}

async function sendFiles() {
  const files = [...ui.files.files];
  const activeChannel = channel;
  if (!files.length || activeChannel?.readyState !== 'open') {
    progress('Pilih file setelah kedua perangkat terhubung.');
    return;
  }
  ui.send.disabled = true;
  let confirmed = 0;
  const counter = ui['file-count'];
  counter.hidden = false;
  counter.textContent = '0/' + files.length + ' file terkirim · 0 berhasil';
  try {
    for (const file of files) {
      progress('Menunggu PC memilih lokasi untuk ' + file.name);
      await sendAndWait(activeChannel, { type: 'file', name: file.name.slice(0, 255), size: file.size }, 'ready', 180000);
      const transfer = { name: file.name, size: file.size, started: performance.now(), updated: 0 };
      for (let start = 0; start < file.size;) {
        const size = Math.min(partSize, file.size - start);
        const end = start + size;
        activeChannel.send(JSON.stringify({ type: 'part', size }));
        for (let offset = start; offset < end;) {
          const next = Math.min(end, offset + batchSize);
          const block = await file.slice(offset, next).arrayBuffer();
          const hash = await checksum(block);
          for (let index = 0; index < block.byteLength; index += chunkSize) {
            await waitForBuffer(activeChannel);
            activeChannel.send(block.slice(index, index + chunkSize));
          }
          await sendAndWait(activeChannel, { type: 'verify', bytes: next, hash }, 'verified');
          transferProgress(transfer, 'Mengirim', next);
          offset = next;
        }
        start = end;
      }
      await sendAndWait(activeChannel, { type: 'end' }, 'saved');
      confirmed++;
      counter.textContent = confirmed + '/' + files.length + ' file terkirim · ' + confirmed + ' berhasil';
    }
    if (channel === activeChannel) {
      ui.files.value = '';
      progress(files.length + ' file diterima di PC.', 1);
    }
  } catch (error) {
    if (channel === activeChannel) {
      counter.textContent = confirmed + '/' + files.length + ' file terkirim · ' + confirmed +
        ' berhasil · ' + (files.length - confirmed) + ' belum terkonfirmasi';
      fail(error);
    }
  } finally {
    if (channel === activeChannel) ui.send.disabled = false;
  }
}

async function downloadZip() {
  const snapshot = [...downloads];
  ui.zip.disabled = true;
  let writer;
  try {
    if (typeof window.showSaveFilePicker === 'function') {
      const handle = await window.showSaveFilePicker({
        suggestedName: 'localshare.zip',
        types: [{ description: 'Arsip ZIP', accept: { 'application/zip': ['.zip'] } }],
      });
      writer = await handle.createWritable();
    }
    ui['zip-status'].textContent = 'Menyiapkan ZIP…';
    const files = await Promise.all(snapshot.map(async entry => ({
      name: entry.name,
      blob: entry.blob ?? await entry.handle.getFile(),
    })));
    const { writeZip } = await import('./zip.mjs');
    const chunks = [];
    await writeZip(files, chunk => writer ? writer.write(chunk) : chunks.push(chunk), count => {
      ui['zip-status'].textContent = 'Mengarsipkan file ' + count + ' dari ' + files.length + '…';
    });
    if (writer) {
      await writer.close();
    } else {
      const url = URL.createObjectURL(new Blob(chunks, { type: 'application/zip' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = 'localshare.zip';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    }
    ui['zip-status'].textContent = writer ? 'ZIP tersimpan.' : 'Unduhan ZIP dimulai.';
  } catch (error) {
    await writer?.abort().catch(() => {});
    ui['zip-status'].textContent = error.name === 'AbortError' ? 'Unduhan ZIP dibatalkan.' :
      'ZIP gagal dibuat. ' + error.message;
  } finally {
    ui.zip.disabled = false;
  }
}

ui.zip.onclick = downloadZip;
ui.receiver.onclick = startReceiver;
ui.sender.onclick = startSender;
ui.retry.onclick = () => role === 'sender' ? startSender() : startReceiver();
ui['switch-role'].onclick = () => {
  const previousRole = role;
  reset();
  role = undefined;
  ui['file-count'].hidden = true;
  ui.roles.hidden = false;
  ui.connection.hidden = true;
  ui['switch-role'].hidden = true;
  ui['pair-title'].textContent = 'Hubungkan perangkat';
  ui[previousRole === 'sender' ? 'sender' : 'receiver'].focus();
};
ui.join.onsubmit = join;
ui.send.onclick = sendFiles;
ui['save-disk'].onclick = () => chooseDestination(true);
ui['save-browser'].onclick = () => chooseDestination(false);
ui.copy.onclick = async () => {
  try {
    await navigator.clipboard.writeText(ui.local.textContent);
    status('Kode disalin. Masukkan kode di PC.');
  } catch {
    status('Ketik kode yang ditampilkan di iPhone ke PC.');
  }
};
