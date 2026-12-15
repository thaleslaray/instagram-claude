# Etapa 9: guardar o token e testar

O **plugin** `instagram` do Claude Code é a ponte que deixa o Claude ler e operar a conta. Ele funciona na **aba Code** do Claude Desktop e no Claude Code do terminal, e é lá que publicar, responder e apagar acontecem, depois do sim do aluno num formulário do app. O token é colado numa **página de contas** que o Claude abre no navegador dele, e fica no cofre do computador. Daqui em diante não tem arquivo de configuração no caminho.

## 9a. Conferir que o plugin está ligado

1. Veja se as ferramentas do Instagram aparecem nesta sessão como `plugin:instagram:instagram` (por exemplo, `ig_estado_do_token`). Se aparecem, pule para o 9b.
2. Se não aparecem, o aluno pode estar com a skill avulsa, sem o plugin. Rode `claude plugin list` no Terminal. Se `instagram@instagram-claude` não estiver lá, instale (o plugin precisa do **Node 22 ou mais novo**: confira com `node --version`; se faltar, o aluno instala em https://nodejs.org):
   ```bash
   claude plugin marketplace add thaleslaray/instagram-claude
   claude plugin install instagram@instagram-claude
   ```
   Sem o comando `claude` no Terminal, o aluno digita os mesmos dois comandos na aba Code, com `/` na frente: `/plugin marketplace add thaleslaray/instagram-claude` e `/plugin install instagram@instagram-claude`.
3. **Atualização automática:** peça ao aluno para digitar `/plugin`, ir na aba **Marketplaces**, escolher `instagram-claude` e ligar a atualização automática. Num marketplace que não é da Anthropic ela começa desligada.
4. **Cópias antigas:** `claude mcp list` não pode mostrar um servidor chamado só `instagram` (sem `plugin:` na frente): é a cópia manual antiga, ligada com `claude mcp add-json`. Com o sim do aluno, rode `claude mcp remove instagram -s user`. Se existir a pasta `~/.claude/skills/instagram-app-meta`, é a skill avulsa: com o sim dele, mova para fora de `~/.claude/skills` (`mkdir -p ~/.claude/backups-de-skills && mv ~/.claude/skills/instagram-app-meta ~/.claude/backups-de-skills/`), senão a skill aparece duas vezes.
5. Peça ao aluno para digitar `/reload-plugins` (ou abrir uma sessão nova) e para voltar a esta etapa com `/instagram:instagram-app-meta`.

## 9b. Guardar o token pela página de contas

1. O token da etapa 8 ainda está na área de transferência do aluno. Peça a ele para dizer: **"quero adicionar uma conta do Instagram"**.
2. Chame `ig_gerenciar_contas`. Ela devolve o endereço de uma página que só existe neste computador. **Abra esse endereço no navegador do Claude**, ao lado da conversa, e passe ao aluno a frase que a ferramenta devolve. Onde não houver o navegador do Claude, mostre o endereço como link.
3. Na página, o aluno cola o token (Cmd+V no Mac, Ctrl+V no Windows), confere as contas que ele traz e confirma. Se as contas estão em portfólios diferentes, ele repete com o token de cada portfólio. Um token só cobre todas as contas do mesmo portfólio.
4. **Você nunca lê a página** (ela tem o campo do token) e nunca pede, lê nem repete o token. A página fecha sozinha em 10 minutos.

## 9c. Conferir a conta

Peça: "use ig_contas". Tem que voltar o @ da conta certa (ou as contas, com o token de cada uma). Com mais de uma conta, o Claude passa a perguntar de qual conta é cada pedido.

## 9d. Teste de DM recebida

1. O aluno pega o celular, entra em **outro perfil** (de um amigo ou o pessoal) e **manda uma DM para a conta conectada**. **Esse outro perfil precisa ser testador do app** (repita a etapa 7 com o @ dele): com o app em desenvolvimento, a Meta só libera a resposta para quem tem papel no app. Para responder qualquer pessoa, é a etapa 11 (opcional).
2. Peça: "liste minhas conversas do Instagram". Esperado: a conversa nova com a mensagem.
3. Se vier **lista vazia**: a mensagem caiu em **Solicitações** ou **Pedidos ocultos**, porque a conta não segue o outro perfil, e a API não lista a conversa enquanto ela está lá. O aluno abre o Direct da conta no celular, olha **Solicitações** e **Pedidos ocultos**, aceita o pedido e você pede a lista de novo. (Seguir o perfil de teste antes de ele mandar a mensagem também evita isso.)

## 9e. Responder pelo Claude

Peça: "responda a DM do @fulano com: Oi, funcionou!" (troque pelo @ do outro perfil). Na **aba Code**, abre o **formulário** do app: "Para: @fulano", o texto já preenchido num campo que **o aluno pode editar**, e o aluno aceita ou recusa.

O aluno **fica na conversa até o formulário aparecer e até o resultado voltar**, e aceita **uma vez**. Você nunca confirma por ele. A resposta chega no celular do outro perfil.

A Meta só deixa responder depois da primeira mensagem da pessoa, e dentro de 24 horas dela. Para responder quem não é testador do app, faça a etapa 11 (opcional).

## 9f. Opcional: a extensão para a conversa comum

O plugin só existe na aba Code e no terminal. Se o aluno quer que o Claude também **leia** o Instagram na conversa comum do Claude Desktop, ele instala a extensão `.mcpb`. Na conversa comum ela lê e faz o que dá para desfazer, mas **não publica, não responde e não apaga**: as ações de confirmação nem aparecem lá (o Claude diz que elas estão na aba Code). Se o aluno não quer, pule.

1. Se ele instalou pelo guia do README e pediu a extensão, o arquivo já está em `~/Downloads/instagram-mcp.mcpb`. Senão, ele baixa o `instagram-mcp.mcpb` da última versão em https://github.com/thaleslaray/instagram-claude/releases/latest. Não use outro endereço.
2. Instalar: dois cliques no arquivo, ou arrastar o arquivo para a página de Extensões (**Configurações › Aplicativo de desktop › Gerenciar**, ao lado de Extensões; no menu antigo, Configurações > Extensões). No Windows, o jeito mais seguro é o menu: na página de Extensões, **Configurações avançadas** > seção Extension Developer > **Instalar extensão…**. O Claude Desktop avisa que o pacote não tem assinatura: **é esperado**, o aluno confirma.
3. Na tela **"Configurar Instagram"**, o campo **Token do Instagram** é obrigatório: o aluno cola o mesmo token do 9b (se ele já não estiver mais na área de transferência, gera outro na etapa 8 e guarda de novo pela página de contas). Os outros campos ficam em branco. Salvar.
4. **Feche o Claude Desktop por completo** (Cmd+Q) e abra de novo. Só fechar a janela não basta. Depois, use uma **conversa nova**.

A extensão e o plugin usam o mesmo cofre do computador: o que um guarda, o outro lê.

## Como saber que deu certo

A resposta enviada pelo formulário chega no outro perfil, no celular.

## Se der erro

| O que aparece | O que fazer |
|---|---|
| As ferramentas do Instagram não aparecem na aba Code | O plugin não está ligado: refaça o 9a e digite `/reload-plugins` (ou abra uma sessão nova). |
| O plugin aparece, mas o conector não sobe | Falta o Node 22 ou mais novo (`node --version`). O aluno instala em https://nodejs.org e abre uma sessão nova. |
| "Token não cadastrado" | O token ainda não foi guardado: refaça o 9b. |
| `(#10)` "Essa mensagem foi enviada fora do período permitido" (código 10, subcódigo 2534022) | Se a pessoa escreveu há mais de 24 horas, peça uma mensagem nova dela e tente de novo. Se a pessoa **não é testadora** do app, é a etapa 11 (assinatura do webhook e modo Live). Se o erro vem segundos depois da mensagem e a pessoa é testadora, é o bloqueio de conta descrito na etapa 0: teste com outra conta. |
| A conversa não aparece na lista | Está em Solicitações ou Pedidos ocultos (passo 9d.3). |
| O Claude diz "Bloqueado" ou não acha a ação de responder | Está na conversa comum, que só lê. Peça na aba Code. |
| Dois servidores `instagram` na mesma sessão, ou a skill aparece duas vezes | Tire a cópia manual antiga e a skill avulsa (9a, item 4). |
| `(#10)` "account type is not business or creator" | A conta é pessoal. Converter para profissional nas configurações do Instagram. |
| `(#200)` "owner has disabled access to Instagram Direct Messaging Outside of Instagram App" | Ligar **Permitir acesso às mensagens** (etapa 0, item 3). |
| `(#10)` "App is missing the instagram_manage_messages permission" | A configuração do app está sem a permissão. Voltar à etapa 5, gerar token novo na etapa 8 e guardá-lo de novo pela página de contas (9b). |
| Token inválido no "API integration helper" do painel | Ignorar o helper: ele só entende token de outro tipo de login. Use a conferência da etapa 8b ou peça "use ig_estado_do_token". |
