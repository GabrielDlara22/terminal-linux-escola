import { test } from 'node:test';
import assert from 'node:assert/strict';
import { baseWorld } from '../src/core/world.js';
import { runLine, tokenize, saveEdit } from '../src/core/shell.js';
import { applyMode, resolvePath } from '../src/core/fs.js';

const plain = (s) => s.replace(/\x1b\[[0-9;]*m/g, '');
const sh = () => { const w = baseWorld(); return { w, $: (l) => plain(runLine(w, l).out) }; };

test('caminhos e permissões em texto', () => {
  assert.equal(resolvePath('/home/aluno', '../..'), '/');
  assert.equal(resolvePath('/home/aluno', '~/docs', '/home/aluno'), '/home/aluno/docs');
  assert.equal(applyMode(0o644, '+x'), 0o755);
  assert.equal(applyMode(0o777, 'go-w'), 0o755);
  assert.equal(applyMode(0o644, 'u=rw,go='), 0o600);
  assert.equal(applyMode(0o644, '750'), 0o750);
});

test('aspas, pipes e redirecionamento', () => {
  assert.deepEqual(tokenize('echo "a b" c').map((t) => t.w), ['echo', 'a b', 'c']);
  const { $ } = sh();
  $('echo um > f.txt; echo dois >> f.txt');
  assert.equal($('cat f.txt'), 'um\ndois\n');
  assert.equal($('cat f.txt | wc -l'), '2\n');
  assert.equal($("echo 'sem $HOME'"), 'sem $HOME\n');
  assert.equal($('echo $USER'), 'aluno\n');
  assert.equal($('false && echo nao'), '');
  assert.equal($('false || echo sim'), 'sim\n');
});

test('permissões valem de verdade', () => {
  const { $ } = sh();
  assert.match($('cat /etc/shadow'), /Permissão negada/);
  assert.match($('sudo cat /etc/shadow'), /root:/);
  assert.match($('echo x > /etc/teste'), /Permissão negada/);
  assert.match($('sudo echo x > /etc/teste'), /Permissão negada/, 'o redirecionamento é feito pelo shell do usuário');
  assert.equal($('echo x | sudo tee /etc/teste'), 'x\n');
  $('chmod -x backup.sh');
  assert.match($('./backup.sh'), /Permissão negada/);
  assert.match($('bash backup.sh'), /Backup concluído/, 'bash script.sh só precisa de leitura');
});

test('sudo só para quem está no grupo sudo; useradd e su', () => {
  const { w, $ } = sh();
  $('sudo useradd -m -G financeiro carla');
  assert.match($('id carla'), /financeiro/);
  w.user = 'carla'; w.cwd = '/home/carla';
  assert.match($('sudo ls'), /não está no arquivo sudoers/);
  assert.match($('ls /home/aluno'), /backup\.sh/);
});

test('nginx: config quebrada faz o restart falhar e aparecer no journal', () => {
  const { w, $ } = sh();
  $("sudo sed -i 's/listen 80;/listen 80/' /etc/nginx/nginx.conf");
  assert.match($('nginx -t'), /not terminated/);
  assert.match($('sudo systemctl restart nginx'), /failed/);
  assert.equal(w.services.nginx.active, false);
  assert.match($('journalctl -u nginx'), /not terminated/);
  assert.match($('curl localhost'), /Conexão recusada/);
  assert.match($('systemctl restart nginx'), /sudo/);
});

test('editor (nano) e crontab', () => {
  const { w, $ } = sh();
  const r = runLine(w, 'nano notas.txt');
  assert.equal(r.edit.path, '/home/aluno/notas.txt');
  assert.ok(saveEdit(w, r.edit, 'linha 1\n').ok);
  assert.equal($('cat notas.txt'), 'linha 1\n');
  const c = runLine(w, 'crontab -e');
  assert.ok(c.edit.cron);
  assert.ok(saveEdit(w, c.edit, 'isso não é cron\n').error);
  assert.ok(saveEdit(w, c.edit, '30 1 * * 1-5 /home/aluno/backup.sh\n').ok);
  assert.match($('crontab -l'), /30 1/);
});

test('globs, find, grep -r e comando desconhecido', () => {
  const { $ } = sh();
  $('touch a.log b.log c.txt');
  assert.equal($('ls *.log'), 'a.log  b.log\n');
  assert.match($('find /home -name "*.md"'), /notas\.md/);
  assert.match($('grep -r toner .'), /documentos\/notas\.md/);
  assert.match($('ifconfig'), /comando não encontrado[\s\S]*ip a/);
  assert.match($('rm -rf /'), /perigoso/);
});
