// Read-only GGUF metadata inspector (handles the scalar/string/array types needed for model cards).
import fs from 'node:fs';

const file = process.argv[2];
if (!file) throw new Error('usage: node scripts/read-gguf-meta.mjs <file.gguf>');
const fd = fs.openSync(file, 'r');
let pos = 0;
const buf = Buffer.alloc(8);
function read(n) {
  const b = Buffer.alloc(n);
  let got = 0;
  while (got < n) got += fs.readSync(fd, b, got, n - got, pos + got);
  pos += n;
  return b;
}
function u32() { return read(4).readUInt32LE(); }
function u64() { return Number(read(8).readBigUInt64LE()); }
function i32() { return read(4).readInt32LE(); }
function str() { const n = u64(); return read(n).toString('utf8'); }
function skipValue(type) {
  switch (type) {
    case 0: case 1: case 7: read(1); break;
    case 2: case 3: read(2); break;
    case 4: case 5: case 6: read(4); break;
    case 10: case 11: case 12: read(8); break;
    case 8: { const n = u64(); pos += n; break; }
    case 9: {
      const et = u32(); const count = u64();
      if (et === 8) { for (let i = 0; i < count; i++) pos += u64(); }
      else {
        const sizes = { 0: 1, 1: 1, 2: 2, 3: 2, 4: 4, 5: 4, 6: 4, 7: 1, 10: 8, 11: 8, 12: 8 };
        if (!(et in sizes)) throw new Error(`unsupported array element type ${et}`);
        pos += count * sizes[et];
      }
      break;
    }
    default: throw new Error(`unknown GGUF value type ${type} at ${pos}`);
  }
}
function value(type) {
  switch (type) {
    case 0: return read(1)[0];
    case 1: return read(1).readInt8();
    case 2: return read(2).readUInt16LE();
    case 3: return read(2).readInt16LE();
    case 4: return u32();
    case 5: return i32();
    case 6: return read(4).readFloatLE();
    case 7: return !!read(1)[0];
    case 8: return str();
    case 9: {
      const et = u32(); const count = u64();
      if (et === 8) return Array.from({ length: count }, () => str());
      const out = [];
      for (let i = 0; i < count; i++) out.push(value(et));
      return out;
    }
    case 10: return u64();
    case 11: return read(8).readBigInt64LE();
    case 12: return read(8).readDoubleLE();
    default: throw new Error('unknown type');
  }
}

const magic = read(4).toString('ascii');
if (magic !== 'GGUF') throw new Error('not GGUF: ' + magic);
const version = u32();
const tensorCount = u64();
const kvCount = u64();
console.log(JSON.stringify({ version, tensorCount, kvCount }, null, 2));
for (let i = 0; i < kvCount; i++) {
  const key = str();
  const type = u32();
  if (/chat_template|tokenizer|general\.|bos|eos/i.test(key)) {
    const val = value(type);
    console.log(`\n=== ${key} ===`);
    console.log(typeof val === 'string' ? val : JSON.stringify(val));
  } else {
    skipValue(type);
  }
}
fs.closeSync(fd);
