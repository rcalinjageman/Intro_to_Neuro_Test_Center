/**
 * Minimal, zero-dependency QR Code SVG generator (QR Model 2, Byte mode, ECC Level M, Versions 1-10).
 * Generates crisp, scannable SVG QR codes locally in the browser with no external API calls.
 */

// Version 1..10 specs for ECC Level M: [totalCodewords, ecPerBlock, blocksG1, dataG1, blocksG2, dataG2, alignmentCenters]
const VERSION_TABLE = [
  null,
  [26, 10, 1, 16, 0, 0, []],
  [44, 16, 1, 28, 0, 0, [6, 18]],
  [70, 26, 1, 44, 0, 0, [6, 22]],
  [100, 18, 2, 32, 0, 0, [6, 26]],
  [134, 24, 2, 43, 0, 0, [6, 30]],
  [172, 16, 4, 27, 0, 0, [6, 34]],
  [196, 18, 4, 31, 0, 0, [6, 22, 38]],
  [242, 22, 2, 38, 2, 39, [6, 24, 42]],
  [292, 22, 3, 36, 2, 37, [6, 26, 46]],
  [346, 26, 4, 43, 1, 44, [6, 28, 50]],
];

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(function initGaloisField() {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
})();

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(ecCount) {
  let poly = [1];
  for (let i = 0; i < ecCount; i++) {
    const next = new Array(poly.length + 1).fill(0);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsComputeEcc(data, ecCount) {
  const gen = rsGeneratorPoly(ecCount);
  const rem = new Array(ecCount).fill(0);
  for (const b of data) {
    const factor = b ^ rem[0];
    rem.shift();
    rem.push(0);
    for (let j = 0; j < ecCount; j++) {
      rem[j] ^= gfMul(gen[j + 1], factor);
    }
  }
  return rem;
}

function pickVersion(byteLen) {
  for (let v = 1; v < VERSION_TABLE.length; v++) {
    const [, , b1, d1, b2, d2] = VERSION_TABLE[v];
    const dataBytes = b1 * d1 + b2 * d2;
    const countBits = v < 10 ? 8 : 16;
    const neededBits = 4 + countBits + byteLen * 8;
    if (neededBits <= dataBytes * 8) return v;
  }
  throw new Error('URL is too long for QR code encoder.');
}

function encodeDataBits(bytes, version) {
  const [, ecPerBlock, b1, d1, b2, d2] = VERSION_TABLE[version];
  const totalDataBytes = b1 * d1 + b2 * d2;
  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };

  // Mode indicator: Byte (0100)
  pushBits(0b0100, 4);
  pushBits(bytes.length, version < 10 ? 8 : 16);
  for (const b of bytes) pushBits(b, 8);

  // Terminator (up to 4 zero bits)
  const capBits = totalDataBytes * 8;
  for (let i = 0; i < 4 && bits.length < capBits; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const data = [];
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j++) byte = (byte << 1) | bits[i + j];
    data.push(byte);
  }

  let padToggle = true;
  while (data.length < totalDataBytes) {
    data.push(padToggle ? 0xec : 0x11);
    padToggle = !padToggle;
  }

  // Split into blocks & compute Reed-Solomon ECC
  const dataBlocks = [];
  const ecBlocks = [];
  let offset = 0;
  for (let i = 0; i < b1; i++) {
    const blk = data.slice(offset, offset + d1);
    offset += d1;
    dataBlocks.push(blk);
    ecBlocks.push(rsComputeEcc(blk, ecPerBlock));
  }
  for (let i = 0; i < b2; i++) {
    const blk = data.slice(offset, offset + d2);
    offset += d2;
    dataBlocks.push(blk);
    ecBlocks.push(rsComputeEcc(blk, ecPerBlock));
  }

  // Interleave data codewords, then EC codewords
  const out = [];
  const maxDataLen = Math.max(d1, d2);
  for (let i = 0; i < maxDataLen; i++) {
    for (const blk of dataBlocks) {
      if (i < blk.length) out.push(blk[i]);
    }
  }
  for (let i = 0; i < ecPerBlock; i++) {
    for (const blk of ecBlocks) out.push(blk[i]);
  }
  return out;
}

function buildMatrix(version, codewords) {
  const size = version * 4 + 17;
  const grid = Array.from({ length: size }, () => new Int8Array(size)); // 0 empty, 1 dark, -1 light
  const isFunc = Array.from({ length: size }, () => new Uint8Array(size));

  const setModule = (r, c, dark, func = false) => {
    if (r < 0 || c < 0 || r >= size || c >= size) return;
    grid[r][c] = dark ? 1 : -1;
    if (func) isFunc[r][c] = 1;
  };

  // Finder patterns + separators
  const drawFinder = (top, left) => {
    for (let r = -1; r <= 7; r++) {
      for (let c = -1; c <= 7; c++) {
        const rr = top + r;
        const cc = left + c;
        if (rr < 0 || cc < 0 || rr >= size || cc >= size) continue;
        const inOuter = r >= 0 && r <= 6 && c >= 0 && c <= 6;
        const isBorder = r === 0 || r === 6 || c === 0 || c === 6;
        const isCenter = r >= 2 && r <= 4 && c >= 2 && c <= 4;
        setModule(rr, cc, inOuter && (isBorder || isCenter), true);
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    setModule(6, i, i % 2 === 0, true);
    setModule(i, 6, i % 2 === 0, true);
  }

  // Alignment patterns
  const centers = VERSION_TABLE[version][6];
  for (const r of centers) {
    for (const c of centers) {
      if (isFunc[r][c]) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc));
          setModule(r + dr, c + dc, dist !== 1, true);
        }
      }
    }
  }

  // Reserve format info strips & dark module
  setModule(size - 8, 8, true, true);
  for (let i = 0; i < 9; i++) {
    if (i !== 6) {
      isFunc[8][i] = 1;
      isFunc[i][8] = 1;
    }
  }
  for (let i = 0; i < 8; i++) {
    isFunc[8][size - 1 - i] = 1;
    isFunc[size - 1 - i][8] = 1;
  }

  // Reserve version info for Version >= 7
  if (version >= 7) {
    let rem = version;
    for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
    const vBits = (version << 12) | rem;
    for (let i = 0; i < 18; i++) {
      const bit = ((vBits >>> i) & 1) === 1;
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      setModule(a, b, bit, true);
      setModule(b, a, bit, true);
    }
  }

  // Place data bits in upward/downward 2-column zig-zag
  let bitIdx = 0;
  const totalBits = codewords.length * 8;
  let upward = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step;
      for (let colOffset = 0; colOffset < 2; colOffset++) {
        const c = right - colOffset;
        if (isFunc[r][c]) continue;
        let dark = false;
        if (bitIdx < totalBits) {
          dark = ((codewords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1) === 1;
        }
        bitIdx++;
        // Apply Mask Pattern 0: (r + c) % 2 === 0
        if ((r + c) % 2 === 0) dark = !dark;
        grid[r][c] = dark ? 1 : -1;
      }
    }
    upward = !upward;
  }

  // Write Format Information for ECC Level M (00) + Mask 0 (000) -> 5-bit data = 0b00000
  const formatData = (0b00 << 3) | 0b000;
  let rem = formatData;
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  const formatBits = ((formatData << 10) | rem) ^ 0x5412;

  for (let i = 0; i <= 5; i++) setModule(8, i, ((formatBits >>> (14 - i)) & 1) === 1, true);
  setModule(8, 7, ((formatBits >>> 8) & 1) === 1, true);
  setModule(8, 8, ((formatBits >>> 7) & 1) === 1, true);
  setModule(7, 8, ((formatBits >>> 6) & 1) === 1, true);
  for (let i = 0; i <= 5; i++) setModule(5 - i, 8, ((formatBits >>> (5 - i)) & 1) === 1, true);

  for (let i = 0; i < 8; i++) setModule(8, size - 1 - i, ((formatBits >>> i) & 1) === 1, true);
  for (let i = 0; i < 7; i++) setModule(size - 1 - i, 8, ((formatBits >>> (14 - i)) & 1) === 1, true);

  return grid;
}

/**
 * Generates an inline SVG element for the given text/URL.
 */
export function createQrSvgElement(text, { sizePx = 220, margin = 4 } = {}) {
  const bytes = new TextEncoder().encode(String(text || ''));
  const version = pickVersion(bytes.length);
  const codewords = encodeDataBits(bytes, version);
  const matrix = buildMatrix(version, codewords);
  const n = matrix.length;
  const total = n + margin * 2;

  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${total} ${total}`);
  svg.setAttribute('width', String(sizePx));
  svg.setAttribute('height', String(sizePx));
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', `QR code for ${text}`);
  svg.style.display = 'block';

  const bg = document.createElementNS(svgNS, 'rect');
  bg.setAttribute('width', String(total));
  bg.setAttribute('height', String(total));
  bg.setAttribute('fill', '#ffffff');
  svg.appendChild(bg);

  let d = '';
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (matrix[r][c] === 1) {
        d += `M${c + margin},${r + margin}h1v1h-1z`;
      }
    }
  }

  const path = document.createElementNS(svgNS, 'path');
  path.setAttribute('d', d);
  path.setAttribute('fill', '#131c26');
  svg.appendChild(path);

  return svg;
}
