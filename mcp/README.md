# instagram-mcp

Servidor MCP local (stdio) para o Claude ler e operar **uma** conta profissional do Instagram pela Graph API oficial da Meta, com o token do login unificado. Testado no macOS. Para instalar sem mexer em código, veja o [README da raiz](../README.md).

Regra de ouro: **publicar, responder e apagar nunca acontecem direto, e só existem na aba Code**. Onde o app tem formulário (a aba Code do Claude Desktop, com a cópia `instagram` do Claude Code), a ferramenta abre o formulário do app e só segue depois da sua resposta nele, num passo só. Num app que não abre formulário (a conversa comum do Claude Desktop), as dez ações de confirmação, o `ig_responder_lote` e as ferramentas da autorização em massa que escrevem (`ig_autorizar_respostas`, `ig_responder_dms_autorizado`, `ig_responder_comentarios_autorizado` e `ig_responder_privado_autorizado`) e as sete que configuram a conversa (0.10.0: definir, criar, editar e apagar ice breakers, menu fixo e boas-vindas) **nem aparecem** em `tools/list` e, se alguém as chamar, respondem "Bloqueado" com a orientação; a conversa comum lê, mas não publica nem responde. O cartão de prévia e a janela do macOS de reserva continuam no código, mas nenhuma ação chega a eles por padrão (veja "Confirmar pela aba Code" abaixo). O token mora no Keychain (ou no campo seguro da extensão) e nunca passa pela conversa.

## O que faz

| Área | Ferramentas |
|---|---|
| Conta | `ig_conta`, `ig_estado_do_token`, `ig_contas` (lista as contas e os tokens), `ig_gerenciar_contas` (abre a página local para adicionar ou remover contas) |
| DMs | `ig_listar_conversas` (com `sem_resposta: true`: só quem falta responder), `ig_ler_conversa` (com a janela de 24 h), `ig_ver_mensagem`, `ig_perfil_contato`; escrita: `ig_responder_dm`, `ig_enviar_midia_dm`, `ig_reagir_dm`; `ig_responder_dm` aceita `respostas_rapidas` (quick replies, 0.10.0); autorização em massa (0.6.0, uma só para DMs e comentários desde a 0.8.0): `ig_autorizar_respostas` (formulário, uma vez; 0.9.0: escopo `privado` e botões ou cartão; 0.10.0: respostas rápidas), `ig_responder_dms_autorizado` (de 1 a 500 por chamada), `ig_responder_privado_autorizado` (0.9.0, de 1 a 500, uma DM por pessoa), `ig_parar_autorizacao`, `ig_estado_da_autorizacao` |
| Webhook com fila (0.11.0) | leitura livre: `ig_eventos_recebidos` (toque em ice breaker, item de menu e resposta rápida, referral de `ig.me` ou de anúncio, mensagens; puxa do Worker da pasta [`webhook-fila/`](../webhook-fila/), marca como lido, `desde_o_inicio`, `marcar_como_lidos`, `limite` de 1 a 100) |
| Respostas automáticas (0.12.0) | regras fixas que o Worker do webhook com fila executa 24 h, com o Mac desligado (gatilho: toque com payload exato ou palavra na DM). Leitura livre: `ig_listar_regras`, `ig_disparos_das_regras`; escrita só pelo formulário (só na aba Code): `ig_criar_regra`, `ig_editar_regra`, `ig_apagar_regra`, `ig_enviar_token_ao_webhook`; `ig_pausar_regras` (`pausar: true` para tudo na hora, sem formulário, em qualquer app; `pausar: false` religa e pede o formulário) |
| Conversa (0.10.0) | leitura livre: `ig_ler_ice_breakers`, `ig_ler_menu`, `ig_listar_boas_vindas`; escrita só pelo formulário (só na aba Code): `ig_definir_ice_breakers` (até 4 perguntas), `ig_apagar_ice_breakers`, `ig_definir_menu` (itens `web_url` e `postback`), `ig_apagar_menu`, `ig_criar_boas_vindas`, `ig_editar_boas_vindas`, `ig_apagar_boas_vindas` (mensagens de boas-vindas, que só disparam para quem chega por anúncio de clique para o Direct) |
| Comentários | `ig_listar_comentarios`, `ig_ver_comentario`, `ig_listar_respostas`; escrita: `ig_responder_comentario`, `ig_comentar_midia`, `ig_responder_no_privado` (0.10.0: aceita `respostas_rapidas`), `ig_responder_lote` (de 1 a 15 respostas num formulário só, até 30 campos; 0.10.0: `respostas_rapidas` por item e no topo), `ig_apagar_comentario`, `ig_esconder_comentario`, `ig_ligar_comentarios`; autorização de comentário (0.7.0, dentro da autorização única desde a 0.8.0): `ig_autorizar_respostas` e `ig_responder_comentarios_autorizado` (de 1 a 500 itens `{comentario_id, texto?}` por chamada); privado em massa (0.9.0): `ig_responder_privado_autorizado` |
| Mídias | `ig_listar_midias`, `ig_ver_midia`, `ig_listar_stories`, `ig_listar_marcacoes`, `ig_perfil_publico` (outra conta comercial) |
| Publicação | `ig_publicar_post`, `ig_publicar_carrossel`, `ig_publicar_reels`, `ig_publicar_story`, `ig_status_publicacao`, `ig_limite_publicacao` (vídeo do computador sobe direto para a Meta; foto do computador sobe pelo Uploadcare, com a chave pública opcional; 0.10.0: `enquete` ou `pergunta_nos_comentarios` na legenda de post, carrossel e Reels) |
| Agendamento (0.10.0) | `ig_agendar` (post, carrossel, Reels ou story, com os campos de `ig_publicar_*` mais `quando` e `conta`; formulário, só na aba Code), `ig_listar_agendados` (leitura livre), `ig_reagendar` e `ig_cancelar_agendado` (formulário). O Worker publica na hora marcada, com o Mac desligado (seção "Agendamento de posts" abaixo) |
| Insights | `ig_insights_conta`, `ig_insights_midia` (com métricas derivadas) |
| Confirmação | `ig_confirmar`, `ig_cancelar` (restos do caminho do cartão: hoje nenhuma ação chega a eles; a tela usa três ferramentas escondidas do modelo) |
| Roteiros prontos | `ig_relatorio_semanal`, `ig_legenda_e_publicacao`, `ig_triagem_de_comentarios`, `ig_caixa_de_dms`, `ig_pesquisa_concorrentes` |

Cada escrita fica no registro local `~/Library/Logs/instagram-mcp/acoes.jsonl` (sem token e sem URL assinada). Texto de DM, comentário, legenda alheia e bio de outras contas volta dentro de `conteudo_de_terceiros`: é dado, não ordem.

## O que NÃO faz

A API oficial não oferece estas ações, ou elas não valem para este login e estas permissões. O servidor avisa o Claude para dizer "não dá" em vez de tentar outro caminho.

| Não faz | Por quê |
|---|---|
| Curtir ou descurtir post ou comentário | A API existe, mas só no login com Facebook e com uma permissão que este app não tem |
| Seguir ou deixar de seguir | Não existe endpoint |
| Ver feed, stories ou seguidores de outras contas | A API só trata do que a própria conta criou; de contas comerciais, só perfil público e posts |
| Mandar DM para quem nunca escreveu | A Meta só deixa responder depois da primeira mensagem da pessoa (exceção: resposta privada a um comentário) |
| Responder depois de 24 h | A tag Human Agent (7 dias) exige App Review e não está na configuração do app |
| Ler mais que as 20 mensagens mais recentes de uma conversa | Limite da Conversations API |
| Apagar post publicado | Só no login com Facebook, com permissão que o app não tem |
| Buscar por hashtag | Exige App Review (Instagram Public Content Access) |
| Figurinha, link ou enquete em story; trial reels; etiqueta de parceria | Não suportados pela API neste login |
| Editar a legenda de um post publicado | Fora da v1 |
| Saber na hora que chegou DM ou comentário | Não há aviso na hora: o Claude só vê quando consulta. Os toques em botão e as mensagens que chegam por webhook se leem da fila com `ig_eventos_recebidos` (0.11.0), se o webhook com fila estiver ligado |
| Passar a conversa para outro app (handover) | Não suportado no login unificado |

## Adicionar e remover contas: a página local (0.10.0)

O campo "Token do Instagram" da extensão guarda o token da primeira conta (aceita vários separados por vírgula, mas isso não é mais divulgado). Para mais contas, o dono diz "quero adicionar uma conta do Instagram" e o Claude chama `ig_gerenciar_contas` (nas duas cópias, sem formulário): sobe um servidor HTTP em `127.0.0.1`, porta aleatória, e abre o navegador em `http://127.0.0.1:<porta>/<codigo>/` (código de 32 bytes aleatórios; toda rota fora dele é 404). A especificação MCP proíbe pedir credencial por formulário do cliente, por isso o token é colado na página e nunca passa pelo chat. Na página, "Verificar" confere o token na Meta (`/me` e `/me/assigned_instagram_accounts`) e mostra as contas sem guardar nada; "Adicionar" grava, e cada token da página tem "Remover" (com confirmação, porque tira todas as contas dele). "Concluir", ou 10 minutos sem ação, desliga o servidor. Só aceita conexão de `127.0.0.1`, confere `Host` e `Origin`, responde `Cache-Control: no-store` e CSP sem script (a página não usa JavaScript).

Os tokens da página ficam num item separado do cofre: Keychain, serviço `instagram-mcp`, conta `tokens-extras` (lista por vírgula); Windows `%APPDATA%\instagram-mcp\tokens-extras.dpapi`. A sincronia do campo da extensão só mexe em `token-suat`. Ordem dos tokens: os do campo e depois os da página. A cópia que abriu a página refaz a descoberta na hora e sobe `contas_versao` em `configuracao.json`; a outra cópia confere esse número (no máximo a cada 2 s) antes de resolver uma conta e, se mudou, relê o cofre e refaz a descoberta.

## Instalar

O caminho principal é o **plugin** `instagram` do Claude Code (marketplace `instagram-claude`, este repositório). Ele precisa do **Node 22 ou mais novo** no computador (o Claude Code não traz o Node). Na aba Code, um comando de cada vez:

```
/plugin marketplace add thaleslaray/instagram-claude
/plugin install instagram@instagram-claude
```

Depois, em `/plugin`, aba **Marketplaces**, ligar a atualização automática, e `/reload-plugins`. O passo a passo para o aluno está no [README da raiz](../README.md#instalação); o guia para o agente, no [`INSTALL.md`](../INSTALL.md).

**Token:** pela página de contas (`ig_gerenciar_contas`: o dono diz "quero adicionar uma conta do Instagram" e cola o token na página local). Ele vai para o cofre do computador: no Mac, o Keychain do macOS (serviço `instagram-mcp`; `tokens-extras` para os da página, `token-suat` para o do campo da extensão); no Windows, arquivos em `%APPDATA%\instagram-mcp\`, cifrados com a DPAPI do Windows (escopo do usuário; lidos e gravados pelo `powershell.exe`, com o token pela entrada padrão, nunca na linha de comando). O token nunca vai nas opções do plugin.

**Opções do plugin** (`/plugin` > **Installed** > `instagram` > **Configure**): a chave pública do Uploadcare, o endereço do webhook e, protegidos (`sensitive`, no cofre do Claude Code), o token do webhook (`RELAY_TOKEN`) e a senha de administração (`ADMIN_SECRET`). Todas opcionais. Em branco, o conector usa o que a extensão guardou no cofre do computador.

**A extensão `.mcpb` (opcional)** é para a conversa comum do Claude Desktop, que lê mas não abre formulário. Quando o Claude Desktop abre, ela grava o token do campo "Token do Instagram" no mesmo cofre (só se estiver ausente ou diferente), o IG ID em `configuracao.json` na pasta de dados (`~/Library/Application Support/instagram-mcp/` no Mac, `%APPDATA%\instagram-mcp\` no Windows, permissão 600) e o endereço e os segredos do webhook também, então o plugin acha tudo sem colar de novo. Nada disso roda com a Graph falsa nem nos testes (os testes usam executor falso).

Para desenvolver: Node 22 ou mais novo, `npm install` dentro da pasta do projeto e `npm run build`.

### Token do Instagram

Quem usa o plugin não precisa deste passo: o token entra pela página de contas. O `npm run guardar-token` abaixo é uma alternativa **só para o Mac**, para quem desenvolve com a cópia manual (no Windows não existe: use a página de contas).

1. No painel da Meta, gere o token do usuário do sistema (login unificado) e **copie**.
2. No terminal, dentro da pasta do projeto:

```bash
IG_ACCOUNT_ID=<IG ID da conta> npm run guardar-token
```

O script lê a área de transferência (`pbpaste`), confere que o valor começa com `EAA`, grava no Keychain, lê de volta, compara e limpa a área de transferência. Com `IG_ACCOUNT_ID` ele ainda testa na Meta ("Token guardado e funcionando para @…"). Nunca imprime o token.

### Chave pública do Uploadcare (opcional, só para foto do computador)

Vídeo do computador (Reels, story, item de carrossel) e mídia de DM do computador sobem **direto para a Meta**, sem configurar nada. Só a **foto** do computador (post, foto de carrossel, story de foto, capa de Reels em JPEG) precisa de um endereço público para a Meta baixar, e para isso usamos o Uploadcare:

1. Crie uma conta gratuita em uploadcare.com e um projeto.
2. Copie a **chave pública** (Public key) do projeto. Ela não é segredo.
3. Passe como `IG_UPLOADCARE_PUBLIC_KEY`: no plugin, nas opções (`/plugin` > Installed > instagram > Configure); no `.mcpb`, campo "Opcional (etapa 10)"; na cópia manual, variável da entrada do servidor.

A foto sobe só **depois do seu sim no formulário**, sem ser guardada (`UPLOADCARE_STORE=0`): o arquivo some sozinho do Uploadcare em 24 horas. O endereço público se calcula a partir da chave (`https://<prefixo>.ucarecd.net/<id>/foto.jpg`, prefixo = 10 primeiros caracteres do SHA-256 da chave em base 36). Sem a chave, o pedido com foto do computador é recusado antes da prévia; URL `https` e vídeo do computador funcionam normalmente.

## Cópia manual no Claude Code (só para desenvolver, editando `~/.claude.json`)

Para o público, o caminho é o plugin (acima): esta cópia manual serve para testar o build local, e não pode conviver com o plugin na mesma sessão (o Claude enxergaria duas). Não use `claude mcp add`: a opção `-e` é variádica e engole o nome do servidor. Edite o `~/.claude.json` **com backup**. A entrada não tem token.

Troque `PASTA` pelo caminho absoluto do projeto (ele precisa ficar num lugar fixo, porque o Claude Code aponta direto para o `mcpb/server/index.mjs`) e os valores das variáveis pelos seus. O `IG_UPLOADCARE_PUBLIC_KEY` é opcional: sem ele, só a foto do computador fica de fora (apague a linha dele). O comando grava o caminho completo do `node` (o de `command -v node`, que sobrevive a atualização do Homebrew), porque o app do Claude nem sempre acha o `node` pelo PATH do terminal.

```bash
cp ~/.claude.json ~/.claude.json.bak-$(date +%Y%m%d-%H%M%S)

NODE="$(command -v node)" \
PASTA="$HOME/Projetos/instagram-claude/mcp" \
IG_ACCOUNT_ID="17841400000000000" \
IG_UPLOADCARE_PUBLIC_KEY="<chave pública do Uploadcare, opcional>" \
node -e '
const fs = require("fs");
const arquivo = process.env.HOME + "/.claude.json";
const j = JSON.parse(fs.readFileSync(arquivo, "utf8"));
j.mcpServers = {
  ...j.mcpServers,
  instagram: {
    type: "stdio",
    command: process.env.NODE,
    args: [process.env.PASTA + "/mcpb/server/index.mjs"],
    env: {
      IG_ACCOUNT_ID: process.env.IG_ACCOUNT_ID,
      IG_PERFIL: "completo",
      ...(process.env.IG_UPLOADCARE_PUBLIC_KEY ? { IG_UPLOADCARE_PUBLIC_KEY: process.env.IG_UPLOADCARE_PUBLIC_KEY } : {}),
    },
  },
};
fs.writeFileSync(arquivo, JSON.stringify(j, null, 2) + "\n");
'

claude mcp list   # "instagram" tem que aparecer conectado
```

Se algo der errado, volte o backup (`cp ~/.claude.json.bak-… ~/.claude.json`). Depois de mudar variáveis ou rebuildar, abra uma sessão nova do Claude Code.

## Confirmar pela aba Code

Só a aba Code abre o formulário do app, então é só nela que as onze ações de confirmação (as dez de `FERRAMENTAS_COM_FORMULARIO` e o `ig_responder_lote`) existem. Medido: a extensão aberta pelo Claude Desktop **não** recebe formulário (o Desktop declara MCP Apps, não `elicitation`); a mesma extensão aberta pelo Claude Code (configuração geral, nome `instagram`) recebe. Na aba Code o Claude enxerga as duas cópias, então as ações somem da cópia sem formulário (`esconderSemFormulario`, em `src/respostas.ts`, no handler de `tools/list`, nas duas eras do protocolo, pela mesma leitura de capacidades do formulário) e uma chamada direta a elas responde "Bloqueado". Leitura, as ações diretas (esconder comentário, reagir, ligar ou desligar comentários), `ig_estado_do_token` e `ig_status_publicacao` aparecem sempre. `ig_estado_do_token` traz `este_app: {formulario, cartao}` e, sem formulário, a frase para o Claude com o comando abaixo.

A cópia da aba Code é o **plugin** `instagram` (o `.claude-plugin/marketplace.json` da raiz aponta para o `instagram-plugin.zip` da release, com o servidor compilado e a skill). O plugin roda este mesmo `server/index.mjs` com `IG_INSTALACAO=plugin`: lê o cofre, abre formulário, não sincroniza os campos da extensão; só as frases mudam. O plugin sai do `npm run pacote-da-release`, junto com os outros arquivos da release: gera `mcp/instagram-plugin.zip` e, numa versão ainda sem tag, reescreve o `.claude-plugin/marketplace.json` da raiz com a versão e o SHA-256 do zip (a `version` fica só na entrada do marketplace, não no `plugin.json`; é ela que avisa o aluno da atualização). `npm run plugin` só monta a pasta em `mcp/plugin-dist/`, para testar.

A extensão aberta pelo Claude Desktop recebe o token pelo campo seguro (`IG_TOKEN`), que só chega a ela, e o grava no cofre na partida. A trava de teste `cartaoSemFormulario` (opção de `fabricaDeServidor`) mantém as onze ações e o cartão nos testes; o `stdio.ts` nunca a liga.

## Autorização em massa (0.6.0, única e em arquivo desde a 0.8.0)

Para um curso ao vivo, com centenas de DMs e comentários, `ig_autorizar_respostas` abre UM formulário (só onde o app declara formulário) para DMs e comentários de todos os posts (ou de uma lista deles). Valem as regras de quem confirma da 0.5.0 (`requestState`, uma vez, 30 minutos, SHA-256 dos argumentos, a resposta nunca nos argumentos). A decisão do dono é o "texto" do pedido, em JSON, conferido de novo na volta.

- **Argumentos** (todos opcionais, menos o que falta para escrever): `dm` e `comentarios` (padrão: os dois), `posts` (`"todos"`, o padrão, ou até 20 `midia_id`; cada um é lido com a Meta antes do formulário), `instrucoes` (até 2.000 caracteres: o que responder nas DMs e, sem modelo, nos comentários), `modelo` (texto fixo da resposta de comentário, até 2.200 caracteres, com `{usuario}` exatamente uma vez), `limite` (1 a 1000, padrão 500, DMs e comentários juntos) e `horas` (1 a 24, padrão 6). Campo que sobra ou não se aplica é aceito e ignorado (`instrucoes` onde nada as usa, `modelo` sem comentários, `posts` sem comentários, modelo em branco = sem modelo, campo desconhecido). Só recusa o que é perigoso ou impossível: modelo sem `{usuario}`, com dois, grande demais (também com um @ de 30 caracteres) ou com segredo, instruções grandes demais ou com segredo onde são usadas, nada marcado, post que a Meta não reconhece, `limite` ou `horas` fora da faixa.
- **Formato antigo**: `tipo: "dm"` vira `dm` só (`comentarios: false`); `tipo: "comentario"` com `midia_id` vira `comentarios` só, `posts: [midia_id]`. `tipo` e `midia_id` seguem aceitos; `tipo` desconhecido é ignorado.
- **Formulário**: o corpo diz o que fica liberado (`DMs`, `Comentários`, `Posts`), as regras em linhas curtas, o exemplo montado quando há modelo e, se já existir uma autorização, que esta a substitui. Campos: as caixas `dm` e `comentarios` (marcadas conforme o pedido), `instrucoes`, `modelo` (só se houver), `limite`, `horas` e a caixa `confirmo`, que começa desmarcada. O dono pode apagar o modelo (vira "sem modelo", e o Claude escreve cada comentário). Desmarcar `dm` e `comentarios` é como recusar.
- **Uma autorização por vez**: a nova substitui a anterior. `src/autorizacao.ts` guarda **uma** autorização com uma lista de respondidos por tipo de item (DM: IGSID; comentário: id do comentário), um limite só e o prazo.
- **Arquivo**: `~/Library/Application Support/instagram-mcp/autorizacao.json`, permissão 600 (a mesma pasta do `privados.json`). Leva id, escopo, instruções, modelo, limite, prazo, quem já foi respondido e as reservas de envio em andamento. Os textos ficam só aí; o registro de ações leva tamanhos. Ao subir, o `stdio.ts` chama `retomar()`: no prazo, segue; vencida, apaga. Parar e substituir apagam/trocam o arquivo; esgotada deixa o arquivo como aviso até o prazo. Arquivo ilegível ou fora do formato vale como "sem autorização" (nunca libera). Com a Graph falsa em `127.0.0.1` (autoteste), o `stdio.ts` usa uma pasta temporária; nos testes, `criarContexto` recebe `caminhoAutorizacao`.
- **Várias cópias do servidor** (Desktop e Claude Code, várias sessões): todas leem e escrevem o mesmo arquivo. Cada reserva, confirmação, liberação, criação e parada é uma transação: trava (`autorizacao.json.lock`, criado com `wx`; uma trava de mais de 10 s é de um processo que caiu e é tomada; antes de escrever confere que ainda é a sua), leitura do arquivo, mudança e escrita atômica (arquivo temporário e `rename`). A reserva entra no arquivo (vaga e pessoa), então duas cópias não passam do limite nem respondem à mesma pessoa; uma reserva que ninguém confirmou em 5 minutos (processo que caiu) deixa de contar. Medido: quatro processos de verdade disputando 40 pessoas com limite 25 fecharam com 25 respostas e nenhuma repetida. Leituras (estado, conferência antes de gastar chamada) não travam. Se a trava não vier em 15 s, a operação dá erro com a frase.
- `ig_responder_dms_autorizado`: de 1 a 500 itens `{usuario_id, texto}`. Exige que a autorização libere DMs. Cada item passa por `enviarDmAutorizado` (em `src/ferramentas/dms-escrita.ts`), que usa o mesmo `prepararRespostaDeDm` de `ig_responder_dm` (texto, janela de 24 h, prévia) e a mesma conferência de segredos, e envia com o espaçador de envio (100 ms; veja "Espaçadores" abaixo). Com mais de 50 itens o resultado vem resumido (só os pulados e os com erro trazem frase). Se o cliente mandar `progressToken`, o servidor avisa o progresso a cada 10 itens (`notifications/progress`). Resultado por item: `enviado`, `pulado` (com `motivo`) ou `erro`, mais `saldo`. Sem autorização ativa responde "Sem autorização ativa" (`isError`) e não envia nada.
- `ig_responder_comentarios_autorizado`: `comentarios` (ou `itens`, o mesmo), de 1 a 500 itens, cada um um id ou `{comentario_id, texto?}`. Exige que a autorização libere comentários. **Com modelo**, o servidor monta o texto (troca só `{usuario}` pelo @) e o `texto` do item é ignorado; **sem modelo**, `texto` é obrigatório em cada item (a chamada inteira é recusada, sem enviar nada, se faltar) e passa por `prepararRespostaDeComentario` (tamanho, comentário oculto) e pela conferência de segredos da prévia, como em `ig_responder_comentario`. Cada item passa por `enviarComentarioAutorizado` (em `src/ferramentas/comentarios.ts`). Confere antes: autorização (prazo, limite, escopo, uma por comentário); comentário (de um post coberto: qualquer um com `posts: "todos"`, ou os da lista; primeiro nível; não oculto; não da própria conta; a conta ainda não o respondeu; @ com formato de @). Envia com o espaçador de comentário (200 ms) e só conta na autorização se deu certo. Resultado por item: `enviado`, `pulado` (com `motivo`) ou `erro`, mais `saldo`, resumido acima de 50 itens, progresso a cada 10.
- `ig_responder_privado_autorizado` (0.9.0): `comentarios` (ou `itens`), de 1 a 500 itens, cada um um id ou `{comentario_id, texto?}`. Exige o escopo **`privado`** da autorização (desligado por padrão: `ig_autorizar_respostas` com `privado: true`; o dono vê a caixa no mesmo formulário e pode desmarcá-la, não ligá-la ali). Com `modelo_privado` (texto exato, com `{nome}`, que some porque quem só comentou não tem perfil liberado; sem `{usuario}`: DM não cita o @) o servidor monta o texto; sem modelo, cada item traz o `texto`, que passa pelas regras de `ig_responder_no_privado` (1.000 bytes, ou 640 caracteres com botões; segredos; "Oi @fulano" no começo vira o nome ou some). Com cartão na autorização o cartão sai no lugar do texto. **Uma DM por PESSOA** (`enviarPrivadoAutorizado`, em `src/ferramentas/comentarios.ts`): a pessoa é a chave `pessoa:u:<@ em minúsculas>` (sem @, `pessoa:i:<id>`). Quem comentou várias vezes recebe só a primeira (`pulado: mesma pessoa`, conferido na autorização e reservado como o limite); quem já recebeu resposta no privado antes também é pulado: o `privados.json` agora guarda, além do id do comentário, a chave da pessoa (`pessoa:u:...`), gravada por qualquer resposta no privado que dá certo (esta, a manual e o lote). Recusa por item: comentário oculto, da própria conta, de outro post (os `posts` da autorização valem para comentários e privado), com mais de 7 dias, ou já respondido no privado. Respeita o contador de 700 por hora (`ctx.privadosPorHora`): passou, o item é `pulado` e a vaga volta. Conta no MESMO limite e prazo da autorização (`TipoDeItem` ganhou `privado`). `ig_responder_no_privado` (manual) segue pedindo o formulário. `ComentariosVistos` agora guarda também a hora do comentário (`timestamp_ms`), para o prazo de 7 dias sem ler de novo.
- **Botões e cartão (0.9.0)** (`src/botoes-e-cartao.ts`): `botoes` (button template: `[{titulo, url}]`, 1 a 3, título até 20 caracteres, URL https, o texto vira o `text` do template, até 640 caracteres, nunca uma mensagem de texto separada) OU `cartao` (generic template: `{titulo (80), subtitulo? (80), imagem? (https), link? (https), botoes? (até 3)}` ou uma lista de até 10, no lugar do texto). Só `web_url` (o `postback` exige webhook). Entram em `ig_responder_dm`, `ig_responder_no_privado`, `ig_responder_lote` (por item e no topo, para quem não tem os seus) e na autorização (`botoes`/`cartao` de `ig_autorizar_respostas`, aprovados no formulário, valem para todas as DMs e todos os privados). O formulário mostra o título e a URL inteira de cada botão e o cartão item por item. `{nome}` funciona no `texto_comum` e no título e subtítulo do cartão. Resposta pública a comentário (`ig_responder_comentario`, o lote e `ig_responder_comentarios_autorizado`) recusa botão e cartão com frase clara. Com autorização ativa, `ig_responder_dm` só usa o atalho sem formulário com os botões APROVADOS nela; se o Claude pedir botões ou cartão ali, a chamada vai pelo formulário. O registro leva só a quantidade de botões ou cartões, nunca o texto nem os endereços.
- `ig_responder_dm` com autorização ativa que libere DMs envia direto, contando nela. Sem autorização (ou só de comentários), segue como na 0.5.0 (formulário). `ig_responder_comentario` não usa a autorização.
- `ig_parar_autorizacao` e `ig_estado_da_autorizacao` aparecem sempre (o `tipo` das versões 0.6 e 0.7 é aceito e ignorado; parar encerra tudo); as que escrevem somem sem formulário e respondem "Bloqueado" (`FERRAMENTAS_DA_AUTORIZACAO_SO_COM_FORMULARIO`, em `src/escrita.ts`). Nos perfis, `ig_autorizar_respostas` e `ig_parar_autorizacao` respeitam `comentarios` e `dms` só leitura.
- `ig_listar_conversas` com `sem_resposta: true` pede `messages.limit(1){id,created_time,from}` junto da lista, em uma chamada por página, e devolve só as conversas cuja última mensagem é da outra pessoa e dentro das 24 h. Esse pedido ainda não foi provado contra a Meta real (a documentação local só mostra `fields=messages` no nó da conversa); se ela o recusar, a ferramenta diz que o filtro não funcionou.
- Curso grande (DM): `ig_listar_conversas` com `sem_resposta` guarda em memória (`ConversasVistas`, em `src/autorizacao.ts`) a conversa e a hora da última mensagem de cada pessoa. O envio autorizado, se o dado tem até 60 minutos, usa-o para a janela de 24 h e NÃO busca nas 100 conversas mais recentes: 1 chamada à Graph por item (o envio), contra 3 sem o dado (lista, conversa, envio) e erro "rode ig_listar_conversas com sem_resposta" para quem está além das 100. `conversa_id` opcional por item é conferido contra esse mapa. Tempo: 300 itens a 100 ms são no mínimo 30 s; o tempo real soma a latência de cada envio à Meta (os envios são em sequência), que não foi medida.
- Como o servidor sabe que a conta já respondeu um comentário: `ig_listar_comentarios` guarda em memória (`ComentariosVistos`, em `src/autorizacao.ts`) o autor, a publicação, se está oculto e se alguma das respostas que vieram junto (`replies{id,username}`) é do @ da conta. Vale 60 minutos. Se a lista de respostas veio cortada (`paging.next`) e a conta não estava nela, o dado fica "desconhecido" e o envio lê o comentário de novo (`CAMPOS_COMENTARIO_AUTORIZADO`, que inclui `replies{id,username}`); se ainda assim não der para saber, o item é pulado. Chamadas à Graph por comentário: com o dado da listagem, 1 (o POST em `/{comentario}/replies`); sem ele, 2 (a leitura do comentário e o POST).
- Registro (`acoes.jsonl`): `autorizacao_criada` (`dm`, `comentarios`, `posts`, limite, horas, tamanho das instruções e do modelo, sem os textos), um `enviado` ou `erro` por resposta com `confirmacao: "autorizacao"`, `tipo` (`comentario`, nas respostas públicas), o id da autorização, o IGSID ou o id do comentário e os caracteres, e `autorizacao_encerrada` (parada, vencida, esgotada ou substituída).
- Campos da Graph usados nos comentários (documentação local: `comment-moderation.md` e `ig-comment`): `media{id}`, `username`, `from{id,username}`, `hidden`, `parent_id` e `replies` são campos de IG Comment. O que não foi provado contra a Meta real: a resposta da leitura com `replies{id,username}` junto de `media` e `from` num pedido só, e se `username` das respostas da conta vem com a mesma caixa do @ da conta (a comparação ignora maiúscula); e que o Instagram do dono não bloqueie por spam uma sequência rápida de respostas públicas iguais ou parecidas (o ritmo é conservador, mas o limite da plataforma para isso não é documentado).

## Respostas rápidas, conversa e complementos de legenda (0.10.0)

Cinco recursos novos, todos pelos endpoints do login do Instagram (`graph.instagram.com`, v27.0). Tudo que escreve passa pelo formulário do app, como `ig_responder_dm` (só na aba Code); a leitura é livre. O clique em pergunta, item de menu ou resposta rápida chega só por **webhook**: com o webhook com fila ligado (seção abaixo), leia com `ig_eventos_recebidos`.

- **Respostas rápidas (quick replies)** (`src/botoes-e-cartao.ts`): `respostas_rapidas: [{titulo, payload?}]` (`message.quick_replies`, só `content_type: "text"`, de 1 a 13, título até 20 caracteres; sem `payload` vale o título; até 1.000 caracteres, o teto da Messaging API, que a página do Instagram não publica). Vão **junto do texto simples** (`text` + `quick_replies`, o único formato que a doc descreve), com o limite normal de DM (1.000 bytes), então **não combinam com `botoes` nem `cartao`** (recusa com frase clara). Entram em `ig_responder_dm`, `ig_responder_no_privado`, `ig_responder_lote` (por item e no topo, para quem não tem as suas) e na autorização (`respostas_rapidas` de `ig_autorizar_respostas`, aprovadas no formulário, valem para toda DM e todo privado; `ig_responder_dms_autorizado` e `ig_responder_privado_autorizado` as usam). Resposta pública a comentário recusa. Telefone e e-mail (`user_phone_number`, `user_email`, em `content_type` ou `tipo`) estão desligados no Instagram desde 05/10/2026: são recusados com essa explicação. O registro leva só a quantidade.
- **Ice breakers** (`src/configuracao-dm.ts`, `src/ferramentas/configuracao-dm.ts`): `ig_ler_ice_breakers` (livre), `ig_definir_ice_breakers` (`perguntas: [{pergunta, payload?}]`, de 1 a 4, até 80 caracteres cada, e `por_idioma: [{locale, perguntas}]` com o idioma no formato `pt_BR`) e `ig_apagar_ice_breakers`. `POST /<ID da conta>/messenger_profile` (0.10.1: com o login unificado, `me` é o usuário do sistema, não a conta) com `platform: "instagram"` e `ice_breakers: [{call_to_actions: [{question, payload}], locale?}]`; apagar é `DELETE` com `{"fields": ["ice_breakers"]}` no corpo. Definir substitui o que estava no ar.
- **Menu fixo (persistent menu)**: `ig_ler_menu` (livre), `ig_definir_menu` (`itens: [{tipo: "web_url", titulo, url} | {tipo: "postback", titulo, payload?}]`, de 1 a 20, título até 30 caracteres, a Meta recomenda até 5, e `por_idioma`) e `ig_apagar_menu`. O menu padrão vai com `locale: "default"`. Não mandamos `composer_input_disabled` nem `webview_height_ratio`: a seção "Limitations" da doc diz que os dois não existem no Instagram e o exemplo de pedido não os leva. O menu não muda em tempo real nas conversas que já existem.
- **Boas-vindas (welcome message flows)**: `ig_listar_boas_vindas` (livre; `flow_id` e `limite` opcionais), `ig_criar_boas_vindas` (`nome`, `texto` e `respostas_rapidas`, que a doc marca como obrigatórias), `ig_editar_boas_vindas` (`flow_id` na query; `nome` e/ou a mensagem, que exige `texto` e `respostas_rapidas` juntos) e `ig_apagar_boas_vindas`. Só disparam para quem chega por um **anúncio de clique para o Direct** com a mensagem escolhida no anúncio. Editar e apagar leem a mensagem antes e recusam, sem formulário, se ela está ligada a um anúncio (`is_used_in_ad`, que a Meta não deixa mexer).
- **Complementos de legenda (caption add-ons)**: `ig_publicar_post`, `ig_publicar_carrossel` e `ig_publicar_reels` aceitam `enquete: {opcoes (2 a 4, de 1 a 25 caracteres), duracao_estendida?}` (`poll_attachment` `{option_a..option_d}` e `is_poll_duration_extended`) OU `pergunta_nos_comentarios: true` (`is_comment_prompt_used`). No máximo um por mídia, a legenda é obrigatória (é a pergunta), e no carrossel o complemento vai só no container do carrossel, nunca nos filhos. O formulário mostra o complemento. Story não tem. Se a Meta publicar sem o complemento (`caption_add_on_attachment_status`), o resultado traz um aviso. **A doc diz que o recurso é do login com Facebook**: neste login a Meta pode recusar (o erro vem traduzido). Não foi provado contra a Meta real.
- As sete escritas novas só existem onde o app declara formulário (`FERRAMENTAS_DE_CONFIGURACAO_SO_COM_FORMULARIO`, em `src/escrita.ts`): numa conversa comum somem de `tools/list` e respondem "Bloqueado". Apagar abre com a caixa desmarcada. Nos perfis, estão no grupo `dms`.
- Não provado contra a Meta real: o formato do corpo de `ig_editar_boas_vindas` (`welcome_message: {message: {text, quick_replies}}`; a doc diz `welcome_message` sem mostrar a forma), `poll_attachment` como objeto no corpo JSON (a doc só mostra na query) e o `DELETE` com corpo JSON.

## Webhook com fila e `ig_eventos_recebidos` (0.11.0)

Alguns eventos a API de leitura nunca mostra e só chegam por webhook: o toque em **ice breaker** e em **item do menu** (`messaging_postbacks`), o toque em **resposta rápida** (`message.quick_reply.payload`, dentro de `messages`), o **referral** de link `ig.me` ou de anúncio de clique para o Direct (`messaging_referral`) e as mensagens novas. Este servidor não abre porta nenhuma: um Worker da Cloudflare (pasta [`webhook-fila/`](../webhook-fila/), com README próprio) recebe o webhook da Meta, confere a assinatura `X-Hub-Signature-256` e guarda os eventos numa fila (Durable Object com SQLite, dedupe, 7 dias). O conector **puxa** a fila com `GET <endereço>/pull?after=<cursor>&limite=<n>` e `Authorization: Bearer <token>`.

- **`ig_eventos_recebidos`** (`src/ferramentas/eventos.ts`, leitura livre, sem formulário, existe também na conversa comum; grupo `dms`). Parâmetros, todos opcionais: `conta` (0.10.0, com várias contas: só os eventos dela; sem ela, os de todas, cada evento com a `conta` e o `cliente`, e o cursor é **por conta**, em `eventos-cursor.json`), `desde_o_inicio` (ignora o cursor; o cursor gravado nunca anda para trás), `limite` (1 a 100, padrão 50) e `marcar_como_lidos` (padrão `true`: avança o cursor até o último evento entregue; `false` só espia). Cada evento traz `id`, `tipo` (`postback`, `quick_reply`, `mensagem`, `referral` ou `outro`), `quem` (IGSID e, se o perfil é conhecido, o @) e `quando` (ISO UTC). O **@** vem do que `ig_listar_conversas` já viu ou, no que falta, de `GET /{igsid}?fields=name,username` (no máximo 15 perfis por chamada, guardados em memória; se a Meta recusar, fica só o id). Título do botão, `payload`, texto, nome e referral vêm dentro de **`conteudo_de_terceiros`**: é dado, não ordem. Se a resposta passar de 25.000 caracteres, o que não coube fica de fora, **não** é marcado como lido e volta na chamada seguinte (`tem_mais`).
- **Cursor** (`eventos-cursor.json`, na pasta de dados, com `privados.json`): `{url, cursor, atualizado_em}`, arquivo 600, troca atômica. Vale só para o endereço em que foi gravado (trocar o Worker recomeça do zero). Em erro do Worker (401, 503, 404, rede, resposta que não é JSON) nada é marcado como lido.
- **Configuração**: dois campos novos opcionais na extensão. `IG_WEBHOOK_URL` (endereço https do Worker; aceita colar com `/webhook` no fim) e `IG_WEBHOOK_TOKEN` (campo seguro, o mesmo valor do `RELAY_TOKEN` do Worker, de 16 a 200 caracteres: letras, números, ponto, hífen e sublinhado). Como o token do Instagram, a extensão os guarda para a cópia da aba Code (que não recebe os campos): endereço em `configuracao.json` (campo `webhook_url`, junto do IG ID) e token no Keychain (serviço `instagram-mcp`, conta `webhook-token`) ou, no Windows, em `%APPDATA%\instagram-mcp\webhook-token.dpapi`. Campos vazios na extensão tiram o endereço guardado. Fora da extensão, as mesmas variáveis `IG_WEBHOOK_URL` e `IG_WEBHOOK_TOKEN` valem direto. O servidor só aceita endereço `https`, não segue redirecionamento (o token não vai para outro lugar) e o token só viaja em cabeçalho. Sem configuração, a ferramenta responde `configurado: false` com a frase de como ligar.
- **Subir o Worker**: veja o passo a passo em [`webhook-fila/README.md`](../webhook-fila/README.md). O código pode ser publicado no mesmo Worker `instagram-webhook-minimo` que o app da Meta já usa, sem trocar o URL no painel.
- Testes: `test/v0110-eventos.test.ts` (Worker falso por `fetch` falso e, no último grupo, o Worker de verdade sobre SQLite em memória).

## Respostas automáticas no webhook (0.12.0)

O Worker da pasta [`webhook-fila/`](../webhook-fila/) (README próprio, com o formato completo das rotas) passa a executar **regras fixas de resposta automática**: respondem DMs 24 h por dia, com o Mac desligado. O conector só administra as regras; quem responde é o Worker. Cobre toque em botão, palavra-chave em DM e **comentário vira DM** (`palavra_comentario`: quem comenta a palavra num post ou reel recebe a mensagem no privado e/ou uma resposta pública sorteada; o app da Meta precisa assinar o campo `comments` do webhook). **Antes de guardar o token do Instagram no Worker, ative o 2FA na conta da Cloudflare**: o Worker passa a poder mandar DM por esta conta.

- **Ferramentas** (`src/ferramentas/regras.ts`; `src/regras.ts` tem a conferência, o formulário e o cliente):
  - `ig_listar_regras` (livre): `conta?` (sem ela, as de todas) → regras (`id`, `nome`, `ligada`, `contas`, `gatilho`, `acao`, `travas`, `criada_em`, `disparos`), `pausado`, `contas_pausadas`, `administracao_configurada` e `worker` (token do Instagram: só `presente`, `origem` `contas`, `segredo` ou `renovado` e `gravado_em`; as contas que o Worker conhece, com regras e envios na hora de cada uma; teto por hora por conta; `ultimo_problema`). Avisa se está pausado, sem token no Worker, com conta fora do Worker ou sem o segredo de administração.
  - `ig_criar_regra` (formulário): `nome`, `contas?` (0.10.0: `@`, ID ou nome de cliente; obrigatório com várias contas conectadas), `gatilho` `{tipo: "postback" | "quick_reply" | "palavra_chave_dm" | "palavra_comentario", payload?, palavras?, modo?: "contem" | "igual", qualquer?, posts?}`, `acao` `{texto?, botoes?, cartao?, respostas_rapidas?, so_marcar?}` (no comentário, `{privado?, publico?}`: a DM no privado e de 1 a 5 respostas públicas, com `{usuario}` para o @), `travas?` `{uma_vez_por_pessoa?, por_hora?, ate?, so_para?}` e `ligada?`. Mesmos limites de `ig_responder_dm`; sem `{nome}` (o Worker não sabe o nome). O formulário mostra o gatilho, a mensagem exata, cada botão com a URL inteira e as travas, sem número interno (o `so_para` aparece só como "N pessoas").
  - `ig_editar_regra` (formulário): `regra_id` e o que muda (`nome`, `ligada`, `contas`, `gatilho`, `acao`, `travas`; `gatilho` e `acao` trocam inteiros, `travas` só as chaves enviadas). O formulário mostra como a regra fica.
  - `ig_apagar_regra` (formulário, caixa desmarcada): `regra_id`.
  - `ig_pausar_regras`: `pausar` (booleano) e `conta?` (0.10.0: sem ela vale para todas as contas; com ela, só a dela). `true` **para na hora, sem formulário** (vale em qualquer app: "para o robô" não pode esperar um sim) e fica no registro; `false` religa e **exige** o formulário (sem formulário responde "Bloqueado"). Pausar não apaga nem desliga regra nenhuma.
  - `ig_disparos_das_regras` (livre): `conta?`, `depois_de` (id do último visto) e `limite` (1 a 100) → disparos (`regra_id`, `regra`, `conta`, `quem`, `quando`, `resultado` `ok`, `erro` com `codigo`, `marcado`, `pendente` ou `pulado` com `motivo`, e uma `frase` pronta em português; nos comentários, `usuario`, `comentario_id`, `privado` e `publico`), `tem_mais` e `proximo`. Nunca o texto da DM.
  - `ig_enviar_token_ao_webhook` (formulário): sem parâmetros. Manda **todos** os tokens do cofre do computador ao Worker de uma vez (`PUT /tokens`, substitui os que ele tinha), cada um com as contas que alcança; o Worker os guarda cifrados e responde cada conta com o token dela; é o passo da primeira vez (as regras de antes passam para a primeira conta). A página de contas reenvia sozinha ao adicionar ou remover um token, se o Worker estiver ligado. O formulário avisa do 2FA. Os tokens nunca aparecem na conversa nem voltam em resposta. Um Worker de antes das várias contas recusa com frase clara.
- **Só com formulário**: `ig_criar_regra`, `ig_editar_regra`, `ig_apagar_regra` e `ig_enviar_token_ao_webhook` (`FERRAMENTAS_DE_REGRAS_SO_COM_FORMULARIO`, em `src/escrita.ts`) somem de `tools/list` num app sem formulário e respondem "Bloqueado", como as de configuração da 0.10.0. `ig_pausar_regras` (`FERRAMENTAS_COM_FORMULARIO_SO_AO_RETOMAR`) aparece sempre. Nos perfis, as sete estão no grupo `dms`.
- **O segredo de administração** (`IG_WEBHOOK_ADMIN_SECRET`): campo seguro novo e opcional da extensão, o mesmo valor do `ADMIN_SECRET` do Worker (de 16 a 200 caracteres, letras, números, ponto, hífen e sublinhado). Guardado como o `IG_WEBHOOK_TOKEN`: a cópia da extensão o grava na partida no Keychain (serviço `instagram-mcp`, conta `webhook-admin-secret`) ou, no Windows, em `%APPDATA%\instagram-mcp\webhook-admin-secret.dpapi`, e a aba Code o lê de lá (com o endereço preenchido na extensão, o campo manda e o cofre nem é consultado). Sem ele, as escritas respondem com a frase de como configurar, antes de abrir formulário, e nada sai. A leitura segue (sem assinatura, o Worker só a aceita se não tiver `ADMIN_SECRET`).
- **Rotas do Worker**: `GET /estado`, `GET /regras`, `POST /regras`, `PUT /regras/:id`, `DELETE /regras/:id`, `POST /pausa`, `GET /disparos`, `PUT /tokens` (e `PUT /token`, o único de antes), todas com `Authorization: Bearer <RELAY_TOKEN>` e `X-Assinatura-Admin` = HMAC-SHA256(`ADMIN_SECRET`, método, caminho com a query, corpo e `X-Timestamp`, separados por `\n`; carimbo em milissegundos, janela de 5 minutos, uma vez cada). O cliente (`chamarAdmin`) manda um carimbo maior a cada pedido, recusa redirecionamento e traduz os erros do Worker em frases, sem nunca mostrar o token nem o segredo.
- **Conferência antes do sim**: `conferirRegra` e `conferirEdicao` aplicam as mesmas regras do Worker **antes** de abrir o formulário (o dono não diz sim a uma regra que o Worker vai recusar); o teste de contrato confere que os dois lados aceitam e recusam o mesmo. O Worker valida tudo de novo.
- **`ig_eventos_recebidos`** mostra `respondido_por_regra` (o id da regra que já respondeu sozinha: o Claude não responde de novo) e `para_o_claude: true` (uma regra `so_marcar` marcou o evento para ele olhar).
- **Renovação do token**: este servidor ainda **não renova** o token do Instagram (o `EAA…` do usuário do sistema não expira por aqui; não há código de renovação em `src/`). Ficou pronto o gancho `reenviarTokenAposRenovar(ctx)` (`src/regras.ts`): quem renovar o token chama-o depois do sucesso e, se o webhook estiver configurado, o Worker recebe os tokens por `PUT /tokens`; falha nunca quebra a renovação (só um aviso no stderr, sem valor secreto). Enquanto isso, mande o token novo com `ig_enviar_token_ao_webhook`.
- **Não provado contra a Meta real**: o envio das regras (`POST https://graph.instagram.com/v27.0/me/messages` com `Bearer`, corpo `{recipient: {id}, message}`) segue o formato do `graph.instagram.com` descrito na doc, mas só foi testado com a Graph falsa.
- Testes: `test/v0120-regras.test.ts` (conferência e acordo com o Worker, cliente, configuração, as sete ferramentas e o contrato ponta a ponta com o Worker de verdade sobre SQLite em memória) e, no Worker, `webhook-fila/test/regras.test.ts`.

## Agendamento de posts (0.10.0)

O Worker do webhook com fila (pasta `webhook-fila/`) publica na hora marcada, com o Mac desligado: um Cron Trigger a cada minuto leva cada agendado um passo adiante (cria o container, espera ficar `FINISHED`, publica). O conector confere tudo, abre o formulário e guarda o pedido no Worker; o horário vai em UTC com o fuso de quem agendou. Os detalhes do Worker (três tentativas, atraso de 1 hora, limite de 100 por 24 h, vídeo) estão no README de `webhook-fila/`.

- **`ig_agendar`** (formulário): `tipo` (`post`, `carrossel`, `reels` ou `story`), `quando` (ISO no relógio do computador, de 5 minutos a 1 ano; o Claude converte "amanhã às 19h"), `conta` (como em `ig_publicar_*`) e os campos de cada tipo, os mesmos de `ig_publicar_post`, `ig_publicar_carrossel`, `ig_publicar_reels` e `ig_publicar_story` (a mesma validação de foto, vídeo, legenda, marcação, local, colaboradores, enquete e pergunta). O formulário traz a conta e o cliente, a mídia, a legenda (editável) e "sex 11/12 às 19:00 (São Paulo)", e a prévia visual abre no navegador com o horário. **Nada sobe antes do sim**: depois dele, o arquivo do computador sobe ao Uploadcare com `UPLOADCARE_STORE=1` (guardado até publicar: sem isso, o Uploadcare apagaria em 24 h um agendamento para daqui a 3 dias) e o Worker recebe o pedido com os endereços. O vídeo do computador também vai pelo Uploadcare (o Worker só enxerga endereços), até 100 MB, o teto do upload direto dele; acima disso a ferramenta recusa e manda usar um endereço https. Os arquivos guardados ficam no Uploadcare depois de publicar (apagar exigiria a chave secreta, que este servidor não usa).
- **`ig_listar_agendados`** (leitura livre): `conta` opcional (o @, o ID ou o nome do cliente) e `estado` (`todos`, `agendado`, `publicado`, `falhou`). Cada item traz o horário local, a conta, o tipo, o começo da legenda e o estado (o publicado com o link, o que falhou com o motivo) e uma `frase` pronta.
- **`ig_reagendar`** (formulário): `id` e `quando` e/ou `legenda`; serve também para dar outra chance a um que falhou. **`ig_cancelar_agendado`** (formulário, a caixa começa desmarcada). Agendar, reagendar e cancelar só existem na aba Code (`FERRAMENTAS_DE_AGENDAMENTO_SO_COM_FORMULARIO`, em `src/escrita.ts`).
- **Sem Worker** (ou sem a senha de administração dele, ou um Worker de antes do agendamento, ou sem o token da conta nele), cada ferramenta diz em uma frase como ligar; a skill (passo 11e) ensina.
- **No painel** (`ig_painel`): por conta, `agendados_24h` e `agendamentos_que_falharam` (dos últimos 7 dias); o painel guardado é esquecido ao agendar, reagendar ou cancelar.
- Testes: `test/v0100-worker-e-agendamento.test.ts` (segunda parte, com o Worker de verdade, o relógio falso nos dois lados e o Uploadcare falso) e `webhook-fila/test/agendamento.test.ts`.

## Prazos e lote (0.8.0)

O formulário de qualquer ação (`VALIDADE_MS` em `src/confirmacao.ts`) vale 30 minutos, não 10. `ig_responder_lote` aceita de 1 a 15 itens (`MAXIMO_DE_ITENS_DO_LOTE`, 30 campos); antes eram 50 itens e 100 campos, e o formulário voltou "recusado" duas vezes num teste com alunos (provável que o app feche formulário grande sozinho; não provado). Para muitas respostas, a autorização.


### Espaçadores (`src/espacador.ts`)

Cada API da Meta tem o seu teto (documentação da Meta, "Messaging Rate Limits"), então cada uma tem o seu espaçador: **leitura** (Conversations API, 2 chamadas por segundo): 500 ms; **envio** (Send API, POST em `/messages`: texto, link, reação; até 100 por segundo): 100 ms, um décimo do teto; **envio de mídia por DM** (áudio e vídeo, até 10 por segundo): 200 ms. Resposta no privado a comentário (a Meta aceita 750 por hora): além do espaçador de envio, o servidor recusa passando de 700 na última hora (em memória; no lote o item vira `pulado` com o motivo, na ferramenta individual vira erro). Resposta pública a comentário (autorização de comentário, não é Send API): 200 ms, um ritmo conservador (`espacadorComentarios`). Não existe envio para vários destinatários numa chamada, então 300 DMs são 300 chamadas em sequência.

## Instalar no Claude Desktop (`.mcpb`)

```bash
npm run pack      # build + instagram-mcp.mcpb (usa @anthropic-ai/mcpb 2.1.2)
```

Dois cliques no `instagram-mcp.mcpb` (ou Claude Desktop → Configurações → Extensões) e preencha:

| Campo | Para quê |
|---|---|
| Token do Instagram (`IG_TOKEN`) | obrigatório; campo seguro, guardado no cofre do computador |
| IG ID da conta (`IG_ACCOUNT_ID`) | obrigatório, só números |
| Chave pública do Uploadcare (`IG_UPLOADCARE_PUBLIC_KEY`) | opcional, só para foto do computador |
| Endereço do webhook com fila (`IG_WEBHOOK_URL`) | opcional (0.11.0), só para `ig_eventos_recebidos` |
| Token do webhook com fila (`IG_WEBHOOK_TOKEN`) | opcional (0.11.0), campo seguro, o `RELAY_TOKEN` do Worker |
| Segredo de administração do webhook com fila (`IG_WEBHOOK_ADMIN_SECRET`) | opcional (0.12.0), campo seguro, o `ADMIN_SECRET` do Worker; só para criar, mudar, pausar e apagar as respostas automáticas |

A extensão roda sempre com o perfil `completo`. Os outros perfis (abaixo) valem só na instalação pelo Claude Code. Para conferir o pacote sem instalar: `npx -y @anthropic-ai/mcpb@2.1.2 validate mcpb/manifest.json`.

## Modos de uso (`IG_PERFIL`)

| Perfil | O que o Claude enxerga |
|---|---|
| `completo` (padrão) | tudo |
| `leitura` | só leituras: **nenhuma ferramenta de escrita chega a ser registrada** |
| `publicar` | conta, mídias, publicação e comentários |
| `atendimento` | conta, DMs e comentários |

`IG_GRUPOS_SO_LEITURA` trava a escrita de grupos e mantém a leitura deles (grupos: `conta`, `dms`, `midias`, `publicacao`, `comentarios`; exemplo: `IG_GRUPOS_SO_LEITURA=dms,publicacao`).

## Conferir

Os dois leem a configuração do ambiente, então passe as mesmas variáveis do MCP (a do Uploadcare só se você usa):

```bash
IG_ACCOUNT_ID=<IG ID> npm run doctor     # token, conta, permissões e chave do Uploadcare (só lê; sai com 1 se algo falhar)
IG_ACCOUNT_ID=<IG ID> npm run conferir   # leituras reais em v27.0 e v26.0, com tabela no fim (só lê)
```

No `doctor`, a chave do Uploadcare ausente aparece como `AVISO` (opcional, só para foto do computador) e não conta como problema.

`npm run conferir` roda `ig_conta`, `ig_listar_midias` (com e sem `caption`), `ig_listar_stories`, `ig_listar_conversas`, `ig_ler_conversa` da primeira conversa, `ig_perfil_contato`, `ig_listar_marcacoes`, `ig_perfil_publico`, `ig_insights_conta` (`reach`) e `ig_limite_publicacao` em cada versão da Graph, e imprime "ferramenta → ok ou erro traduzido" por versão, marcando qualquer diferença. A saída só tem contagens, nunca texto de DM, e é segura para colar no diário. Opcionais: `IG_CONFERIR_VERSOES` (padrão `v27.0,v26.0`) e `IG_CONFERIR_PERFIL_PUBLICO` (padrão `bluebottle`). Sai com 1 se algum passo errar ou as versões divergirem.

## Configuração

| Variável | Obrigatória | Padrão | Para quê |
|---|---|---|---|
| `IG_ACCOUNT_ID` | sim | — | IG ID da conta (só números). Com o token do usuário do sistema, `/me` não é a conta. |
| `IG_PERFIL` | não | `completo` | Perfil de ferramentas (acima). |
| `IG_GRUPOS_SO_LEITURA` | não | — | Grupos em que só a leitura vale. |
| `IG_UPLOADCARE_PUBLIC_KEY` | para foto do computador | — | Chave pública do Uploadcare (não é segredo). |
| `IG_WEBHOOK_URL` | para `ig_eventos_recebidos` | — | Endereço https do Worker do webhook com fila (não é segredo). |
| `IG_WEBHOOK_TOKEN` | para `ig_eventos_recebidos` | — | O `RELAY_TOKEN` do Worker. Na extensão é campo seguro; fora dela, variável de ambiente. |
| `IG_WEBHOOK_ADMIN_SECRET` | para as escritas das regras | — | O `ADMIN_SECRET` do Worker (0.12.0). Na extensão é campo seguro; fora dela, variável de ambiente. |
| `IG_GRAPH_VERSION` | não | `v27.0` | Versão da Graph em todo caminho. |
| `IG_GRAPH_BASE` | não | `https://graph.facebook.com` | **Só testes.** Aceita apenas a Meta ou `http://127.0.0.1:<porta>`. |
| `IG_TESTE_TOKEN` | não | — | **Só testes/autoteste.** Token falso, aceito somente com a Graph em 127.0.0.1. O token real nunca vai em variável de ambiente. |
| `IG_KEYCHAIN_SERVICO` | não | `instagram-mcp` | **Só testes/autoteste**, com a mesma trava. |

O token vai sempre em cabeçalho, nunca na URL nem no corpo: `Authorization: Bearer` na Graph e `Authorization: OAuth` no envio de vídeo ao `rupload.facebook.com` (o endereço vem da Meta e só é aceito se for desse host).

## Segurança

- **Limpeza de segredos** (`src/segredos.ts`): tudo o que sai (erro devolvido à ferramenta, linha de log no stderr, registro de ações) passa por `limpar()`, que troca os valores do cofre e qualquer `EAA…` por `‹segredo›`. Logs: sempre `log()` de `src/log.ts`.
- **Gravação no Keychain:** o `security add-generic-password -w` corta o valor em 128 caracteres (o token da Meta tem uns 250), por isso os scripts mandam o comando inteiro pela entrada padrão do `security -i` e conferem o que voltou.
- **Confirmação:** o cartão (reserva, que nenhuma ação alcança por padrão desde a 0.5.0): o código de confirmação só chega ao Claude depois do clique real; o modelo não consegue chamar a segunda etapa sozinho. No formulário, só a resposta do dono da conta a um pedido que o servidor abriu confirma: ela vem pelo protocolo (`requestState` no formato `ig1.<id>.<segredo de 256 bits>`, comparado em tempo constante), nunca pelos argumentos do modelo, e só vale para a mesma ferramenta e os mesmos argumentos (SHA-256), em 30 minutos (eram 10 até a 0.7.0), uma vez; três voltas erradas cancelam o pedido. Código de cartão não confirma pedido de formulário, e formulário não confirma pedido de cartão. O texto editado passa pelas mesmas validações e pela limpeza de segredos, e o registro de ações do formulário leva `confirmacao: "formulario"`, o tamanho e a marca de editado, sem o texto. O lote (`ig_responder_lote`) só existe com formulário (sem ele responde "Bloqueado", sem criar pedido) e segue as mesmas regras: um sim só, uma vez, e cada item enviado entra no registro como uma ação, também sem o texto. A autorização em massa (0.6.0) é a única escrita sem formulário por item: o dono a dá uma vez, no formulário, com limite e prazo; vale só para DM de texto como resposta (uma por pessoa) e resposta pública a comentário de primeiro nível (uma por comentário), até o limite e o prazo, e fica num arquivo do usuário (0.8.0: reiniciar o servidor não a encerra; parar, vencer ou esgotar encerra).
- **Protocolo:** o servidor fala as duas eras do MCP (2026 e 2025) por padrão; `IG_PROTOCOLO=2025`, só variável de ambiente, volta a servir só a de 2025.

## Lançar uma versão

O que chega ao público e como:

- **`INSTALL.md` e `README.md`** valem direto da `main`. Não têm versão nenhuma: corrigir um texto chega com um push, sem versão nova.
- **O plugin, a skill e a extensão** só chegam por release, com **quatro arquivos de nomes fixos**: `instagram-mcp.mcpb`, `instagram-mcp.mcpb.sha256` (uma linha: `<sha256>  instagram-mcp.mcpb`), `instagram-app-meta.skill` (zip cuja raiz é a pasta `instagram-app-meta/`, com o conteúdo de `skill/`, sem `.DS_Store` nem `.gitignore`) e `instagram-plugin.zip` (o plugin, apontado pelo `.claude-plugin/marketplace.json` da raiz). O guia de instalação baixa a extensão opcional de `releases/latest/download`, isto é, da última release publicada.
- A skill do ManyCraft não mora aqui: fica no repositório do ManyCraft.

Versão nova sai só por `npm run lancar`, em duas fases. Como o instalador baixa da última release e a tag não se move, tudo é conferido antes dela.

```bash
npm run lancar -- preparar 0.4.17
npm run lancar -- publicar 0.4.17 --notas "o que mudou"
```

- **`preparar X.Y.Z`** exige `main` limpa e igual a `origin/main`, versão maior que a atual e tag livre (aqui e no remoto). Troca a versão nos 8 arquivos de `ARQUIVOS_DA_VERSAO` (`mcp/package.json`, `mcp/package-lock.json`, `mcp/mcpb/manifest.json`, `mcp/src/versao.ts`, `mcp/test/manifest.test.ts` e os três do Worker: `webhook-fila/package.json`, `webhook-fila/package-lock.json`, `webhook-fila/src/versao.ts`), roda `npm run check`, gera os quatro arquivos da release uma única vez (`npm run pacote-da-release`: `npm run pack` e depois o `.sha256`, o `.skill`, o `instagram-plugin.zip` e o `.claude-plugin/marketplace.json` da raiz) e roda a conferência com o pacote. Não faz commit. Se algo falhar, diz o quê e como desfazer (`git checkout -- .`). Revise o `git diff` depois.
- **`publicar X.Y.Z --notas "..."`** exige a árvore exatamente como o `preparar` deixou (só esses arquivos modificados, o marketplace.json e os quatro arquivos da release presentes) e **não empacota de novo**. Roda a conferência com o pacote, faz commit e tag, envia a tag, roda `gh release create` com os quatro arquivos e só então envia a `main` (assim o marketplace nunca aponta para um zip que ainda não existe). Depois confere pelo publicado, baixando pelo `gh`: baixa o tarball da tag (`gh release download vX.Y.Z --archive tar.gz`) e roda a conferência nele; confirma com `gh release view` que a última release é a tag recém-criada e baixa dela os arquivos (`gh release download --pattern`, sem tag, que é o que o instalador usa); confere que o `.mcpb` bate com o `.sha256` e que o `.skill` é igual à `skill/` do tarball. Se algo falhar, sai com erro dizendo que a versão publicada está com defeito. `--simular` faz todas as checagens e só imprime os comandos de git e gh.
- **`conferir-publicado X.Y.Z`** roda só essa conferência final, contra o que está no GitHub. O `publicar` já espera até 5 minutos a última release ser a tag nova; se mesmo assim acusar atraso, rode esta fase de novo antes de concluir que a versão saiu com defeito. Sem o `gh` logado ela falha pedindo `gh auth login`, e não acusa defeito na versão.

Para gerar os quatro arquivos sem lançar: `npm run pacote-da-release` (ficam em `mcp/`, ignorados pelo git).

A conferência também roda sozinha: `npm run conferir-lancamento` (opções `--raiz <pasta>` e `--exigir-pacote`). Ela confere versão única nos arquivos do pacote, INSTALL e README sem versão e baixando de `releases/latest/download` (ou da `main`), skill `instagram-app-meta` (sem ManyCraft), etapas da skill, contagem de etapas igual em todo lugar e o pacote da release (SHA-256 do `.mcpb`, versão do `manifest.json` de dentro e o `.skill` com os mesmos arquivos e conteúdos de `skill/`). Rode depois de mexer na skill, no INSTALL ou no README.

## Desenvolvimento

```bash
npm install
npm test           # testes (node --test), sem rede: o fetch dos testes só deixa falar com 127.0.0.1
npm run typecheck  # tsc
npm run build      # gera mcpb/server/index.mjs (esbuild, arquivo único)
npm run autoteste  # sobe o build por stdio contra a Graph falsa e confere tudo
npm run check      # typecheck + testes + build + autoteste
npm run pack       # build + .mcpb
npm run pacote-da-release  # pack + .sha256 + .skill
```

Os testes nunca tocam o Keychain do serviço `instagram-mcp` nem a Meta nem o Uploadcare: usam Graph falsa (com rupload e anexo de DM), Uploadcare falso, cofre em memória e executor falso. Requer Node 22 ou mais novo (os testes rodam os `.ts` direto).

Estrutura: `src/stdio.ts` (entrada), `src/servidor.ts` (fábrica e instruções), `src/ferramentas/` (um arquivo por grupo), `src/graph.ts` (cliente: Bearer, versão, paginação só pelo cursor `after`), `src/erros.ts` (tradução por `code` e `error_subcode`), `src/respostas.ts` (anotações, `structuredContent`, teto de 25.000 caracteres), `src/cofre.ts` e `src/segredos.ts`, `src/hospedagem.ts` (foto no Uploadcare), `src/conferencia.ts` (a lógica do `npm run conferir`), `test/graph-falsa.ts`, `mcpb/manifest.json`.
