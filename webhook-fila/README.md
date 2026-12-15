# Webhook com fila do Instagram

Worker da Cloudflare que recebe o webhook da Meta, guarda os eventos numa fila e deixa o conector (`ig_eventos_recebidos`, do `mcp/`, a partir da 0.11.0) puxar o que chegou. Desde a 0.12.0 ele também executa **regras fixas de resposta automática** (toque em botão e palavra-chave em DM), para responder 24 h por dia com o Mac desligado (seção "Respostas automáticas" abaixo). Serve para ler o que a API de leitura nunca mostra:

| Evento da Meta | Campo a assinar no painel | Vira o tipo |
|---|---|---|
| Toque em ice breaker ou em item de menu fixo | `messaging_postbacks` | `postback` (com `titulo` e `payload`) |
| Toque em resposta rápida (quick reply) | `messages` (vem em `message.quick_reply.payload`) | `quick_reply` (com `payload` e o texto) |
| Entrada por link `ig.me` com `ref`, ou por anúncio de clique para o Direct | `messaging_referral` (e `messages`, no caso do anúncio) | `referral` (ou `mensagem` com o `referral` junto) |
| Mensagem nova de quem escreveu | `messages` | `mensagem` |
| Comentário num post ou reel | `comments` | `comentario` (com o id do comentário, o post, o @ de quem comentou e, se for resposta a outro comentário, o `parent_id`). Comentário da própria conta não entra |

Não guarda: eco das mensagens da própria conta (`is_echo`), mensagem apagada, `read`, `delivery` e reação. O texto das DMs **nunca vai para o log**: o Worker só registra contagens.

## O que o Worker responde

| Rota | O que faz |
|---|---|
| `GET /` e `GET /webhook` | Verificação da Meta: devolve `hub.challenge` se `hub.verify_token` for o `VERIFY_TOKEN`; senão 403 |
| `POST /` e `POST /webhook` | Confere `X-Hub-Signature-256` (HMAC-SHA256 do corpo bruto com o `APP_SECRET`, comparação em tempo constante; inválida ou ausente = 401), tira os eventos e guarda. Corpo malformado com assinatura válida = 200 |
| `GET /pull?after=<id>&limite=<n>&conta=<id>` | Entrega os eventos com id maior que `after` (padrão 0), no máximo `limite` (padrão 50, teto 100), com `Authorization: Bearer <RELAY_TOKEN>`. Com `conta` (o ID da conta do Instagram), só os eventos dessa conta (o `recipient_id`). Sem `RELAY_TOKEN` configurado = 503; token errado = 401 |
| `GET /health` | `ok` |
| `GET /estado`, `GET /regras`, `POST /regras`, `PUT /regras/:id`, `DELETE /regras/:id`, `POST /pausa`, `GET /disparos?after=&conta=`, `PUT /tokens`, `PUT /token` | Administração das respostas automáticas (0.12.0; várias contas na 0.10.0 do conector): `Authorization: Bearer <RELAY_TOKEN>` **e** assinatura `X-Assinatura-Admin` (veja "Rotas de administração") |

As rotas `/` e `/webhook` existem juntas porque o endereço cadastrado hoje na Meta é a **raiz** do Worker.

### Formato do evento guardado (e devolvido por `/pull`)

```json
{
  "eventos": [
    {
      "id": 12,
      "tipo": "postback",
      "sender_id": "17841400000000111",
      "recipient_id": "17841400000000999",
      "timestamp": 1700000000123,
      "titulo": "Quero saber o preço",
      "payload": "PRECO",
      "texto": null,
      "referral": null
    }
  ],
  "cursor": 12,
  "tem_mais": false
}
```

- `tipo`: `postback`, `quick_reply`, `mensagem`, `referral`, `comentario`, `aviso_do_assistente` ou `outro` (qualquer outro campo de `messaging` que não seja eco, read, delivery nem reação; só o nome do campo vai em `titulo`). `aviso_do_assistente` é o aviso de que o assistente de IA da Meta (Meta Business Agent) passou a conversa: vem sem `mid` e sem texto, só com `message.admin_text` (vai em `texto`) e/ou `message.handoff_reason` (`purchase_intent`, `payment_received`, `human_requested`, `other` ou valor novo; vai em `titulo`). Nenhuma regra dispara por ele: o histórico registra um pulo com o motivo `assistente_da_meta`. Receber o aviso não transfere a conversa para o seu app.
- `payload`: `postback.payload` ou `quick_reply.payload`. `titulo`: `postback.title`. `texto`: o texto da mensagem (só em `mensagem` e `quick_reply`).
- `referral`: `{ref, source, type, ad_id}` quando há (link `ig.me` ou anúncio de clique para o Direct).
- `respondido_por_regra` (0.12.0): o id da regra que respondeu a este evento. `para_o_claude: true`: uma regra `so_marcar` marcou o evento para o Claude olhar. Os dois só aparecem quando valem; sem regras o formato é o de sempre.
- `id` cresce sempre e nunca é reaproveitado, mesmo depois da limpeza de 7 dias: quem guarda o último `id` lido não perde nem repete evento. `timestamp` é o da Meta, em milissegundos.
- Dedupe: pelo `mid` (mensagem e postback) ou, sem `mid`, por quem + quando + payload. A Meta reenvia o mesmo webhook quando não recebe o 200 a tempo; o reenvio não duplica.
- Formatos aceitos no corpo: `entry[].messaging[]` (o de verdade) e `entry[].changes[]` com `field` `messages`, `messaging_postbacks` ou `messaging_referral` (o formato que o botão "Testar" do painel manda); `changes[]` com `field` `comments` vira o evento `comentario`.

Tudo fica num Durable Object com SQLite (`Fila`, instância `principal`), retenção de 7 dias.

## Segredos

Em `wrangler secret put`, nunca em `vars`:

| Segredo | Para quê | Obrigatório |
|---|---|---|
| `APP_SECRET` | a chave secreta do app da Meta (Configurações do app > Básico): confere a assinatura de cada webhook | sim |
| `RELAY_TOKEN` | token longo e aleatório; o mesmo vai no campo "token do webhook" da extensão. Libera `/pull` e as rotas de administração | sim |
| `VERIFY_TOKEN` | o token de verificação do painel da Meta (já existe no Worker atual) | sim |
| `ADMIN_SECRET` (0.12.0) | assina as rotas de administração das regras (HMAC) e deriva a chave que cifra o token do Instagram guardado. O mesmo valor vai no campo "segredo de administração" da extensão (`IG_WEBHOOK_ADMIN_SECRET`). **Sem ele, as rotas que escrevem respondem 503** ("configure ADMIN_SECRET") e o token do Instagram não pode ser guardado | só para as regras |
| `IG_TOKEN` (0.12.0) | o token do Instagram, para as regras responderem. Só vale num Worker que **ainda não recebeu tokens** do conector (uma conta só, como antes das várias contas): alternativa ao envio pelo conector (`ig_enviar_token_ao_webhook`, que guarda os tokens cifrados no Worker e **vence** o segredo; depois do envio o `IG_TOKEN` deixa de ser usado). Sem token nenhum, as regras que respondem não disparam (o motivo `sem_token` aparece em `GET /estado` e no histórico); as `so_marcar` funcionam | só para as regras |

```bash
cd webhook-fila
npx wrangler secret put APP_SECRET     # a chave secreta do app da Meta (Configurações do app > Básico)
npx wrangler secret put RELAY_TOKEN    # um token longo e aleatório; o mesmo vai no campo da extensão
npx wrangler secret put ADMIN_SECRET   # 0.12.0: outro valor longo e aleatório, só para as regras
# VERIFY_TOKEN já existe no Worker atual (instagram-webhook-minimo): não precisa pôr de novo.
# IG_TOKEN é opcional: prefira mandar o token pelo conector (ig_enviar_token_ao_webhook).
```

Para gerar o `RELAY_TOKEN`: `openssl rand -hex 24` (48 caracteres, só letras e números; o conector aceita de 16 a 200 caracteres com letras, números, ponto, hífen e sublinhado). Para o `ADMIN_SECRET`: `openssl rand -hex 32`, e use um valor **diferente** do `RELAY_TOKEN`.

Variáveis opcionais (não são segredo; podem ir em `vars` do `wrangler.jsonc`): `GRAPH_VERSION` (versão da Graph nas respostas das regras; padrão `v27.0`) e `LIMITE_GLOBAL_POR_HORA` (teto de respostas por hora somando todas as regras, **para cada conta**; padrão 100, de 1 a 1.000).

> **Pré-requisito de segurança: ative a verificação em duas etapas (2FA) na conta da Cloudflare antes de guardar o token do Instagram no Worker.** O Worker passa a ter o poder de mandar DM por esta conta: quem entrar na Cloudflare (e, para trocar regras, conhecer o `ADMIN_SECRET`) manda mensagem em nome dela. O token fica cifrado no Durable Object (AES-GCM, chave derivada do `ADMIN_SECRET`) e nenhuma rota o devolve, mas o segredo `IG_TOKEN` e o `ADMIN_SECRET` aparecem para quem administra o Worker.

Se mesmo com tudo ligado a Meta chegar a mandar eventos e o log do Worker só mostrar `assinatura invalida (401)`, a chave usada na assinatura não é a do `APP_SECRET`: a documentação de webhooks manda usar a chave secreta do app (Configurações do app > Básico), mas o painel do caso de uso "API setup with Instagram login" também mostra uma chave secreta própria do Instagram. Troque o `APP_SECRET` pela outra e teste de novo.

## Várias contas, um Worker só

Um Worker serve todas as contas de todos os clientes. O conector manda **todos os tokens de uma vez** (`PUT /tokens`, com `ig_enviar_token_ao_webhook`; a página de contas reenvia sozinha quando adiciona ou remove um token) e, com cada token, as contas que ele alcança (o conector as descobre em `/me/assigned_instagram_accounts`; o Worker não faz essa chamada). Cada token é cifrado separado (AES-GCM, uma chave só derivada do `ADMIN_SECRET`) e o Durable Object guarda, por conta, qual token a alcança.

- **Cada evento é respondido com o token da conta que o recebeu**: `POST https://graph.facebook.com/<versão>/<id da conta>/messages`. Conta sem token (ou token que não abre) fica sem resposta (`sem_token` no histórico), nunca com o token de outra conta nem com o segredo `IG_TOKEN`. O caminho "token da conta, por ID" é o mesmo que o agendamento vai usar para publicar.
- **A regra tem `contas`** (uma ou mais IDs; só dispara para eventos delas). **50 regras por conta** (uma regra de várias contas conta em cada uma) e **teto de respostas por hora por conta** (`LIMITE_GLOBAL_POR_HORA` vale para cada conta; a regra segue com o `por_hora` dela).
- **Pausa**: `POST /pausa {"pausado": true}` pausa todas as contas; com `"conta": "<id>"`, só ela. Religar sem conta religa todas e zera as pausas por conta; religar uma conta com a pausa geral ligada deixa as outras pausadas.
- **Migração**: as regras de antes (sem `contas`) valem para qualquer conta até a primeira vez que o Worker recebe os tokens; nesse momento passam todas para a **primeira conta** (a configurada em primeiro, campo `primeira` de `PUT /tokens`). Uma regra criada sem `contas` por um conector de antes vai para a primeira conta.
- **Convivência com versões antigas**: um Worker de antes das várias contas guarda um token só (`PUT /token`, `IG_TOKEN`); o conector novo reconhece pelo `/estado` (`multicontas: true` só aparece neste) e falha com frase clara quando precisa de várias contas. Um conector de antes, ao mandar o token único para este Worker depois que ele conhece contas, recebe `409` com a frase. Sem nenhuma conta enviada, o Worker se comporta como o de antes: o segredo `IG_TOKEN` e o token do `PUT /token` valem (e o token do login do Instagram, `IGAA...`, continua indo por `graph.instagram.com/<versão>/me/messages`).
- O histórico e a fila filtram por conta (`/disparos?conta=`, `/pull?conta=`).

## Respostas automáticas (0.12.0)

Depois de guardar o evento e **responder 200 à Meta** (a Meta exige resposta rápida), o Worker olha cada evento novo, em segundo plano (`ctx.waitUntil`), e dispara as regras que casam. O reenvio do mesmo webhook (mesmo `mid`) não dispara de novo.

**A regra**: `{id, nome, ligada, contas, gatilho, acao, travas, criada_em, disparos}`, no máximo 50 por conta.

| Gatilho | Casa quando |
|---|---|
| `{tipo: "postback", payload}` | toque em ice breaker ou item do menu fixo com esse `payload` exato |
| `{tipo: "quick_reply", payload}` | toque em resposta rápida com esse `payload` exato |
| `{tipo: "palavra_chave_dm", palavras, modo}` | a DM tem uma das palavras: sem acento e sem maiúsculas, palavra (ou frase) inteira. `modo: "contem"` (padrão) ou `"igual"` (a mensagem é só a palavra). Só vale para a mensagem escrita, nunca para o toque numa resposta rápida |
| `{tipo: "palavra_comentario", palavras, modo, qualquer, posts}` | comentário num post ou reel com uma das palavras (as mesmas regras da DM), ou `qualquer: true` (qualquer comentário, sem `palavras`). `posts` é `"todos"` (padrão) ou a lista de ids das mídias |

**Comentário vira DM.** A ação do gatilho de comentário é `{privado?, publico?}`, com ao menos uma: `privado` é a mesma ação da DM (texto, botões, cartão ou respostas rápidas) mandada como resposta no privado (`POST /<conta>/messages` com `recipient: {comment_id}`); `publico` é uma lista de 1 a 5 textos de resposta pública (`POST /<id do comentário>/replies`), dos quais o Worker sorteia um a cada vez, e `{usuario}` vira o @ de quem comentou (uma vez por texto). As travas da Meta valem sempre: uma resposta no privado por comentário, até 7 dias depois dele e 750 por hora por conta (contados no Worker). Comentário que é resposta a outro comentário não dispara, e um comentário dispara no máximo uma regra (a primeira, pela ordem). Cada resposta é uma tentativa só, e o histórico diz como saiu cada uma (`privado` e `publico`). O app da Meta precisa assinar o campo **`comments`** do webhook (além de `messages`).

**Pulos**: quando uma regra casa mas uma trava segura, o histórico (`GET /disparos`) registra `resultado: "pulado"` com o motivo em `codigo` (`ja_respondido`, `limite_da_regra`, `limite_da_conta`, `limite_privadas`, `comentario_de_resposta`, `comentario_velho`, `comentario_ja_respondido`, e `assistente_da_meta` no aviso do assistente da Meta, que não é de nenhuma regra). Vale para as regras de DM também. Pulo não conta no teto por hora nem em `disparos` da regra.

| Ação | O que sai |
|---|---|
| `{texto}` | texto simples (até 1.000 bytes) |
| `{texto, botoes: [{titulo, url}]}` | modelo "button": até 3 botões `web_url` (título até 20, URL https), texto até 640 caracteres |
| `{cartao}` | modelo "generic": um cartão ou até 10, com imagem, título, subtítulo, link e até 3 botões (sem texto) |
| `{texto, respostas_rapidas: [{titulo, payload?}]}` | texto com até 13 respostas rápidas (título até 20) |
| `{so_marcar: true}` | não responde; marca o evento com `para_o_claude: true` |

Mesmos limites e mesmo JSON que o conector manda (`mensagem.ts` é a cópia adaptada de `mcp/src/botoes-e-cartao.ts`). `{nome}` e `{usuario}` não funcionam na DM (o Worker não sabe o nome de quem escreveu) e são recusados; `{usuario}` só vale na resposta pública a comentário.

**Travas** (`travas`): `uma_vez_por_pessoa` (padrão desligada: responde toda vez; ligada, responde uma vez só a cada pessoa e só conta o que **deu certo**, então um erro da Meta não gasta a vez dela), `por_hora` (por regra; padrão 30, máximo 200), `ate` (validade ISO com fuso) e `so_para` (lista de IGSIDs: modo teste). Valem para todas as regras: o teto por hora **de cada conta** (padrão 100); só se responde a evento **de agora** (mais velho que 24 h é descartado, a janela de resposta da Meta; quem abriu a conversa por um anúncio de clique para o Direct, com `referral.source` `ADS`, fica guardado por conta e pessoa e vale até 7 dias, contados da primeira mensagem depois do clique); nunca a eco nem à própria conta; e a **pausa** (`POST /pausa {"pausado": true}` desliga todas as contas de uma vez; com `"conta"`, só uma). No máximo **uma mensagem por evento** (a primeira regra, na ordem de criação, que passar nas travas); as regras `so_marcar` valem todas.

**Erro da Meta**: uma tentativa só. O código (`code` ou `code/error_subcode`; `rede`, `tempo`, `http_NNN` ou `sem_token`) vai para o histórico e para `ultimo_problema` do `GET /estado`; nada é repetido em loop.

**Histórico** (`GET /disparos?after=<id>&limite=<n>&conta=<id>`, 30 dias): regra, conta, pessoa (IGSID), quando e resultado (`ok`, `erro`, `marcado`, `pendente`). **Nunca o texto da DM recebida**, e o log do Worker só tem contagens e códigos.

**O token do Instagram**: `PUT /tokens` (o conector manda com `ig_enviar_token_ao_webhook`) guarda os tokens **cifrados** com AES-GCM no Durable Object, com chave derivada (HKDF-SHA256) do `ADMIN_SECRET`; se existir, ele **vence** o segredo `IG_TOKEN` (que o `wrangler` não deixa trocar pela API). Nenhuma rota devolve o token: `GET /estado` diz só se há token, de onde (`contas`, `segredo` ou `renovado`), quantos tokens e quantos não abrem, as contas que o Worker conhece (com regras e envios na última hora de cada uma) e quando foi gravado. Trocar o `ADMIN_SECRET` deixa o token guardado ilegível (o Worker volta a usar o `IG_TOKEN`, se houver): mande o token de novo.

### Rotas de administração

Todas exigem `Authorization: Bearer <RELAY_TOKEN>` e, quando o Worker tem `ADMIN_SECRET`, os cabeçalhos:

- `X-Timestamp`: o relógio do cliente em **milissegundos** (janela de 5 minutos);
- `X-Assinatura-Admin`: `HMAC-SHA256(ADMIN_SECRET, MÉTODO + "\n" + CAMINHO + "\n" + CORPO + "\n" + TIMESTAMP)` em hexadecimal, onde `CAMINHO` é o caminho **com a query** (`/disparos?after=3`) e `CORPO` é o corpo bruto (vazio em GET e DELETE).

Cada assinatura vale **uma vez** (o Durable Object guarda as usadas por 10 minutos): o cliente precisa de um `X-Timestamp` diferente a cada pedido. Sem `ADMIN_SECRET` no Worker, as rotas que escrevem (`POST`, `PUT`, `DELETE`) respondem **503** e as de leitura (`GET`) só pedem o Bearer.

| Rota | Faz |
|---|---|
| `GET /estado` | `multicontas: true`, pausa (geral e por conta), total de regras, token (só presente, origem e quando), `tokens` (total e ilegíveis), `contas` (id, @, token, regras, usados na última hora, pausada), `admin_secret_configurado`, teto por conta e usados na última hora, versão da Graph, último problema |
| `GET /regras` | `{pausado, pausadas, regras}` |
| `POST /regras` | cria (corpo: `nome`, `gatilho`, `acao`, `ligada?`, `travas?`, `contas?`); sem `contas`, vai para a primeira conta (ou fica sem dono, num Worker que ainda não recebeu tokens); devolve `{regra}` com `201` |
| `PUT /regras/:id` | edita: `gatilho`, `acao` e `contas` trocam inteiros, `travas` troca só as chaves que vierem (`ate: null` e `so_para: null` tiram) |
| `DELETE /regras/:id` | apaga (o histórico fica) |
| `POST /pausa` | `{"pausado": true}` ou `{"pausado": false}`, e `"conta": "<id>"` para uma conta só |
| `GET /disparos?after=&limite=&conta=` | histórico |
| `PUT /tokens` | `{"tokens": [{"token": "...", "contas": [{"id": "...", "arroba": "..."}]}], "primeira": "<id>"}`: troca TODOS os tokens e contas (lista vazia apaga); guarda cifrado; devolve só quantos e quando |
| `PUT /token` | o token único de antes: `{"token": "..."}`. Recusado com `409` depois que o Worker conhece contas |
| `GET /agendamentos?conta=&estado=&limite=` | os posts agendados (`estado`: `todos`, `ativos`, `agendado`, `publicado` ou `falhou`): quem ainda vai sair vem primeiro, do mais próximo ao mais distante; depois o que já passou |
| `POST /agendamentos` | agenda: `{"conta": "<id>", "quando": "<data ISO com fuso>", "fuso": "America/Sao_Paulo", "pedido": {...}}`; devolve `{agendamento}` com `201` |
| `GET`, `PUT`, `DELETE /agendamentos/:id` | um agendado; `PUT` muda `quando`, `fuso` e/ou `legenda` (um que falhou volta a "agendado" com as tentativas zeradas); `DELETE` cancela |

O Worker valida a regra inteira de novo (não confia no cliente) e responde `400 {"erro": "frase em português"}`.

## Agendamento de posts (0.10.0)

O Worker publica posts nas horas marcadas, com o Mac desligado. O conector (`ig_agendar`, `ig_listar_agendados`, `ig_reagendar`, `ig_cancelar_agendado`) manda o pedido (post, carrossel, Reels ou story, com a mídia já num endereço https) e o Worker guarda o horário em UTC e o fuso de quem agendou.

**Quem dispara: um Cron Trigger a cada minuto** (`"triggers": {"crons": ["* * * * *"]}` no `wrangler.jsonc`; o `wrangler deploy` já o liga, não há nada a configurar). Escolhido no lugar do alarme do Durable Object porque é uma linha, não guarda estado que possa se perder e uma rodada que falha é refeita na seguinte. O custo é a precisão: o post sai até 1 minuto depois da hora marcada.

**De onde saem os pedidos à Meta: de dentro do Durable Object.** O Cron roda num data center qualquer escolhido pela Cloudflare; o objeto, não: ele nasce perto da primeira requisição (no caso do dono, o conector no Brasil) e fica lá. Para a Meta ver sempre o mesmo lugar, o `scheduled` só acorda o objeto (`POST /motor/agendamentos/rodar`) e é o objeto que roda o publicador e fala com a Graph. O mesmo vale para as respostas automáticas: o handler do webhook (que roda perto dos servidores da Meta) grava o evento, responde `200` e só entrega o evento ao objeto (`/motor/processar-eventos`), que decide e envia. As travas, as 3 tentativas, o atraso de 1 h, o limite de 100/24 h e o vídeo em várias rodadas continuam como antes.

Cada rodada (`src/publicador.ts`, chamado de dentro do objeto) pega até 10 agendados que já podem andar e leva cada um um passo adiante. Quem pega fica com uma trava de 5 minutos, então duas rodadas ao mesmo tempo nunca pegam o mesmo agendado.

```
agendado → cria o container → espera ficar pronto (FINISHED) → publica → publicado
            (carrossel: cria os filhos, espera, cria o pai, espera)
```

- **Mesma Graph do conector**: `POST /<conta>/media` (`image_url`, `video_url`, `media_type`, `caption`, `children`...), `GET /<container>?fields=status_code,status`, `POST /<conta>/media_publish`, na versão `GRAPH_VERSION` (padrão v27.0), com o token da conta (`resolverTokenDaConta`).
- **Vídeo não bloqueia**: foto espera uns segundos na própria rodada e sai na hora. Vídeo (ou foto que não fique pronta em ~10 s) guarda o estado (`processando`, com o id do container) e é conferido de novo na rodada seguinte, a cada 30 s no mínimo. Se a Meta passar de 15 minutos sem terminar, desiste dessa tentativa.
- **Falhou** (token, mídia, resposta da Meta): tenta de novo, no máximo 3 vezes, uma a cada 5 minutos (a 1ª na hora marcada, a 2ª 5 min depois, a 3ª 10 min depois). Depois fica `falhou`, com o motivo em português.
- **Atrasou mais de 1 hora** (Worker fora do ar, por exemplo): não publica, fica `falhou: Passou da hora...`. Atraso de até 1 hora publica. Reagendar (`PUT /agendamentos/:id` com `quando`) tira do `falhou`.
- **100 posts por 24 h por conta**: antes de criar o container, vale o maior entre `quota_usage` da Meta (`content_publishing_limit`) e os posts que o próprio Worker publicou nas últimas 24 h. No limite, falha na hora, sem tentar de novo.
- **Rede que cai exatamente na hora de publicar não vira tentativa nova**: o post pode ter saído, e repetir seria postar duas vezes. Fica `falhou` com a frase "olhe o perfil antes de agendar de novo". O mesmo vale se o Worker parar no meio da publicação.
- **Cancelar** só vale até começar a publicar; um post já publicado não se apaga por aqui (a API do Instagram não apaga).
- Até 300 agendados ativos; o que saiu ou falhou é esquecido depois de 30 dias. O log do Worker só tem contagens: nunca legenda, endereço de mídia, @ nem token.

## Região do Durable Object (`REGIAO`)

Em `vars` do `wrangler.jsonc` (não é segredo). Padrão: `sam` (América do Sul); quem está em Portugal põe `"vars": {"REGIAO": "weur"}`. Vira o `locationHint` do `get()` do objeto. Códigos: `wnam`, `enam`, `sam` (América do Sul), `weur`, `eeur`, `apac`, `oc`, `afr`, `me` (lista em https://developers.cloudflare.com/durable-objects/reference/data-location/). É só uma dica, não garantia.

- **Por que sempre há dica:** o Cron acorda o objeto a cada minuto, de um data center qualquer; sem dica, o objeto nasceria perto do Cron (em 09/12/2026 nasceu em Washington) e nunca mais sairia de lá.
- **A região faz parte do nome do objeto** (`principal-sam`). Trocar `REGIAO` cria um objeto novo no lugar certo; o antigo fica para trás, então mande os tokens de novo (`ig_enviar_token_ao_webhook`).
- Para conferir onde ele está: `GET /estado` traz `regiao_do_objeto` (código do data center, lido de dentro do objeto em `cdn-cgi/trace`; `null` se não respondeu, e o `/estado` nunca falha por isso), `regiao_do_ultimo_pedido_a_meta` (a mesma região, depois que o objeto fez algum pedido à Meta desde que acordou; `null` antes), `ultimo_pedido_a_meta_em` e `regiao_pedida` (o valor de `REGIAO`).

## Publicar

O `wrangler.jsonc` já tem o nome `instagram-webhook-minimo`, o do Worker que o app da Meta usa hoje. Publicar com o mesmo nome **troca o código sem mudar o endereço** (`https://instagram-webhook-minimo.<conta>.workers.dev`): não precisa mexer na URL de callback nem no token de verificação do painel.

```bash
cd webhook-fila
npx wrangler secret put APP_SECRET
npx wrangler secret put RELAY_TOKEN
npx wrangler secret put ADMIN_SECRET   # 0.12.0, para as respostas automáticas (ative o 2FA na Cloudflare antes)
npx wrangler deploy        # cria o Durable Object `Fila` (migração v1), liga o Cron do agendamento (a cada minuto) e troca o código
curl https://instagram-webhook-minimo.<conta>.workers.dev/health          # ok
```

Antes de publicar, confira que `wrangler secret list` mostra `VERIFY_TOKEN`; se o Worker foi recriado do zero, ponha-o de novo com o mesmo valor do painel da Meta.

## No painel da Meta

Casos de uso > Instagram > API setup with Instagram login > passo **Configurar webhooks**:

1. A URL de callback e o token de verificação continuam os mesmos (se publicou com o mesmo nome). Se trocou o nome do Worker, cole o novo endereço e clique em **Verificar e salvar**: a verificação cai em `GET /`.
2. Em **Campos do webhook**, assine: **`messages`** (mensagens e toque em resposta rápida), **`messaging_postbacks`** (ice breaker e item de menu), **`messaging_referral`** (links `ig.me` com `ref`) e **`comments`** (comentários nos posts e reels, para a regra de comentário). Essa lista de campos existe para o login do Instagram na página de webhooks da documentação.
3. A **Assinatura do webhook** da conta (card 2 do mesmo passo) precisa estar ligada.
4. Com o app em desenvolvimento, a Meta só manda eventos de contas com papel no app; para qualquer pessoa, o app precisa estar publicado (Live).

## Ligar o conector

Na extensão Instagram do Claude Desktop (Configurações > Extensões > Instagram), preencha os dois campos opcionais: o **endereço do webhook com fila** (o `https://instagram-webhook-minimo.<conta>.workers.dev`) e o **token do webhook com fila** (o `RELAY_TOKEN`). Reinicie o Claude Desktop. Depois, peça "alguém tocou nos botões?" e o Claude chama `ig_eventos_recebidos`.

Para as respostas automáticas, preencha também o **segredo de administração do webhook com fila** (o `ADMIN_SECRET`) e, na aba Code, peça "manda os tokens para o webhook" (`ig_enviar_token_ao_webhook`, com formulário: manda os tokens de todos os clientes de uma vez) e depois "cria uma regra no @loja: quando alguém mandar 'preço' na DM, responde com o link da loja" (`ig_criar_regra`, com `contas`). Para parar tudo na hora, diga "para o robô" (`ig_pausar_regras`, sem formulário; com a conta, só ela; religar pede o formulário). Os eventos de cada conta vêm em `ig_eventos_recebidos` (com `conta`, só os dela). A lista está em `ig_listar_regras` e o que já foi respondido em `ig_disparos_das_regras`.

## Desenvolver e testar

```bash
npm install          # só TypeScript e @types/node: nada da Cloudflare é preciso para testar
npm run typecheck
npm test             # node:test, sem rede e sem wrangler (inclui as regras: a Graph é um `fetch` falso injetado em `env.FETCH_GRAPH`)
```

Os testes rodam o Worker e o Durable Object `Fila` de verdade sobre um SQLite em memória (`node:sqlite`, Node 22.5 ou mais novo), com o mesmo SQL do Durable Object. Para ver o Worker de pé na máquina: `npx wrangler dev --local` (precisa dos três segredos num `.dev.vars`, que está no `.gitignore`).
