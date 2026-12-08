// O "servidor" do simulador: arquivos, usuários, serviços, processos e logs iniciais.
import { dir, file } from './fs.js';

export const NGINX_OK = `# Configuração do site da empresa
server {
    listen 80;
    server_name localhost;
    root /srv/site;
    index index.html;
}
`;

export const SITE = `<!DOCTYPE html>
<html><head><title>Empresa Exemplo</title></head>
<body><h1>Bem-vindo à Empresa Exemplo</h1><p>Site interno funcionando.</p></body></html>
`;

function appLog() {
  const lines = [];
  const msgs = ['INFO Requisição atendida em 12ms', 'INFO Usuário fez login', 'WARN Resposta lenta do banco (850ms)', 'ERROR Falha ao conectar no banco: timeout', 'INFO Cache atualizado', 'ERROR Arquivo de configuração não encontrado: /etc/app/extra.yml'];
  let n = 0;
  for (let i = 0; i < 180; i++) {
    const m = msgs[(i * 7 + (i % 5)) % msgs.length];
    if (m.startsWith('ERROR')) n++;
    lines.push(`2026-12-0${1 + (i % 7)} ${String(8 + (i % 10)).padStart(2, '0')}:${String((i * 13) % 60).padStart(2, '0')}:${String((i * 31) % 60).padStart(2, '0')} ${m}`);
  }
  return { text: `${lines.join('\n')}\n`, errors: n };
}
export const APP_LOG = appLog();

function authLog() {
  const lines = [];
  const bad = ['45.155.205.233', '45.155.205.233', '103.99.0.17', '45.155.205.233', '185.220.101.4', '45.155.205.233', '103.99.0.17'];
  for (let i = 0; i < 42; i++) {
    const t = `Dec  7 ${String(1 + (i % 23)).padStart(2, '0')}:${String((i * 17) % 60).padStart(2, '0')}:0${i % 10}`;
    if (i % 3 === 0) lines.push(`${t} servidor sshd[${1200 + i}]: Accepted password for aluno from 192.168.0.15 port ${50000 + i} ssh2`);
    else lines.push(`${t} servidor sshd[${1200 + i}]: Failed password for ${i % 2 ? 'root' : 'admin'} from ${bad[i % bad.length]} port ${40000 + i} ssh2`);
  }
  return `${lines.join('\n')}\n`;
}
export const AUTH_LOG = authLog();

export const BACKUP_SH = `#!/bin/bash
# Faz backup da pasta documentos
mkdir -p /home/aluno/backup
tar -czf /home/aluno/backup/documentos.tar.gz /home/aluno/documentos
echo "Backup concluído: /home/aluno/backup/documentos.tar.gz"
`;

export function baseWorld() {
  const fs = dir('root', 'root', 0o755, {
    bin: dir(), boot: dir(), dev: dir(), opt: dir(), proc: dir(), usr: dir('root', 'root', 0o755, { bin: dir(), share: dir() }),
    etc: dir('root', 'root', 0o755, {
      hostname: file('servidor\n'),
      hosts: file('127.0.0.1\tlocalhost\n127.0.1.1\tservidor\n'),
      passwd: file('', 'root', 'root', 0o644, { virtual: 'passwd' }),
      group: file('', 'root', 'root', 0o644, { virtual: 'group' }),
      shadow: file('root:*:19700:0:99999:7:::\naluno:$y$j9T$...:19700:0:99999:7:::\n', 'root', 'shadow', 0o640),
      'os-release': file('PRETTY_NAME="Ubuntu 24.04 LTS (simulado)"\nNAME="Ubuntu"\nVERSION_ID="24.04"\n'),
      nginx: dir('root', 'root', 0o755, { 'nginx.conf': file(NGINX_OK) }),
    }),
    home: dir('root', 'root', 0o755, {
      aluno: dir('aluno', 'aluno', 0o755, {
        '.bashrc': file('# ~/.bashrc\nalias ll="ls -la"\n', 'aluno', 'aluno'),
        documentos: dir('aluno', 'aluno', 0o755, {
          'relatorio.txt': file('Relatório mensal\nVendas: 1.240\nChamados abertos: 37\n', 'aluno', 'aluno'),
          'notas.md': file('# Notas\n- trocar toner da impressora\n- renovar certificado do site\n', 'aluno', 'aluno'),
        }),
        downloads: dir('aluno', 'aluno', 0o755, {}),
        'backup.sh': file(BACKUP_SH, 'aluno', 'aluno', 0o755),
      }),
    }),
    root: dir('root', 'root', 0o700, { '.bashrc': file('# root\n') }),
    srv: dir('root', 'root', 0o755, { site: dir('www-data', 'www-data', 0o755, { 'index.html': file(SITE, 'www-data', 'www-data', 0o644) }) }),
    tmp: dir('root', 'root', 0o777, {}),
    var: dir('root', 'root', 0o755, {
      log: dir('root', 'root', 0o755, {
        syslog: file('Dec  8 08:00:01 servidor systemd[1]: Started Daily apt download activities.\nDec  8 08:00:03 servidor CRON[811]: (root) CMD (run-parts /etc/cron.hourly)\n', 'root', 'adm', 0o640),
        'auth.log': file(AUTH_LOG, 'root', 'adm', 0o640),
        nginx: dir('root', 'adm', 0o755, { 'access.log': file('192.168.0.15 - - [08/Dec/2026:09:12:01] "GET / HTTP/1.1" 200 214\n', 'www-data', 'adm', 0o640), 'error.log': file('', 'www-data', 'adm', 0o640) }),
        app: dir('root', 'root', 0o755, { 'app.log': file(APP_LOG.text, 'root', 'root', 0o644) }),
      }),
    }),
  });
  return {
    host: 'servidor',
    user: 'aluno', cwd: '/home/aluno', stack: [],
    users: { root: { uid: 0, home: '/root', shell: '/bin/bash' }, aluno: { uid: 1000, home: '/home/aluno', shell: '/bin/bash' }, 'www-data': { uid: 33, home: '/var/www', shell: '/usr/sbin/nologin' } },
    groups: { root: [], adm: ['aluno'], sudo: ['aluno'], shadow: [], aluno: [], 'www-data': [], financeiro: [] },
    fs,
    services: {
      nginx: { active: true, enabled: true, desc: 'A high performance web server and a reverse proxy server' },
      ssh: { active: true, enabled: true, desc: 'OpenBSD Secure Shell server' },
      cron: { active: true, enabled: true, desc: 'Regular background program processing daemon' },
    },
    journal: { nginx: ['Dec 08 08:00:02 servidor systemd[1]: Started nginx.service - A high performance web server.'], ssh: [], cron: [] },
    procs: [
      { pid: 1, user: 'root', cpu: 0.0, mem: 0.3, cmd: '/sbin/init' },
      { pid: 412, user: 'root', cpu: 0.0, mem: 0.2, cmd: '/usr/sbin/cron -f' },
      { pid: 530, user: 'root', cpu: 0.0, mem: 0.4, cmd: 'sshd: /usr/sbin/sshd -D' },
      { pid: 611, user: 'root', cpu: 0.0, mem: 0.3, cmd: 'nginx: master process /usr/sbin/nginx' },
      { pid: 612, user: 'www-data', cpu: 0.1, mem: 0.5, cmd: 'nginx: worker process' },
      { pid: 1337, user: 'aluno', cpu: 0.0, mem: 0.2, cmd: '-bash' },
    ],
    nextPid: 2000,
    cron: { aluno: '', root: '' },
    disk: { total: 20 * 1024 ** 3, base: 9.8 * 1024 ** 3 },
    net: { ip: '192.168.0.20', prefix: 24, gw: '192.168.0.1', reachable: ['192.168.0.1', '192.168.0.50', '8.8.8.8', '127.0.0.1', '127.0.1.1'] },
    history: [],
  };
}
