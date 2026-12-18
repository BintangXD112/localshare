const ui = Object.fromEntries(
  [...document.querySelectorAll('[id]')].map(element => [element.id, element]),
);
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
  ui.speed.textContent = label + ': ' + (rate >= 1 ? rate.toFixed(1) : (rate * 1000).toFixed(0)) +
    ' ' + unit + (count > 1 ? ' · Bagian ' + part + ' dari ' + count : '');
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
  receiving = undefined;
  acknowledgement?.reject(new Error('Koneksi terputus.'));
  ui.pairing.hidden = true;
  ui.incoming.hidden = true;
  ui.outgoing.hidden = true;
  ui.upload.hidden = true;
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
  dataChannel.onmessage = event => {
    if (current !== peer) return;
    try {
      handleMessage(event.data);
    } catch (error) {
      fail(error);
    }
  };
}

function selectRole(selectedRole) {
  role = selectedRole;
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

function handleMessage(data) {
  if (typeof data !== 'string') {
    if (role !== 'receiver' || !(data instanceof ArrayBuffer) || !receiving ||
        data.byteLength > chunkSize || !data.byteLength ||
        receiving.bytes + data.byteLength > receiving.partEnd) {
      throw new Error('Potongan file tidak valid.');
    }
    receiving.chunks.push(data);
    receiving.bytes += data.byteLength;
    transferProgress(receiving, 'Menerima', receiving.bytes);
    return;
  }
  const message = JSON.parse(data);
  if (role === 'sender' && message.type === 'saved' && acknowledgement) {
    acknowledgement.resolve();
    return;
  }
  if (role === 'receiver' && message.type === 'file' && !receiving &&
      typeof message.name === 'string' && message.name.length <= 255 &&
      Number.isSafeInteger(message.size) && message.size >= 0) {
    receiving = {
      name: message.name || 'file', size: message.size, bytes: 0, partEnd: 0,
      chunks: [], parts: [], started: performance.now(), updated: 0,
    };
    progress('Menerima ' + receiving.name);
    return;
  }
  if (role === 'receiver' && message.type === 'part' && receiving &&
      receiving.bytes === receiving.partEnd && !receiving.chunks.length && receiving.bytes < receiving.size &&
      message.size === Math.min(partSize, receiving.size - receiving.bytes)) {
    receiving.partEnd += message.size;
    return;
  }
  if (role === 'receiver' && message.type === 'part-end' && receiving &&
      receiving.chunks.length && receiving.bytes === receiving.partEnd) {
    receiving.parts.push(new Blob(receiving.chunks));
    receiving.chunks = [];
    return;
  }
  if (role === 'receiver' && message.type === 'end' && receiving && receiving.size === receiving.bytes && !receiving.chunks.length) {
    const { name, parts } = receiving;
    const url = URL.createObjectURL(new Blob(parts, { type: 'application/octet-stream' }));
    downloads.push(url);
    const item = document.createElement('li');
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    link.textContent = 'Unduh ' + name;
    item.append(link);
    ui.downloads.append(item);
    receiving = undefined;
    channel.send(JSON.stringify({ type: 'saved' }));
    progress('File siap diunduh.', 1);
    return;
  }
  throw new Error('Pesan transfer tidak valid.');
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
  try {
    for (const file of files) {
      progress('Mengirim ' + file.name);
      activeChannel.send(JSON.stringify({ type: 'file', name: file.name.slice(0, 255), size: file.size }));
      const transfer = { name: file.name, size: file.size, started: performance.now(), updated: 0 };
      for (let start = 0; start < file.size;) {
        const size = Math.min(partSize, file.size - start);
        const end = start + size;
        activeChannel.send(JSON.stringify({ type: 'part', size }));
        for (let offset = start; offset < end; offset += chunkSize) {
          await waitForBuffer(activeChannel);
          const chunk = await file.slice(offset, Math.min(end, offset + chunkSize)).arrayBuffer();
          activeChannel.send(chunk);
          transferProgress(transfer, 'Mengirim', offset + chunk.byteLength);
        }
        activeChannel.send(JSON.stringify({ type: 'part-end' }));
        start = end;
      }
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('PC belum mengonfirmasi penerimaan file.')), 30000);
        acknowledgement = {
          resolve: () => { clearTimeout(timer); resolve(); },
          reject: error => { clearTimeout(timer); reject(error); },
        };
        try {
          activeChannel.send(JSON.stringify({ type: 'end' }));
        } catch (error) {
          acknowledgement.reject(error);
        }
      });
      acknowledgement = undefined;
    }
    if (channel === activeChannel) {
      ui.files.value = '';
      progress(files.length + ' file diterima di PC.', 1);
    }
  } catch (error) {
    if (channel === activeChannel) fail(error);
  } finally {
    if (channel === activeChannel) ui.send.disabled = false;
  }
}

ui.receiver.onclick = startReceiver;
ui.sender.onclick = startSender;
ui.retry.onclick = () => role === 'sender' ? startSender() : startReceiver();
ui['switch-role'].onclick = () => {
  const previousRole = role;
  reset();
  role = undefined;
  ui.roles.hidden = false;
  ui.connection.hidden = true;
  ui['switch-role'].hidden = true;
  ui['pair-title'].textContent = 'Hubungkan perangkat';
  ui[previousRole === 'sender' ? 'sender' : 'receiver'].focus();
};
ui.join.onsubmit = join;
ui.send.onclick = sendFiles;
ui.copy.onclick = async () => {
  try {
    await navigator.clipboard.writeText(ui.local.textContent);
    status('Kode disalin. Masukkan kode di PC.');
  } catch {
    status('Ketik kode yang ditampilkan di iPhone ke PC.');
  }
};
