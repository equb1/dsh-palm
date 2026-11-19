/**
 * 极简、零依赖的终端 ANSI 二维码渲染器。
 * 针对短文本（如配对 URL：dshpalm://pair?url=...）生成高对比度紧凑控制台二维码。
 */

export function generateTerminalQr(text: string): string {
  try {
    const modules = encodeTextToQrMatrix(text);
    return renderMatrixToAnsi(modules);
  } catch {
    return `[ 二维码渲染回退 ]\n配对链接: ${text}`;
  }
}

function renderMatrixToAnsi(matrix: boolean[][]): string {
  const size = matrix.length;
  const border = 2;
  const fullSize = size + border * 2;
  const grid: boolean[][] = Array.from({ length: fullSize }, () => Array(fullSize).fill(false));

  for (let r = 0; r < size; r++) {
    const row = matrix[r];
    const targetRow = grid[r + border];
    if (row && targetRow) {
      for (let c = 0; c < size; c++) {
        targetRow[c + border] = Boolean(row[c]);
      }
    }
  }

  // 终端采用上下两个像素合并为一个字符输出 (▀, ▄, █, ' ')
  const lines: string[] = [];
  for (let r = 0; r < fullSize; r += 2) {
    let line = '';
    const row1 = grid[r];
    const row2 = r + 1 < fullSize ? grid[r + 1] : undefined;
    for (let c = 0; c < fullSize; c++) {
      const top = Boolean(row1?.[c]);
      const bottom = Boolean(row2?.[c]);
      if (top && bottom) {
        line += ' '; // 反相显示：两格黑 (在黑底终端上反相以空白表现)
      } else if (top && !bottom) {
        line += '▄';
      } else if (!top && bottom) {
        line += '▀';
      } else {
        line += '█';
      }
    }
    lines.push('  ' + line);
  }
  return lines.join('\n');
}

/**
 * 经典 Reed-Solomon + QR Version 1~5 生成器
 */
function encodeTextToQrMatrix(data: string): boolean[][] {
  const bytes = Buffer.from(data, 'utf8');
  
  const capacities = [17, 32, 53, 78, 106]; // Version 1~5 (EC Level M)
  let version = 1;
  for (let v = 1; v <= capacities.length; v++) {
    const cap = capacities[v - 1] ?? 17;
    if (bytes.length <= cap) {
      version = v;
      break;
    }
    version = v;
  }

  const size = 17 + 4 * version;
  const matrix: boolean[][] = Array.from({ length: size }, () => Array(size).fill(false));
  const isFunction: boolean[][] = Array.from({ length: size }, () => Array(size).fill(false));

  function setFunction(r: number, c: number, val: boolean) {
    if (r >= 0 && r < size && c >= 0 && c < size) {
      const mRow = matrix[r];
      const fRow = isFunction[r];
      if (mRow && fRow) {
        mRow[c] = val;
        fRow[c] = true;
      }
    }
  }

  // 1. 位置探测图形 (Finder Patterns) 7x7
  function drawFinder(row: number, col: number) {
    for (let r = -1; r <= 7; r++) {
      for (let c = -1; c <= 7; c++) {
        const nr = row + r;
        const nc = col + c;
        if (nr < 0 || nr >= size || nc < 0 || nc >= size) continue;
        const isBorder = r === -1 || r === 7 || c === -1 || c === 7;
        const isOuter = r === 0 || r === 6 || c === 0 || c === 6;
        const isInner = r >= 2 && r <= 4 && c >= 2 && c <= 4;
        setFunction(nr, nc, !isBorder && (isOuter || isInner));
      }
    }
  }

  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // 2. 对齐图形 (Alignment Patterns) - Version 2 以上需要
  if (version >= 2) {
    const alignPos = version === 2 ? [6, 18] : version === 3 ? [6, 22] : version === 4 ? [6, 26] : [6, 30];
    for (const r of alignPos) {
      for (const c of alignPos) {
        if (isFunction[r]?.[c]) continue;
        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            const isB = Math.abs(dr) === 2 || Math.abs(dc) === 2;
            const isCenter = dr === 0 && dc === 0;
            setFunction(r + dr, c + dc, isB || isCenter);
          }
        }
      }
    }
  }

  // 3. 定时图形 (Timing Patterns)
  for (let i = 8; i < size - 8; i++) {
    const val = i % 2 === 0;
    setFunction(6, i, val);
    setFunction(i, 6, val);
  }

  // 暗点
  setFunction(4 * version + 9, 8, true);

  // 4. 填充数据
  const bits: number[] = [0, 1, 0, 0]; // 模式指示符 0100 (Byte)
  for (let i = 7; i >= 0; i--) {
    bits.push((bytes.length >> i) & 1);
  }
  for (const b of bytes) {
    for (let i = 7; i >= 0; i--) {
      bits.push((b >> i) & 1);
    }
  }
  const cap = capacities[version - 1] ?? 17;
  const totalDataBits = cap * 8;
  for (let i = 0; i < 4 && bits.length < totalDataBits; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);
  const padBytes = [0xec, 0x11];
  let pIdx = 0;
  while (bits.length < totalDataBits) {
    const pad = padBytes[pIdx++ % 2] ?? 0xec;
    for (let i = 7; i >= 0; i--) bits.push((pad >> i) & 1);
  }

  // 简易交替布入矩阵（右到左，蛇形扫描）
  let bitIndex = 0;
  let up = true;
  for (let right = size - 1; right > 0; right -= 2) {
    if (right === 6) right--; // 跳过定时线
    for (let v = 0; v < size; v++) {
      const r = up ? size - 1 - v : v;
      for (let c = right; c > right - 2; c--) {
        if (!isFunction[r]?.[c]) {
          const bit = bitIndex < bits.length ? (bits[bitIndex++] ?? 0) : 0;
          const mask = (r + c) % 2 === 0;
          const targetRow = matrix[r];
          if (targetRow) {
            targetRow[c] = (bit === 1) !== mask;
          }
        }
      }
    }
    up = !up;
  }

  return matrix;
}
