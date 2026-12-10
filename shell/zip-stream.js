'use strict';

const { createReadStream } = require('node:fs');

const crcTable = Uint32Array.from({ length: 256 }, (_, i) => {
  for (let bit = 0; bit < 8; bit++) i = (i >>> 1) ^ (i & 1 ? 0xedb88320 : 0);
  return i;
});

// ZIP32 with stored entries and data descriptors. Only the central directory is retained.
function storedZip(files, signal) {
  const entries = files.map(file => ({ ...file, name: Buffer.from(file.name.toWellFormed()) }));
  const size = 22 + entries.reduce((sum, file) => sum + file.size + 92 + 2 * file.name.length, 0);
  async function* stream() {
    const records = [];
    let offset = 0;
    for (const file of entries) {
      const header = Buffer.alloc(30 + file.name.length);
      header.writeUInt32LE(0x04034b50);
      header.writeUInt16LE(20, 4);
      header.writeUInt16LE(0x0808, 6);
      header.writeUInt16LE(0x0021, 12);
      header.writeUInt16LE(file.name.length, 26);
      file.name.copy(header, 30);
      yield header;
      let crc = 0xffffffff;
      let bytes = 0;
      for await (const chunk of createReadStream(file.file, { signal })) {
        bytes += chunk.length;
        if (bytes > file.size) throw new Error('成品在归档时发生变更。');
        for (const byte of chunk) crc = crcTable[(crc ^ byte) & 255] ^ (crc >>> 8);
        yield chunk;
      }
      if (bytes !== file.size) throw new Error('成品在归档时发生变更。');
      crc = (crc ^ 0xffffffff) >>> 0;
      const descriptor = Buffer.alloc(16);
      descriptor.writeUInt32LE(0x08074b50);
      descriptor.writeUInt32LE(crc, 4);
      descriptor.writeUInt32LE(bytes, 8);
      descriptor.writeUInt32LE(bytes, 12);
      yield descriptor;
      const record = Buffer.alloc(46 + file.name.length);
      record.writeUInt32LE(0x02014b50);
      record.writeUInt16LE(20, 4);
      record.writeUInt16LE(20, 6);
      record.writeUInt16LE(0x0808, 8);
      record.writeUInt16LE(0x0021, 14);
      record.writeUInt32LE(crc, 16);
      record.writeUInt32LE(bytes, 20);
      record.writeUInt32LE(bytes, 24);
      record.writeUInt16LE(file.name.length, 28);
      record.writeUInt32LE(offset, 42);
      file.name.copy(record, 46);
      records.push(record);
      offset += header.length + bytes + descriptor.length;
    }
    for (const record of records) yield record;
    const tail = Buffer.alloc(22);
    tail.writeUInt32LE(0x06054b50);
    tail.writeUInt16LE(records.length, 8);
    tail.writeUInt16LE(records.length, 10);
    tail.writeUInt32LE(records.reduce((sum, record) => sum + record.length, 0), 12);
    tail.writeUInt32LE(offset, 16);
    yield tail;
  }
  return { size, stream };
}

module.exports = { storedZip };
