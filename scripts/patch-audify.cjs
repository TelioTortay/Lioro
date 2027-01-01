// Linux: patches the "audify" native module (1.10.1), which brought the audio process down on the first block played.
//
// audify allocates its blocks with `new int8_t[n]` but hands them to a `shared_ptr<int8_t>`, which frees them as a
// single byte: `operator delete(ptr, 1)`. Node ignores that size. Electron's allocator, which provides `operator
// delete` to the whole process on Linux, checks it and aborts (SIGTRAP). So the "sized" delete (_ZdlPvm) is pointed
// to the array delete, which takes no size (_ZdaPv) and which the module imports too: only the table of imported
// symbols changes, not the code. Windows and Mac are not affected (each module has its own allocator there).
//
// Run by scripts/build.mjs, does nothing if already done. Applied again when packaging (scripts/after-pack.cjs).

const fs = require('node:fs');
const path = require('node:path');

const SIZED = '_ZdlPvm';
const PLAIN = '_ZdaPv';

/** Patches a little-endian 64-bit ELF in place. Returns true if it changed, false if it was already done. */
function patchSizedDelete(buf) {
  if (buf.readUInt32BE(0) !== 0x7f454c46 || buf[4] !== 2 || buf[5] !== 1) throw new Error('audify: not a 64-bit Linux binary');
  const shoff = Number(buf.readBigUInt64LE(0x28));
  const shentsize = buf.readUInt16LE(0x3a);
  const section = (type) => {
    for (let i = 0; i < buf.readUInt16LE(0x3c); i++) {
      const h = shoff + i * shentsize;
      if (buf.readUInt32LE(h + 4) === type) return { offset: Number(buf.readBigUInt64LE(h + 24)), size: Number(buf.readBigUInt64LE(h + 32)), link: buf.readUInt32LE(h + 40) };
    }
    throw new Error(`audify: section ${type} missing`);
  };
  const dynsym = section(11); // SHT_DYNSYM
  const versym = section(0x6fffffff); // SHT_GNU_versym
  const strtab = Number(buf.readBigUInt64LE(shoff + dynsym.link * shentsize + 24));
  const find = (name) => {
    for (let i = 1; i < dynsym.size / 24; i++) {
      const s = dynsym.offset + i * 24;
      const at = strtab + buf.readUInt32LE(s);
      // imported (section 0), with exactly this name
      if (buf.readUInt16LE(s + 6) === 0 && buf.toString('latin1', at, at + name.length + 1) === `${name}\0`) return i;
    }
    return 0;
  };
  const sized = find(SIZED);
  const plain = find(PLAIN);
  if (!plain) throw new Error(`audify: ${PLAIN} not found`);
  if (!sized) return false;
  // same symbol name and version as the array delete
  buf.copy(buf, dynsym.offset + sized * 24, dynsym.offset + plain * 24, dynsym.offset + plain * 24 + 4);
  buf.copy(buf, versym.offset + sized * 2, versym.offset + plain * 2, versym.offset + plain * 2 + 2);
  return true;
}

/** Patches the file if needed (replaced in one go: a running Lioro keeps the old one). */
function patchAudify(file) {
  const buf = fs.readFileSync(file);
  if (!patchSizedDelete(buf)) return false;
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, buf, { mode: fs.statSync(file).mode });
  fs.renameSync(tmp, file);
  return true;
}

const AUDIFY = path.join('node_modules', 'audify', 'build', 'Release', 'audify.node');

module.exports = { AUDIFY, patchAudify, patchSizedDelete };
