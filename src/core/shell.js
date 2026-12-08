// O shell do simulador: lê a linha (aspas, pipes, redirecionamento, &&, ;), expande ~ $VAR e *, e executa os comandos.
import { dir, file, resolvePath, getNode, can, walkDenied, modeString, sizeOf, human, applyMode, globRe, dirname, basename, splitPath } from './fs.js';
import { NGINX_OK } from './world.js';

const C = { dir: '\x1b[1;34m', exe: '\x1b[1;32m', red: '\x1b[1;31m', yellow: '\x1b[33m', green: '\x1b[32m', dim: '\x1b[2m', off: '\x1b[0m' };
const ok = (out = '') => ({ out, err: '', code: 0 });
const fail = (err, code = 1, out = '') => ({ out, err, code });
const MONTHS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];

// ------------------------------------------------------------------ leitura da linha
export function tokenize(line) {
  const toks = [];
  let i = 0;
  const ops = ['&&', '||', '>>', '2>>', '2>&1', '2>', '|', ';', '>', '<', '&'];
  while (i < line.length) {
    const c = line[i];
    if (c === ' ' || c === '\t') { i++; continue; }
    if (c === '#' && (i === 0 || line[i - 1] === ' ')) break;
    const op = ops.sort((a, b) => b.length - a.length).find((o) => line.startsWith(o, i));
    if (op) { toks.push({ op }); i += op.length; continue; }
    let w = '', quoted = false, raw = '';
    while (i < line.length && !/[ \t]/.test(line[i]) && !ops.some((o) => line.startsWith(o, i) && !(o === '2>' && w !== ''))) {
      const ch = line[i];
      if (ch === "'") { const j = line.indexOf("'", i + 1); const end = j < 0 ? line.length : j; w += line.slice(i + 1, end).replace(/\$/g, '\u0000'); raw += line.slice(i, end + 1); quoted = true; i = end + 1; continue; }
      if (ch === '"') { const j = line.indexOf('"', i + 1); const end = j < 0 ? line.length : j; w += line.slice(i + 1, end); raw += line.slice(i, end + 1); quoted = true; i = end + 1; continue; }
      if (ch === '\\' && i + 1 < line.length) { w += line[i + 1]; raw += line.slice(i, i + 2); i += 2; quoted = true; continue; }
      w += ch; raw += ch; i++;
    }
    toks.push({ w, quoted, raw });
  }
  return toks;
}

/** Monta a lista de comandos: [{ conn: ';'|'&&'|'||', pipeline: [{ args, redirs }] }] */
export function parse(line) {
  const toks = tokenize(line);
  const list = [];
  let conn = ';', pipeline = [], cmd = { args: [], redirs: [] };
  const endCmd = () => { if (cmd.args.length || cmd.redirs.length) pipeline.push(cmd); cmd = { args: [], redirs: [] }; };
  const endPipe = (next) => { endCmd(); if (pipeline.length) list.push({ conn, pipeline }); pipeline = []; conn = next; };
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.op === '|') endCmd();
    else if (t.op === ';' || t.op === '&&' || t.op === '||' || t.op === '&') endPipe(t.op === '&' ? ';' : t.op);
    else if (t.op === '>' || t.op === '>>' || t.op === '2>' || t.op === '2>>' || t.op === '<') { const target = toks[++i]; if (target?.w !== undefined) cmd.redirs.push({ op: t.op, target: target.w }); else return { error: `erro de sintaxe próximo ao token inesperado \`${t.op}'` }; }
    else if (t.op === '2>&1') cmd.redirs.push({ op: '2>&1' });
    else cmd.args.push(t);
  }
  endPipe(';');
  return { list };
}

// ------------------------------------------------------------------ contexto (usuário, permissões, arquivos)
export function groupsOf(w, u) {
  return [u, ...Object.entries(w.groups).filter(([g, m]) => m.includes(u) && g !== u).map(([g]) => g)];
}

function ctxFor(w, user) {
  const gof = (u) => groupsOf(w, u);
  const home = w.users[w.user]?.home ?? '/';
  const abs = (p) => resolvePath(w.cwd, p, home);
  const self = {
    w, user, gof, abs, home,
    can: (node, op) => can(node, user, gof, op),
    /** Nó com checagem de travessia. Devolve { node } ou { err }. */
    find(p, cmd) {
      const a = abs(p);
      const blocked = walkDenied(w.fs, a, user, gof);
      if (blocked) return { err: `${cmd}: ${p}: Permissão negada` };
      const node = getNode(w.fs, a);
      if (!node) return { err: `${cmd}: ${p}: Arquivo ou diretório inexistente` };
      return { node, a };
    },
    read(p, cmd) {
      const r = self.find(p, cmd);
      if (r.err) return r;
      if (r.node.type === 'dir') return { err: `${cmd}: ${p}: É um diretório` };
      if (!self.can(r.node, 'r')) return { err: `${cmd}: ${p}: Permissão negada` };
      return { text: contentOf(w, r.node), node: r.node, a: r.a };
    },
    parentFor(p, cmd) {
      const a = abs(p);
      const pr = self.find(dirname(a), cmd);
      if (pr.err) return { err: pr.err.replace(dirname(a), p) };
      if (pr.node.type !== 'dir') return { err: `${cmd}: ${p}: Não é um diretório` };
      return { parent: pr.node, name: basename(a), a };
    },
    write(p, text, append, cmd) {
      const a = abs(p);
      if (a === '/dev/null') return {};
      const ex = getNode(w.fs, a);
      if (ex) {
        if (ex.type === 'dir') return { err: `${cmd}: ${p}: É um diretório` };
        if (walkDenied(w.fs, a, user, gof) || !self.can(ex, 'w')) return { err: `${cmd}: ${p}: Permissão negada` };
        if (ex.virtual) return { err: `${cmd}: ${p}: Permissão negada` };
        ex.content = append ? ex.content + text : text;
        delete ex.size;
        return {};
      }
      const pr = self.parentFor(p, cmd);
      if (pr.err) return pr;
      if (!self.can(pr.parent, 'w') || !self.can(pr.parent, 'x')) return { err: `${cmd}: ${p}: Permissão negada` };
      pr.parent.children[pr.name] = file(text, user, user === 'root' ? 'root' : user, 0o664 & (user === 'root' ? 0o644 : 0o664));
      return {};
    },
  };
  return self;
}

function contentOf(w, node) {
  if (node.virtual === 'passwd') return Object.entries(w.users).map(([n, u]) => `${n}:x:${u.uid}:${u.uid}:${n}:${u.home}:${u.shell}`).join('\n') + '\n';
  if (node.virtual === 'group') return Object.entries(w.groups).map(([g, m], i) => `${g}:x:${w.users[g]?.uid ?? 1000 + 100 + i}:${m.join(',')}`).join('\n') + '\n';
  if (node.size !== undefined && !node.content) return `\u0000 (arquivo de ${human(node.size)}: binário ou grande demais para mostrar)\n`;
  return node.content;
}

// ------------------------------------------------------------------ expansão (~, $VAR, *)
function expand(w, ctx, toks) {
  const env = { HOME: ctx.home, USER: w.user, PWD: w.cwd, SHELL: '/bin/bash', HOSTNAME: w.host };
  const out = [];
  for (const t of toks) {
    let s = t.w.replace(/\$\{?([A-Z_]+)\}?/g, (_, k) => env[k] ?? '').replace(/\u0000/g, '$');
    if (!t.quoted && (s === '~' || s.startsWith('~/'))) s = ctx.home + s.slice(1);
    if (!t.quoted && /[*?]/.test(s)) {
      const a = ctx.abs(s);
      const parent = getNode(w.fs, dirname(a));
      const re = globRe(basename(a));
      const prefix = s.includes('/') ? s.slice(0, s.lastIndexOf('/') + 1) : '';
      const m = parent?.type === 'dir' && ctx.can(parent, 'r') ? Object.keys(parent.children).filter((n) => re.test(n) && (!n.startsWith('.') || basename(a).startsWith('.'))).sort() : [];
      if (m.length) { out.push(...m.map((n) => prefix + n)); continue; }
    }
    out.push(s);
  }
  return out;
}

/** Separa opções curtas (-la → l, a) e devolve { flags:Set, opts:{-n:'5'}, rest:[] }. */
function getopts(args, withValue = []) {
  const flags = new Set(), opts = {}, rest = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--') { rest.push(...args.slice(i + 1)); break; }
    if (a.startsWith('--')) { const [k, v] = a.split('='); flags.add(k); if (v !== undefined) opts[k] = v; continue; }
    if (/^-\d+$/.test(a)) { opts['-n'] = a.slice(1); continue; }
    if (a.startsWith('-') && a.length > 1) {
      for (let j = 1; j < a.length; j++) {
        const f = a[j];
        if (withValue.includes(f)) { opts[`-${f}`] = a.slice(j + 1) || args[++i]; break; }
        flags.add(f);
      }
      continue;
    }
    rest.push(a);
  }
  return { flags, opts, rest };
}

// ------------------------------------------------------------------ execução
/**
 * Executa uma linha. Devolve { out, edit?, clear? }.
 * edit: pedido para abrir o editor { path, content, as, cron? }.
 */
export function runLine(w, line, depth = 0) {
  if (depth === 0 && line.trim()) { w.history.push(line); respawn(w); }
  const p = parse(line);
  if (p.error) return { out: `bash: ${p.error}` };
  let out = '', last = 0;
  const extra = {};
  for (const item of p.list) {
    if (item.conn === '&&' && last !== 0) continue;
    if (item.conn === '||' && last === 0) continue;
    let stdin = '';
    for (let i = 0; i < item.pipeline.length; i++) {
      const cmd = item.pipeline[i];
      const ctx = ctxFor(w, w.user);
      const args = expand(w, ctx, cmd.args);
      const isLast = i === item.pipeline.length - 1;
      const inR = cmd.redirs.find((r) => r.op === '<');
      if (inR) { const r = ctx.read(inR.target, 'bash'); if (r.err) { out += `bash: ${inR.target}: Arquivo ou diretório inexistente\n`; last = 1; break; } stdin = r.text; }
      const res = exec(w, args, stdin, { user: w.user, depth, toTerm: isLast && !cmd.redirs.some((r) => r.op === '>' || r.op === '>>') });
      if (res.edit) extra.edit = res.edit;
      if (res.clear) extra.clear = true;
      last = res.code;
      const outR = cmd.redirs.find((r) => r.op === '>' || r.op === '>>');
      const errR = cmd.redirs.find((r) => r.op === '2>' || r.op === '2>>' || r.op === '2>&1');
      let o = res.out, e = res.err;
      if (errR?.op === '2>&1') { o += e ? `${e}\n` : ''; e = ''; }
      else if (errR) { if (errR.target !== '/dev/null') ctx.write(errR.target, e ? `${e}\n` : '', errR.op === '2>>', 'bash'); e = ''; }
      if (outR) {
        const wr = ctx.write(outR.target, o, outR.op === '>>', 'bash');
        if (wr.err) { out += `bash: ${outR.target}: Permissão negada\n`; last = 1; }
        o = '';
      }
      if (e) out += `${e}\n`;
      if (isLast) out += o;
      else stdin = o;
    }
  }
  return { out, ...extra };
}

export function exec(w, args, stdin, opt) {
  if (!args.length) return ok();
  const [name, ...rest] = args;
  if (name === 'll') return exec(w, ['ls', '-la', ...rest], stdin, opt);
  if (/^\.{0,2}\//.test(name) || name.startsWith('~/')) return runScript(w, name, rest, opt, true);
  const fn = CMDS[name];
  if (!fn) {
    const hint = { ifconfig: "\nO comando 'ifconfig' foi substituído pelo 'ip a' (pacote net-tools não instalado).", vim: '', htop: "\nExperimente 'top' ou 'ps aux'." }[name] ?? '';
    return fail(`${name}: comando não encontrado${hint}`, 127);
  }
  const ctx = ctxFor(w, opt.user);
  return fn(rest, stdin, ctx, opt);
}

function runScript(w, path, args, opt, needExec) {
  const ctx = ctxFor(w, opt.user);
  const r = ctx.find(path, 'bash');
  if (r.err) return fail(r.err.replace('bash: ', 'bash: '), 127);
  if (r.node.type === 'dir') return fail(`bash: ${path}: É um diretório`, 126);
  if (needExec && !ctx.can(r.node, 'x')) return fail(`bash: ${path}: Permissão negada`, 126);
  if (!ctx.can(r.node, 'r')) return fail(`bash: ${path}: Permissão negada`, 126);
  if (opt.depth > 3) return fail('bash: profundidade máxima de scripts', 1);
  if (r.a.includes('minerador')) return ok('');
  let out = '';
  const prevUser = w.user;
  w.user = opt.user;
  for (const line of contentOf(w, r.node).split('\n')) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    out += runLine(w, line, opt.depth + 1).out;
  }
  w.user = prevUser;
  return ok(out);
}

/** O cron religa o minerador alguns comandos depois de ele ser morto, enquanto o agendamento e o arquivo existirem. */
function respawn(w) {
  const alive = w.procs.some((p) => p.cmd.includes('minerador'));
  const line = (w.cron.aluno ?? '').split('\n').find((l) => l.includes('minerador') && !l.trim().startsWith('#'));
  if (alive || !line || !getNode(w.fs, '/home/aluno/.cache/minerador')) { w.minerWait = 0; return; }
  w.minerWait = (w.minerWait ?? 0) + 1;
  if (w.minerWait >= 3) {
    w.minerWait = 0;
    w.procs.push({ pid: w.nextPid++, user: 'aluno', cpu: 98.2, mem: 12.1, cmd: '/home/aluno/.cache/minerador --pool xmr.exemplo.net --threads 4', stubborn: true });
    (w.journal.cron ??= []).push(`Dec 08 10:45:00 servidor CRON[${w.nextPid}]: (aluno) CMD (/home/aluno/.cache/minerador --pool xmr.exemplo.net --threads 4)`);
  }
}

// ------------------------------------------------------------------ comandos
const fmtDate = (d = new Date()) => `${MONTHS[d.getMonth()]} ${String(d.getDate()).padStart(2)} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
const needRoot = (ctx, what) => (ctx.user === 'root' ? null : fail(`${what}: Permissão negada (você é ${ctx.user}). Tente de novo com sudo.`, 1));

function colorName(name, node) {
  if (node.type === 'dir') return `${C.dir}${name}${C.off}`;
  if (node.mode & 0o111) return `${C.exe}${name}${C.off}`;
  return name;
}

function nginxTest(w) {
  const n = getNode(w.fs, '/etc/nginx/nginx.conf');
  if (!n) return { ok: false, msg: 'nginx: [emerg] open() "/etc/nginx/nginx.conf" failed (2: No such file or directory)' };
  const lines = n.content.split('\n');
  let depth = 0, root = null, listen = false;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].replace(/#.*/, '').trim();
    if (!l) continue;
    if (l.endsWith('{')) { depth++; continue; }
    if (l === '}') { depth--; if (depth < 0) return { ok: false, msg: `nginx: [emerg] unexpected "}" in /etc/nginx/nginx.conf:${i + 1}` }; continue; }
    if (!l.endsWith(';')) return { ok: false, msg: `nginx: [emerg] directive "${l.split(/\s+/)[0]}" is not terminated by ";" in /etc/nginx/nginx.conf:${i + 1}` };
    const [k, v] = l.slice(0, -1).split(/\s+/);
    if (k === 'root') root = v;
    if (k === 'listen') listen = true;
    if (!['listen', 'server_name', 'root', 'index', 'location', 'access_log', 'error_log'].includes(k)) return { ok: false, msg: `nginx: [emerg] unknown directive "${k}" in /etc/nginx/nginx.conf:${i + 1}` };
  }
  if (depth !== 0) return { ok: false, msg: 'nginx: [emerg] unexpected end of file, expecting "}" in /etc/nginx/nginx.conf' };
  if (!listen) return { ok: false, msg: 'nginx: [emerg] no "listen" directive in /etc/nginx/nginx.conf' };
  return { ok: true, root: root ?? '/var/www/html', msg: 'nginx: the configuration file /etc/nginx/nginx.conf syntax is ok\nnginx: configuration file /etc/nginx/nginx.conf test is successful' };
}

/** O que o nginx devolve em http://localhost/ */
export function httpLocal(w) {
  if (!w.services.nginx.active) return { code: 0, err: 'curl: (7) Failed to connect to localhost port 80 after 0 ms: Conexão recusada' };
  const t = nginxTest(w);
  const root = t.root ?? '/srv/site';
  const path = `${root}/index.html`;
  const node = getNode(w.fs, path);
  if (!node) return { code: 404, body: '<html><body><h1>404 Not Found</h1><hr>nginx</body></html>\n', log: `open() "${path}" failed (2: No such file or directory)` };
  const gof = (u) => groupsOf(w, u);
  if (walkDenied(w.fs, path, 'www-data', gof) || !can(node, 'www-data', gof, 'r')) return { code: 403, body: '<html><body><h1>403 Forbidden</h1><hr>nginx</body></html>\n', log: `open() "${path}" failed (13: Permission denied)` };
  return { code: 200, body: contentOf(w, node) };
}

function diskUsed(w) { return w.disk.base + sizeOf(w.fs); }

function svcStatus(w, name) {
  const s = w.services[name];
  const dot = s.active ? `${C.green}●${C.off}` : s.failed ? `${C.red}×${C.off}` : '○';
  const state = s.active ? `${C.green}active (running)${C.off}` : s.failed ? `${C.red}failed${C.off} (Result: exit-code)` : 'inactive (dead)';
  return [`${dot} ${name}.service - ${s.desc}`, `     Loaded: loaded (/lib/systemd/system/${name}.service; ${s.enabled ? 'enabled' : 'disabled'}; preset: enabled)`, `     Active: ${state}`, '', ...(w.journal[name] ?? []).slice(-5)].join('\n');
}

function jlog(w, name, msg) {
  const d = new Date();
  (w.journal[name] ??= []).push(`${MONTHS[d.getMonth()].replace(/^./, (c) => c.toUpperCase())} ${String(d.getDate()).padStart(2, '0')} ${d.toTimeString().slice(0, 8)} servidor ${msg}`);
}

function startSvc(w, name) {
  const s = w.services[name];
  if (name === 'nginx') {
    const t = nginxTest(w);
    if (!t.ok) {
      s.active = false; s.failed = true;
      jlog(w, name, t.msg);
      jlog(w, name, 'systemd[1]: nginx.service: Failed with result \'exit-code\'.');
      return `Job for nginx.service failed because the control process exited with error code.\nSee "systemctl status nginx.service" and "journalctl -xeu nginx.service" for details.`;
    }
  }
  s.active = true; s.failed = false;
  jlog(w, name, `systemd[1]: Started ${name}.service - ${s.desc}.`);
  return '';
}

function resolveHost(w, h) {
  if (/^\d+\.\d+\.\d+\.\d+$/.test(h)) return h;
  if (h === 'localhost' || h === w.host) return '127.0.0.1';
  const hosts = getNode(w.fs, '/etc/hosts')?.content ?? '';
  for (const line of hosts.split('\n')) {
    const [ip, ...names] = line.replace(/#.*/, '').trim().split(/\s+/);
    if (ip && names.includes(h)) return ip;
  }
  return null;
}

function tree(node, prefix, ctx, out, counts) {
  const names = Object.keys(node.children).filter((n) => !n.startsWith('.')).sort();
  names.forEach((n, i) => {
    const c = node.children[n], lastOne = i === names.length - 1;
    out.push(`${prefix}${lastOne ? '└── ' : '├── '}${colorName(n, c)}`);
    if (c.type === 'dir') { counts.d++; if (ctx.can(c, 'r') && ctx.can(c, 'x')) tree(c, prefix + (lastOne ? '    ' : '│   '), ctx, out, counts); }
    else counts.f++;
  });
}

function walkAll(node, abs, fn) {
  fn(node, abs);
  if (node.type === 'dir') for (const [n, c] of Object.entries(node.children)) walkAll(c, abs === '/' ? `/${n}` : `${abs}/${n}`, fn);
}

function parseSize(s) {
  const m = String(s).match(/^([+-]?)(\d+)([kMG]?)$/);
  if (!m) return null;
  return { sign: m[1], bytes: Number(m[2]) * { '': 512, k: 1024, M: 1024 ** 2, G: 1024 ** 3 }[m[3]] };
}

function addUserToGroup(w, user, g) { w.groups[g] ??= []; if (!w.groups[g].includes(user)) w.groups[g].push(user); }

const MAN = {
  ls: 'ls [-l -a -h] [caminho] — lista arquivos. -l detalhes (permissões, dono, tamanho), -a mostra ocultos, -h tamanhos legíveis.',
  cd: 'cd [pasta] — entra numa pasta. "cd .." volta uma, "cd ~" ou só "cd" vai para a sua pasta pessoal, "cd -" volta para a anterior.',
  cat: 'cat arquivo... — mostra o conteúdo de arquivos.',
  grep: 'grep [-i -n -v -c -r -o] padrão [arquivos] — procura linhas que contêm o padrão. -i ignora maiúsculas, -c conta, -v inverte, -r procura em pastas.',
  chmod: 'chmod modo arquivo — muda permissões. Ex.: chmod +x script.sh, chmod 600 senhas.txt, chmod u=rw,go= arquivo. r=4 w=2 x=1; dono, grupo, outros.',
  chown: 'chown [-R] usuário[:grupo] arquivo — muda o dono. Precisa de sudo.',
  sudo: 'sudo comando — executa como root (administrador). Só funciona para quem está no grupo sudo.',
  systemctl: 'systemctl status|start|stop|restart|enable|disable serviço — controla serviços (nginx, ssh, cron).',
  journalctl: 'journalctl -u serviço [-n 20] — mostra o log de um serviço.',
  find: 'find caminho [-name "*.log"] [-type f|d] [-size +100M] [-user nome] — procura arquivos.',
  du: 'du -sh caminho... — quanto espaço cada pasta ocupa.',
  df: 'df -h — espaço livre em cada disco.',
  ps: 'ps aux — lista os processos (PID, usuário, %CPU, %MEM, comando).',
  kill: 'kill [-9] PID — encerra um processo. -9 força.',
  crontab: 'crontab -l | -e | -r — lista, edita ou apaga as tarefas agendadas. Formato: minuto hora dia mês dia-da-semana comando. Ex.: 0 2 * * * /home/aluno/backup.sh',
  useradd: 'useradd -m [-G grupo] nome — cria usuário (-m cria a pasta pessoal). Precisa de sudo.',
  usermod: 'usermod -aG grupo usuário — adiciona o usuário a um grupo.',
  sed: "sed [-i] 's/antigo/novo/g' arquivo — troca texto. -i grava no próprio arquivo.",
  tee: 'tee [-a] arquivo — grava o que recebe no arquivo e mostra na tela. Útil com sudo: echo texto | sudo tee -a /etc/hosts',
  nano: 'nano arquivo — editor de texto. Ctrl+O grava, Ctrl+X sai.',
  curl: 'curl [-I] url — acessa uma página web. Ex.: curl localhost',
  awk: "awk '{print $1}' — mostra colunas. -F define o separador.",
};

const CMDS = {
  pwd: (a, i, ctx) => ok(`${ctx.w.cwd}\n`),
  whoami: (a, i, ctx) => ok(`${ctx.user}\n`),
  hostname: (a, i, ctx) => ok(a.includes('-I') ? `${ctx.w.net.ip}\n` : `${ctx.w.host}\n`),
  date: () => ok(`${new Date().toLocaleString('pt-BR', { dateStyle: 'full', timeStyle: 'medium' })}\n`),
  uptime: () => ok(' 10:42:07 up 3 days,  2:11,  1 user,  load average: 0,08, 0,05, 0,01\n'),
  uname: (a) => ok(a.includes('-a') ? 'Linux servidor 6.8.0-45-generic #45-Ubuntu SMP x86_64 GNU/Linux\n' : 'Linux\n'),
  clear: () => ({ out: '', err: '', code: 0, clear: true }),
  true: () => ok(), false: () => fail('', 1),
  echo(a) { const n = a[0] === '-n'; const s = (n ? a.slice(1) : a).join(' '); return ok(n ? s : `${s}\n`); },
  history: (a, i, ctx) => ok(ctx.w.history.map((h, k) => `${String(k + 1).padStart(5)}  ${h}`).join('\n') + '\n'),
  help: () => ok(`Comandos: ${Object.keys(CMDS).sort().join(' ')}\nUse "man comando" para uma explicação rápida.\n`),
  man(a) { const t = MAN[a[0]]; return t ? ok(`${a[0].toUpperCase()}\n\n  ${t}\n`) : fail(a[0] ? `Nenhuma entrada de manual para ${a[0]}` : 'Qual página de manual você quer? Ex.: man chmod'); },
  which(a) { return a[0] && CMDS[a[0]] ? ok(`/usr/bin/${a[0]}\n`) : fail('', 1); },

  cd(a, i, ctx) {
    const w = ctx.w;
    let target = a[0] ?? ctx.home;
    if (target === '-') target = w.oldpwd ?? w.cwd;
    const r = ctx.find(target, 'bash: cd');
    if (r.err) return fail(r.err);
    if (r.node.type !== 'dir') return fail(`bash: cd: ${target}: Não é um diretório`);
    if (!ctx.can(r.node, 'x')) return fail(`bash: cd: ${target}: Permissão negada`);
    w.oldpwd = w.cwd; w.cwd = r.a;
    return ok();
  },

  ls(a, i, ctx) {
    const { flags, rest } = getopts(a);
    const long = flags.has('l'), all = flags.has('a'), h = flags.has('h');
    const paths = rest.length ? rest : ['.'];
    const out = [], errs = [], files = [], dirs = [];
    for (const p of paths) {
      const r = ctx.find(p, 'ls');
      if (r.err) { errs.push(`ls: não foi possível acessar '${p}': ${r.err.includes('Permissão') ? 'Permissão negada' : 'Arquivo ou diretório inexistente'}`); continue; }
      (r.node.type === 'dir' ? dirs : files).push([p, r]);
    }
    const show = (entries) => {
      if (long) for (const [n, c] of entries) {
        const sz = c.type === 'dir' ? 4096 : sizeOf(c);
        out.push(`${modeString(c)} ${c.type === 'dir' ? 2 : 1} ${c.owner.padEnd(8)} ${c.group.padEnd(8)} ${String(h ? human(sz) : sz).padStart(h ? 5 : 8)} ${fmtDate()} ${colorName(n, c)}`);
      }
      else if (entries.length) out.push(entries.map(([n, c]) => colorName(n, c)).join('  '));
    };
    if (files.length) show(files.map(([p, r]) => [p, r.node]));
    for (const [p, r] of dirs) {
      if (!ctx.can(r.node, 'r')) { errs.push(`ls: não foi possível abrir o diretório '${p}': Permissão negada`); continue; }
      const entries = Object.entries(r.node.children).filter(([n]) => all || !n.startsWith('.')).sort(([x], [y]) => x.replace(/^\./, '').localeCompare(y.replace(/^\./, '')));
      if (all) entries.unshift(['.', r.node], ['..', getNode(ctx.w.fs, dirname(r.a)) ?? r.node]);
      if (paths.length > 1) { if (out.length) out.push(''); out.push(`${p}:`); }
      if (long) out.push(`total ${Math.max(4, entries.length * 4)}`);
      show(entries);
    }
    return { out: out.length ? `${out.join('\n')}\n` : '', err: errs.join('\n'), code: errs.length ? 2 : 0 };
  },

  tree(a, i, ctx) {
    const p = a.find((x) => !x.startsWith('-')) ?? '.';
    const r = ctx.find(p, 'tree');
    if (r.err) return fail(`${p} [error opening dir]`);
    if (r.node.type !== 'dir') return ok(`${p}\n`);
    const out = [`${C.dir}${p}${C.off}`], counts = { d: 0, f: 0 };
    if (ctx.can(r.node, 'r')) tree(r.node, '', ctx, out, counts);
    return ok(`${out.join('\n')}\n\n${counts.d} diretórios, ${counts.f} arquivos\n`);
  },

  stat(a, i, ctx) {
    const r = ctx.find(a[0] ?? '', 'stat');
    if (r.err) return fail(r.err);
    return ok(`  Arquivo: ${a[0]}\n  Tamanho: ${sizeOf(r.node)}\t${r.node.type === 'dir' ? 'diretório' : 'arquivo comum'}\nAcesso: (0${(r.node.mode & 0o777).toString(8)}/${modeString(r.node)})  Uid: (${r.node.owner})  Gid: (${r.node.group})\n`);
  },

  cat(a, stdin, ctx) {
    if (!a.length) return ok(stdin);
    let out = '';
    const errs = [];
    for (const p of a) { const r = ctx.read(p, 'cat'); if (r.err) errs.push(r.err); else out += r.text; }
    return { out, err: errs.join('\n'), code: errs.length ? 1 : 0 };
  },

  head(a, stdin, ctx) { return headTail(a, stdin, ctx, 'head'); },
  tail(a, stdin, ctx) { return headTail(a, stdin, ctx, 'tail'); },

  wc(a, stdin, ctx) {
    const { flags, rest } = getopts(a);
    const count = (t) => ({ l: (t.match(/\n/g) ?? []).length, w: t.split(/\s+/).filter(Boolean).length, c: new TextEncoder().encode(t).length });
    const fmt = (n, label) => { const parts = []; if (!flags.size || flags.has('l')) parts.push(n.l); if (!flags.size || flags.has('w')) parts.push(n.w); if (!flags.size || flags.has('c')) parts.push(n.c); return `${parts.join(' ')}${label ? ` ${label}` : ''}`; };
    if (!rest.length) return ok(`${fmt(count(stdin))}\n`);
    const out = [], errs = [];
    for (const p of rest) { const r = ctx.read(p, 'wc'); if (r.err) errs.push(r.err); else out.push(fmt(count(r.text), p)); }
    return { out: out.length ? `${out.join('\n')}\n` : '', err: errs.join('\n'), code: errs.length ? 1 : 0 };
  },

  grep(a, stdin, ctx, opt) {
    const { flags, rest } = getopts(a, ['e']);
    const [pat, ...files] = rest;
    if (pat === undefined) return fail('Uso: grep [OPÇÃO]... PADRÕES [ARQUIVO]...', 2);
    let re;
    try { re = new RegExp(flags.has('F') ? pat.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : pat, flags.has('i') ? 'i' : ''); } catch { re = new RegExp(pat.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), flags.has('i') ? 'i' : ''); }
    const sources = [], errs = [];
    if (!files.length) sources.push(['', stdin]);
    for (const f of files) {
      const r = ctx.find(f, 'grep');
      if (r.err) { errs.push(r.err); continue; }
      if (r.node.type === 'dir') {
        if (!flags.has('r') && !flags.has('R')) { errs.push(`grep: ${f}: É um diretório`); continue; }
        walkAll(r.node, r.a, (n, p) => { if (n.type === 'file' && ctx.can(n, 'r') && !n.size) sources.push([f === '.' ? p.replace(`${ctx.w.cwd}/`, '') : p.replace(r.a, f.replace(/\/$/, '')), contentOf(ctx.w, n)]); });
      } else { const rd = ctx.read(f, 'grep'); if (rd.err) errs.push(rd.err); else sources.push([f, rd.text]); }
    }
    const multi = sources.length > 1 || flags.has('r');
    const out = [];
    let found = 0;
    for (const [name, text] of sources) {
      const lines = text.split('\n');
      if (lines[lines.length - 1] === '') lines.pop();
      let c = 0;
      lines.forEach((l, k) => {
        const hit = re.test(l) !== flags.has('v');
        if (!hit) return;
        c++;
        if (flags.has('c')) return;
        const pre = `${multi ? `${C.yellow}${name}${C.off}:` : ''}${flags.has('n') ? `${C.green}${k + 1}${C.off}:` : ''}`;
        if (flags.has('o')) { const m = l.match(new RegExp(re.source, `g${re.flags}`)) ?? []; m.forEach((x) => out.push(pre + x)); return; }
        out.push(pre + (opt.toTerm && !flags.has('v') ? l.replace(new RegExp(re.source, `g${re.flags}`), (m) => `${C.red}${m}${C.off}`) : l));
      });
      if (flags.has('c')) out.push(`${multi ? `${name}:` : ''}${c}`);
      found += c;
    }
    return { out: out.length ? `${out.join('\n')}\n` : '', err: errs.join('\n'), code: errs.length ? 2 : found ? 0 : 1 };
  },

  sort(a, stdin, ctx) {
    const { flags, rest } = getopts(a);
    let text = stdin;
    if (rest.length) { const r = ctx.read(rest[0], 'sort'); if (r.err) return fail(r.err); text = r.text; }
    let lines = text.split('\n'); if (lines[lines.length - 1] === '') lines.pop();
    lines.sort(flags.has('n') ? (x, y) => parseFloat(x) - parseFloat(y) : (x, y) => x.localeCompare(y));
    if (flags.has('r')) lines.reverse();
    if (flags.has('u')) lines = [...new Set(lines)];
    return ok(lines.length ? `${lines.join('\n')}\n` : '');
  },

  uniq(a, stdin) {
    const { flags } = getopts(a);
    const lines = stdin.split('\n'); if (lines[lines.length - 1] === '') lines.pop();
    const out = [];
    for (const l of lines) { const prev = out[out.length - 1]; if (prev && prev.l === l) prev.n++; else out.push({ l, n: 1 }); }
    return ok(out.length ? `${out.map((x) => (flags.has('c') ? `${String(x.n).padStart(7)} ${x.l}` : x.l)).join('\n')}\n` : '');
  },

  cut(a, stdin, ctx) {
    const { opts, rest } = getopts(a, ['d', 'f', 'c']);
    let text = stdin;
    if (rest.length) { const r = ctx.read(rest[0], 'cut'); if (r.err) return fail(r.err); text = r.text; }
    const d = opts['-d'] ?? '\t';
    const fields = String(opts['-f'] ?? '1').split(',').map(Number);
    const lines = text.split('\n'); if (lines[lines.length - 1] === '') lines.pop();
    return ok(lines.length ? `${lines.map((l) => fields.map((f) => l.split(d)[f - 1] ?? '').join(d)).join('\n')}\n` : '');
  },

  awk(a, stdin, ctx) {
    const { opts, rest } = getopts(a, ['F']);
    const [prog, f] = rest;
    const m = String(prog ?? '').match(/^\{\s*print\s+(.+?)\s*\}$/);
    if (!m) return fail("awk: este simulador entende só '{print $N}' (ex.: awk '{print $1}')", 2);
    let text = stdin;
    if (f) { const r = ctx.read(f, 'awk'); if (r.err) return fail(r.err); text = r.text; }
    const sep = opts['-F'];
    const lines = text.split('\n'); if (lines[lines.length - 1] === '') lines.pop();
    const cols = m[1].split(',').map((x) => x.trim());
    return ok(lines.length ? `${lines.map((l) => { const p = sep ? l.split(sep) : l.trim().split(/\s+/); return cols.map((c) => (c === '$0' ? l : c.startsWith('$') ? p[Number(c.slice(1)) - 1] ?? '' : c.replace(/"/g, ''))).join(' '); }).join('\n')}\n` : '');
  },

  sed(a, stdin, ctx) {
    const { flags, rest } = getopts(a);
    const [expr, ...files] = rest;
    const m = String(expr ?? '').match(/^s(.)(.*?)\1(.*?)\1([gi]*)$/);
    if (!m) return fail("sed: este simulador entende só substituição: sed 's/antigo/novo/g' arquivo", 1);
    let re;
    try { re = new RegExp(m[2], (m[4].includes('g') ? 'g' : '') + (m[4].includes('i') ? 'i' : '')); } catch { return fail(`sed: expressão inválida: ${m[2]}`); }
    const rep = (t) => t.split('\n').map((l) => l.replace(re, m[3].replace(/\\\//g, '/'))).join('\n');
    if (!files.length) return ok(rep(stdin));
    let out = '';
    for (const f of files) {
      const r = ctx.read(f, 'sed');
      if (r.err) return fail(r.err.replace('sed:', 'sed: não foi possível ler'));
      if (flags.has('i')) { const wr = ctx.write(f, rep(r.text), false, 'sed'); if (wr.err) return fail(`sed: não foi possível editar ${f}: Permissão negada`, 4); }
      else out += rep(r.text);
    }
    return ok(out);
  },

  tee(a, stdin, ctx) {
    const { flags, rest } = getopts(a);
    for (const f of rest) { const wr = ctx.write(f, stdin, flags.has('a'), 'tee'); if (wr.err) return fail(wr.err, 1, stdin); }
    return ok(stdin);
  },

  touch(a, i, ctx) {
    const errs = [];
    for (const p of a) { if (getNode(ctx.w.fs, ctx.abs(p))) continue; const wr = ctx.write(p, '', false, 'touch'); if (wr.err) errs.push(`touch: não foi possível tocar '${p}': ${wr.err.includes('inexistente') ? 'Arquivo ou diretório inexistente' : 'Permissão negada'}`); }
    return { out: '', err: errs.join('\n'), code: errs.length ? 1 : 0 };
  },

  mkdir(a, i, ctx) {
    const { flags, rest } = getopts(a);
    const errs = [];
    for (const p of rest) {
      const abs = ctx.abs(p);
      const parts = splitPath(abs);
      let cur = ctx.w.fs, path = '';
      for (let k = 0; k < parts.length; k++) {
        path += `/${parts[k]}`;
        const ex = cur.children[parts[k]];
        const isLast = k === parts.length - 1;
        if (ex) {
          if (isLast && !flags.has('p')) { errs.push(`mkdir: não foi possível criar o diretório '${p}': Arquivo existe`); break; }
          if (ex.type !== 'dir') { errs.push(`mkdir: '${p}': Não é um diretório`); break; }
          cur = ex; continue;
        }
        if (!isLast && !flags.has('p')) { errs.push(`mkdir: não foi possível criar o diretório '${p}': Arquivo ou diretório inexistente`); break; }
        if (!ctx.can(cur, 'w') || !ctx.can(cur, 'x')) { errs.push(`mkdir: não foi possível criar o diretório '${p}': Permissão negada`); break; }
        cur.children[parts[k]] = dir(ctx.user, ctx.user, ctx.user === 'root' ? 0o755 : 0o775);
        cur = cur.children[parts[k]];
      }
    }
    return { out: '', err: errs.join('\n'), code: errs.length ? 1 : 0 };
  },

  rmdir(a, i, ctx) {
    for (const p of a) {
      const r = ctx.find(p, 'rmdir');
      if (r.err) return fail(`rmdir: falhou em remover '${p}': Arquivo ou diretório inexistente`);
      if (r.node.type !== 'dir') return fail(`rmdir: falhou em remover '${p}': Não é um diretório`);
      if (Object.keys(r.node.children).length) return fail(`rmdir: falhou em remover '${p}': Diretório não vazio`);
      const parent = getNode(ctx.w.fs, dirname(r.a));
      if (!ctx.can(parent, 'w')) return fail(`rmdir: falhou em remover '${p}': Permissão negada`);
      delete parent.children[basename(r.a)];
    }
    return ok();
  },

  rm(a, i, ctx) {
    const { flags, rest } = getopts(a);
    const rec = flags.has('r') || flags.has('R'), force = flags.has('f');
    if (!rest.length) return fail('rm: falta operando');
    const errs = [];
    for (const p of rest) {
      const r = ctx.find(p, 'rm');
      if (r.err) { if (!force) errs.push(`rm: não foi possível remover '${p}': ${r.err.includes('Permissão') ? 'Permissão negada' : 'Arquivo ou diretório inexistente'}`); continue; }
      if (r.a === '/') { errs.push("rm: é perigoso operar recursivamente em '/'\nrm: use --no-preserve-root para ignorar esta proteção (aqui não, né? 😅)"); continue; }
      if (r.node.type === 'dir' && !rec) { errs.push(`rm: não foi possível remover '${p}': É um diretório`); continue; }
      const parent = getNode(ctx.w.fs, dirname(r.a));
      if (!ctx.can(parent, 'w') || !ctx.can(parent, 'x')) { errs.push(`rm: não foi possível remover '${p}': Permissão negada`); continue; }
      if (parent.mode & 0o1000 && ctx.user !== 'root' && r.node.owner !== ctx.user) { errs.push(`rm: não foi possível remover '${p}': Operação não permitida`); continue; }
      delete parent.children[basename(r.a)];
    }
    return { out: '', err: errs.join('\n'), code: errs.length ? 1 : 0 };
  },

  cp(a, i, ctx) { return copyMove(a, ctx, false); },
  mv(a, i, ctx) { return copyMove(a, ctx, true); },

  chmod(a, i, ctx) {
    const rec = a.includes('-R');
    const spec = a.find((x) => /^([0-7]{3,4}|[ugoa]*[+\-=][rwxX]*(,[ugoa]*[+\-=][rwxX]*)*)$/.test(x));
    const files = a.filter((x) => x !== spec && x !== '-R');
    if (!spec || !files.length) return fail('chmod: falta operando. Ex.: chmod +x script.sh ou chmod 644 arquivo');
    const errs = [];
    for (const p of files) {
      const r = ctx.find(p, 'chmod');
      if (r.err) { errs.push(`chmod: não foi possível acessar '${p}': Arquivo ou diretório inexistente`); continue; }
      if (ctx.user !== 'root' && r.node.owner !== ctx.user) { errs.push(`chmod: alterando as permissões de '${p}': Operação não permitida`); continue; }
      const apply = (n) => { const m = applyMode(n.mode & 0o777, spec, n.type === 'dir'); if (m !== null) n.mode = (n.mode & 0o1000) | m; };
      if (rec) walkAll(r.node, r.a, apply); else apply(r.node);
    }
    return { out: '', err: errs.join('\n'), code: errs.length ? 1 : 0 };
  },

  chown(a, i, ctx) { return chownGrp(a, ctx, 'chown'); },
  chgrp(a, i, ctx) { return chownGrp(a, ctx, 'chgrp'); },

  find(a, i, ctx) {
    const start = a[0] && !a[0].startsWith('-') ? a[0] : '.';
    const args = a[0] === start ? a.slice(1) : a;
    const crit = {};
    for (let k = 0; k < args.length; k++) crit[args[k]] = args[k + 1];
    const r = ctx.find(start, 'find');
    if (r.err) return fail(`find: '${start}': Arquivo ou diretório inexistente`);
    const out = [], errs = [];
    const nameRe = crit['-name'] ? globRe(crit['-name']) : crit['-iname'] ? new RegExp(globRe(crit['-iname']).source, 'i') : null;
    const size = crit['-size'] ? parseSize(crit['-size']) : null;
    const visit = (n, p) => {
      const nm = p === r.a ? start : basename(p);
      let hit = true;
      if (nameRe && !nameRe.test(basename(p))) hit = false;
      if (crit['-type'] && (crit['-type'] === 'd') !== (n.type === 'dir')) hit = false;
      if (crit['-user'] && n.owner !== crit['-user']) hit = false;
      if (size) { const s = sizeOf(n); if (n.type === 'dir' || (size.sign === '+' ? s <= size.bytes : size.sign === '-' ? s >= size.bytes : s !== size.bytes)) hit = false; }
      if (hit) out.push(start === '.' ? (p === r.a ? '.' : `./${p.slice(r.a.length + (r.a === '/' ? 0 : 1))}`) : p === r.a ? start : start.replace(/\/$/, '') + p.slice(r.a.length));
      void nm;
      if (n.type === 'dir') {
        if (!ctx.can(n, 'r') || !ctx.can(n, 'x')) { errs.push(`find: '${p}': Permissão negada`); return; }
        for (const [c, ch] of Object.entries(n.children)) visit(ch, p === '/' ? `/${c}` : `${p}/${c}`);
      }
    };
    visit(r.node, r.a);
    return { out: out.length ? `${out.join('\n')}\n` : '', err: errs.slice(0, 6).join('\n'), code: errs.length ? 1 : 0 };
  },

  du(a, i, ctx) {
    const { flags, opts, rest } = getopts(a, ['d']);
    const depth = opts['--max-depth'] ?? opts['-d'];
    const paths = rest.length ? rest : ['.'];
    const out = [];
    const fmt = (n, p) => `${flags.has('h') ? human(sizeOf(n)) : Math.ceil(sizeOf(n) / 1024)}\t${p}`;
    for (const p of paths) {
      const r = ctx.find(p, 'du');
      if (r.err) { out.push(`du: não foi possível acessar '${p}': Arquivo ou diretório inexistente`); continue; }
      if (depth === '1' && r.node.type === 'dir') for (const [c, ch] of Object.entries(r.node.children)) out.push(fmt(ch, `${p.replace(/\/$/, '')}/${c}`));
      out.push(fmt(r.node, p));
    }
    return ok(`${out.join('\n')}\n`);
  },

  df(a, i, ctx) {
    const used = diskUsed(ctx.w), total = ctx.w.disk.total;
    const pct = Math.round((used / total) * 100);
    const h = a.includes('-h');
    const f = (n) => (h ? human(n) : Math.round(n / 1024));
    return ok(`Sist. Arq.      Tam. Usado Disp. Uso% Montado em\n/dev/sda1       ${String(f(total)).padEnd(5)} ${String(f(used)).padEnd(5)} ${String(f(total - used)).padEnd(5)} ${pct >= 90 ? C.red : ''}${String(pct).padStart(3)}%${C.off} /\ntmpfs           ${h ? '1,9G' : '1985632'}     0 ${h ? '1,9G' : '1985632'}   0% /dev/shm\n`);
  },

  free: () => ok('               total        usada        livre    compart.  buff/cache   disponível\nMem.:          3,8Gi        1,1Gi        1,6Gi         12Mi        1,1Gi        2,5Gi\nSwap:          2,0Gi           0B        2,0Gi\n'),

  ps(a, i, ctx) {
    const rows = ctx.w.procs.map((p) => `${p.user.padEnd(9)} ${String(p.pid).padStart(6)} ${p.cpu.toFixed(1).padStart(5)} ${p.mem.toFixed(1).padStart(5)}  ${p.cmd}`);
    return ok(`USER         PID  %CPU  %MEM  COMMAND\n${rows.join('\n')}\n`);
  },
  top(a, i, ctx) {
    const rows = [...ctx.w.procs].sort((x, y) => y.cpu - x.cpu).map((p) => `${String(p.pid).padStart(6)} ${p.user.padEnd(9)} ${p.cpu.toFixed(1).padStart(5)} ${p.mem.toFixed(1).padStart(5)}  ${p.cmd}`);
    const load = ctx.w.procs.reduce((s, p) => s + p.cpu, 0);
    return ok(`top - 10:42:07 up 3 days, load average: ${(load / 50).toFixed(2)}\nTarefas: ${ctx.w.procs.length} total\n\n   PID USER       %CPU  %MEM  COMMAND\n${rows.join('\n')}\n${C.dim}(aqui o top mostra uma foto só; no Linux de verdade ele atualiza até você apertar q)${C.off}\n`);
  },

  kill(a, i, ctx) {
    const pids = a.filter((x) => /^\d+$/.test(x)).map(Number);
    if (!pids.length) return fail('kill: uso: kill [-9] PID');
    const errs = [];
    for (const pid of pids) {
      const p = ctx.w.procs.find((x) => x.pid === pid);
      if (!p) { errs.push(`bash: kill: (${pid}) - Processo inexistente`); continue; }
      if (ctx.user !== 'root' && p.user !== ctx.user) { errs.push(`bash: kill: (${pid}) - Operação não permitida`); continue; }
      if (p.pid === 1) { errs.push('bash: kill: (1) - O init não pode ser encerrado'); continue; }
      if (p.stubborn && !a.includes('-9') && !a.includes('-KILL')) { errs.push(''); p.cpu = Math.max(p.cpu, 97.5); continue; }
      ctx.w.procs = ctx.w.procs.filter((x) => x !== p);
    }
    const out = errs.filter((e) => e === '').length ? 'O processo ignorou o sinal TERM. Use kill -9 para forçar.\n' : '';
    return { out, err: errs.filter(Boolean).join('\n'), code: errs.length ? 1 : 0 };
  },
  pkill(a, i, ctx) { const name = a.filter((x) => !x.startsWith('-'))[0]; const ps = ctx.w.procs.filter((p) => p.cmd.includes(name)); return ps.length ? CMDS.kill([...a.filter((x) => x.startsWith('-')), ...ps.map((p) => String(p.pid))], '', ctx) : fail('', 1); },
  killall(a, i, ctx) { return CMDS.pkill(a, i, ctx); },

  systemctl(a, i, ctx) {
    const [act, svcRaw] = a.filter((x) => !x.startsWith('--'));
    const w = ctx.w;
    if (!act || act === 'list-units') return ok(`  UNIT              LOAD   ACTIVE   SUB     DESCRIPTION\n${Object.entries(w.services).map(([n, s]) => `  ${`${n}.service`.padEnd(17)} loaded ${(s.active ? 'active' : s.failed ? 'failed' : 'inactive').padEnd(8)} ${(s.active ? 'running' : 'dead').padEnd(7)} ${s.desc}`).join('\n')}\n`);
    const name = String(svcRaw ?? '').replace(/\.service$/, '');
    const s = w.services[name];
    if (!s) return fail(`Unit ${svcRaw ?? '?'}.service could not be found.`, 4);
    if (act === 'status') return { out: `${svcStatus(w, name)}\n`, err: '', code: s.active ? 0 : 3 };
    if (act === 'is-active') return { out: `${s.active ? 'active' : s.failed ? 'failed' : 'inactive'}\n`, err: '', code: s.active ? 0 : 3 };
    if (act === 'is-enabled') return { out: `${s.enabled ? 'enabled' : 'disabled'}\n`, err: '', code: s.enabled ? 0 : 1 };
    const deny = needRoot(ctx, `Falha ao executar ${act} ${name}.service`);
    if (deny) return deny;
    if (act === 'start' || act === 'restart' || act === 'reload') { const m = startSvc(w, name); return m ? fail(m) : ok(); }
    if (act === 'stop') { s.active = false; s.failed = false; jlog(w, name, `systemd[1]: Stopped ${name}.service.`); return ok(); }
    if (act === 'enable') { s.enabled = true; return ok(`Created symlink /etc/systemd/system/multi-user.target.wants/${name}.service → /lib/systemd/system/${name}.service.\n`); }
    if (act === 'disable') { s.enabled = false; return ok(`Removed "/etc/systemd/system/multi-user.target.wants/${name}.service".\n`); }
    return fail(`Comando desconhecido: ${act}`);
  },
  service(a, i, ctx) { return CMDS.systemctl([a[1], a[0]], i, ctx); },

  journalctl(a, i, ctx) {
    const { opts } = getopts(a, ['u', 'n']);
    const name = opts['-u']?.replace(/\.service$/, '');
    const lines = name ? ctx.w.journal[name] ?? [] : Object.values(ctx.w.journal).flat();
    const n = Number(opts['-n'] ?? 30);
    return ok(lines.length ? `${lines.slice(-n).join('\n')}\n` : '-- No entries --\n');
  },

  nginx(a, i, ctx) {
    if (a.includes('-t')) { const t = nginxTest(ctx.w); return t.ok ? { out: '', err: t.msg, code: 0 } : fail(`${t.msg}\nnginx: configuration file /etc/nginx/nginx.conf test failed`); }
    if (a.includes('-s')) { const deny = needRoot(ctx, 'nginx: [alert] kill'); if (deny) return deny; return ctx.w.services.nginx.active ? ok() : fail('nginx: [error] invalid PID number "" in "/run/nginx.pid"'); }
    return fail('nginx: use "sudo systemctl start nginx" para iniciar o serviço');
  },

  curl(a, i, ctx) {
    const url = a.find((x) => !x.startsWith('-')) ?? '';
    const host = url.replace(/^https?:\/\//, '').split(/[/:]/)[0];
    const head = a.includes('-I');
    const ip = resolveHost(ctx.w, host);
    if (!ip) return fail(`curl: (6) Could not resolve host: ${host}`, 6);
    if (ip.startsWith('127.')) {
      const r = httpLocal(ctx.w);
      if (!r.code) return fail(r.err, 7);
      if (r.log) { const n = getNode(ctx.w.fs, '/var/log/nginx/error.log'); if (n) n.content += `2026/12/08 10:42:07 [error] 612#612: *1 ${r.log}, client: 127.0.0.1, request: "GET / HTTP/1.1"\n`; }
      const status = { 200: '200 OK', 403: '403 Forbidden', 404: '404 Not Found' }[r.code];
      return ok(head ? `HTTP/1.1 ${status}\nServer: nginx/1.24.0 (Ubuntu)\nContent-Type: text/html\n` : r.body);
    }
    if (ip === '192.168.0.50') return ok(head ? 'HTTP/1.1 200 OK\nServer: Apache\n' : '<html><body><h1>Intranet</h1></body></html>\n');
    if (ip === '8.8.8.8') return fail('curl: (7) Failed to connect to 8.8.8.8 port 80: Conexão recusada', 7);
    return fail(`curl: (28) Failed to connect to ${host} port 80 after 3001 ms: Tempo esgotado`, 28);
  },

  ping(a, i, ctx) {
    const { opts, rest } = getopts(a, ['c']);
    const host = rest[0];
    if (!host) return fail('ping: uso: ping [-c N] destino');
    const ip = resolveHost(ctx.w, host);
    if (!ip) return fail(`ping: ${host}: Nome ou serviço desconhecido`, 2);
    const n = Math.min(Number(opts['-c'] ?? 4), 10);
    const up = ctx.w.net.reachable.includes(ip);
    const lines = [`PING ${host} (${ip}) 56(84) bytes of data.`];
    for (let k = 1; k <= n; k++) lines.push(up ? `64 bytes from ${ip}: icmp_seq=${k} ttl=64 time=${(0.3 + k * 0.11).toFixed(2)} ms` : `From ${ctx.w.net.ip} icmp_seq=${k} Destination Host Unreachable`);
    lines.push('', `--- ${host} ping statistics ---`, `${n} packets transmitted, ${up ? n : 0} received, ${up ? 0 : 100}% packet loss`);
    return { out: `${lines.join('\n')}\n`, err: '', code: up ? 0 : 1 };
  },

  ip(a, i, ctx) {
    const sub = a[0] ?? '';
    const n = ctx.w.net;
    if (/^(r|route)$/.test(sub)) return ok(`default via ${n.gw} dev eth0 proto dhcp\n${n.ip.replace(/\.\d+$/, '.0')}/${n.prefix} dev eth0 proto kernel scope link src ${n.ip}\n`);
    if (/^(a|addr|address)$/.test(sub) || !sub) return ok(`1: lo: <LOOPBACK,UP,LOWER_UP> mtu 65536\n    inet 127.0.0.1/8 scope host lo\n2: eth0: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500\n    link/ether 52:54:00:12:34:56 brd ff:ff:ff:ff:ff:ff\n    inet ${C.green}${n.ip}/${n.prefix}${C.off} brd ${n.ip.replace(/\.\d+$/, '.255')} scope global eth0\n`);
    return fail(`Objeto "${sub}" desconhecido, tente "ip help".`);
  },

  ss(a, i, ctx) {
    const rows = [];
    if (ctx.w.services.ssh.active) rows.push('LISTEN 0      128          0.0.0.0:22         0.0.0.0:*    users:(("sshd",pid=530))');
    if (ctx.w.services.nginx.active) rows.push('LISTEN 0      511          0.0.0.0:80         0.0.0.0:*    users:(("nginx",pid=611))');
    return ok(`State  Recv-Q Send-Q Local Address:Port  Peer Address:Port Process\n${rows.join('\n')}\n`);
  },
  netstat(a, i, ctx) { return CMDS.ss(a, i, ctx); },

  id(a, i, ctx) {
    const u = a[0] ?? ctx.user;
    if (!ctx.w.users[u]) return fail(`id: '${u}': usuário inexistente`);
    const g = groupsOf(ctx.w, u);
    return ok(`uid=${ctx.w.users[u].uid}(${u}) gid=${ctx.w.users[u].uid}(${u}) grupos=${g.map((x) => x).join(',')}\n`);
  },
  groups(a, i, ctx) { const u = a[0] ?? ctx.user; if (!ctx.w.users[u]) return fail(`groups: '${u}': usuário inexistente`); return ok(`${a[0] ? `${u} : ` : ''}${groupsOf(ctx.w, u).join(' ')}\n`); },

  useradd(a, i, ctx) {
    const deny = needRoot(ctx, 'useradd'); if (deny) return deny;
    const { flags, opts, rest } = getopts(a, ['G', 's', 'd']);
    const name = rest[0];
    if (!name || !/^[a-z_][a-z0-9_-]*$/.test(name)) return fail('useradd: nome de usuário inválido (use letras minúsculas, ex.: joana)');
    const w = ctx.w;
    if (w.users[name]) return fail(`useradd: o usuário '${name}' já existe`, 9);
    const uid = 1000 + Object.values(w.users).filter((u) => u.uid >= 1000).length;
    const home = opts['-d'] ?? `/home/${name}`;
    w.users[name] = { uid, home, shell: opts['-s'] ?? '/bin/sh' };
    w.groups[name] ??= [];
    for (const g of String(opts['-G'] ?? '').split(',').filter(Boolean)) { if (!w.groups[g]) return fail(`useradd: o grupo '${g}' não existe`, 6); addUserToGroup(w, name, g); }
    if (flags.has('m')) getNode(w.fs, '/home').children[name] = dir(name, name, 0o750, { '.bashrc': file('# ~/.bashrc\n', name, name) });
    return ok();
  },
  adduser(a, i, ctx) { const r = CMDS.useradd(['-m', '-s', '/bin/bash', ...a], i, ctx); return r.code ? r : ok(`Adicionando o usuário '${a[a.length - 1]}' ...\nCriando o diretório pessoal '/home/${a[a.length - 1]}' ...\nSenha definida (simulação).\n`); },
  userdel(a, i, ctx) {
    const deny = needRoot(ctx, 'userdel'); if (deny) return deny;
    const name = a.find((x) => !x.startsWith('-'));
    if (!ctx.w.users[name] || name === 'root') return fail(`userdel: o usuário '${name}' não existe`, 6);
    delete ctx.w.users[name];
    for (const m of Object.values(ctx.w.groups)) { const k = m.indexOf(name); if (k >= 0) m.splice(k, 1); }
    if (a.includes('-r')) delete getNode(ctx.w.fs, '/home').children[name];
    return ok();
  },
  usermod(a, i, ctx) {
    const deny = needRoot(ctx, 'usermod'); if (deny) return deny;
    const { flags, opts, rest } = getopts(a, ['G']);
    const user = rest[0];
    if (!ctx.w.users[user]) return fail(`usermod: o usuário '${user}' não existe`, 6);
    const gs = String(opts['-G'] ?? '').split(',').filter(Boolean);
    for (const g of gs) if (!ctx.w.groups[g]) return fail(`usermod: o grupo '${g}' não existe`, 6);
    if (!flags.has('a')) for (const m of Object.values(ctx.w.groups)) { const k = m.indexOf(user); if (k >= 0) m.splice(k, 1); }
    for (const g of gs) addUserToGroup(ctx.w, user, g);
    return ok(flags.has('a') ? '' : `${C.dim}(sem -a, o usuário saiu dos outros grupos extras!)${C.off}\n`);
  },
  gpasswd(a, i, ctx) { const deny = needRoot(ctx, 'gpasswd'); if (deny) return deny; if (a[0] !== '-a') return fail('gpasswd: use gpasswd -a usuário grupo'); if (!ctx.w.users[a[1]] || !ctx.w.groups[a[2]]) return fail('gpasswd: usuário ou grupo inexistente'); addUserToGroup(ctx.w, a[1], a[2]); return ok(`Adicionando usuário ${a[1]} ao grupo ${a[2]}\n`); },
  groupadd(a, i, ctx) { const deny = needRoot(ctx, 'groupadd'); if (deny) return deny; if (!a[0]) return fail('groupadd: falta o nome do grupo'); if (ctx.w.groups[a[0]]) return fail(`groupadd: o grupo '${a[0]}' já existe`, 9); ctx.w.groups[a[0]] = []; return ok(); },
  groupdel(a, i, ctx) { const deny = needRoot(ctx, 'groupdel'); if (deny) return deny; if (!ctx.w.groups[a[0]]) return fail(`groupdel: o grupo '${a[0]}' não existe`); delete ctx.w.groups[a[0]]; return ok(); },
  passwd(a, i, ctx) { const u = a[0] ?? ctx.user; if (u !== ctx.user && ctx.user !== 'root') return fail('passwd: Você não pode ver ou modificar a senha de outro usuário.'); if (!ctx.w.users[u]) return fail(`passwd: o usuário '${u}' não existe`); return ok('Nova senha: \nRedigite a nova senha: \npasswd: senha atualizada com sucesso (simulação)\n'); },

  sudo(a, stdin, ctx, opt) {
    if (!a.length) return fail('uso: sudo comando');
    if (ctx.user !== 'root' && !groupsOf(ctx.w, ctx.user).includes('sudo')) return fail(`${ctx.user} não está no arquivo sudoers.`);
    if (a[0] === '-i' || a[0] === '-s' || (a[0] === 'su' && (!a[1] || a[1] === '-'))) { ctx.w.stack.push({ user: ctx.w.user, cwd: ctx.w.cwd }); ctx.w.user = 'root'; if (a[0] !== '-s') ctx.w.cwd = '/root'; return ok(); }
    const [name, ...rest] = a;
    if (['nano', 'vi', 'vim', 'pico'].includes(name)) return CMDS.nano(rest, stdin, ctxFor(ctx.w, 'root'));
    if (/^\.{0,2}\//.test(name)) return runScript(ctx.w, name, rest, { ...opt, user: 'root' }, true);
    const fn = CMDS[name];
    if (!fn) return fail(`sudo: ${name}: comando não encontrado`);
    return fn(rest, stdin, ctxFor(ctx.w, 'root'), { ...opt, user: 'root' });
  },
  su(a, i, ctx) {
    const u = a.filter((x) => x !== '-')[0] ?? 'root';
    if (!ctx.w.users[u]) return fail(`su: o usuário ${u} não existe`);
    if (ctx.user !== 'root') return fail('su: Falha de autenticação (dica: use "sudo su -" ou "sudo -i" para virar root)');
    ctx.w.stack.push({ user: ctx.w.user, cwd: ctx.w.cwd });
    ctx.w.user = u; ctx.w.cwd = ctx.w.users[u].home;
    return ok();
  },
  exit(a, i, ctx) { const s = ctx.w.stack.pop(); if (!s) return ok('logout\n(este terminal não fecha: é um simulador 🙂)\n'); ctx.w.user = s.user; ctx.w.cwd = s.cwd; return ok('logout\n'); },
  logout(a, i, ctx) { return CMDS.exit(a, i, ctx); },

  crontab(a, stdin, ctx) {
    const { flags, opts, rest } = getopts(a, ['u']);
    let user = ctx.user;
    if (opts['-u']) { if (ctx.user !== 'root') return fail('crontab: deve ser privilegiado para usar -u'); user = opts['-u']; }
    const w = ctx.w;
    if (flags.has('l')) return w.cron[user]?.trim() ? ok(w.cron[user].endsWith('\n') ? w.cron[user] : `${w.cron[user]}\n`) : fail(`no crontab for ${user}`);
    if (flags.has('r')) { w.cron[user] = ''; return ok(); }
    if (flags.has('e')) return { out: '', err: '', code: 0, edit: { path: `/var/spool/cron/crontabs/${user}`, content: w.cron[user] || '# m h  dom mon dow   comando\n', as: ctx.user, cron: user } };
    const src = rest[0];
    if (src === '-' || (!src && stdin)) return installCron(w, user, stdin);
    if (src) { const r = ctx.read(src, 'crontab'); if (r.err) return fail(r.err); return installCron(w, user, r.text); }
    return fail('uso: crontab [-u usuário] [-l | -e | -r | arquivo]');
  },

  nano(a, i, ctx) {
    const p = a.find((x) => !x.startsWith('-'));
    if (!p) return fail('Use: nano arquivo');
    const abs = ctx.abs(p);
    const node = getNode(ctx.w.fs, abs);
    if (node?.type === 'dir') return fail(`"${p}" é um diretório`);
    if (node && !ctx.can(node, 'r')) return fail(`[ Erro ao ler ${p}: Permissão negada ]`);
    return { out: '', err: '', code: 0, edit: { path: abs, content: node ? contentOf(ctx.w, node) : '', as: ctx.user } };
  },

  tar(a, i, ctx) {
    const { flags, opts, rest } = getopts(a, ['f']);
    const out = opts['-f'];
    if (!out) return fail('tar: use tar -czf arquivo.tar.gz pastas  ou  tar -xzf arquivo.tar.gz');
    if (flags.has('x')) return ctx.read(out, 'tar').err ? fail(`tar: ${out}: Não é possível abrir: Arquivo ou diretório inexistente`) : ok();
    let total = 0;
    for (const p of rest) { const r = ctx.find(p, 'tar'); if (r.err) return fail(`tar: ${p}: Não é possível fazer stat: Arquivo ou diretório inexistente`); total += sizeOf(r.node); }
    const wr = ctx.write(out, '', false, 'tar');
    if (wr.err) return fail(`tar: ${out}: Não é possível abrir: ${wr.err.includes('inexistente') ? 'Arquivo ou diretório inexistente' : 'Permissão negada'}`, 2);
    getNode(ctx.w.fs, ctx.abs(out)).size = Math.max(120, Math.round(total * 0.4));
    return ok(flags.has('v') ? `${rest.join('\n')}\n` : '');
  },

  bash(a, i, ctx, opt) { return a[0] ? runScript(ctx.w, a[0], a.slice(1), opt, false) : ok(); },
  sh(a, i, ctx, opt) { return CMDS.bash(a, i, ctx, opt); },
  apt(a) { return a[0] === 'install' ? ok(`Lendo listas de pacotes... Pronto\n${a.slice(1).join(' ')} já é a versão mais nova (simulação: sem internet neste servidor).\n`) : ok('apt (simulado): este servidor não tem acesso à internet.\n'); },
  'apt-get'(a) { return CMDS.apt(a); },
  less(a, i, ctx) { return CMDS.cat(a, i, ctx); },
  more(a, i, ctx) { return CMDS.cat(a, i, ctx); },
};
CMDS.vi = CMDS.nano; CMDS.vim = CMDS.nano; CMDS.pico = CMDS.nano;

function installCron(w, user, text) {
  const lines = text.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  for (const l of lines) {
    const f = l.split(/\s+/);
    if (f.length < 6 || !f.slice(0, 5).every((x) => /^(\*|\d+|\*\/\d+|\d+-\d+|\d+(,\d+)+)$/.test(x))) return fail(`crontab: erro na linha "${l}": são 5 campos de horário (min hora dia mês dia-semana) e depois o comando\nerros no arquivo crontab, não foi possível instalar.`);
  }
  w.cron[user] = text.endsWith('\n') ? text : `${text}\n`;
  return ok(lines.length ? '' : 'crontab: instalando novo crontab (vazio)\n');
}

/** Grava o que foi editado no nano. */
export function saveEdit(w, edit, content) {
  if (edit.cron) { const r = installCron(w, edit.cron, content); return r.code ? { error: r.err } : { ok: true, msg: 'crontab: instalando novo crontab' }; }
  const ctx = ctxFor(w, edit.as);
  const wr = ctx.write(edit.path, content, false, 'nano');
  return wr.err ? { error: `[ Erro ao gravar ${edit.path}: Permissão negada ]` } : { ok: true, msg: `[ ${content.split('\n').length - 1} linhas gravadas ]` };
}

function headTail(a, stdin, ctx, which) {
  const { opts, rest } = getopts(a, ['n']);
  const n = Math.abs(Number(opts['-n'] ?? 10));
  let text = stdin;
  if (rest.length) { const r = ctx.read(rest[0], which); if (r.err) return fail(r.err); text = r.text; }
  const lines = text.split('\n'); if (lines[lines.length - 1] === '') lines.pop();
  const pick = which === 'head' ? lines.slice(0, n) : lines.slice(-n);
  return ok(pick.length ? `${pick.join('\n')}\n` : '');
}

function copyMove(a, ctx, move) {
  const cmd = move ? 'mv' : 'cp';
  const { flags, rest } = getopts(a);
  if (rest.length < 2) return fail(`${cmd}: falta o operando de arquivo de destino`);
  const dest = rest.pop();
  const dAbs = ctx.abs(dest);
  const dNode = getNode(ctx.w.fs, dAbs);
  if (rest.length > 1 && dNode?.type !== 'dir') return fail(`${cmd}: o destino '${dest}' não é um diretório`);
  const errs = [];
  for (const src of rest) {
    const r = ctx.find(src, cmd);
    if (r.err) { errs.push(`${cmd}: não foi possível obter estado de '${src}': Arquivo ou diretório inexistente`); continue; }
    if (r.node.type === 'dir' && !move && !flags.has('r') && !flags.has('R')) { errs.push(`cp: -r não especificado; omitindo o diretório '${src}'`); continue; }
    if (!move && !ctx.can(r.node, 'r')) { errs.push(`cp: não foi possível abrir '${src}' para leitura: Permissão negada`); continue; }
    const target = dNode?.type === 'dir' ? `${dAbs === '/' ? '' : dAbs}/${basename(r.a)}` : dAbs;
    if (target === r.a || target.startsWith(`${r.a}/`)) { errs.push(`${cmd}: não é possível ${move ? 'mover' : 'copiar'} '${src}' para dentro dele mesmo`); continue; }
    const tParent = getNode(ctx.w.fs, dirname(target));
    if (!tParent || tParent.type !== 'dir') { errs.push(`${cmd}: não foi possível criar '${dest}': Arquivo ou diretório inexistente`); continue; }
    if (!ctx.can(tParent, 'w') || !ctx.can(tParent, 'x')) { errs.push(`${cmd}: não foi possível criar '${dest}': Permissão negada`); continue; }
    const sParent = getNode(ctx.w.fs, dirname(r.a));
    if (move && !ctx.can(sParent, 'w')) { errs.push(`mv: não foi possível mover '${src}': Permissão negada`); continue; }
    const copy = JSON.parse(JSON.stringify(r.node));
    if (!move) walkAll(copy, '', (n) => { n.owner = ctx.user; n.group = ctx.user === 'root' ? 'root' : ctx.user; });
    tParent.children[basename(target)] = copy;
    if (move) delete sParent.children[basename(r.a)];
  }
  return { out: '', err: errs.join('\n'), code: errs.length ? 1 : 0 };
}

function chownGrp(a, ctx, cmd) {
  const { flags, rest } = getopts(a);
  const [spec, ...files] = rest;
  if (!spec || !files.length) return fail(`${cmd}: falta operando. Ex.: sudo ${cmd === 'chown' ? 'chown -R www-data:www-data /srv/site' : 'chgrp financeiro pasta'}`);
  let [u, g] = cmd === 'chown' ? spec.split(':') : [null, spec];
  if (u && !ctx.w.users[u]) return fail(`${cmd}: usuário inválido: '${spec}'`);
  if (g && !ctx.w.groups[g] && !ctx.w.users[g]) return fail(`${cmd}: grupo inválido: '${spec}'`);
  const errs = [];
  for (const p of files) {
    const r = ctx.find(p, cmd);
    if (r.err) { errs.push(`${cmd}: não foi possível acessar '${p}': Arquivo ou diretório inexistente`); continue; }
    if (ctx.user !== 'root' && (u || r.node.owner !== ctx.user || !groupsOf(ctx.w, ctx.user).includes(g))) { errs.push(`${cmd}: alterando o dono de '${p}': Operação não permitida`); continue; }
    const apply = (n) => { if (u) n.owner = u; if (g) n.group = g; };
    if (flags.has('R')) walkAll(r.node, r.a, apply); else apply(r.node);
  }
  return { out: '', err: errs.join('\n'), code: errs.length ? 1 : 0 };
}

export { nginxTest, diskUsed, resolveHost, contentOf, NGINX_OK, MAN };
export const commandNames = () => Object.keys(CMDS).sort();
