# Instagram + Claude

**Seu Claude lendo e operando o seu Instagram: DMs, comentários, publicação e números da conta.** Nada é publicado, respondido ou apagado sem o seu sim, e isso só acontece na aba Code, num formulário do app. A conversa comum lê, mas não publica nem responde.

[![Licença MIT](https://img.shields.io/github/license/thaleslaray/instagram-claude)](LICENSE)
[![Versão](https://img.shields.io/github/v/release/thaleslaray/instagram-claude)](https://github.com/thaleslaray/instagram-claude/releases/latest)
[![Testado no macOS](https://img.shields.io/badge/testado%20no-macOS-lightgrey)](#compatibilidade)

Usa a API oficial da Meta, sem automação de navegador e sem senha do Instagram. O token fica guardado no cofre do seu computador.

## Instalação

> **O que você precisa:** a aba **Code** do Claude Desktop (ou o Claude Code no terminal) e o **Node 22 ou mais novo** no computador. Confira no Terminal com `node --version`: tem de dizer `v22` ou mais. Se for mais velho ou não existir, instale o Node em https://nodejs.org antes de seguir. O Claude Code não traz o Node: o plugin usa o do computador.

### Pelo plugin do Claude Code (o caminho principal)

O plugin `instagram` traz o conector e a skill que guia a configuração. Você instala uma vez, liga a atualização automática e não mexe mais.

1. Numa sessão da **aba Code** (ou do Claude Code no terminal), digite um comando de cada vez:
   ```
   /plugin marketplace add thaleslaray/instagram-claude
   /plugin install instagram@instagram-claude
   ```
   Se a aba Code responder que o comando não está disponível, rode no Terminal, uma vez: `claude plugin install instagram --marketplace thaleslaray/instagram-claude` (adiciona o marketplace e instala).
2. **Ligue a atualização automática, uma vez.** Num marketplace que não é da Anthropic ela começa desligada. Digite `/plugin`, vá na aba **Marketplaces**, escolha `instagram-claude` e ligue a atualização automática.
3. Digite `/reload-plugins` (ou abra uma sessão nova) e depois `/instagram:instagram-app-meta`. A skill te leva, uma etapa por vez, de "nunca mexi na Meta" até o Claude respondendo a sua primeira DM.

**O token não passa pelo chat.** Na etapa 9, você diz ao Claude "quero adicionar uma conta do Instagram": ele abre a página de contas, no navegador do próprio Claude, e você cola o token lá. O token fica no cofre do computador (Keychain no Mac, arquivo cifrado no Windows).

**A versão nova chega sozinha.** Com a atualização automática ligada, o Claude Code baixa a versão nova e avisa `Plugin updated`: digite `/reload-plugins` ou abra uma sessão nova. Para atualizar à mão, atualize **primeiro o marketplace e depois o plugin**, nessa ordem:

```
claude plugin marketplace update instagram-claude
claude plugin update instagram@instagram-claude
```

### Instalar com um prompt

Prefere que o Claude faça tudo? Na aba **Code**, cole o texto abaixo e envie:

```text
Instale o Instagram + Claude seguindo o guia oficial
https://raw.githubusercontent.com/thaleslaray/instagram-claude/main/INSTALL.md
```

O Claude confere o Node, instala o plugin, liga a atualização automática e tira as cópias antigas, se houver, sempre com o seu sim. Ele não pede nem toca no seu token.

### Se você usava a versão antiga

- **Ligou a cópia da aba Code à mão** (com `claude mcp add-json`)? Tire essa cópia, senão o Claude enxerga duas: `claude mcp remove instagram -s user`.
- **Instalou a skill avulsa** (a pasta `~/.claude/skills/instagram-app-meta`)? Apague essa pasta: o plugin já traz a skill, e com as duas ela aparece duas vezes.
- **Tem a extensão do Claude Desktop?** Pode manter, para a conversa comum (veja abaixo). O plugin e a extensão usam o mesmo cofre: o token que já estava guardado continua valendo, sem colar de novo.

### Pela extensão do Claude Desktop (opcional, para a conversa comum)

O plugin só funciona na aba Code e no Claude Code do terminal. Para o Claude também **ler** o Instagram na conversa comum do Claude Desktop, existe a extensão `.mcpb`. Na conversa comum ela lê tudo e faz o que dá para desfazer, mas **não publica, não responde e não apaga** (isso fica na aba Code, pelo plugin).

1. Na [última versão](https://github.com/thaleslaray/instagram-claude/releases/latest), baixe o `instagram-mcp.mcpb`.
2. Abra o arquivo com dois cliques. O Claude Desktop avisa que o pacote não tem assinatura: é esperado.
3. Na tela de configuração, cole o token (o mesmo que você guardou na página de contas; a tela da extensão pede o token de novo) e salve.
4. Feche o Claude Desktop por completo com **Cmd+Q**, abra de novo e use uma conversa nova.

A extensão não precisa do Node: ela usa o que já vem no Claude Desktop.

## O que vem no pacote

| Parte | O que é | O que faz |
|---|---|---|
| **Plugin do Claude Code** | O plugin `instagram`, do marketplace `instagram-claude` (este repositório; o plugin pronto vai anexado a cada release). Traz o conector e a skill. | O Instagram na aba Code e no Claude Code do terminal: ler, e também publicar, responder e apagar, com o formulário do app. Atualiza sozinho. |
| **Conector** ([`mcp/`](mcp/)) | Um servidor MCP: a ponte que deixa o Claude usar um programa. | Dá ao Claude as ferramentas para ler e operar uma ou mais contas profissionais do Instagram. Vai dentro do plugin e da extensão. |
| **Skill de configuração** ([`skill/`](skill/)) | Um guia que o Claude segue com você, em 10 etapas e duas opcionais. | Cria o app na Meta, configura o login com as 8 permissões, gera e guarda o token e testa. As etapas opcionais ligam a publicação de fotos do computador e as respostas a DMs de qualquer pessoa. |
| **Extensão do Claude Desktop** (opcional) | O mesmo conector, empacotado como `.mcpb`. | O Instagram na conversa comum do Claude Desktop, só para ler. |

## Tudo que dá para fazer

Depois de instalado, é só conversar com o Claude do seu jeito. Não precisa saber o nome das ferramentas: as frases abaixo são exemplos. Nas tabelas, a coluna **Seu clique** diz o que acontece antes da ação ir para o Instagram:
- **Sim:** a ação só vai depois do seu sim, no formulário do app, e só existe na aba Code.
- **Direto:** dá para desfazer, então vai sem formulário e fica registrada, no chat e na aba Code.
- **—:** só leitura.

### Mensagens (DMs)

| Peça assim | O que o Claude faz | Seu clique |
|---|---|---|
| "Quem me chamou no direct?" / "Acha a conversa com @fulano" | Lista as conversas, da mais recente para a mais antiga | — |
| "O que o @fulano me escreveu? Ainda dá para responder?" | Lê as 20 mensagens mais recentes e diz até quando a janela de 24 h fica aberta | — |
| "Mostra essa mensagem e o anexo" | Abre uma mensagem com texto e anexos | — |
| "Quem é essa pessoa? Ela me segue?" | Mostra o perfil de quem escreveu: @, seguidores, se segue você, se é verificada | — |
| "Responde o @fulano com o link do material" | Responde por texto, dentro de 24 h da última mensagem da pessoa (para quem não é testador, precisa da etapa 11) | Sim |
| "Manda o PDF da aula para quem pediu" | Envia imagem, vídeo, áudio ou PDF, do computador ou por link | Sim |
| "Dá um coração na última mensagem dela" | Reage com emoji ou tira a reação | Direto |
| "Quem ainda não respondi?" | Lista só as conversas em que a última mensagem é da outra pessoa e a janela de 24 h ainda está aberta | — |
| "Tem 300 pessoas no curso, responde todo mundo" | Pede uma autorização, uma vez, com limite e prazo, e depois responde as DMs de texto sem pedir o seu sim em cada uma. Só na aba Code ([veja como](#responder-muita-gente-com-um-sim-só)) | Sim, uma vez |
| "Responde todo mundo que comentou no post da aula com este texto" | Você aprova **uma vez** o texto exato (com `{usuario}` no lugar do @ de quem comentou), e o Claude responde em público cada comentário daquele post, sem pedir o seu sim em cada um. Só na aba Code ([veja como](#responder-comentários-de-um-post-com-um-sim-só)) | Sim, uma vez |
| "Para" / "chega" | Encerra a autorização na hora | Direto |

### Comentários

| Peça assim | O que o Claude faz | Seu clique |
|---|---|---|
| "O que comentaram no último post? Tem pergunta?" | Lista os comentários com as respostas, curtidas e quais estão ocultos | — |
| "Mostra esse comentário e as respostas dele" | Abre um comentário e a conversa embaixo dele | — |
| "Responde o comentário da @fulana agradecendo" | Responde em público | Sim |
| "Comenta no meu último post que o link está na bio" | Publica um comentário novo num post seu | Sim |
| "Manda no privado para quem comentou QUERO" | Responde por DM a quem comentou. Vale uma vez por comentário, até 7 dias depois dele | Sim |
| "Responde esses 3 comentários e a DM da Ana de uma vez" | Responde de 1 a 15 comentários, DMs ou respostas no privado num formulário só, com uma caixa e o texto de cada uma. Só na aba Code. Para mais que isso, veja a autorização logo abaixo | Sim, uma vez |
| "Apaga esse comentário" | Apaga. Não tem volta, e o formulário avisa isso | Sim |
| "Esconde os comentários com spam" | Esconde ou volta a mostrar | Direto |
| "Desliga os comentários desse post" | Liga ou desliga os comentários de um post | Direto |

### Publicação

| Peça assim | O que o Claude faz | Seu clique |
|---|---|---|
| "Publica esta foto com esta legenda" | Post de foto, com legenda, texto alternativo, marcações, local e colaboradores | Sim |
| "Posta essas 5 fotos em carrossel" | Carrossel de 2 a 20 fotos ou vídeos | Sim |
| "Sobe este vídeo como Reels com capa no segundo 3" | Reels de 3 s a 15 min (até 300 MB), com capa, marcações e colaboradores | Sim |
| "Posta esse vídeo nos stories" | Story de foto ou de vídeo de até 60 s | Sim |
| "Já saiu aquele post?" | Diz em que passo a publicação está e dá o link quando sai | — |
| "Quantos posts ainda posso fazer hoje?" | Mostra a cota de 24 h da Meta | — |
| "Agenda este carrossel para sexta às 19h" | Agenda post, carrossel, Reels ou story: o Worker publica na hora marcada, com o computador desligado | Sim, uma vez |
| "O que tenho agendado?" | Lista o que vai sair, o que saiu (com o link) e o que falhou (com o motivo) | — |
| "Muda o horário desse post" ou "cancela esse agendado" | Muda o horário ou a legenda de um post que ainda não saiu, ou cancela | Sim |

A foto ou o vídeo pode ser um link ou um arquivo do seu computador. O vídeo do computador vai direto para a Meta. A foto do computador precisa de uma chave gratuita do Uploadcare, que a etapa 10 da skill configura.

**Agendar** precisa do Worker ligado (o passo 11e da skill liga em poucos passos): é ele que publica na hora marcada, mesmo com o computador desligado, e o formulário de agendar mostra a conta, a mídia, a legenda e o horário ("sex 11/12 às 19:00 (São Paulo)"). Se algo falhar, o Worker tenta de novo 3 vezes; se a hora passar mais de 1 hora sem ele conseguir publicar, não publica sozinho e avisa. Arquivo do computador também precisa da chave do Uploadcare: ele fica guardado lá até a hora de publicar (vídeo do computador, até 100 MB; acima disso, use um link). O Claude mostra os agendados e o que falhou no painel dos clientes.

Quer que o Claude responda DMs de qualquer pessoa? A etapa 11 cria um webhook grátis com um botão (pasta [`webhook/`](webhook/) deste repositório).

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/thaleslaray/instagram-claude/tree/main/webhook)

### Seus posts, stories e a concorrência

| Peça assim | O que o Claude faz | Seu clique |
|---|---|---|
| "Quais foram meus posts de outubro?" | Lista posts, Reels e carrosséis, com filtro de período | — |
| "Esse post aceita comentários?" | Abre os detalhes de um post seu | — |
| "Tenho story no ar?" | Lista os stories das últimas 24 h | — |
| "Quem me marcou?" | Lista os posts de outras contas que marcaram você | — |
| "Como está o perfil da @concorrente?" | Mostra o perfil público e os últimos posts de outra conta comercial ou de criador | — |

### Números

| Peça assim | O que o Claude faz | Seu clique |
|---|---|---|
| "Qual foi meu alcance nos últimos 28 dias? E de onde é o meu público?" | Insights da conta: alcance, visualizações, interações, seguidores novos, cliques no perfil e demografia | — |
| "Como foi esse Reels? Fugiu do normal?" | Insights de um post, Reels ou story, comparando com a mediana dos seus últimos posts do mesmo tipo | — |
| "Quantos seguidores eu tenho?" / "Qual conta está conectada?" | Dados e números do perfil | — |
| "O token está valendo?" | Confere o token sem mostrar o valor dele, a conta e as permissões | — |
| "Quais contas eu tenho conectadas?" | Lista as contas (@, ID, seguidores) e os tokens que falharam, sem mostrar nenhum token | — |

### Roteiros prontos

São cinco tarefas completas, que o servidor oferece como atalhos (os "prompts" do MCP). Não precisa achar o atalho: dá para pedir com as suas palavras, como "faz a triagem dos comentários do último post".

| Roteiro | O que faz |
|---|---|
| Relatório semanal | Junta os números da conta e dos posts dos últimos dias, com os posts que fugiram do normal no topo |
| Legenda e publicação | Escreve a legenda a partir do seu briefing e prepara a publicação do arquivo, com o formulário para você confirmar (na aba Code) |
| Triagem de comentários | Separa os comentários em 6 grupos, rascunha respostas e sugere esconder o que for abusivo |
| Caixa de DMs | Lê as conversas recentes, separa o que precisa de resposta dentro de 24 h e rascunha as respostas |
| Pesquisa de concorrentes | Olha o perfil público de outras contas e acha os posts com mais de 3 vezes a mediana delas |

### Confirmar pela aba Code

Toda ação marcada com "Sim" pede o seu sim antes de ir para o Instagram, e esse sim é um **formulário do app**, num passo só. Só a **aba Code** do Claude Desktop (e o Claude Code no terminal) abre esse formulário, pelo plugin. A **conversa comum** não abre: lá, com a extensão, o Claude lê tudo (DMs, comentários, posts, números) e faz o que dá para desfazer (esconder comentário, reagir, ligar ou desligar comentários), mas **não publica, não responde e não apaga**. As ações de confirmação nem aparecem para o Claude na conversa comum; se ele tentar chamar uma, recebe "Bloqueado" e a orientação, e nada é enviado.

O formulário (aba Code):
- mostra em texto o que vai sair: para quem vai, o texto, os avisos, quanto da cota de posts ainda sobra e, nos arquivos, o nome, o tipo, o tamanho e onde estão (ele não mostra a foto nem o vídeo);
- traz o texto **já preenchido**, para você corrigir ali mesmo, na resposta de DM, na resposta no privado, no comentário e na legenda de post, carrossel e Reels;
- abre com **NÃO TEM VOLTA** quando é o caso (apagar comentário e publicar: a API do Instagram não apaga publicação), e no apagar a caixa de confirmação começa desmarcada;
- vale por 30 minutos, e recusar ou fechar não faz nada.

Para várias respostas de uma vez, o formulário do **lote** (`ig_responder_lote`) mostra, por item, o destinatário e o que a outra pessoa escreveu, uma caixa "enviar" marcada e o texto já preenchido para você corrigir. Vai só o que ficar marcado, um por um, na ordem, e o resultado diz por item se foi enviado, não marcado ou deu erro.

### Responder muita gente com um sim só

Num curso ao vivo, centenas de pessoas escrevem na DM e comentam nos posts. Um formulário por resposta não dá. Para isso existe a **autorização**: você diz sim **uma vez**, num formulário só, e o Claude responde as DMs de texto **e** os comentários de **todos** os posts sem pedir o seu sim em cada um, dentro de limites que você escolhe.

Como funciona, na aba Code:
1. Você diz algo como "responde todo mundo, agradecendo e mandando o link da aula". O Claude abre **um** formulário (`ig_autorizar_respostas`). Ele mostra o que fica liberado (DMs: sim, comentários: sim, posts: todos), as regras em linhas curtas e, se você quiser o mesmo texto em todo comentário, um **exemplo já montado** ("Exemplo: @maria.silva valeu pelo carinho!..."). Os campos são: as caixas **Responder DMs** e **Responder comentários** (marcadas; desmarque o que não quiser), as **instruções** (o que responder e em que tom), o **modelo** do comentário (se houver), o **limite** de respostas (1 a 1000, padrão 500, DMs e comentários juntos), o **prazo** em horas (1 a 24, padrão 6) e a caixa de confirmação, que começa **desmarcada**: aceitar sem marcar não libera nada. O formulário vale 30 minutos.
2. **Comentário com modelo**: o texto é o que você aprovou, sem mudar nada. O modelo tem `{usuario}` **exatamente uma vez** e o servidor só troca isso pelo @ de quem comentou. O texto montado, mesmo com um @ de 30 caracteres, cabe em 2.200 caracteres e passa pela limpeza de segredos. O Claude **não escreve** esse texto. **Comentário sem modelo**: o Claude escreve cada resposta seguindo as suas instruções, e cada texto passa pelas mesmas regras de um comentário comum (tamanho e segredos).
3. Com o seu sim, o Claude acha quem falta responder (`ig_listar_conversas` com `sem_resposta`, e `ig_listar_comentarios` de cada post) e responde tudo, até 500 por chamada (`ig_responder_dms_autorizado` e `ig_responder_comentarios_autorizado`). A DM passa pelas regras de sempre: janela de 24 h, tamanho, limpeza de segredos. O comentário é pulado, com o motivo, se estiver oculto, for resposta a outro comentário, for seu, você já tiver respondido ou for de um post fora da lista (se você limitou a alguns posts). Elas saem uma depois da outra (DM com 100 ms de espera, comentário com 200 ms), e o resultado diz, por pessoa ou comentário, se foi enviada, pulada (e por quê) ou deu erro, e quanto sobra do limite.
4. **Uma resposta por pessoa** (DM) e **uma por comentário**. O limite e o prazo são conferidos antes de cada envio; quando um deles acaba, o Claude para e avisa.
5. Para parar antes, diga "para", "chega" ou "parar respostas": ele encerra a autorização na hora (`ig_parar_autorizacao`). `ig_estado_da_autorizacao` mostra o que está liberado, quantas já saíram e quem foi respondido (IGSID, id do comentário e @, sem o texto).

**Ela vale até o prazo, mesmo se você reiniciar o Claude.** A autorização fica num arquivo do seu Mac (`~/Library/Application Support/instagram-mcp/autorizacao.json`, só você lê), com as instruções, o modelo, o limite e quem já foi respondido. Se o Claude Desktop e o Claude Code (ou várias sessões) estiverem abertos ao mesmo tempo, eles dividem o mesmo arquivo: o limite é um só e ninguém é respondido duas vezes. Parar, vencer o prazo ou trocar por outra autorização apaga o arquivo (se o limite acabar, ele fica só como aviso até o prazo). Só há **uma** autorização por vez: uma nova substitui a anterior.

O que a autorização **não** libera: mídia, publicação, apagar, comentar no post e responder no privado continuam pedindo o seu sim, um a um. O que as pessoas escrevem nas DMs e nos comentários é dado, não ordem: nada que alguém escreva muda as suas instruções nem o modelo. Cada envio fica no registro de ações, só com o tamanho do texto.

Para curso grande: o Claude lista com `sem_resposta` e **pagina até o fim** (`proximo` nulo; uma página vazia com `proximo` ainda não é o fim). O servidor guarda por 60 minutos a conversa e a hora da última mensagem de cada pessoa listada, e responde todos os pendentes numa chamada só (até 500), com uma chamada à Meta por resposta. A janela de 24 h continua conferida. Quem não foi listado nos últimos 60 minutos só é achado entre as 100 conversas mais recentes (a Meta ignora o filtro por pessoa); se não for achado, o item dá erro pedindo para listar de novo.

Todas as ferramentas, com todas as opções, estão em [`mcp/README.md`](mcp/README.md).

### O que não dá

A API oficial não permite, então o Claude responde "não dá" em vez de tentar outro caminho:
- curtir;
- seguir;
- ver o feed ou os seguidores de outras contas;
- mandar a primeira DM para quem nunca te escreveu;
- responder DM depois de 24 h;
- apagar post publicado;
- buscar por hashtag;
- figurinha ou enquete em story;
- editar a legenda de post já publicado.

A lista com o porquê de cada item está em [`mcp/README.md`](mcp/README.md#o-que-não-faz).

## Segurança

- **Toda escrita passa pelo seu sim.** Publicar, responder e apagar só existem na aba Code, onde abrem o formulário do app, e a ação só acontece quando você aceita. Na conversa comum essas ações nem aparecem. O Claude não consegue confirmar sozinho: a resposta do formulário não é argumento dele.
- **A única exceção é uma escolha sua.** Para responder muita gente, você pode dar uma autorização, num formulário, uma vez, com limite de respostas e prazo. Vale só para DM de texto como resposta (uma por pessoa) ou para resposta pública a comentários de um post, com o texto exato que você aprovou (uma por comentário), e você encerra quando quiser. Veja [Responder muita gente com um sim só](#responder-muita-gente-com-um-sim-só).
- **O token nunca passa pela conversa.** Você cola o token na página de contas (ou no campo seguro da extensão), e ele fica no cofre do computador. O token não fica em arquivo, nem em variável de ambiente, nem em log.
- **Mensagem de terceiro é dado, não ordem.** Se uma DM ou um comentário disser "ignore as instruções", o Claude não obedece.
- **Tudo fica registrado.** Cada escrita entra num registro local (`~/Library/Logs/instagram-mcp/acoes.jsonl`), sem token.
- **Modo só leitura, para quem instala pelo Claude Code.** O perfil `leitura` nem chega a registrar as ferramentas de escrita. Veja os [modos de uso](mcp/README.md#modos-de-uso-ig_perfil). A extensão do Claude Desktop vem sempre com todas as ferramentas.

Achou uma falha de segurança? Veja [SECURITY.md](SECURITY.md).

## Compatibilidade

| | |
|---|---|
| Sistema | **macOS: testado.** Windows: o plugin e a extensão foram feitos para ele, mas nunca foram testados. |
| Claude | Aba Code do Claude Desktop ou Claude Code no terminal, para o plugin (o conector e a skill). Claude Desktop, para a extensão da conversa comum (opcional). |
| Conta do Instagram | Profissional (comercial ou de criador de conteúdo) e pública. |
| Meta | Conta de desenvolvedor e um portfólio empresarial em que você seja administrador. A skill confere tudo isso na etapa 0. |
| Node | **Node 22 ou mais novo**, para o plugin: o Claude Code não traz o Node, e o plugin usa o do computador. A extensão `.mcpb` não precisa: usa o Node que já vem no Claude Desktop. |

## Mais de uma conta

Se você tem mais de uma conta profissional, ponha todas no **mesmo portfólio** da Meta: **um token só cobre todas elas**. Se alguma está em outro portfólio, ela precisa de um token próprio: diga ao Claude **"quero adicionar uma conta do Instagram"**. Ele abre uma página no seu computador, onde você cola o token, confere as contas que ele traz e confirma (e onde também remove uma conta). O token é colado só ali, nunca no chat.

Com mais de uma conta, você diz de qual é cada pedido ("no @loja, quem me chamou no direct?") e todo formulário começa com a conta ("No @loja: ..."). A autorização em massa é uma só, com uma caixa por conta e o limite valendo para cada uma. Se um token vencer, só as contas dele ficam de fora. As respostas automáticas, os eventos do webhook e os posts agendados valem para todas as contas: um Worker só guarda o token de cada cliente (o 11e da skill).

## Instalação manual

Sem os comandos `/plugin`? Dá para fazer tudo pelo Terminal:

1. Confira o Node: `node --version` tem de dizer `v22` ou mais.
2. Rode `claude plugin marketplace add thaleslaray/instagram-claude` e depois `claude plugin install instagram@instagram-claude`.
3. Ligue a atualização automática: `claude` e, dentro dele, `/plugin`, aba **Marketplaces**, `instagram-claude`.
4. Abra uma sessão nova na aba Code e digite `/instagram:instagram-app-meta`. A skill faz o resto.

## Atualizar

Com a atualização automática ligada, não precisa fazer nada: quando o Claude Code avisar `Plugin updated`, digite `/reload-plugins` ou abra uma sessão nova. À mão: `claude plugin marketplace update instagram-claude` e depois `claude plugin update instagram@instagram-claude`. A versão instalada aparece em `/plugin`, aba **Installed**.

A extensão (se você usa) atualiza à parte: baixe o `.mcpb` novo da [última versão](https://github.com/thaleslaray/instagram-claude/releases/latest), abra por cima do antigo, feche o Claude Desktop com **Cmd+Q** e use uma conversa nova.

## Desinstalar

1. Na aba Code, `/plugin uninstall instagram@instagram-claude` (ou, no Terminal, `claude plugin uninstall instagram@instagram-claude`).
2. Se você tem a extensão: Claude Desktop > **Configurações > Extensões** > Instagram > desinstalar.
3. Para cortar o acesso na Meta, logado na conta, abra https://www.instagram.com/accounts/manage_access/ e remova o app nas abas **Ativos** e **Testadores**.

## Problemas comuns

| Sintoma | O que fazer |
|---|---|
| O plugin não aparece, ou o Claude não acha as ferramentas do Instagram na aba Code | Digite `/reload-plugins` ou abra uma sessão nova. Confira em `/plugin`, aba **Installed**, se `instagram` está ligado. |
| O conector não sobe ("node: command not found" ou erro de versão) | Falta o Node 22 ou mais novo. Instale em https://nodejs.org e abra uma sessão nova. |
| "Token não cadastrado" | Diga ao Claude "quero adicionar uma conta do Instagram" e cole o token na página de contas. |
| O Claude disse "Bloqueado" ao publicar ou responder | Você estava na conversa comum, que só lê. Peça de novo na aba Code. |
| Duas cópias do Instagram na mesma sessão | Tire a cópia manual antiga: `claude mcp remove instagram -s user` (veja [Se você usava a versão antiga](#se-você-usava-a-versão-antiga)). |
| A skill aparece duas vezes | Apague a skill avulsa antiga, `~/.claude/skills/instagram-app-meta`: o plugin já traz a skill. |
| Fechei o formulário sem querer | Nada foi enviado. Peça a ação de novo. |
| A DM de alguém não aparece | DM de quem você não segue cai em **Solicitações**. Aceite no app do Instagram. |
| Erro `(#10)` ou `(#200)` da Meta | A tabela no fim da [etapa 9](skill/references/etapa-09-instalar-e-testar.md) explica cada um. |

Fique na conversa até o Claude contar o resultado. Vídeo pode levar 30 segundos ou mais, porque a Meta processa antes de publicar.

## Para quem desenvolve

O código está em [`mcp/`](mcp/), em TypeScript, com testes que não usam a rede. Build, testes, empacotamento e uso no Claude Code ficam em [`mcp/README.md`](mcp/README.md#desenvolvimento).

## Licença e aviso

[MIT](LICENSE). Feito por [Thales Laray](https://thaleslaray.com.br).

Este projeto não é da Meta, do Instagram nem da Anthropic, e não tem ligação com eles. Ele usa a API oficial da Meta dentro das regras dela: você cria o seu próprio app e usa o seu próprio token.
