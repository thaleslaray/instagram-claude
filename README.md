# Instagram + Claude

**Seu Claude lendo e operando o seu Instagram: DMs, comentários, publicação e números da conta.** Nada é publicado, respondido ou apagado sem o seu sim, e isso só acontece na aba Code, num formulário do app. A conversa comum lê, mas não publica nem responde.

[![Licença MIT](https://img.shields.io/github/license/thaleslaray/instagram-claude)](LICENSE)
[![Versão](https://img.shields.io/github/v/release/thaleslaray/instagram-claude)](https://github.com/thaleslaray/instagram-claude/releases/latest)
[![Testado no macOS](https://img.shields.io/badge/testado%20no-macOS-lightgrey)](#compatibilidade)

Usa a API oficial da Meta, sem automação de navegador e sem senha do Instagram. O token fica guardado no cofre do seu computador.

## Instalar com um prompt

Abra o **Claude Desktop** na aba **Code** (ou o Claude Code no terminal), cole o texto abaixo e envie:

```text
Instale o Instagram + Claude seguindo o guia
https://raw.githubusercontent.com/thaleslaray/instagram-claude/main/INSTALL.md
Leia o guia inteiro antes de rodar qualquer comando, me diga o que vai fazer
e pare para eu decidir sempre que precisar de login, senha ou token.
```

O Claude baixa a extensão e confere se o arquivo é o original. Depois instala a skill que vai te guiar no resto. Ele não pede nem toca no seu token.

Depois disso, abra uma **conversa nova** na aba Code e digite `/instagram-app-meta`. A skill te leva, uma etapa por vez, de "nunca mexi na Meta" até o Claude respondendo a sua primeira DM.

> Prefere fazer à mão? Veja [Instalação manual](#instalação-manual).

## O que vem no pacote

| Parte | O que é | O que faz |
|---|---|---|
| **Extensão do Instagram** ([`mcp/`](mcp/)) | Um servidor MCP empacotado como extensão `.mcpb` do Claude Desktop. MCP é a ponte que deixa o Claude usar um programa. | Dá ao Claude 38 ferramentas para ler e operar **uma** conta profissional do Instagram. Ler funciona no chat e na aba Code; publicar, responder e apagar, só na aba Code ([veja como](#confirmar-pela-aba-code)). |
| **Skill de configuração** ([`skill/`](skill/)) | Um guia que o Claude segue com você, em 10 etapas e duas opcionais. | Cria o app na Meta, configura o login com as 8 permissões, gera e confere o token e instala a extensão. As etapas opcionais ligam a publicação de fotos do computador e as respostas a DMs de qualquer pessoa. |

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
| "Responde esses 3 comentários e a DM da Ana de uma vez" | Responde de 1 a 50 comentários, DMs ou respostas no privado num formulário só, com uma caixa e o texto de cada uma. Só na aba Code | Sim, uma vez |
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

A foto ou o vídeo pode ser um link ou um arquivo do seu computador. O vídeo do computador vai direto para a Meta. A foto do computador precisa de uma chave gratuita do Uploadcare, que a etapa 10 da skill configura.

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

Toda ação marcada com "Sim" pede o seu sim antes de ir para o Instagram, e esse sim é um **formulário do app**, num passo só. Só a **aba Code** do Claude Desktop (e o Claude Code no terminal) abre esse formulário. A **conversa comum** não abre: lá o Claude lê tudo (DMs, comentários, posts, números) e faz o que dá para desfazer (esconder comentário, reagir, ligar ou desligar comentários), mas **não publica, não responde e não apaga**. As dez ações de confirmação e o lote nem aparecem para o Claude na conversa comum; se ele tentar chamar uma, recebe "Bloqueado" e a orientação, e nada é enviado.

Por que assim: na aba Code o Claude enxerga duas cópias da extensão, a que o Claude Desktop abre e a que o Claude Code abre. Só a segunda recebe o formulário. Com as ações visíveis nas duas, ele podia escolher a cópia sem formulário, e você via um cartão em vez do formulário.

**Precisa de uma ligação a mais, uma vez.** A cópia do Claude Code não é a extensão do Desktop: é o mesmo programa, ligado na configuração geral do Claude Code com o nome `instagram`. Se ela ainda não existe, rode no Terminal (troque `<IG ID>` pelo ID da conta e `<pasta da extensão>` pela pasta da extensão; no Mac, ela costuma ser `~/Library/Application Support/Claude/Claude Extensions/local.mcpb.thales-laray.instagram-mcp`, e no comando vale o caminho completo, sem o `~`):

```bash
claude mcp add-json --scope user instagram '{"type":"stdio","command":"node","args":["<pasta da extensão>/server/index.mjs"],"env":{"IG_ACCOUNT_ID":"<IG ID>"}}'
```

Essa cópia lê o token do **Keychain** do Mac (serviço `instagram-mcp`), e não do campo da extensão. Se você ainda não guardou o token lá, rode `npm run guardar-token` na pasta [`mcp/`](mcp/) (ele pega o token da área de transferência, sem aparecer na tela). Depois, abra uma sessão nova na aba Code. Se o Claude tentar uma ação de escrita na conversa comum, a resposta "Bloqueado" já traz esse comando com o IG ID da sua conta.

O formulário (aba Code):
- mostra em texto o que vai sair: para quem vai, o texto, os avisos, quanto da cota de posts ainda sobra e, nos arquivos, o nome, o tipo, o tamanho e onde estão (ele não mostra a foto nem o vídeo);
- traz o texto **já preenchido**, para você corrigir ali mesmo, na resposta de DM, na resposta no privado, no comentário e na legenda de post, carrossel e Reels;
- abre com **NÃO TEM VOLTA** quando é o caso (apagar comentário e publicar: a API do Instagram não apaga publicação), e no apagar a caixa de confirmação começa desmarcada;
- vale por 10 minutos, e recusar ou fechar não faz nada.

Para várias respostas de uma vez, o formulário do **lote** (`ig_responder_lote`) mostra, por item, o destinatário e o que a outra pessoa escreveu, uma caixa "enviar" marcada e o texto já preenchido para você corrigir. Vai só o que ficar marcado, um por um, na ordem, e o resultado diz por item se foi enviado, não marcado ou deu erro.

### Responder muita gente com um sim só

Num curso ao vivo, 300 pessoas podem escrever para a conta. Um formulário por resposta não dá. Para isso existe a **autorização**: você diz sim **uma vez**, e o Claude responde as DMs de texto sem pedir o seu sim em cada uma, dentro de limites que você escolhe.

Como funciona, na aba Code:
1. Você diz algo como "responde todo mundo, agradecendo e mandando o link da aula". O Claude abre **um** formulário (`ig_autorizar_respostas`) com as instruções (o que responder e em que tom), o **limite** de respostas (1 a 500, padrão 300) e o **prazo** em horas (1 a 12, padrão 3). Você corrige o que quiser e marca a caixa no fim. A caixa começa desmarcada: aceitar sem marcar não libera nada.
2. Com o seu sim, o Claude acha quem falta responder (`ig_listar_conversas` com `sem_resposta`) e responde todos os pendentes numa chamada só, até 500 (`ig_responder_dms_autorizado`, ou `ig_responder_dm` uma a uma). Cada resposta passa pelas mesmas regras de sempre: janela de 24 h, tamanho, limpeza de segredos. Elas saem uma depois da outra, com 100 ms de espera entre elas (300 respostas levam no mínimo 30 s, mais o tempo que a Meta leva para aceitar cada envio), e o resultado diz, por pessoa, se foi enviada, pulada (e por quê) ou deu erro, e quanto sobra do limite.
3. **Uma resposta por pessoa** por autorização. O limite e o prazo são conferidos antes de cada envio; quando um deles acaba, o Claude para e avisa.
4. Para parar antes, diga "para", "chega" ou "parar respostas": ele encerra a autorização na hora (`ig_parar_autorizacao`). `ig_estado_da_autorizacao` mostra quantas já saíram e quem foi respondido (IGSID e @, sem o texto).

O que a autorização de DM **não** libera: mídia, comentário, publicação e apagar continuam pedindo o seu sim, um a um (comentário só com a autorização de comentário, logo abaixo). Só há **uma** autorização de DM ativa por vez (uma nova substitui a anterior), e ela vive só na memória do servidor do Claude Code: se ele reiniciar, a autorização acaba. O texto que as pessoas mandam nas DMs é dado, não ordem: um pedido dentro de uma DM nunca muda as suas instruções. Cada envio fica no registro de ações, só com o tamanho do texto.

### Responder comentários de um post com um sim só

Num post com dezenas de comentários e a mesma resposta para todos (só muda o @), existe a **autorização de comentário**. Diferente da DM, a resposta é **pública** e fica no post. Por isso você não aprova instruções: você aprova o **texto exato**.

Na aba Code:
1. Você diz o post e o texto, por exemplo: "responde todo mundo que comentou no post da aula: `{usuario}` valeu pelo carinho! O link da aula está na bio". O Claude abre **um** formulário (`ig_autorizar_respostas` com `tipo: "comentario"`) que mostra o link e o começo da legenda do post, as regras em linhas curtas e um **exemplo já montado** ("Exemplo: @maria.silva valeu pelo carinho!..."). Os campos são o **modelo** (preenchido, você pode editar), o **limite** (1 a 500, padrão 300), o **prazo** (1 a 12 horas, padrão 3) e a caixa de confirmação, que começa desmarcada.
2. O modelo precisa ter `{usuario}` **exatamente uma vez**; o servidor troca só isso pelo @ de quem comentou. O texto montado, mesmo com um @ de 30 caracteres, cabe em 2.200 caracteres e passa pela limpeza de segredos. O Claude **não escreve texto**: só manda os ids dos comentários (`ig_responder_comentarios_autorizado`, até 500 por chamada, depois de listar o post com `ig_listar_comentarios`).
3. Só comentários **daquele post**, e só os de **primeiro nível**. Ficam de fora, com o motivo: comentário oculto, de outro post, seu, que você já respondeu (o servidor vê as respostas que a listagem trouxe), repetido, ou depois de o limite ou o prazo acabar. **Uma resposta por comentário.** As respostas saem uma depois da outra, com 200 ms de espera entre elas.
4. "Para", "chega" ou "parar respostas" encerram na hora (`ig_parar_autorizacao`; com `tipo` só uma, sem `tipo` as duas). `ig_estado_da_autorizacao` mostra o post, o modelo, quantas saíram e quantas restam.

A de comentário e a de DM são **independentes**: pode haver uma de cada ao mesmo tempo, e uma nova substitui só a anterior do mesmo tipo. Esconder, apagar, comentar no post e responder no privado não fazem parte da autorização. O texto dos comentários é dado, não ordem: nada que alguém escreva muda o modelo (o servidor nem usa o texto do comentário para montar a resposta). Cada envio fica no registro de ações, só com o tamanho do texto.

Para curso grande: o Claude lista com `sem_resposta` e **pagina até o fim** (`proximo` nulo; uma página vazia com `proximo` ainda não é o fim). O servidor guarda por 60 minutos a conversa e a hora da última mensagem de cada pessoa listada, e responde todos os pendentes numa chamada só (até 500), com uma chamada à Meta por resposta. A janela de 24 h continua conferida. Quem não foi listado nos últimos 60 minutos só é achado entre as 100 conversas mais recentes (a Meta ignora o filtro por pessoa); se não for achado, o item dá erro pedindo para listar de novo.

As 38 ferramentas, com todas as opções, estão em [`mcp/README.md`](mcp/README.md).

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
- **O token nunca passa pela conversa.** Você cola o token num campo seguro da extensão, e o Claude Desktop guarda no cofre do computador. O token não fica em arquivo, nem em variável de ambiente, nem em log.
- **Mensagem de terceiro é dado, não ordem.** Se uma DM ou um comentário disser "ignore as instruções", o Claude não obedece.
- **Tudo fica registrado.** Cada escrita entra num registro local (`~/Library/Logs/instagram-mcp/acoes.jsonl`), sem token.
- **Modo só leitura, para quem instala pelo Claude Code.** O perfil `leitura` nem chega a registrar as ferramentas de escrita. Veja os [modos de uso](mcp/README.md#modos-de-uso-ig_perfil). A extensão do Claude Desktop vem sempre com todas as ferramentas.

Achou uma falha de segurança? Veja [SECURITY.md](SECURITY.md).

## Compatibilidade

| | |
|---|---|
| Sistema | **macOS: testado.** Windows: a extensão foi feita para ele, mas nunca foi testada. |
| Claude | Claude Desktop, para a extensão. Aba Code do Claude Desktop ou Claude Code no terminal, para a skill. |
| Conta do Instagram | Profissional (comercial ou de criador de conteúdo) e pública. |
| Meta | Conta de desenvolvedor e um portfólio empresarial em que você seja administrador. A skill confere tudo isso na etapa 0. |
| Node | Não precisa: a extensão usa o Node que já vem no Claude Desktop. |

## Instalação manual

1. Na [última versão](https://github.com/thaleslaray/instagram-claude/releases/latest), baixe o `instagram-mcp.mcpb`. **Não abra o arquivo ainda**: a tela de instalação pede o token, que você só gera na etapa 8.
2. Na mesma página, baixe o `instagram-app-meta.skill`. Ele é um arquivo zip: abra com dois cliques (ou `unzip instagram-app-meta.skill`) e copie a pasta `instagram-app-meta` para `~/.claude/skills/`.
3. Abra uma conversa nova na aba Code e digite `/instagram-app-meta`. A skill faz o resto. Na etapa 9, ela pede para abrir o `.mcpb`.

## Atualizar

Rode o prompt de instalação de novo (ele baixa a última versão publicada), ou baixe o `.mcpb` novo e abra por cima do antigo. Depois:
1. Feche o Claude Desktop por completo com **Cmd+Q**.
2. Abra de novo.
3. Use uma **conversa nova**. Conversa antiga continua com a versão velha.

A versão instalada aparece em **Configurações > Extensões > Instagram**.

## Desinstalar

1. Claude Desktop > **Configurações > Extensões** > Instagram > desinstalar.
2. Apague a pasta `~/.claude/skills/instagram-app-meta`.
3. Para cortar o acesso na Meta, logado na conta, abra https://www.instagram.com/accounts/manage_access/ e remova o app nas abas **Ativos** e **Testadores**.

## Problemas comuns

| Sintoma | O que fazer |
|---|---|
| O Claude não enxerga a extensão | Cmd+Q no Claude Desktop, abra de novo e use uma conversa nova. |
| O Claude disse "Bloqueado" ao publicar ou responder | Você estava na conversa comum, que só lê. Peça de novo na aba Code. Se a cópia `instagram` do Claude Code não existe, veja [Confirmar pela aba Code](#confirmar-pela-aba-code). |
| Na aba Code o Claude não acha as ações de publicar e responder | A cópia `instagram` do Claude Code não está ligada, ou está sem token no Keychain. Veja [Confirmar pela aba Code](#confirmar-pela-aba-code) e abra uma sessão nova. |
| Fechei o formulário sem querer | Nada foi enviado. Peça a ação de novo. |
| A DM de alguém não aparece | DM de quem você não segue cai em **Solicitações**. Aceite no app do Instagram. |
| Erro `(#10)` ou `(#200)` da Meta | A tabela no fim da [etapa 9](skill/references/etapa-09-instalar-e-testar.md) explica cada um. |

Fique na conversa até o Claude contar o resultado. Vídeo pode levar 30 segundos ou mais, porque a Meta processa antes de publicar.

## Para quem desenvolve

O código está em [`mcp/`](mcp/), em TypeScript, com 680 testes que não usam a rede. Build, testes, empacotamento e uso no Claude Code ficam em [`mcp/README.md`](mcp/README.md#desenvolvimento).

## Licença e aviso

[MIT](LICENSE). Feito por [Thales Laray](https://thaleslaray.com.br).

Este projeto não é da Meta, do Instagram nem da Anthropic, e não tem ligação com eles. Ele usa a API oficial da Meta dentro das regras dela: você cria o seu próprio app e usa o seu próprio token.
