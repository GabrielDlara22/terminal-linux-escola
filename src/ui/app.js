// Interface do Terminal Linux Escola: terminal com histórico e Tab, editor nano, desafios e colinha.
import { runLine, saveEdit, MAN, commandNames, groupsOf } from '../core/shell.js';
import { getNode, resolvePath, dirname, basename } from '../core/fs.js';
import { CHALLENGES, buildWorld, progress } from '../core/challenges.js';
import { baseWorld } from '../core/world.js';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const STORE = 'terminal-linux-escola.v1';

const S = { current: 'navegar', saves: {}, done: {}, hints: {}, screens: {} };
let W = null;
let hi = -1, draft = '', edit = null, nanoDirty = false, lastTab = 0;

function load() {
  try { Object.assign(S, JSON.parse(localStorage.getItem(STORE)) ?? {}); } catch { /* começa do zero */ }
  W = S.saves[S.current] ?? fresh(S.current);
}
let saveTimer;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    S.saves[S.current] = W;
    S.screens[S.current] = $('#out').innerHTML.slice(-60000);
    try { localStorage.setItem(STORE, JSON.stringify(S)); } catch { /* sem espaço */ }
  }, 200);
}
const challenge = () => CHALLENGES.find((c) => c.id === S.current) ?? null;
const fresh = (id) => { const c = CHALLENGES.find((x) => x.id === id); return c ? buildWorld(c) : baseWorld(); };

// ------------------------------------------------------------------ saída com cores ANSI
const ANSI = { 1: 'a-b', 2: 'a-dim', 31: 'a-red', 32: 'a-green', 33: 'a-yellow', 34: 'a-blue' };
function ansi(text) {
  let html = '', open = false;
  for (const part of esc(text).split(/(\x1b\[[0-9;]*m)/)) {
    const m = part.match(/^\x1b\[([0-9;]*)m$/);
    if (!m) { html += part; continue; }
    if (open) { html += '</span>'; open = false; }
    const cls = m[1].split(';').map((c) => ANSI[c]).filter(Boolean).join(' ');
    if (cls) { html += `<span class="${cls}">`; open = true; }
  }
  return open ? `${html}</span>` : html;
}

function promptHtml() {
  const home = W.users[W.user]?.home ?? '/';
  const path = W.cwd === home ? '~' : W.cwd.startsWith(`${home}/`) ? `~${W.cwd.slice(home.length)}` : W.cwd;
  const root = W.user === 'root';
  $('#title').textContent = `${W.user}@${W.host}: ${path}`;
  return `<span class="${root ? 'pr' : 'pu'}">${esc(W.user)}@${esc(W.host)}</span>:<span class="pp">${esc(path)}</span>${root ? '#' : '$'} `;
}
function renderPrompt() { $('#prompt').innerHTML = promptHtml(); }
function print(html) { $('#out').insertAdjacentHTML('beforeend', html); scroll(); }
function scroll() { const s = $('#screen'); s.scrollTop = s.scrollHeight; }

function welcome() {
  const c = challenge();
  print(ansi(`Ubuntu 24.04 LTS (simulado) — servidor\n\n * Você entrou como \x1b[1;32maluno\x1b[0m. Digite \x1b[1;33mhelp\x1b[0m para ver os comandos ou \x1b[1;33mman comando\x1b[0m.\n${c ? ` * Desafio: \x1b[1;34m${c.title}\x1b[0m — o objetivo está à esquerda.\n` : ' * Modo livre: o servidor é todo seu.\n'}\n`));
}

// ------------------------------------------------------------------ executar
function execute(line) {
  print(`<div class="cmdline">${promptHtml()}${esc(line)}</div>`);
  const r = runLine(W, line);
  if (r.clear) $('#out').innerHTML = '';
  if (r.out) print(ansi(r.out));
  if (r.edit) openNano(r.edit);
  renderPrompt();
  afterChange();
}

function afterChange() { renderMission(); save(); }

// ------------------------------------------------------------------ Tab: completa comando ou caminho
function complete(input) {
  const v = input.value.slice(0, input.selectionStart);
  const words = v.split(/\s+/);
  const word = words[words.length - 1];
  const first = words.length === 1 || (words.length === 2 && words[0] === 'sudo');
  let cands;
  if (first && !word.includes('/')) cands = commandNames().filter((c) => c.startsWith(word)).map((c) => ({ text: c, tail: ' ' }));
  else {
    const home = W.users[W.user]?.home ?? '/';
    const base = word.includes('/') ? word.slice(0, word.lastIndexOf('/') + 1) : '';
    const abs = resolvePath(W.cwd, base || '.', home);
    const d = getNode(W.fs, abs);
    const pre = word.slice(base.length);
    cands = d?.type === 'dir' ? Object.entries(d.children).filter(([n]) => n.startsWith(pre) && (pre.startsWith('.') || !n.startsWith('.'))).map(([n, c]) => ({ text: base + n, tail: c.type === 'dir' ? '/' : ' ' })) : [];
  }
  if (!cands.length) return;
  if (cands.length === 1) {
    input.value = v.slice(0, v.length - word.length) + cands[0].text + cands[0].tail + input.value.slice(input.selectionStart);
    return;
  }
  let common = cands[0].text;
  for (const c of cands) while (!c.text.startsWith(common)) common = common.slice(0, -1);
  if (common.length > word.length) input.value = v.slice(0, v.length - word.length) + common + input.value.slice(input.selectionStart);
  else if (performance.now() - lastTab < 600) { print(`<div class="cmdline">${promptHtml()}${esc(input.value)}</div>${esc(cands.map((c) => basename(c.text.replace(/\/$/, '')) + (c.tail === '/' ? '/' : '')).join('  '))}\n`); }
  lastTab = performance.now();
}

// ------------------------------------------------------------------ nano
function openNano(e) {
  edit = e; nanoDirty = false;
  $('#nano').hidden = false;
  $('#nanoFile').textContent = e.cron ? `crontab de ${e.cron}` : e.path;
  $('#nanoMod').textContent = '';
  $('#nanoMsg').textContent = getNode(W.fs, e.path) || e.cron ? '' : '[ Arquivo novo ]';
  $('#nanoText').value = e.content;
  $('#nanoText').focus();
}
function nanoSave() {
  const r = saveEdit(W, edit, $('#nanoText').value);
  $('#nanoMsg').textContent = r.error ?? r.msg;
  if (r.ok) { nanoDirty = false; $('#nanoMod').textContent = ''; afterChange(); }
  return !!r.ok;
}
function nanoExit() {
  if (nanoDirty && confirm('Salvar as alterações antes de sair? (OK = sim, Cancelar = descartar)')) { if (!nanoSave()) return; }
  $('#nano').hidden = true;
  if (edit?.cron && !nanoDirty) print(ansi('crontab: instalando novo crontab\n'));
  edit = null;
  $('#cmd').focus();
}

// ------------------------------------------------------------------ desafios
function renderMission() {
  const box = $('#mission');
  const c = challenge();
  const count = () => { $('#doneCount').textContent = `${Object.keys(S.done).length}/${CHALLENGES.length}`; };
  count();
  if (!c) {
    box.innerHTML = `<span class="lvl">Modo livre</span><h2>🧪 Servidor de testes</h2><p class="story">Explore à vontade. Ideias: crie usuários e grupos, monte uma pasta de equipe com permissões, quebre e conserte o nginx, agende tarefas no cron.</p><div class="row"><button class="btn small" data-act="list">Ver desafios</button><button class="btn small" data-mact="reset">↺ Servidor novo</button></div>`;
    return;
  }
  const p = progress(c, W), all = p.every(Boolean);
  const newly = all && !S.done[c.id];
  if (all) { S.done[c.id] = true; count(); }
  const idx = CHALLENGES.indexOf(c), next = CHALLENGES[idx + 1];
  const shown = S.hints[c.id] ?? 0;
  const code = (s) => esc(s).replace(/(sudo [^,.]+|[a-z]+ -[a-zA-Z]+[^,.]*|crontab -[a-z]|chmod [^ ]+ [^ ,.]+)/g, (m) => `<code>${m}</code>`);
  box.innerHTML = `<span class="lvl">Desafio ${idx + 1} de ${CHALLENGES.length} · ${esc(c.level)}</span><h2>${esc(c.title)}</h2><p class="story">${esc(c.story)}</p>
    <ul class="goals">${c.goals.map((g, i) => `<li class="${p[i] ? 'done' : ''}"><span>${p[i] ? '✅' : '⬜'}</span><span>${esc(g.text)}</span></li>`).join('')}</ul>
    ${all ? `<div class="win-box">🎉 Chamado resolvido!${next ? '' : ' Você terminou todos os desafios. 🐧'}</div>` : ''}
    <div class="row">${all && next ? '<button class="btn small primary" data-mact="next">Próximo desafio →</button>' : ''}${!all && shown < c.hints.length ? `<button class="btn small" data-mact="hint">💡 Dica (${shown}/${c.hints.length})</button>` : ''}<button class="btn small" data-mact="reset">↺ Recomeçar</button></div>
    ${c.hints.slice(0, shown).map((h) => `<div class="hint">💡 ${code(h)}</div>`).join('')}
    <details ${all ? 'open' : ''}><summary>O que você aprende aqui</summary><p>${esc(c.teach)}</p></details>`;
  if (newly) toast(`🎉 Desafio "${c.title}" resolvido!`);
  renderQuick();
}

function renderQuick() {
  const c = challenge();
  const base = ['ls -la', 'pwd', 'cd ~', 'clear'];
  const by = { navegar: ['ls -a', 'cat'], organizar: ['ls ~/downloads', 'mkdir', 'mv'], permissoes: ['ls -l', 'chmod'], dono: ['curl localhost', 'ls -l /srv/site'], usuarios: ['groups joana', 'ls -l /srv'], logs: ['grep -c ERROR /var/log/app/app.log', 'head /var/log/auth.log'], servico: ['systemctl status nginx', 'nginx -t'], disco: ['df -h', 'sudo du -sh /var/log/*'], processo: ['top', 'crontab -l'], cron: ['crontab -l', 'crontab -e'], hosts: ['cat /etc/hosts', 'ping -c 2 intranet'], final: ['systemctl status nginx', 'curl localhost', 'sudo tail /var/log/nginx/error.log'] };
  $('#quick').innerHTML = [...(by[c?.id] ?? []), ...base].map((x) => `<button data-q="${esc(x)}">${esc(x)}</button>`).join('');
}

function open(id) {
  S.saves[S.current] = W;
  S.screens[S.current] = $('#out').innerHTML.slice(-60000);
  S.current = id;
  W = S.saves[id] ?? fresh(id);
  $('#out').innerHTML = S.screens[id] ?? '';
  if (!S.screens[id]) welcome();
  hi = -1;
  renderPrompt(); renderMission(); save();
  $('#cmd').focus();
}

// ------------------------------------------------------------------ utilidades
let toastTimer;
function toast(msg, ms = 3200) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), ms); }

function bind() {
  const cmd = $('#cmd');
  cmd.addEventListener('keydown', (e) => {
    const h = W.history;
    if (e.key === 'Enter') { const line = cmd.value; cmd.value = ''; hi = -1; execute(line); return; }
    if (e.key === 'Tab') { e.preventDefault(); complete(cmd); return; }
    if (e.key === 'ArrowUp') { e.preventDefault(); if (!h.length) return; if (hi < 0) { draft = cmd.value; hi = h.length; } hi = Math.max(0, hi - 1); cmd.value = h[hi]; return; }
    if (e.key === 'ArrowDown') { e.preventDefault(); if (hi < 0) return; hi++; if (hi >= h.length) { hi = -1; cmd.value = draft; } else cmd.value = h[hi]; return; }
    if (e.ctrlKey && e.key.toLowerCase() === 'l') { e.preventDefault(); $('#out').innerHTML = ''; return; }
    if (e.ctrlKey && e.key.toLowerCase() === 'c' && !window.getSelection().toString()) { e.preventDefault(); print(`<div class="cmdline">${promptHtml()}${esc(cmd.value)}^C</div>`); cmd.value = ''; }
  });
  $('#screen').addEventListener('click', () => { if (!window.getSelection().toString()) cmd.focus(); });
  const nano = $('#nanoText');
  nano.addEventListener('input', () => { nanoDirty = true; $('#nanoMod').textContent = 'Modificado'; $('#nanoMsg').textContent = ''; });
  nano.addEventListener('keydown', (e) => {
    if (e.ctrlKey && e.key.toLowerCase() === 'o') { e.preventDefault(); nanoSave(); }
    if (e.ctrlKey && e.key.toLowerCase() === 'x') { e.preventDefault(); nanoExit(); }
    if (e.key === 'Tab') { e.preventDefault(); const s = nano.selectionStart; nano.setRangeText('    ', s, nano.selectionEnd, 'end'); nanoDirty = true; }
  });
  document.querySelector('.nano-keys').addEventListener('click', (e) => { const a = e.target.closest('[data-nano]')?.dataset.nano; if (a === 'save') nanoSave(); if (a === 'exit') nanoExit(); });
  $('#quick').addEventListener('click', (e) => { const q = e.target.closest('[data-q]')?.dataset.q; if (!q) return; if (/^(cat|mkdir|mv|chmod)$/.test(q)) { cmd.value = `${q} `; cmd.focus(); } else execute(q); });
  $('#mission').addEventListener('click', (e) => {
    const a = e.target.closest('[data-mact]')?.dataset.mact;
    const c = challenge();
    if (a === 'hint') { S.hints[c.id] = (S.hints[c.id] ?? 0) + 1; renderMission(); save(); }
    if (a === 'next') open(CHALLENGES[CHALLENGES.indexOf(c) + 1].id);
    if (a === 'reset' && confirm(c ? 'Recomeçar o desafio com o servidor do jeito inicial?' : 'Apagar tudo e começar com um servidor novo?')) { W = fresh(S.current); $('#out').innerHTML = ''; welcome(); renderPrompt(); afterChange(); }
  });
  document.addEventListener('click', (e) => {
    const a = e.target.closest('[data-act]')?.dataset.act;
    if (a === 'list') { $('#list').innerHTML = CHALLENGES.map((c, i) => `<button class="mcard ${S.done[c.id] ? 'done' : ''}" data-open="${c.id}"><span class="lvl">${i + 1}. ${esc(c.level)}</span><b>${esc(c.title)}</b><small>${esc(c.story.slice(0, 120))}…</small></button>`).join(''); $('#listDlg').showModal(); }
    if (a === 'free') open('livre');
    if (a === 'cheat') { $('#cheat').innerHTML = Object.entries(MAN).map(([k, v]) => `<div><b>${esc(k)}</b> — ${esc(v.replace(/^[^—]*— /, ''))}</div>`).join(''); $('#cheatDlg').showModal(); }
    if (a === 'help') $('#helpDlg').showModal();
  });
  $('#list').addEventListener('click', (e) => { const b = e.target.closest('[data-open]'); if (b) { $('#listDlg').close(); open(b.dataset.open); } });
  for (const d of document.querySelectorAll('dialog')) d.addEventListener('click', (e) => { if (e.target === d || e.target.closest('[data-close]')) d.close(); });
}

load();
bind();
$('#out').innerHTML = S.screens[S.current] ?? '';
if (!S.screens[S.current]) welcome();
renderPrompt();
renderMission();
$('#cmd').focus();
export { groupsOf, dirname };
