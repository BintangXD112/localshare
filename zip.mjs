const maxOffset = 0xfffffffe;
const encoder = new TextEncoder();
const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let bit = 0; bit < 8; bit++) n = (n >>> 1) ^ (n & 1 ? 0xedb88320 : 0);
  return n;
});

export async function writeZip(files, write, onFile) {
  if (!files.length || files.length > 65534) throw new Error('Jumlah file melebihi batas arsip ZIP.');
  const used = new Set();
  const entries = files.map(({ name, blob }) => {
    const base = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/^[. ]+|[. ]+$/g, '') || 'file';
    const dot = base.lastIndexOf('.');
    let candidate = base;
    for (let count = 2; used.has(candidate.toLowerCase()); count++) {
      candidate = dot > 0 ? base.slice(0, dot) + ' (' + count + ')' + base.slice(dot) : base + ' (' + count + ')';
    }
    used.add(candidate.toLowerCase());
    return { name: encoder.encode(candidate), blob };
  });
  const size = entries.reduce((sum, entry) => sum + entry.blob.size + 92 + 2 * entry.name.length, 22);
  if (size > maxOffset) throw new Error('Arsip melebihi batas ZIP 4 GiB. Unduh file satu per satu.');
  let offset = 0;
  async function append(data) {
    await write(data);
    offset += data.byteLength;
  }

  for (const [index, entry] of entries.entries()) {
    onFile(index + 1);
    entry.offset = offset;
    const header = new Uint8Array(30 + entry.name.length);
    const local = new DataView(header.buffer);
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0808, true); // UTF-8 names and a trailing data descriptor.
    local.setUint16(12, 0x21, true); // DOS date: 1980-01-01.
    local.setUint16(26, entry.name.length, true);
    header.set(entry.name, 30);
    await append(header);

    let crc = 0xffffffff;
    for (let start = 0; start < entry.blob.size; start += 1024 * 1024) {
      const bytes = new Uint8Array(await entry.blob.slice(start, start + 1024 * 1024).arrayBuffer());
      for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
      await append(bytes);
    }
    entry.crc = ~crc >>> 0;
    const descriptor = new DataView(new ArrayBuffer(16));
    descriptor.setUint32(0, 0x08074b50, true);
    descriptor.setUint32(4, entry.crc, true);
    descriptor.setUint32(8, entry.blob.size, true);
    descriptor.setUint32(12, entry.blob.size, true);
    await append(new Uint8Array(descriptor.buffer));
  }

  const directoryStart = offset;
  for (const entry of entries) {
    const record = new Uint8Array(46 + entry.name.length);
    const central = new DataView(record.buffer);
    central.setUint32(0, 0x02014b50, true);
    central.setUint16(4, 20, true);
    central.setUint16(6, 20, true);
    central.setUint16(8, 0x0808, true);
    central.setUint16(14, 0x21, true);
    central.setUint32(16, entry.crc, true);
    central.setUint32(20, entry.blob.size, true);
    central.setUint32(24, entry.blob.size, true);
    central.setUint16(28, entry.name.length, true);
    central.setUint32(42, entry.offset, true);
    record.set(entry.name, 46);
    await append(record);
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, offset - directoryStart, true);
  end.setUint32(16, directoryStart, true);
  await append(new Uint8Array(end.buffer));
}
