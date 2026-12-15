# Changelog

O que mudou em cada versão do conector do Instagram, da mais nova para a mais antiga. Os arquivos de cada versão estão nas [releases do GitHub](https://github.com/thaleslaray/instagram-claude/releases).

## v0.12.1 (2026-12-15)

O plugin do Claude Code vira o caminho principal de instalação: README, guia de instalação e skill ensinam o plugin, e a extensão fica opcional, para a conversa comum. O guia de instalação deixa o Claude fazer tudo sozinho (plugin, atualização automática e limpeza das cópias antigas). A etapa 9 da skill guarda o token pela página de contas. O plugin ganha as opções protegidas do token e da senha de administração do Worker.

## v0.12.0 (2026-12-15)

Plugin do Claude Code com atualização automática: na aba Code, /plugin marketplace add thaleslaray/instagram-claude e /plugin install instagram@instagram-claude (traz o conector e a skill). Assistente de IA da Meta: o Worker não responde por cima dele e o erro vira frase clara. Quem chega por anúncio Click-to-Direct pode ser respondido pelo Worker por 7 dias. Insights novos (visualizações, espectadores, seguidores ativos e perfil em porcentagem). Legenda no story e media_url opcional. A extensão guarda o endereço do Worker mesmo com o token só no cofre.

## v0.11.2 (2026-12-09)

Página de contas redesenhada: lista limpa por cliente, contas como fichas, renomear e remover dentro de "Editar", contas repetidas numa linha só e um único bloco destacado para adicionar conta, com modo escuro e coluna única no painel estreito.

## v0.11.1 (2026-12-09)

O Worker ganhou número de versão (o mesmo do conector), e o conector avisa quando o Worker está atrasado: 'publique o Worker de novo (peça: atualizar o Worker)'. Novo passo na skill para atualizar o Worker de quem já tem um: baixar de novo, publicar por cima, mandar os tokens, conferir as regras e assinar comments no app.

## v0.11.0 (2026-12-09)

Comentário vira DM: regra automática no Worker que responde quem comenta uma palavra (ou qualquer comentário) em todos os posts ou nos escolhidos, com DM no privado (texto, botões ou cartão) e resposta pública sorteada entre até 5 variações, com o @ da pessoa. Regras da Meta embutidas (uma DM por comentário, até 7 dias, 750 por hora). A lista de disparos mostra o que foi pulado e por quê, também nas regras de DM. Para usar: publique o Worker de novo e assine o evento comments no app da Meta (a skill ensina).

## v0.10.4 (2026-12-09)

Regras de resposta automática respondem toda vez por padrão (a trava 'uma vez por pessoa' agora vem desligada e só vale quando pedida); formulários de regra mostram o @ da conta, nunca o número. O Worker precisa ser publicado de novo para valer o padrão novo.

## v0.10.3 (2026-12-09)

Prévia com setas e bolinhas para passar os itens do carrossel e dos cartões de DM.

## v0.10.2 (2026-12-09)

O conector nunca abre o navegador do computador: a página de contas e a prévia com imagens abrem no navegador do Claude, ao lado. A prévia virou o passo ig_previa, antes do envio (a imagem sobe e é conferida uma vez só); onde não há navegador do Claude, o endereço aparece como link.

## v0.10.1 (2026-12-09)

Correções do uso real da 0.10.0: o Worker publica e responde de verdade (pedidos à Meta com redirect manual, que a Cloudflare exige) e faz os pedidos de dentro do cofre, num lugar fixo; conta que some do token vira aviso no painel e no estado do token; o conector confere o dono do post ou comentário antes de agir com várias contas; ice breakers, menu e boas-vindas pelo ID da conta; instruções corretas sobre esconder e ligar comentários (direto, sem formulário); lista de agendados mostra as tentativas que falharam; aviso na skill sobre a verificação da Meta na primeira publicação; ajustes de texto.

## v0.10.0 (2026-12-09)

Várias contas e clientes (agência): várias contas do Instagram no mesmo conector, página local para adicionar e remover contas, nome do cliente por portfólio, conta em cada resultado e no formulário, painel da manhã (ig_painel) e ficha de cada cliente (ig_ficha). Horários no fuso do computador. Cartão de DM aceita imagem do computador e confere a imagem antes de enviar; prévia visual no navegador junto com o formulário. Worker com várias contas (respostas automáticas por cliente) e agendamento de posts 24 h pelo Worker (ig_agendar, ig_listar_agendados, ig_reagendar, ig_cancelar_agendado).

## v0.9.0 (2026-12-08)

Botões e cartão nas DMs e respostas no privado, quick replies, ice breakers, menu, mensagem de boas-vindas, complementos de legenda, resposta no privado na autorização em massa e o motor de regras de respostas automáticas (gerido pelo conector). O receptor de webhook com fila (pasta webhook-fila, um Worker separado) ainda está em teste e não faz parte desta extensão.

## v0.8.4 (2026-12-07)

Formulário de DM sem a hora em que a janela de 24 h fecha: era dado técnico, repetido por pessoa no lote, e não mudava a decisão. Se a janela fechar antes do envio, o resultado daquela pessoa já diz. O único aviso que fica na DM é o de texto perto do limite de tamanho.

## v0.8.3 (2026-12-07)

Mensagem igual para todos e o nome no lugar do @. ig_responder_lote e ig_responder_dms_autorizado aceitam texto_comum, com {nome} (primeiro nome do perfil de quem mandou DM) e {usuario} (o @, em comentário público): o formulário mostra uma caixa por pessoa e um campo de mensagem só. Se o Claude mandar textos que só diferem no nome ou no @, o servidor junta num campo só. DM que começa com saudação e o @ da pessoa sai com o primeiro nome (ou sem nome, se o perfil não tiver), nunca com o @.

## v0.8.2 (2026-12-07)

Formulários enxutos: o dono lê só para quem, o quê e o aviso que muda a decisão. Saem os números internos (IGSID, ids), as frases que explicam a tela, os bytes e o prazo do formulário; avisos só quando importam (janela da DM fechando em menos de 2 h, texto perto do limite, cota acima de 90, mídia por link não conferida, legenda que a Meta recusaria). Lote, autorização, respostas e publicações ganham textos curtos. Nas DMs, o Claude passa a cumprimentar pelo primeiro nome, não pelo @. Autoteste isolado da pasta de dados real.

## v0.8.1 (2026-12-07)

Token e ID colados no campo da extensão passam a valer também na aba Code. Ao iniciar, a cópia aberta pelo Claude Desktop guarda o token no cofre do computador (Keychain no Mac; arquivo cifrado pela proteção de dados do Windows, DPAPI, no Windows) e o ID da conta num arquivo de configuração; a cópia ligada no Claude Code lê dali. Quem instala só a extensão não precisa mais do npm run guardar-token, e o comando de ligar a aba Code fica sem o ID da conta. O Windows ainda não foi provado numa máquina real.

## v0.8.0 (2026-12-07)

Um sim só, para tudo. ig_autorizar_respostas libera DMs e comentários de todos os posts num formulário só (dm e comentarios, posts todos ou uma lista), com instruções e texto modelo opcional; sem modelo, o Claude escreve cada resposta de comentário seguindo as instruções, como na DM. Limite até 1000 (DMs e comentários juntos) e prazo até 24 h. A autorização fica guardada e vale até o prazo mesmo se o servidor reiniciar, dividida com trava entre as cópias do servidor. Formulários valem 30 minutos. O lote, para quando o dono quer revisar cada resposta, vai até 15 itens; para mais, o Claude usa a autorização. Campos sobrando são ignorados em vez de recusados. A chamada antiga com tipo continua funcionando.

## v0.7.0 (2026-12-06)

Autorização em massa para responder comentários. ig_autorizar_respostas ganha o tipo comentario: um formulário só, com o post escolhido, o texto modelo exato (com {usuario} no lugar do @), o limite e as horas. Depois disso, ig_responder_comentarios_autorizado responde até 500 comentários desse post numa chamada, montando cada resposta com o seu modelo e trocando só o @; o Claude não escreve texto. Pula comentário oculto, da própria conta, já respondido pela conta e repetido. Uma resposta por comentário, 5 por segundo. As autorizações de DM e de comentário são independentes, e parar e estado aceitam o tipo.

## v0.6.1 (2026-12-06)

Envio rápido: as travas de quantidade e ritmo eram do servidor, não da Meta. O envio agora sai a 10 por segundo (texto) e 5 por segundo (mídia), separado da leitura de conversas, que continua a 2 por segundo como a Meta exige. ig_responder_dms_autorizado aceita até 500 respostas numa chamada só, e ig_responder_lote até 50 itens por formulário. Resposta no privado ganha um contador de 700 por hora (a Meta aceita 750). Avisos de andamento a cada 10 envios. As regras de segurança não mudaram.

## v0.6.0 (2026-12-06)

Autorização em massa: responder muita gente com um sim só. Na aba Code, ig_autorizar_respostas abre um formulário com as suas instruções, um limite (até 500) e um prazo (até 12 h); depois disso o Claude responde as DMs por texto sem pedir seu sim em cada uma, até bater o limite ou o prazo, ou até você mandar parar. Uma resposta por pessoa por autorização, só texto, só para quem escreveu; a autorização acaba se o servidor reiniciar. Novos: ig_responder_dms_autorizado (até 50 por chamada), ig_parar_autorizacao, ig_estado_da_autorizacao, e o filtro sem_resposta em ig_listar_conversas, que acha quem falta responder sem o teto das 100 conversas.

## v0.5.0 (2026-12-06)

Formulário do app no lugar do cartão. Na aba Code, publicar, responder e apagar abrem o formulário do app, com o texto já preenchido para editar, e a ação sai depois do seu sim, num passo só. Novo: ig_responder_lote, até 10 respostas (comentário, DM ou no privado) num formulário só. As ações de escrita passam a existir só na cópia ligada no Claude Code (aba Code); na conversa comum o Claude lê, mas não publica nem responde. Para ligar: claude mcp add-json --scope user instagram (comando completo no README, seção Confirmar pela aba Code). Essa cópia lê o token do Keychain do Mac, gravado por npm run guardar-token.

## v0.4.26 (2026-11-25)

Etapa 0 sem terminal: o MCP da Meta agora é adicionado como conector do Claude Desktop (Personalização > Conectores > Adicionar > Adicionar conector personalizado, URL https://mcp.facebook.com/devtools) e conectado com um clique, em vez de claude mcp add e /mcp. As etapas 0 e 3 refazem o consentimento pelo conector (Desvincular e Conectar). A extensão é a mesma da v0.4.25, só com a versão nova.

## v0.4.25 (2026-11-25)

Correções do teste real de aluno do zero, com app novo, das etapas 2 a 11d e resposta para quem não é testador. Na 11c, app novo só publica com URL de privacidade, URL de exclusão de dados, ícone de 1024 x 1024 e categoria: o Worker do botão agora serve um ícone pronto em /icone.png, a skill manda escolher Negócio e Páginas e leva direto para a página Publicar (/go_live/). A 11a cobre a escolha de conta da Cloudflare, e a etapa 1 diz para seguir se o Remover não pegar. A extensão é a mesma da v0.4.24, só com a versão nova.

## v0.4.24 (2026-11-24)

O Worker do botão da etapa 11 agora serve a política de privacidade (/privacidade) e a exclusão de dados (/exclusao-de-dados), as duas URLs que a Meta pede para publicar o app. Testado: a Meta aceitou as URLs e publicou um app de teste. A etapa 11c manda usar essas páginas, e a chave do painel antigo se chama Ao vivo. A extensão é a mesma da v0.4.23, só com a versão nova.

## v0.4.23 (2026-11-24)

Etapa 11c: publicar o app (modo Live) é obrigatório para responder DMs de quem não tem papel no app; a Meta só manda o aviso de mensagem com o app publicado. A skill confere pelo MCP o modo, a URL da política de privacidade e a categoria, e explica que publicar não é a análise do app. A extensão é a mesma da v0.4.22, só com a versão nova.

## v0.4.22 (2026-11-24)

Correções do teste de aluno do zero: na etapa 8b o Claude roda a conferência do token (copiar o comando apagava o token da área de transferência); na 9d o perfil do teste precisa ser testador do app; ajustes na etapa 11 e no windows.md. A extensão é a mesma da v0.4.21, só com a versão nova.

## v0.4.21 (2026-11-24)

Etapa 11b: o Claude cadastra o webhook pelo MCP da Meta (tópico instagram, campo messages, verify_token instagram-claude). O aluno não cola mais nada no painel, só confere a coluna Assinatura do webhook. Testado ponta a ponta, com resposta enviada a uma DM nova. A extensão é a mesma da v0.4.20, só com a versão nova.

## v0.4.20 (2026-11-24)

Webhook da etapa 11 sem senha para inventar: o botão Deploy to Cloudflare já vem com o Verificar token (instagram-claude). Botão testado de ponta a ponta, e a etapa 11 descreve as telas como elas são. A extensão é a mesma da v0.4.19, só com a versão nova.

## v0.4.19 (2026-11-24)

O webhook da etapa 11 agora mora neste repositório, na pasta webhook/, com o botão Deploy to Cloudflare. A etapa 11 e o README apontam para ela. A extensão é a mesma da v0.4.18, só com a versão nova.

## v0.4.18 (2026-11-24)

Etapa 11 opcional na skill: responder DMs de qualquer pessoa. Ela cria o webhook com um botão (instagram-webhook-template), liga a assinatura do webhook da conta e publica o app. O erro (#10) 2534022 passa a apontar primeiro para essa etapa. A extensão é a mesma da v0.4.17, só com a versão nova.

## v0.4.17 (2026-11-18)

Descrição nova da extensão, no formato da do WhatsApp. A instalação passa a baixar sempre da última release (extensão, arquivo de conferência e pacote da skill), sem versão escrita no INSTALL. O servidor é o mesmo da v0.4.16.

## v0.4.16 (2026-11-18)

**Substituída pela [v0.4.17](https://github.com/thaleslaray/instagram-claude/releases/tag/v0.4.17).** Lançamento passa a sair por comando, com conferência antes da tag. A skill e a extensão são as mesmas da v0.4.15, só com a versão nova.

## v0.4.15 (2026-11-18)

**Substituída pela [v0.4.16](https://github.com/thaleslaray/instagram-claude/releases/tag/v0.4.16)**, que tem a mesma skill e a mesma extensão. INSTALL com a contagem de etapas igual à da skill (0 a 9, e a 10 opcional).

## v0.4.14 (2026-11-18)

**Substituída pela [v0.4.15](https://github.com/thaleslaray/instagram-claude/releases/tag/v0.4.15)**, que só corrige uma frase do INSTALL. A instalação volta a trazer a skill original do conector (`/instagram-app-meta`): a v0.4.13 saiu, por engano, com o roteiro do ManyCraft. Na skill, pôr a conta no portfólio passou a vir antes do testador (etapas 6 e 7) e a etapa 0 confere app, portfólio e conta quando já existem. A extensão é a mesma da v0.4.12, só com a versão nova.

## v0.4.13 (2026-11-18)

**Substituída pela [v0.4.14](https://github.com/thaleslaray/instagram-claude/releases/tag/v0.4.14). Não instale por esta versão.** Ela saiu, por engano, com a skill do ManyCraft na pasta `skill/` no lugar da skill do conector (`/instagram-app-meta`). A extensão é a mesma da v0.4.12, só com a versão nova.

## v0.4.12 (2026-11-18)

Depois do clique no cartão, o Claude fica sabendo: o cartão deixa o resultado no contexto da próxima resposta e, no Claude Code, a ferramenta ensina o Claude a vigiar o registro de ações para seguir sozinho.

## v0.4.11 (2026-11-12)

Primeira versão pública.

- Extensão do Instagram para o Claude Desktop (`instagram-mcp.mcpb`): 33 ferramentas, cartão de prévia com confirmação por clique, token no cofre do computador.
- Skill `instagram-app-meta`: guia de 10 etapas para criar o app na Meta, gerar o token e instalar a extensão.

SHA-256 do `instagram-mcp.mcpb`: `a3db0b2af2b9e44a661158488ed7a309b5d00f301e2864f8d4b48e90c3bb8557`

Instalação: veja o README.
