# 🐧 Terminal Linux Escola

**Aprenda Linux resolvendo chamados de verdade, num terminal que roda no navegador.** Você entra num servidor Ubuntu simulado como `aluno` e tudo o que digita muda o servidor: arquivos, permissões, usuários, serviços, logs, cron e processos. São 12 desafios, do "onde estou?" ao "o site não abre segunda de manhã".

![Desafio final com o terminal](docs/tela.jpg)

> **Zero dependências.** HTML, CSS e JavaScript puros. Nada é executado de verdade: é um simulador seguro para errar à vontade.

## O que o terminal faz

- **Shell de verdade**: aspas, `|` pipes, `>` e `>>`, `<`, `2>/dev/null`, `&&`, `||`, `;`, `~`, `$HOME`/`$USER` e coringas `*` e `?`. Tem histórico nas setas, completa com <kbd>Tab</kbd> e limpa a tela com <kbd>Ctrl</kbd>+<kbd>L</kbd>.
- **Arquivos**: `ls -la`, `cd`, `pwd`, `cat`, `head`, `tail`, `touch`, `mkdir -p`, `cp -r`, `mv`, `rm -rf` (com proteção para `/`), `tree`, `stat`, `find -name -type -size -user`, `du -sh`, `df -h`, `tar`.
- **Texto**: `grep -i -n -v -c -r -o`, `wc`, `sort`, `uniq -c`, `cut`, `awk '{print $N}'`, `sed -i 's/…/…/g'`, `tee -a`, `echo`, e o editor **`nano`** (<kbd>Ctrl</kbd>+<kbd>O</kbd> grava, <kbd>Ctrl</kbd>+<kbd>X</kbd> sai).
- **Permissões de verdade**: `rwx` de dono, grupo e outros são conferidas em cada comando. Tem `chmod` (octal e `u+x`), `chown -R`, `chgrp`, `sudo`, `su`, `sudo -i` e `exit`. E o clássico: `sudo echo x > /etc/arquivo` falha, porque quem redireciona é o seu shell, como no Linux real.
- **Usuários**: `useradd -m -G`, `usermod -aG` (e o aviso quando falta o `-a`), `userdel`, `groupadd`, `groups`, `id`, `passwd`, `/etc/passwd` e `/etc/group`.
- **Serviços**: `systemctl status|start|stop|restart|enable|disable`, `journalctl -u`, `nginx -t` com arquivo e linha do erro, `curl localhost` (200, 403 ou 404 conforme as permissões do `www-data`) e `ss -tlnp`.
- **Processos e cron**: `ps aux`, `top`, `kill`, `kill -9`, `pkill`, `crontab -l|-e|-r` com validação dos 5 campos.
- **Rede**: `ip a`, `ip r`, `ping`, `/etc/hosts`, `hostname -I`. O `ifconfig` responde que foi substituído pelo `ip a`.

## Os 12 desafios

| # | Desafio | O que ensina |
|---|---|---|
| 1 | Onde estou? | navegar, arquivos ocultos, `echo >` |
| 2 | Arrumando a bagunça | `mkdir`, `mv`, `rm`, coringas |
| 3 | Permissão negada | `chmod +x`, `chmod 600`, rodar script |
| 4 | Quem manda aqui? | `sudo chown -R`, 403 do nginx |
| 5 | Funcionária nova | `useradd`, `usermod -aG`, pasta de equipe 770 |
| 6 | Caçando pistas nos logs | `grep -c`, pipes, `awk \| sort \| uniq -c` |
| 7 | O site caiu | `systemctl`, `journalctl`, `nginx -t`, `nano` |
| 8 | Disco cheio | `df -h`, `du -sh`, `find -size` |
| 9 | Processo fujão | `top`, `kill -9`, cron que religa o processo |
| 10 | Backup toda madrugada | `crontab` e os 5 campos |
| 11 | Nome na rede | `/etc/hosts` e `sudo tee -a` |
| 12 | Chamado final: o site não abre | diagnóstico com vários defeitos |

Cada desafio confere os objetivos sozinho, tem dicas progressivas e explica o conceito no final. Também tem o **modo livre**, com um servidor só seu, e uma **colinha** de comandos.

![Investigando logs com pipes](docs/logs.jpg)

## Como rodar

Use direto pelo GitHub Pages ou, no seu computador (Node 18+):

```bash
npm start      # abre em http://localhost:5173
npm test       # roda os testes
```

## Como funciona por dentro

```
src/core/fs.js          sistema de arquivos em memória: caminhos, rwx, dono/grupo, chmod simbólico
src/core/world.js       o servidor inicial: arquivos, usuários, serviços, logs e processos
src/core/shell.js       o shell: leitura da linha, expansão, pipes/redirecionamento e ~70 comandos
src/core/challenges.js  os desafios: preparação, objetivos, dicas e a solução
src/ui/app.js           terminal, Tab, histórico, nano e painel do desafio
```

Os testes rodam a solução de cada desafio pelo próprio shell, garantindo que todos têm saída, e conferem pipes, permissões, sudo, nginx, nano e cron.

## Licença

[MIT](LICENSE)
