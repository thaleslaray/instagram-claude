# Etapa 11 (opcional): responder DMs de qualquer pessoa

**Quer que o Claude responda DMs de qualquer pessoa, não só de quem é testador do app? Então faça esta etapa.** Quem só lê DMs, comenta, publica ou vê números pula esta etapa.

Por que precisa: a Meta só deixa o app responder uma DM se a conta estava com a **"Assinatura do webhook"** ligada quando a mensagem chegou. Webhook é um endereço na internet que a Meta avisa toda vez que chega mensagem. Para ligar a assinatura, a Meta exige esse endereço. Sem ele, a resposta falha com o erro `(#10)` "fora do período permitido", mesmo dentro de 24 horas. E o app precisa estar publicado (11c): em desenvolvimento, a Meta só manda esse aviso para quem tem papel no app.

O endereço sai de um botão, de graça, na conta da Cloudflare do aluno. Ele só responde "ok" para a Meta: não guarda nem lê nenhuma mensagem. Ele também serve o que a Meta pede para publicar o app (11c): as páginas de política de privacidade e de exclusão de dados, e um ícone pronto. O Claude continua lendo e respondendo pelo plugin, como na etapa 9.

## 11a. Criar o endereço (botão da Cloudflare)

O aluno precisa de conta grátis na Cloudflare (sem cartão) e de conta no GitHub. Explique: a Cloudflare é onde o endereço vai morar; o GitHub é onde ela guarda uma cópia do código do endereço. Ele não vai mexer em código nenhum. Se não tiver, ele cria agora em https://dash.cloudflare.com/sign-up e https://github.com/signup.

1. Mande o link do botão: https://deploy.workers.cloudflare.com/?url=https://github.com/thaleslaray/instagram-claude/tree/main/webhook
2. Ele entra na Cloudflare. Se tiver mais de uma conta lá, aparece primeiro "Select an account to continue": ele clica no nome da conta. Em **Git account**, escolhe a conta do GitHub dele. Na primeira vez, clica em **New GitHub connection** e autoriza; no GitHub, escolhe **All repositories** (com "Only select repositories" o app pode não alcançar o repositório novo). A Cloudflare cria uma cópia do projeto no GitHub dele; isso é esperado. Marcar **Create private Git repository** é opcional.
3. O campo **`VERIFY_TOKEN`** já vem com `instagram-claude`: deixar como está, e o resto também. Ele clica em **Deploy** e espera o build terminar (uns 30 segundos).
4. Ele copia o endereço que aparece, algo como `https://instagram-webhook.SEU-NOME.workers.dev`, e cola aqui. O endereço não é segredo.

Confira o endereço (troque pelo que o aluno colou):

```bash
U="<endereço que o aluno colou>"
curl -s -w ' %{http_code}\n' "$U/?hub.mode=subscribe&hub.verify_token=instagram-claude&hub.challenge=12345"
curl -s -o /dev/null -w '%{http_code}\n' "$U"
```

- `12345 200` e depois `403`: certo. O primeiro imita a verificação da Meta; o segundo é quem abre o endereço sem ser a Meta.
- `Hello World` ou `200` nos dois: subiu o código padrão, falha conhecida da Cloudflare. Ele apaga o Worker em **Workers & Pages** e clica no botão de novo. Na segunda vez, em **Project name**, ele usa outro nome (por exemplo `instagram-webhook-2`), para não bater no repositório que a primeira tentativa criou no GitHub dele.
- `523` ou `1010`: espere um minuto e confira de novo.

## 11b. Ligar o endereço no app da Meta (você faz pelo MCP)

O aluno não precisa mexer no painel para isso: você cadastra o endereço pelo MCP da Meta. O "Verificar token" é `instagram-claude`, igual para todo mundo e não é segredo: pode aparecer no chat.

1. **Veja o que já existe.** `devtools_webhook_list` com `action: "list_subscriptions"` e o `app_id` do app da etapa 2.
   - Sem assinatura do tópico `instagram`: siga.
   - Já tem o tópico `instagram` com **outro** endereço: mostre ao aluno o endereço atual (vem cortado, só o começo) e explique que o app só aceita um. Trocar desliga o que usa o endereço antigo (outra automação, por exemplo). Só siga com o "pode" dele.
2. **Explique e peça o "pode".** "Vou cadastrar no seu app o endereço `<endereço>` para receber os avisos de mensagens (campo `messages`). Posso?"
3. **Cadastre.** `devtools_webhook_manage` com `action: "subscribe"`, `app_id`, `topic: "instagram"`, `callback_url: "<endereço>"`, `verify_token: "instagram-claude"` e `fields: ["messages"]`. A primeira chamada não faz nada: ela devolve um resumo e um `confirm_token`. Mostre o resumo ao aluno e, com o "sim", chame de novo com os **mesmos** argumentos e o `confirm_token`.
4. **Confira.** `list_subscriptions` de novo: o tópico `instagram` com o endereço dele, o campo `messages` e `enabled: true`.
5. **A chave da conta (painel).** Essa o MCP não liga. O aluno abre o painel do app (https://developers.facebook.com/apps, o app da etapa 2) > **Casos de uso > Instagram > Personalizar > API setup with Unified login** (em alguns apps, "API setup with Instagram login"). No passo **2**, na linha da conta do Instagram, a coluna **"Assinatura do webhook"** tem que dizer **Ativado**. Se disser outra coisa, ele clica para ativar. Peça para ele dizer o que aparece.

O passo **4, "Conclua a análise do app"**, não precisa: app que só opera a conta da própria empresa dispensa a análise. Diga isso ao aluno antes que ele se assuste.

**Se o MCP falhar:**
- **"não conseguiu validar" o endereço:** confira de novo com o `curl` do 11a. Tem que estar inteiro, com `https`.
- **MCP da Meta indisponível:** o aluno faz no painel. No passo **3, "Configurar webhooks"**, cola o endereço em **URL de callback** e escreve `instagram-claude` em **Verificar token**. Depois clica em **Verificar e salvar** e assina **`messages`** na lista.

## 11c. Publicar o app (modo Live): obrigatório

Sem publicar, esta etapa não funciona. A Meta só manda o aviso de mensagem (webhook) com o app **publicado** (Live). Em desenvolvimento, o aviso só vem de quem tem papel no app, como o testador da etapa 7. Sem aviso, a DM de quem não tem papel não fica liberada, e a resposta falha com o mesmo `(#10)`.

Publicar **não** é a análise do app (App Review). É só uma chave no painel. App que opera só a conta da própria empresa continua sem precisar de análise.

1. **Veja o modo.** `devtools_app` com `action: "basic_settings"` e o `app_id`. Se vier `is_live: true`, o app já está publicado: pule para o 11d.
2. **Preencha o que a Meta exige.** App novo só publica com quatro coisas, todas em **Configurações do app > Básico** (https://developers.facebook.com/apps/<APP_ID>/settings/basic/). Enquanto faltar alguma, o topo da página diz "Não qualificado para envio no momento" e lista o que falta.
   - **URL da Política de Privacidade**: `<endereço>/privacidade`, a página que o endereço do 11a já serve. Antes, abra o link com o aluno e mostre o que ela diz: que o app é usado só por ele, que as respostas saem com a ajuda do Claude, aprovadas uma a uma, e que para pedir exclusão basta mandar DM para a conta. Use com o "pode" dele. Se ele já tem política de privacidade no site dele, pode usar a dele.
   - **URL de instruções de exclusão de dados** (em "Exclusão de dados do usuário"): `<endereço>/exclusao-de-dados`.
   - **Ícone do app (1024 x 1024)**: ele abre `<endereço>/icone.png`, salva a imagem no computador (botão direito > Salvar imagem) e arrasta para o campo **Ícone do app**. Abre "Cortar o ícone do app": ele clica em **Carregar**. Se preferir, pode usar a logo dele, quadrada.
   - **Categoria**: ele escolhe **Negócio e Páginas**. Atenção: o `basic_settings` do MCP mostra `category: "ALL"` mesmo quando nenhuma foi escolhida. Não confie nesse campo: confie na lista do "Não qualificado".
   - Ele clica em **Salvar alterações** e recarrega a página. O aviso "Não qualificado" tem que sumir.
   - Se `<endereço>/privacidade` ou `<endereço>/icone.png` der `forbidden`, o Worker é de antes dessas páginas: ele apaga o Worker e clica no botão do 11a de novo, com outro **Project name**.
3. **Explique e peça o "pode".** Diga assim: "Publicar faz o app valer para quem não tem papel nele. O app continua ligado só à sua conta do Instagram." Com o "pode", ele abre https://developers.facebook.com/apps/<APP_ID>/go_live/ (é o **Publicar** do menu da esquerda), confere o caso de uso listado e clica no botão **Publicar**. Em apps mais antigos não existe essa página: a chave **Modo do app** fica no topo, e ele clica nela para passar de "desenvolvimento" para **Ao vivo** e confirma.
4. **Se o painel recusar,** ele mostra o que falta. Ele preenche e tenta de novo.
5. **Confira.** `basic_settings` de novo tem que dizer `is_live: true`.

## 11d. Testar com uma DM nova

1. Alguém que **não é testador** do app manda uma DM **nova** para a conta. Mensagem que chegou antes de ligar a assinatura continua bloqueada para sempre: não adianta testar com ela.
2. Peça ao Claude: "liste minhas conversas do Instagram" e responda essa DM, como na etapa 9f.

## 11e. Opcional: respostas automáticas e posts agendados (o Worker com fila)

Faça só se o aluno quer **uma** destas duas coisas: (1) o Instagram responder sozinho a quem toca num botão, escreve uma palavra ou comenta uma palavra num post (a famosa "comenta EU QUERO que eu te mando no privado"), 24 horas por dia; (2) os posts **saírem na hora marcada, com o computador desligado**. O endereço do 11a só responde "ok" para a Meta; quem faz isso é o Worker da pasta `webhook-fila/`, na mesma conta grátis da Cloudflare. **Não apague o do 11a**: ele serve a política de privacidade e o ícone do app.

Diga em uma frase o que muda: o Worker guarda uma cópia **cifrada** do token de cada conta para responder e publicar com o computador desligado. Peça que ele ative a verificação em duas etapas na Cloudflare (https://dash.cloudflare.com/profile/authentication) antes: quem entrar nela e souber a senha de administração publica e manda DM por essas contas.

São cinco passos curtos. O aluno digita ou cola as senhas **só no Terminal dele**, nunca no chat.

1. **Pasta e Node.** Ele baixa o repositório (https://github.com/thaleslaray/instagram-claude/archive/refs/heads/main.zip), descompacta e abre o Terminal na pasta `webhook-fila`. Precisa do Node (https://nodejs.org, versão LTS); `node -v` mostra a versão. Depois: `npx wrangler login` (abre o navegador; ele aprova).
2. **As quatro senhas.** No Terminal, uma de cada vez (no Mac):
   ```bash
   openssl rand -hex 24 | tee /dev/tty | npx wrangler secret put RELAY_TOKEN
   openssl rand -hex 32 | tee /dev/tty | npx wrangler secret put ADMIN_SECRET
   npx wrangler secret put APP_SECRET
   npx wrangler secret put VERIFY_TOKEN
   ```
   As duas primeiras aparecem no Terminal: ele **copia o `RELAY_TOKEN` e o `ADMIN_SECRET` para um bloco de notas** (vão para as opções do plugin no passo 4). `APP_SECRET` é a "Chave secreta do app" (painel do app > **Configurações do app > Básico** > **Mostrar**): ele cola no Terminal. `VERIFY_TOKEN` é `instagram-claude`. No Windows, gere cada valor com `node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"` e cole no comando `secret put`.
3. **Publicar.** `npx wrangler deploy`. O Terminal mostra o endereço, algo como `https://instagram-webhook-minimo.SEU-NOME.workers.dev` (não é segredo). Confira: `curl <endereço>/health` responde `ok`. O próprio comando já liga o relógio do Worker (a cada minuto) que publica os agendados.
4. **As opções do plugin.** Na aba Code, ele digita `/plugin`, vai na aba **Installed**, escolhe `instagram` e abre **Configure**. Preenche **endereço do webhook** (o do passo 3), **token do webhook** (o `RELAY_TOKEN`) e **senha de administração do webhook** (o `ADMIN_SECRET`) e salva. Os dois últimos ficam protegidos no cofre do Claude Code. Depois, `/reload-plugins` ou uma sessão nova. **Usa também a extensão do Claude Desktop** (etapa 9f)? Preencha os mesmos três campos nela (na página de Extensões, extensão Instagram, configurar), salve e feche o Claude Desktop com Cmd+Q. Você nunca pede, lê nem repete esses dois segredos.
5. **Avisar a Meta e mandar os tokens.** Você troca o endereço do aviso: repita o 11b, item 3, com o endereço novo (`fields: ["messages", "messaging_postbacks", "messaging_referral", "comments"]`), no lugar do endereço do 11a (o app só aceita um). Depois, na aba Code, o aluno pede **"manda os tokens para o Worker"**: abre um formulário, ele diz sim. Quando ele adiciona ou remove uma conta, o Claude manda a lista nova sozinho.

**Para agendar arquivo do computador (foto ou vídeo)** é preciso a chave do Uploadcare da etapa 10: o arquivo fica guardado lá até a hora de publicar. Com endereço https, não precisa.

**Comentário vira DM.** Com o campo `comments` assinado (item 5 acima), o aluno pede, por exemplo: "quando alguém comentar EU QUERO nesse reel, manda o link do e-book no privado e responde o comentário". O formulário mostra a palavra, o post, as respostas públicas (até 5; o Worker sorteia uma a cada vez, e `{usuario}` vira o @ de quem comentou), a mensagem do privado com o endereço do botão e as regras da Meta: uma resposta no privado por comentário, até 7 dias depois dele, 750 por hora. Quem comenta recebe a mensagem na caixa de entrada (se já segue a conta) ou em Solicitações. Comentário que é resposta a outro comentário e o da própria conta não disparam. "O que a regra fez?" mostra, comentário por comentário, o que saiu e o que foi pulado, com o motivo. Se nada dispara, confira se o app assina `comments` e está publicado (Live).

**Como usar:** "agende este carrossel para sexta às 19h no @loja". O formulário mostra a conta, a mídia, a legenda e o horário ("sex 11/12 às 19:00 (São Paulo)"), e o aluno diz sim uma vez: na hora de publicar ninguém é perguntado. "O que tenho agendado?" lista o que vai sair, o que saiu (com o link) e o que falhou (com o motivo). Para mudar ou desistir, "muda o horário do post da loja para sábado às 10h" e "cancela o post agendado". Se algo falhar, o Worker tenta de novo 3 vezes (a cada 5 minutos); se a hora passar mais de 1 hora sem ele conseguir publicar (Worker fora do ar, por exemplo), ele **não** publica sozinho e avisa "passou da hora".

**Aviso para a primeira vez:** na primeira vez que o Worker publica ou responde, a Meta pode pedir no app do Instagram uma confirmação ("foi você?") ou um código e a troca de senha. É normal com automação nova: o aluno confirma no app que foi ele. Para evitar, o primeiro agendamento deve usar uma imagem nova (nunca a de um post já publicado) e os testes não devem rodar em rajada.

**Como saber que deu certo:** peça "liste minhas regras" (o Claude mostra o Worker com as contas e os tokens), depois "agende um post de teste para amanhã às 10h" e, em seguida, "cancele esse agendamento". Nada é publicado nesse teste.

## 11f. Atualizar o Worker (quem já tem o Worker)

Use quando o aluno pede **"atualizar o Worker"**, ou quando uma ferramenta avisa que o Worker dele é de antes da versão do conector ("Publique o Worker de novo..."). As senhas já estão no Cloudflare e os segredos **continuam**: ele não refaz o 11e inteiro. Quatro passos:

1. **Baixar o Worker novo.** O mesmo link do passo 1 do 11e (https://github.com/thaleslaray/instagram-claude/archive/refs/heads/main.zip). Ele descompacta e abre o Terminal na pasta `webhook-fila`.
2. **Publicar de novo.** `npx wrangler deploy`. Se pedir, `npx wrangler login` antes. Os segredos (`RELAY_TOKEN`, `ADMIN_SECRET`, `APP_SECRET`, `VERIFY_TOKEN`) não mudam.
3. **Mandar os tokens e conferir as regras.** Na aba Code, ele pede "manda os tokens para o Worker" (formulário, ele diz sim) e depois "quais regras eu tenho?". **Atenção:** quem tinha o Worker de antes da versão 0.10.1 ganha um cofre novo, vazio. As regras e os agendamentos antigos **não aparecem** e precisam ser criados de novo. Avise isso antes de ele publicar.
4. **Assinar os comentários.** Para o comentário que vira DM, o app da Meta precisa assinar o campo `comments`. Repita o 11b, item 3, com `fields: ["messages", "messaging_postbacks", "messaging_referral", "comments"]` e o endereço do Worker dele. Sem isso, as regras de comentário nunca disparam.

Confira: "quais regras eu tenho?" não traz mais o aviso de Worker atrasado.

## Como saber que deu certo

A resposta enviada pelo formulário (aba Code) chega no celular de uma pessoa que não é testadora do app. (O 11e tem o teste dele.)

## Se der erro

| O que aparece | O que fazer |
|---|---|
| `(#10)` "fora do período permitido" com DM que chegou **depois** de ligar a assinatura | Confira de novo a chave "Assinatura do webhook" (11b, item 5) e o modo Live (11c). Depois peça outra DM nova. |
| `(#10)` com DM que chegou **antes** de ligar a assinatura | Não tem conserto: peça uma DM nova. |
| O Claude diz que "o Worker precisa estar ligado" ao agendar | Falta o endereço, o token ou a senha de administração nas opções do plugin (11e, passo 4), ou a sessão ainda é a de antes de salvar (`/reload-plugins`). |
| "O Worker ainda não tem o token de @conta" | Peça "manda os tokens para o Worker" (11e, passo 5). |
| Um agendado aparece como `falhou: Passou da hora` | O Worker ficou mais de 1 hora sem conseguir publicar. Diga o novo horário: "reagenda esse post para hoje às 20h". |
| Um agendado falhou por token (`código 190`) | O token venceu: gere outro (etapa 8), guarde-o pela página de contas (etapa 9b) e peça de novo "manda os tokens para o Worker". |
| A Meta pede "foi você?", um código ou a troca de senha logo depois do primeiro agendamento ou da primeira resposta | Normal com automação nova. Confirme no app do Instagram que foi você e siga. Para não repetir: primeiro agendamento com imagem nova (nunca a de um post já publicado) e sem testes em rajada. |
| O Claude avisa "O teu Worker é da versão X" ou "de antes da ..." | O Worker publicado está atrasado em relação ao conector. Siga o 11f (atualizar o Worker). Nada trava: só as novidades não chegam. |
| A DM de outra pessoa nem aparece na lista | Veja Solicitações e Pedidos ocultos (etapa 9d) e confira o modo Live (11c). |
