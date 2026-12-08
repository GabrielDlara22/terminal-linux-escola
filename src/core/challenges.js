// Desafios: cada um prepara o servidor (às vezes quebrado), diz o objetivo e confere sozinho.
// solution: comandos que resolvem (os testes rodam isso). Passos de editor usam { edit, content }.
import { baseWorld, APP_LOG, SITE } from './world.js';
import { dir, file, getNode } from './fs.js';
import { groupsOf, httpLocal, nginxTest, diskUsed, resolveHost } from './shell.js';

const node = (w, p) => getNode(w.fs, p);
const text = (w, p) => node(w, p)?.content?.trim() ?? null;
const mode = (w, p) => (node(w, p) ? node(w, p).mode & 0o777 : null);

export const CHALLENGES = [
  {
    id: 'navegar', title: 'Onde estou?', level: 'Básico',
    story: 'O antigo administrador deixou um código de acesso num arquivo chamado segredo.txt, escondido em algum lugar da sua pasta documentos. Ache o código e grave-o num arquivo novo: ~/resposta.txt.',
    teach: 'pwd mostra onde você está, ls lista, cd entra em pastas e cat mostra o conteúdo. Arquivos e pastas que começam com ponto ficam ocultos: use ls -a para vê-los. Para gravar um texto num arquivo: echo "texto" > arquivo.',
    setup(w) { node(w, '/home/aluno/documentos').children['.antigos'] = dir('aluno', 'aluno', 0o755, { 'segredo.txt': file('Código de acesso: LINUX-4271\n', 'aluno', 'aluno') }); },
    goals: [{ text: 'O arquivo ~/resposta.txt contém o código LINUX-4271', check: (w) => /LINUX-4271/.test(text(w, '/home/aluno/resposta.txt') ?? '') }],
    hints: ['cd documentos e depois ls -a: viu a pasta .antigos?', 'cat .antigos/segredo.txt mostra o código.', 'echo "LINUX-4271" > ~/resposta.txt'],
    solution: ['cd documentos', 'ls -a', 'cat .antigos/segredo.txt', 'echo LINUX-4271 > ~/resposta.txt'],
  },
  {
    id: 'organizar', title: 'Arrumando a bagunça', level: 'Básico',
    story: 'A pasta downloads virou um caos. Crie ~/relatorios e ~/fotos, mova os PDFs para relatorios e as imagens .jpg para fotos, e apague os arquivos temporários (.tmp).',
    teach: 'mkdir cria pastas, mv move (e renomeia), rm apaga. O asterisco (*) é um coringa: *.pdf significa "todos os arquivos que terminam com .pdf". Cuidado: no Linux não tem lixeira no rm.',
    setup(w) {
      const d = node(w, '/home/aluno/downloads').children;
      for (const n of ['relatorio-jan.pdf', 'relatorio-fev.pdf', 'relatorio-mar.pdf']) d[n] = file('%PDF-1.7 ...\n', 'aluno', 'aluno');
      for (const n of ['foto-evento.jpg', 'foto-equipe.jpg']) d[n] = file('JPEG\n', 'aluno', 'aluno');
      for (const n of ['setup.tmp', 'cache.tmp']) d[n] = file('temp\n', 'aluno', 'aluno');
      d['contrato.docx'] = file('DOCX\n', 'aluno', 'aluno');
    },
    goals: [
      { text: 'Os 3 PDFs estão em ~/relatorios', check: (w) => ['jan', 'fev', 'mar'].every((m) => node(w, `/home/aluno/relatorios/relatorio-${m}.pdf`)) },
      { text: 'As 2 fotos estão em ~/fotos', check: (w) => ['evento', 'equipe'].every((m) => node(w, `/home/aluno/fotos/foto-${m}.jpg`)) },
      { text: 'Nenhum .tmp sobrou em downloads, e o contrato.docx continua lá', check: (w) => { const d = node(w, '/home/aluno/downloads'); return !!d && !Object.keys(d.children).some((n) => n.endsWith('.tmp')) && !!d.children['contrato.docx']; } },
    ],
    hints: ['mkdir ~/relatorios ~/fotos', 'cd ~/downloads e depois mv *.pdf ~/relatorios/', 'mv *.jpg ~/fotos/ e rm *.tmp'],
    solution: ['mkdir ~/relatorios ~/fotos', 'cd ~/downloads', 'mv *.pdf ~/relatorios/', 'mv *.jpg ~/fotos/', 'rm *.tmp', 'ls'],
  },
  {
    id: 'permissoes', title: 'Permissão negada', level: 'Básico',
    story: 'Chamado: "O script de backup não roda, dá Permissão negada. E descobri que o senhas.txt dá para qualquer um ler!" Arrume as duas coisas e rode o backup.',
    teach: 'Cada arquivo tem permissões para o dono, o grupo e os outros: r (ler, 4), w (escrever, 2), x (executar, 1). ls -l mostra, por exemplo, -rw-r--r--. chmod +x torna executável; chmod 600 deixa só o dono ler e escrever (6 = 4+2).',
    setup(w) {
      node(w, '/home/aluno/backup.sh').mode = 0o644;
      node(w, '/home/aluno').children['senhas.txt'] = file('wifi: Cafe@2026\nimpressora: admin/1234\n', 'aluno', 'aluno', 0o666);
    },
    goals: [
      { text: 'senhas.txt só pode ser lido e escrito pelo dono (600)', check: (w) => mode(w, '/home/aluno/senhas.txt') === 0o600 },
      { text: 'backup.sh é executável pelo dono', check: (w) => ((mode(w, '/home/aluno/backup.sh') ?? 0) & 0o100) !== 0 },
      { text: 'O backup rodou: existe ~/backup/documentos.tar.gz', check: (w) => !!node(w, '/home/aluno/backup/documentos.tar.gz') },
    ],
    hints: ['ls -l mostra as permissões. Repare no -rw-rw-rw- do senhas.txt.', 'chmod 600 senhas.txt', 'chmod +x backup.sh e depois ./backup.sh'],
    solution: ['ls -l', 'chmod 600 senhas.txt', 'chmod +x backup.sh', './backup.sh'],
  },
  {
    id: 'dono', title: 'Quem manda aqui?', level: 'Intermediário',
    story: 'O estagiário copiou o site para /srv/site usando o usuário dele, e agora o site dá "403 Forbidden". O nginx roda como o usuário www-data. Faça o site voltar a abrir.',
    teach: 'Todo arquivo tem um dono e um grupo. Serviços rodam com usuários próprios (o nginx usa www-data); se esse usuário não consegue ler o arquivo, o site dá 403. chown troca o dono, mas só o root pode fazer isso: use sudo. Com -R, vale para a pasta inteira.',
    setup(w) { const s = node(w, '/srv/site'); Object.assign(s, { owner: 'aluno', group: 'aluno', mode: 0o750 }); Object.assign(s.children['index.html'], { owner: 'aluno', group: 'aluno', mode: 0o640 }); },
    goals: [
      { text: 'A pasta /srv/site e o index.html pertencem a www-data', check: (w) => node(w, '/srv/site')?.owner === 'www-data' && node(w, '/srv/site/index.html')?.owner === 'www-data' },
      { text: 'curl localhost devolve a página (200)', check: (w) => httpLocal(w).code === 200 },
    ],
    hints: ['curl localhost e depois ls -l /srv /srv/site: de quem são os arquivos?', 'sudo chown -R www-data:www-data /srv/site'],
    solution: ['curl -I localhost', 'ls -l /srv/site', 'sudo chown -R www-data:www-data /srv/site', 'curl localhost'],
  },
  {
    id: 'usuarios', title: 'Funcionária nova', level: 'Intermediário',
    story: 'A Joana começou hoje no Financeiro. Crie o usuário joana (com pasta pessoal), coloque-a no grupo financeiro e crie a pasta /srv/financeiro, que só o grupo financeiro pode acessar.',
    teach: 'useradd -m cria o usuário e a pasta /home/nome. usermod -aG grupo usuário adiciona a um grupo (o -a é importante: sem ele, a pessoa sai dos outros grupos). Para uma pasta de equipe: dono root, grupo da equipe e permissão 770 (dono e grupo tudo, outros nada).',
    setup() {},
    goals: [
      { text: 'Usuária joana existe e tem /home/joana', check: (w) => !!w.users.joana && node(w, '/home/joana')?.type === 'dir' },
      { text: 'joana está no grupo financeiro', check: (w) => !!w.users.joana && groupsOf(w, 'joana').includes('financeiro') },
      { text: '/srv/financeiro é do grupo financeiro com permissão 770', check: (w) => node(w, '/srv/financeiro')?.group === 'financeiro' && mode(w, '/srv/financeiro') === 0o770 },
    ],
    hints: ['sudo useradd -m joana', 'sudo usermod -aG financeiro joana  (confira com: groups joana)', 'sudo mkdir /srv/financeiro, sudo chgrp financeiro /srv/financeiro e sudo chmod 770 /srv/financeiro'],
    solution: ['sudo useradd -m joana', 'sudo usermod -aG financeiro joana', 'groups joana', 'sudo mkdir /srv/financeiro', 'sudo chgrp financeiro /srv/financeiro', 'sudo chmod 770 /srv/financeiro', 'ls -l /srv'],
  },
  {
    id: 'logs', title: 'Caçando pistas nos logs', level: 'Intermediário',
    story: 'O sistema anda instável e parece que alguém está tentando invadir por SSH. Descubra (1) quantas linhas de ERROR existem em /var/log/app/app.log e grave o número em ~/erros.txt; (2) qual IP mais errou a senha em /var/log/auth.log e grave em ~/ip-suspeito.txt.',
    teach: 'grep procura texto; grep -c conta as linhas. O | (pipe) manda a saída de um comando para o próximo: grep "Failed password" auth.log | awk \'{print $11}\' | sort | uniq -c | sort -rn mostra quantas vezes cada IP apareceu, do maior para o menor.',
    setup() {},
    goals: [
      { text: `~/erros.txt tem o número certo de erros`, check: (w) => text(w, '/home/aluno/erros.txt') === String(APP_LOG.errors) },
      { text: '~/ip-suspeito.txt tem o IP com mais senhas erradas', check: (w) => text(w, '/home/aluno/ip-suspeito.txt') === '45.155.205.233' },
    ],
    hints: ['grep -c ERROR /var/log/app/app.log', 'O auth.log só o grupo adm lê (você está nele). Tente: grep "Failed password" /var/log/auth.log | head', "grep \"Failed password\" /var/log/auth.log | awk '{print $11}' | sort | uniq -c | sort -rn"],
    solution: ['grep -c ERROR /var/log/app/app.log > ~/erros.txt', "grep \"Failed password\" /var/log/auth.log | awk '{print $11}' | sort | uniq -c | sort -rn | head -1", 'echo 45.155.205.233 > ~/ip-suspeito.txt'],
  },
  {
    id: 'servico', title: 'O site caiu', level: 'Intermediário',
    story: 'Alguém mexeu na configuração do nginx e reiniciou: agora o site está fora do ar e o serviço nem sobe sozinho no boot. Descubra o erro, corrija e deixe o nginx rodando e habilitado.',
    teach: 'systemctl status mostra se um serviço está rodando; journalctl -u mostra o log dele. O nginx tem um testador: nginx -t aponta o arquivo e a linha do erro. Depois de corrigir: sudo systemctl restart nginx, e sudo systemctl enable nginx para subir no boot.',
    setup(w) {
      const c = node(w, '/etc/nginx/nginx.conf');
      c.content = c.content.replace('root /srv/site;', 'root /srv/site');
      w.services.nginx = { ...w.services.nginx, active: false, failed: true, enabled: false };
      w.journal.nginx.push('Dec 08 09:58:11 servidor nginx[903]: nginx: [emerg] directive "root" is not terminated by ";" in /etc/nginx/nginx.conf:5', "Dec 08 09:58:11 servidor systemd[1]: nginx.service: Failed with result 'exit-code'.");
    },
    goals: [
      { text: 'nginx -t não acusa erro', check: (w) => nginxTest(w).ok },
      { text: 'O nginx está rodando e o site abre', check: (w) => w.services.nginx.active && httpLocal(w).code === 200 },
      { text: 'O nginx sobe sozinho no boot (enabled)', check: (w) => w.services.nginx.enabled },
    ],
    hints: ['systemctl status nginx e nginx -t: em que linha está o erro?', "Falta um ; no fim da linha do root. Use sudo nano /etc/nginx/nginx.conf, ou: sudo sed -i 's#root /srv/site$#root /srv/site;#' /etc/nginx/nginx.conf", 'sudo systemctl restart nginx e sudo systemctl enable nginx'],
    solution: ['systemctl status nginx', 'nginx -t', { edit: '/etc/nginx/nginx.conf', as: 'root', content: (t) => t.replace(/root \/srv\/site\n/, 'root /srv/site;\n') }, 'nginx -t', 'sudo systemctl restart nginx', 'sudo systemctl enable nginx', 'curl -I localhost'],
  },
  {
    id: 'disco', title: 'Disco cheio', level: 'Intermediário',
    story: 'Alerta do monitoramento: o disco do servidor está quase lotado e o banco de dados vai parar de gravar. Descubra o que está ocupando espaço e libere até o uso ficar abaixo de 80%, sem apagar os logs do sistema (syslog e auth.log).',
    teach: 'df -h mostra o uso de cada disco; du -sh pasta mostra quanto uma pasta ocupa. Vá descendo: du -sh /var/* e depois du -sh /var/log/*. find / -size +1G acha arquivos gigantes. Logs de depuração esquecidos são um clássico.',
    setup(w) {
      node(w, '/var/log').children.debug = dir('root', 'root', 0o755, { 'app-debug-2025.log': file('', 'root', 'root', 0o644, { size: Math.round(7.4 * 1024 ** 3) }), 'leia-me.txt': file('Logs de depuração do app antigo (desativado em 2025).\n') });
      node(w, '/var/log').children['syslog.1'] = file('', 'root', 'adm', 0o640, { size: 300 * 1024 ** 2 });
    },
    goals: [
      { text: 'Uso do disco abaixo de 80%', check: (w) => diskUsed(w) / w.disk.total < 0.8 },
      { text: 'syslog e auth.log continuam lá', check: (w) => !!node(w, '/var/log/syslog') && !!node(w, '/var/log/auth.log') },
    ],
    hints: ['df -h e depois sudo du -sh /var/log/*', 'sudo find / -size +1G', 'sudo rm /var/log/debug/app-debug-2025.log'],
    solution: ['df -h', 'sudo du -sh /var/log/*', 'sudo find / -size +1G', 'sudo rm /var/log/debug/app-debug-2025.log', 'df -h'],
  },
  {
    id: 'processo', title: 'Processo fujão', level: 'Avançado',
    story: 'O servidor está lento. Tem um processo usando quase toda a CPU, e ele volta sozinho toda vez que alguém mata. Encontre, encerre, descubra o que o religa e remova de vez (o programa e o agendamento).',
    teach: 'ps aux e top mostram os processos e quanto de CPU cada um usa. kill PID pede para o processo encerrar; kill -9 PID força. Se ele volta, algo o está iniciando: confira o crontab (tarefas agendadas) com crontab -l, e apague o programa.',
    setup(w) {
      node(w, '/home/aluno').children['.cache'] = dir('aluno', 'aluno', 0o755, { minerador: file('#!/bin/bash\n# programa suspeito\n', 'aluno', 'aluno', 0o755) });
      w.procs.push({ pid: 4242, user: 'aluno', cpu: 98.7, mem: 12.4, cmd: '/home/aluno/.cache/minerador --pool xmr.exemplo.net --threads 4', stubborn: true });
      w.cron.aluno = '# tarefas do aluno\n*/5 * * * * /home/aluno/.cache/minerador --pool xmr.exemplo.net --threads 4\n';
    },
    goals: [
      { text: 'Nenhum processo minerador rodando', check: (w) => !w.procs.some((p) => p.cmd.includes('minerador')) },
      { text: 'O crontab do aluno não chama mais o minerador', check: (w) => !/minerador/.test(w.cron.aluno ?? '') },
      { text: 'O arquivo ~/.cache/minerador foi apagado', check: (w) => !node(w, '/home/aluno/.cache/minerador') },
    ],
    hints: ['top ou ps aux: anote o PID de quem está com 98% de CPU.', 'kill não resolveu? Use kill -9 PID.', 'crontab -l mostra o agendamento. crontab -r apaga tudo (ou crontab -e para editar). Depois: rm ~/.cache/minerador'],
    solution: ['ps aux', 'kill 4242', 'kill -9 4242', 'crontab -l', 'crontab -r', 'rm ~/.cache/minerador', 'ps aux'],
  },
  {
    id: 'cron', title: 'Backup toda madrugada', level: 'Avançado',
    story: 'O gerente quer que o backup.sh rode sozinho todo dia às 2 da manhã, pelo usuário aluno. Agende isso no cron.',
    teach: 'O cron roda tarefas agendadas. Cada linha tem 5 campos de horário e depois o comando: minuto hora dia-do-mês mês dia-da-semana. "0 2 * * *" = minuto 0, hora 2, todo dia. Use sempre o caminho completo do script.',
    setup() {},
    goals: [{ text: 'O crontab do aluno roda /home/aluno/backup.sh às 02:00 todo dia', check: (w) => (w.cron.aluno ?? '').split('\n').some((l) => /^0\s+2\s+\*\s+\*\s+\*\s+(bash\s+)?\/home\/aluno\/backup\.sh/.test(l.trim())) }],
    hints: ['crontab -e abre o editor.', 'Escreva a linha: 0 2 * * * /home/aluno/backup.sh e grave (Ctrl+O, Ctrl+X).', 'Confira com crontab -l.'],
    solution: ['crontab -l', 'echo "0 2 * * * /home/aluno/backup.sh" | crontab -', 'crontab -l'],
  },
  {
    id: 'hosts', title: 'Nome na rede', level: 'Avançado',
    story: 'A intranet fica em 192.168.0.50, mas o DNS da empresa está fora do ar. Faça o servidor resolver o nome "intranet" localmente e confirme com ping e curl.',
    teach: 'O arquivo /etc/hosts é consultado antes do DNS: cada linha é "IP nome". Só o root pode editar. Atenção: sudo echo ... > /etc/hosts não funciona, porque quem grava no arquivo é o seu shell, não o sudo. Use: echo "IP nome" | sudo tee -a /etc/hosts.',
    setup() {},
    goals: [
      { text: '"intranet" resolve para 192.168.0.50', check: (w) => resolveHost(w, 'intranet') === '192.168.0.50' },
      { text: 'Os nomes localhost e servidor continuam funcionando', check: (w) => resolveHost(w, 'localhost') === '127.0.0.1' && /127\.0\.1\.1\s+servidor/.test(node(w, '/etc/hosts')?.content ?? '') },
    ],
    hints: ['cat /etc/hosts e ping intranet (vai falhar).', 'echo "192.168.0.50 intranet" | sudo tee -a /etc/hosts', 'ping -c 2 intranet e curl intranet'],
    solution: ['ping -c 1 intranet', 'echo "192.168.0.50 intranet" | sudo tee -a /etc/hosts', 'ping -c 2 intranet', 'curl intranet'],
  },
  {
    id: 'final', title: 'Chamado final: o site não abre', level: 'Desafio',
    story: 'Segunda-feira, 8h: "o site da empresa não abre!". Na sexta alguém "organizou" o servidor. Tem mais de um problema. Investigue com systemctl, journalctl, nginx -t, curl, ls -l e o error.log, e só feche o chamado com o site no ar e o nginx habilitado.',
    teach: 'Diagnóstico de serviço web, de fora para dentro: o serviço está rodando? A configuração está válida? A pasta configurada existe? O usuário do serviço consegue ler os arquivos? E, por fim, o serviço sobe sozinho no boot?',
    setup(w) {
      const c = node(w, '/etc/nginx/nginx.conf');
      c.content = c.content.replace('root /srv/site;', 'root /srv/www;');
      Object.assign(node(w, '/srv/site/index.html'), { owner: 'root', group: 'root', mode: 0o600 });
      w.services.nginx = { ...w.services.nginx, active: false, failed: false, enabled: false };
      w.journal.nginx.push('Dec 05 18:02:44 servidor systemd[1]: Stopped nginx.service - A high performance web server.');
    },
    goals: [
      { text: 'curl localhost mostra a página da empresa', check: (w) => httpLocal(w).code === 200 && /Empresa Exemplo/.test(httpLocal(w).body) },
      { text: 'O nginx está habilitado no boot', check: (w) => w.services.nginx.enabled },
    ],
    hints: ['systemctl status nginx: ele está parado. Suba com sudo systemctl start nginx e teste curl localhost.', 'Deu 404? Veja o root em /etc/nginx/nginx.conf e compare com ls /srv.', 'Deu 403? ls -l /srv/site/index.html: o www-data precisa conseguir ler (sudo chmod 644 ou sudo chown www-data:www-data).'],
    solution: ['systemctl status nginx', 'sudo systemctl start nginx', 'curl localhost', "sudo sed -i 's#root /srv/www;#root /srv/site;#' /etc/nginx/nginx.conf", 'sudo systemctl restart nginx', 'curl localhost', 'ls -l /srv/site', 'sudo chown www-data:www-data /srv/site/index.html', 'sudo chmod 644 /srv/site/index.html', 'sudo systemctl enable nginx', 'curl localhost'],
  },
];

export function buildWorld(ch) {
  const w = baseWorld();
  ch?.setup(w);
  return w;
}

export const progress = (ch, w) => ch.goals.map((g) => { try { return !!g.check(w); } catch { return false; } });
export { SITE };
