# Etapa 10 (opcional): publicar foto que está no seu computador (Uploadcare)

**Quem só quer DM, comentário e vídeo pula esta etapa.** Vídeo do computador e mídia de DM já funcionam sem nada disso. Esta etapa só serve para publicar **foto que está no seu computador** (post, carrossel ou story de foto).

Por que precisa: para publicar uma foto, a Meta baixa a imagem de um endereço público. O Uploadcare guarda a foto por pouco tempo, só para a Meta baixar. Ela some sozinha em 24 horas. Cada aluno cria a própria conta.

Se você tem Reels, a capa pode ser um instante do próprio vídeo (`capa_ms`), e isso também dispensa esta etapa.

## 10a. Criar a conta no Uploadcare

1. Abra https://uploadcare.com e crie a conta (pode entrar com o Google).
2. **Não cadastre cartão.** A conta nova começa com 14 dias de teste do plano pago ("Pro trial"). Sem cartão, ela volta sozinha para o plano grátis no fim. Com cartão, vira plano pago.

## 10b. Copiar a chave pública

1. No Uploadcare, no menu da esquerda, clique em **API keys**.
2. No quadro **Public key**, clique em **Copy**.
3. A tela tem este endereço: `app.uploadcare.com/projects/<sua chave>/api-keys/`.

Essa chave **não é segredo** (a própria tela diz que pode ficar visível). Não ligue "Signed Uploads". Não gere chave secreta.

## 10c. Colar a chave no plugin

1. Na aba Code, digite `/plugin`, vá na aba **Installed**, escolha `instagram` e abra **Configure** (as opções do plugin).
2. No campo **"Opcional: chave pública do Uploadcare"**, cole a chave (Cmd+V no Mac, Ctrl+V no Windows) e salve.
3. Digite `/reload-plugins` ou abra uma **sessão nova**.

**Usa também a extensão do Claude Desktop** (etapa 9f)? Cole a mesma chave lá: na página de Extensões (**Configurações › Aplicativo de desktop › Gerenciar**, ao lado de Extensões), abra a extensão **Instagram**, clique em configurar, cole no campo **"Opcional (etapa 10): chave pública do Uploadcare"**, salve, feche o Claude Desktop com **Cmd+Q** e abra de novo.

## 10d. Testar

1. Na sessão nova, peça: "faça a prévia de um post com a foto <caminho da foto no computador>".
2. Faça isso na **aba Code** (a conversa comum não publica) e espere o formulário aparecer. Ele não mostra a foto, só o nome e o caminho dela.
3. Para só testar, recuse o formulário. Se quiser publicar de verdade, aceite o formulário **uma vez** e espere o Claude contar o resultado.

## Como saber que deu certo

O formulário aparece com o caminho da foto, sem a recusa pedindo para colar a chave.

## Se der erro

| O que aparece | O que fazer |
|---|---|
| Recusa pedindo para "colar a chave pública do Uploadcare (etapa 10)" | Duas causas comuns: a chave não foi salva (volte ao 10c e confira o campo) ou a sessão ainda é a de antes. Digite `/reload-plugins` ou abra uma sessão nova. |
| A recusa continua com a chave salva | Confira se colou a chave **pública** (20 letras e números, sem espaço) e não outra coisa. |
| O Claude diz "Bloqueado" | Está na conversa comum: faça na aba Code (veja a etapa 9). |
| O Uploadcare pede cartão | Pule o cartão. Não cadastre nenhum. |
