// Sistema de arquivos em memória com dono, grupo e permissões (rwx), no formato de objetos simples (salvável em JSON).

export const dir = (owner = 'root', group = owner, mode = 0o755, children = {}) => ({ type: 'dir', owner, group, mode, children });
export const file = (content = '', owner = 'root', group = owner, mode = 0o644, extra = {}) => ({ type: 'file', owner, group, mode, content, ...extra });

/** Junta e normaliza um caminho: resolve ., .. e ~ a partir do diretório atual. */
export function resolvePath(cwd, p, home = '/root') {
  if (p === undefined || p === '') return cwd;
  if (p === '~' || p.startsWith('~/')) p = home + p.slice(1);
  const parts = (p.startsWith('/') ? p : `${cwd}/${p}`).split('/');
  const out = [];
  for (const x of parts) {
    if (!x || x === '.') continue;
    if (x === '..') out.pop(); else out.push(x);
  }
  return `/${out.join('/')}`;
}

export const splitPath = (abs) => abs.split('/').filter(Boolean);
export const dirname = (abs) => { const p = splitPath(abs); p.pop(); return `/${p.join('/')}`; };
export const basename = (abs) => splitPath(abs).pop() ?? '/';

/** Nó de um caminho absoluto (sem checar permissão), ou null. */
export function getNode(root, abs) {
  let n = root;
  for (const part of splitPath(abs)) {
    if (n.type !== 'dir' || !n.children[part]) return null;
    n = n.children[part];
  }
  return n;
}

/** Usuário pode fazer "r", "w" ou "x" neste nó? root pode tudo (exceto executar arquivo sem nenhum x). */
export function can(node, user, groupsOf, op) {
  const bit = { r: 4, w: 2, x: 1 }[op];
  if (user === 'root') return op !== 'x' || node.type === 'dir' || (node.mode & 0o111) !== 0;
  let shift = 0;
  if (node.owner === user) shift = 6;
  else if (groupsOf(user).includes(node.group)) shift = 3;
  return ((node.mode >> shift) & bit) !== 0;
}

/** Confere permissão de "atravessar" (x) todos os diretórios até o caminho. Devolve o primeiro bloqueio, ou null. */
export function walkDenied(root, abs, user, groupsOf) {
  let n = root, path = '';
  for (const part of splitPath(abs).slice(0, -1)) {
    path += `/${part}`;
    n = n.children?.[part];
    if (!n) return null;
    if (n.type === 'dir' && !can(n, user, groupsOf, 'x')) return path;
  }
  if (!splitPath(abs).length) return null;
  if (!can(root, user, groupsOf, 'x')) return '/';
  return null;
}

/** "drwxr-xr-x" */
export function modeString(node) {
  const t = node.type === 'dir' ? 'd' : '-';
  let s = '';
  for (let i = 2; i >= 0; i--) {
    const b = (node.mode >> (i * 3)) & 7;
    s += (b & 4 ? 'r' : '-') + (b & 2 ? 'w' : '-') + (b & 1 ? 'x' : '-');
  }
  return t + s;
}

/** Tamanho em bytes: arquivos "grandes" de mentira usam size; os normais, o texto. */
export function sizeOf(node) {
  if (node.type === 'file') return node.size ?? new TextEncoder().encode(node.content).length;
  return Object.values(node.children).reduce((s, c) => s + sizeOf(c), 0);
}

export function human(n) {
  const u = ['B', 'K', 'M', 'G', 'T'];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return i === 0 ? `${n}` : `${n < 10 ? n.toFixed(1) : Math.round(n)}${u[i]}`;
}

/** Converte "u+x", "go-w", "a=r", "755" em novo modo. Devolve null se inválido. */
export function applyMode(mode, spec, isDir) {
  if (/^[0-7]{3,4}$/.test(spec)) return parseInt(spec, 8) & 0o777;
  let m = mode;
  for (const part of spec.split(',')) {
    const r = part.match(/^([ugoa]*)([+\-=])([rwxX]*)$/);
    if (!r) return null;
    const who = r[1] || 'a';
    let bits = 0;
    for (const c of r[3]) bits |= c === 'r' ? 4 : c === 'w' ? 2 : c === 'x' || (c === 'X' && (isDir || mode & 0o111)) ? 1 : 0;
    for (const w of who === 'a' ? 'ugo' : who) {
      const sh = w === 'u' ? 6 : w === 'g' ? 3 : 0;
      if (r[2] === '+') m |= bits << sh;
      else if (r[2] === '-') m &= ~(bits << sh);
      else m = (m & ~(7 << sh)) | (bits << sh);
    }
  }
  return m;
}

/** Transforma um padrão com * e ? em expressão regular. */
export const globRe = (g) => new RegExp(`^${g.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`);

export function deepClone(x) { return JSON.parse(JSON.stringify(x)); }
