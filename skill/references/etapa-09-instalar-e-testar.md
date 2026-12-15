# Etapa 9: instalar a extensão do Instagram e testar

A extensão do Instagram é a ponte que deixa o Claude ler e operar a conta. Ela se instala no **Claude Desktop**. No chat e na aba Code ela **lê**; publicar, responder e apagar só funcionam na **aba Code**, com o formulário do app (passo 9e). O token é colado num campo seguro da tela da extensão, e o Claude Desktop o guarda no cofre do computador. Daqui em diante não tem terminal nem arquivo de configuração no caminho.

## 9a. Conseguir a extensão

Se o aluno instalou pelo prompt do README, o arquivo já está em `~/Downloads/instagram-mcp.mcpb`. Confira com `ls ~/Downloads/instagram-mcp.mcpb`.

Se não estiver lá, ele baixa o `instagram-mcp.mcpb` da última versão em https://github.com/thaleslaray/instagram-claude/releases/latest. Não use outro endereço de download.

## 9b. Instalar

**A extensão já está instalada?** (Confira na página de Extensões, abaixo. No Mac também dá com `ls ~/Library/Application\ Support/Claude/Claude\ Extensions/ | grep instagram`; no Windows, a pasta é `Claude Extensions` dentro de `%APPDATA%\Claude`.) Duas saídas: só trocar o token (na página de Extensões, abrir Instagram e clicar em **Configurar**, colar o token novo e salvar) ou desinstalar e instalar do zero, como abaixo. A cópia da aba Code (passo 9e) aponta para a pasta da extensão e volta a funcionar sozinha quando a extensão é reinstalada: não precisa refazer o 9e.

A página de Extensões fica em **Configurações › Aplicativo de desktop › Gerenciar** (ao lado de Extensões; no menu antigo, Configurações > Extensões).

1. Instalar por um destes três jeitos (o terceiro é o mais seguro no Windows):
   - dois cliques no arquivo `instagram-mcp.mcpb`;
   - arrastar o arquivo para a página de Extensões;
   - na página de Extensões, **Configurações avançadas** > seção Extension Developer > **Instalar extensão…** e escolher o arquivo.
2. O Claude Desktop avisa que o pacote não tem assinatura. **Isso é esperado.** O aluno confirma a instalação.
3. Na tela **"Configurar Instagram"**, preencher:
   - **Token do Instagram (um ou mais)**: Cmd+V (o token que ele copiou na etapa 8 ainda está na área de transferência). No Windows, Ctrl+V. Se as contas estão em portfólios diferentes, um token para cada, separados por vírgula (ou um por linha). Um token só cobre todas as contas do mesmo portfólio.
   - **IG ID da conta**: opcional. Preenchido, é a conta que aparece primeiro; as outras contas do token aparecem do mesmo jeito.
   - **"Opcional (etapa 10): chave pública do Uploadcare"**: é **um** campo só. Deixar **em branco**. Ele só serve para publicar foto que está no computador (etapa 10, opcional).
4. Salvar.
5. **Feche o Claude Desktop por completo** (Cmd+Q) e abra de novo. Só fechar a janela não basta. Depois, use sempre uma **conversa nova**: conversa antiga continua com a versão velha da extensão (ou nem enxerga a extensão).

**Atualizar a extensão:** abra o arquivo novo por cima, depois Cmd+Q e conversa nova, como acima. O número da versão aparece na página de Extensões, em Instagram. Se a tela de configuração vier com campos diferentes dos três acima, é a configuração de uma versão antiga: cancelar, desinstalar o Instagram na página de Extensões e abrir o arquivo de novo.

**Nome repetido:** além do plugin da aba Code (passo 9e), que é de propósito, não pode existir outro servidor chamado `instagram` na mesma sessão (por exemplo, a cópia manual antiga ligada com `claude mcp add-json`, ou um servidor instalado à mão pelo professor). Com dois iguais, as ações podem ir para a cópia errada. Se o aluno nunca instalou nada do Instagram, isso não se aplica.

## 9c. Conferir a conta

Peça ao aluno para abrir uma **conversa nova** (chat ou aba Code), depois do Cmd+Q do passo 9b, e dizer: "use ig_conta". Tem que voltar o @ da conta certa. Com mais de uma conta, o Claude pergunta de qual (o parâmetro `conta`: o @ ou o ID); peça "use ig_contas" para ver todas, com o token de cada uma.

## 9d. Teste de DM recebida

1. O aluno pega o celular, entra em **outro perfil** (de um amigo ou o pessoal) e **manda uma DM para a conta conectada**. **Esse outro perfil precisa ser testador do app** (repita a etapa 7 com o @ dele): com o app em desenvolvimento, a Meta só libera a resposta para quem tem papel no app. Para responder qualquer pessoa, é a etapa 11 (opcional).
2. Peça: "liste minhas conversas do Instagram". Esperado: a conversa nova com a mensagem.
3. Se vier **lista vazia**: a mensagem caiu em **Solicitações** ou **Pedidos ocultos**, porque a conta não segue o outro perfil, e a API não lista a conversa enquanto ela está lá. O aluno abre o Direct da conta no celular, olha **Solicitações** e **Pedidos ocultos**, aceita o pedido e você pede a lista de novo. (Seguir o perfil de teste antes de ele mandar a mensagem também evita isso.)

## 9e. Ligar a aba Code com o plugin (para publicar e responder)

Só a **aba Code** abre o formulário em que o aluno confirma. A extensão que o Claude Desktop abre **não** recebe o formulário, então na conversa comum as ações de publicar, responder e apagar nem aparecem (o Claude só lê). A aba Code usa uma segunda cópia do mesmo programa, que chega como **plugin** do Claude Code (o plugin `instagram`, do marketplace público `instagram-claude`).

1. Veja se o plugin já está instalado: peça ao aluno para digitar `/plugin` na aba Code e olhar a aba **Installed** (ou rode `claude plugin list` no Terminal). Se `instagram@instagram-claude` aparecer ligado, pule para o passo 3.
2. **Se havia uma cópia manual antiga** (ligada com `claude mcp add-json`), tire-a antes, senão o Claude enxerga duas cópias com formulário. Veja com `claude mcp list`: um servidor chamado só `instagram` (sem `plugin:` na frente) é a cópia manual. Peça o sim do aluno e rode `claude mcp remove instagram -s user`. Depois, na aba Code, o aluno digita, **um comando de cada vez**:

```
/plugin marketplace add thaleslaray/instagram-claude-plugin
/plugin install instagram@instagram-claude
```

   Em seguida, em `/plugin`, aba **Marketplaces**, `instagram-claude`, o aluno **liga a atualização automática** (sem ela o plugin só atualiza quando ele manda: `/plugin marketplace update instagram-claude`). O servidor do plugin aparece como `plugin:instagram:instagram`.
3. O plugin não lê o campo da extensão, mas a extensão guarda o token e o IG ID para ele quando o Claude Desktop abre (no Mac, no Keychain; no Windows, num arquivo cifrado pelo Windows). Se o aluno já colou o token no campo da extensão (etapa 9a), **reinicie o Claude Desktop** (Cmd+Q no Mac, sair pela bandeja no Windows) e abra uma sessão nova na aba Code. `ig_estado_do_token` na conversa do Desktop mostra `keychain_sincronizado: true`. Sem a extensão, o aluno pode pedir "quero adicionar uma conta do Instagram": o Claude abre a página de contas e o aluno cola o token lá. O token **não** vai nas opções do plugin (elas só têm a chave pública do Uploadcare e o endereço do webhook, opcionais). Você nunca pede, lê nem repete o token.
4. Abra uma **sessão nova** na aba Code. Se o Claude disser "Bloqueado" ao tentar publicar ou responder, a própria resposta traz os dois comandos do plugin.

## 9f. Responder pelo Claude

Peça: "responda a DM do @fulano com: Oi, funcionou!" (troque pelo @ do outro perfil). Na **aba Code**, abre o **formulário** do app: "Para: @fulano", o texto já preenchido num campo que **o aluno pode editar**, e o aluno aceita ou recusa. Na conversa comum não abre nada: a ação não aparece e o Claude diz que ela está na aba Code.

O aluno **fica na conversa até o formulário aparecer e até o resultado voltar**, e aceita **uma vez**. Você nunca confirma por ele. A resposta chega no celular do outro perfil.

A Meta só deixa responder depois da primeira mensagem da pessoa, e dentro de 24 horas dela. Para responder quem não é testador do app, faça a etapa 11 (opcional).

## Como saber que deu certo

A resposta enviada pelo formulário chega no outro perfil, no celular.

## Se der erro

| O que aparece | O que fazer |
|---|---|
| `(#10)` "Essa mensagem foi enviada fora do período permitido" (código 10, subcódigo 2534022) | Se a pessoa escreveu há mais de 24 horas, peça uma mensagem nova dela e tente de novo. Se a pessoa **não é testadora** do app, é a etapa 11 (assinatura do webhook e modo Live). Se o erro vem segundos depois da mensagem e a pessoa é testadora, é o bloqueio de conta descrito na etapa 0: teste com outra conta. |
| A conversa não aparece na lista | Está em Solicitações ou Pedidos ocultos (passo 9d.3). |
| O Claude diz "Bloqueado" ou não acha a ação de responder | Está na conversa comum, que só lê, ou o plugin `instagram` da aba Code não está instalado. Peça na aba Code e, se preciso, faça o passo 9e. |
| Na aba Code, o plugin `instagram` aparece mas dá "Token não cadastrado" | O token ainda não foi guardado para ele: cole-o no campo da extensão e reinicie o Claude Desktop (passo 9e, item 3). |
| Dois servidores `instagram` na mesma sessão | Veja "Nome repetido" no passo 9b. |
| `(#10)` "account type is not business or creator" | A conta é pessoal. Converter para profissional nas configurações do Instagram. |
| `(#200)` "owner has disabled access to Instagram Direct Messaging Outside of Instagram App" | Ligar **Permitir acesso às mensagens** (etapa 0, item 3). |
| `(#10)` "App is missing the instagram_manage_messages permission" | A configuração do app está sem a permissão. Voltar à etapa 5 e gerar token novo na etapa 8; depois colar o token novo na tela de configuração da extensão. |
| Token inválido no "API integration helper" do painel | Ignorar o helper: ele só entende token de outro tipo de login. Use a conferência da etapa 8b ou peça "use ig_estado_do_token". |
