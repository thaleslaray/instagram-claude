# Webhook com fila do Instagram

Worker da Cloudflare que recebe o webhook da Meta, guarda os eventos numa fila e deixa o conector (`ig_eventos_recebidos`, do `mcp/`, a partir da 0.11.0) puxar o que chegou. Serve para ler o que a API de leitura nunca mostra:

| Evento da Meta | Campo a assinar no painel | Vira o tipo |
|---|---|---|
| Toque em ice breaker ou em item de menu fixo | `messaging_postbacks` | `postback` (com `titulo` e `payload`) |
| Toque em resposta rápida (quick reply) | `messages` (vem em `message.quick_reply.payload`) | `quick_reply` (com `payload` e o texto) |
| Entrada por link `ig.me` com `ref`, ou por anúncio de clique para o Direct | `messaging_referral` (e `messages`, no caso do anúncio) | `referral` (ou `mensagem` com o `referral` junto) |
| Mensagem nova de quem escreveu | `messages` | `mensagem` |

Não guarda: eco das mensagens da própria conta (`is_echo`), mensagem apagada, `read`, `delivery` e reação. O texto das DMs **nunca vai para o log**: o Worker só registra contagens.

## O que o Worker responde

| Rota | O que faz |
|---|---|
| `GET /` e `GET /webhook` | Verificação da Meta: devolve `hub.challenge` se `hub.verify_token` for o `VERIFY_TOKEN`; senão 403 |
| `POST /` e `POST /webhook` | Confere `X-Hub-Signature-256` (HMAC-SHA256 do corpo bruto com o `APP_SECRET`, comparação em tempo constante; inválida ou ausente = 401), tira os eventos e guarda. Corpo malformado com assinatura válida = 200 |
| `GET /pull?after=<id>&limite=<n>` | Entrega os eventos com id maior que `after` (padrão 0), no máximo `limite` (padrão 50, teto 100), com `Authorization: Bearer <RELAY_TOKEN>`. Sem `RELAY_TOKEN` configurado = 503; token errado = 401 |
| `GET /health` | `ok` |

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

- `tipo`: `postback`, `quick_reply`, `mensagem`, `referral` ou `outro` (qualquer outro campo de `messaging` que não seja eco, read, delivery nem reação; só o nome do campo vai em `titulo`).
- `payload`: `postback.payload` ou `quick_reply.payload`. `titulo`: `postback.title`. `texto`: o texto da mensagem (só em `mensagem` e `quick_reply`).
- `referral`: `{ref, source, type, ad_id}` quando há (link `ig.me` ou anúncio de clique para o Direct).
- `id` cresce sempre e nunca é reaproveitado, mesmo depois da limpeza de 7 dias: quem guarda o último `id` lido não perde nem repete evento. `timestamp` é o da Meta, em milissegundos.
- Dedupe: pelo `mid` (mensagem e postback) ou, sem `mid`, por quem + quando + payload. A Meta reenvia o mesmo webhook quando não recebe o 200 a tempo; o reenvio não duplica.
- Formatos aceitos no corpo: `entry[].messaging[]` (o de verdade) e `entry[].changes[]` com `field` `messages`, `messaging_postbacks` ou `messaging_referral` (o formato que o botão "Testar" do painel manda).

Tudo fica num Durable Object com SQLite (`Fila`, instância `principal`), retenção de 7 dias.

## Segredos

Três, todos em `wrangler secret put`, nunca em `vars`:

```bash
cd webhook-fila
npx wrangler secret put APP_SECRET     # a chave secreta do app da Meta (Configurações do app > Básico)
npx wrangler secret put RELAY_TOKEN    # um token longo e aleatório; o mesmo vai no campo da extensão
# VERIFY_TOKEN já existe no Worker atual (instagram-webhook-minimo): não precisa pôr de novo.
```

Para gerar o `RELAY_TOKEN`: `openssl rand -hex 24` (48 caracteres, só letras e números; o conector aceita de 16 a 200 caracteres com letras, números, ponto, hífen e sublinhado).

Se mesmo com tudo ligado a Meta chegar a mandar eventos e o log do Worker só mostrar `assinatura invalida (401)`, a chave usada na assinatura não é a do `APP_SECRET`: a documentação de webhooks manda usar a chave secreta do app (Configurações do app > Básico), mas o painel do caso de uso "API setup with Instagram login" também mostra uma chave secreta própria do Instagram. Troque o `APP_SECRET` pela outra e teste de novo.

## Publicar

O `wrangler.jsonc` já tem o nome `instagram-webhook-minimo`, o do Worker que o app da Meta usa hoje. Publicar com o mesmo nome **troca o código sem mudar o endereço** (`https://instagram-webhook-minimo.<conta>.workers.dev`): não precisa mexer na URL de callback nem no token de verificação do painel.

```bash
cd webhook-fila
npx wrangler secret put APP_SECRET
npx wrangler secret put RELAY_TOKEN
npx wrangler deploy        # cria o Durable Object `Fila` (migração v1) e troca o código
curl https://instagram-webhook-minimo.<conta>.workers.dev/health          # ok
```

Antes de publicar, confira que `wrangler secret list` mostra `VERIFY_TOKEN`; se o Worker foi recriado do zero, ponha-o de novo com o mesmo valor do painel da Meta.

## No painel da Meta

Casos de uso > Instagram > API setup with Instagram login > passo **Configurar webhooks**:

1. A URL de callback e o token de verificação continuam os mesmos (se publicou com o mesmo nome). Se trocou o nome do Worker, cole o novo endereço e clique em **Verificar e salvar**: a verificação cai em `GET /`.
2. Em **Campos do webhook**, assine: **`messages`** (mensagens e toque em resposta rápida), **`messaging_postbacks`** (ice breaker e item de menu) e **`messaging_referral`** (links `ig.me` com `ref`). Essa lista de campos existe para o login do Instagram na página de webhooks da documentação.
3. A **Assinatura do webhook** da conta (card 2 do mesmo passo) precisa estar ligada.
4. Com o app em desenvolvimento, a Meta só manda eventos de contas com papel no app; para qualquer pessoa, o app precisa estar publicado (Live).

## Ligar o conector

Na extensão Instagram do Claude Desktop (Configurações > Extensões > Instagram), preencha os dois campos opcionais: o **endereço do webhook com fila** (o `https://instagram-webhook-minimo.<conta>.workers.dev`) e o **token do webhook com fila** (o `RELAY_TOKEN`). Reinicie o Claude Desktop. Depois, peça "alguém tocou nos botões?" e o Claude chama `ig_eventos_recebidos`.

## Desenvolver e testar

```bash
npm install          # só TypeScript e @types/node: nada da Cloudflare é preciso para testar
npm run typecheck
npm test             # node:test, sem rede e sem wrangler
```

Os testes rodam o Worker e o Durable Object `Fila` de verdade sobre um SQLite em memória (`node:sqlite`, Node 22.5 ou mais novo), com o mesmo SQL do Durable Object. Para ver o Worker de pé na máquina: `npx wrangler dev --local` (precisa dos três segredos num `.dev.vars`, que está no `.gitignore`).
