# Etapa 0: antes de começar

Confira os pré-requisitos com o aluno, um por um. Não siga enquanto algum faltar.

## O que o aluno precisa ter

1. **Claude Desktop instalado, com a aba Code** (ou o Claude Code no terminal), e o **Node 22 ou mais novo** (`node --version`; se faltar, https://nodejs.org): o plugin do Instagram usa o Node do computador. Tudo foi provado no Mac. O plugin foi feito para Mac e Windows, mas só foi provado no Mac. Se o aluno usa **Windows**, leia `references/windows.md` e diga isso a ele com franqueza.
2. **Uma conta de Instagram profissional** (comercial ou criador de conteúdo) **e pública**. A Meta só gera token para conta profissional e pública. Se a conta for pessoal, o Instagram oferece converter na hora de adicionar. Recomende uma conta que nunca foi ligada a outro app.
   - **Aviso do caso real:** algumas contas a Meta não deixa responder DM pela API, e não achamos a causa. O sinal é o erro `(#10)` "fora do período permitido" **segundos depois** de a pessoa escrever, e o perfil dela devolvendo `(#230) User consent is required`. Se acontecer na etapa 9, a saída é usar outra conta. Não afirme causa nenhuma (nem conta nova, nem tipo de conta).
3. **O acesso às mensagens ligado na conta.** Peça ao aluno, no app do Instagram no celular, com a conta que vai ser conectada: **Configurações > Tipo e ferramentas da conta > Ferramentas de mensagens > Controle de mensagem > Permitir acesso às mensagens**, ligado. Conta nova vem com isso desligado, e sem ele a etapa 8 devolve o erro `(#200)`. (A documentação da Meta cita outro caminho, "Connected Tools", que não bate com o app atual.)
4. **Um portfólio empresarial na Meta** (antes chamado Business Manager) em que ele seja administrador. Ele confere em https://business.facebook.com/. Se não tiver nenhum, na etapa 3 você cria um pelo MCP.
5. **O MCP da Meta instalado e com acesso ao portfólio.** Ele é a ponte que deixa você criar o app por conversa, sem clicar em dezenas de telas. Confira agora, na seção "Conferir o MCP da Meta" abaixo, e não deixe para a etapa 2: se faltar, o aluno instala e reinicia o Claude antes de começar, sem perder o fio no meio.
6. **Estar logado na Meta** (Facebook de desenvolvedor) e, em outra aba, **no Instagram da conta que vai ser conectada**.

## Conferir o MCP da Meta (você confere, nesta ordem)

1. **Está instalado?** Tente `devtools_app_list` (só leitura). Se a ferramenta não existir, o aluno adiciona a Meta como **conector** no Claude Desktop. É tudo por clique, sem terminal:
   1. Ele abre https://claude.ai/customize/connectors (no Claude Desktop: **Personalização > Conectores**).
   2. Clica em **Adicionar** e depois em **Adicionar conector personalizado**.
   3. Abre "Adicionar conector personalizado, Etapa 1 de 2". Em **Nome**, escreve `Meta`. Em **URL do servidor MCP**, cola `https://mcp.facebook.com/devtools`. Clica em **Continuar** e espera o "Verificando o servidor…".
   4. Na etapa 2, deixa o que o Claude sugerir e clica em **Adicionar**.
   5. Em **Meus** conectores, ao lado de `Meta`, clica em **Conectar** (em algumas contas o botão se chama **Vincular**). Abre o login da Meta: ele entra com a conta de desenvolvedor. Na tela de consentimento, marca **Gerenciamento** (não só Leitura), **business_management** e os portfólios que vai usar.
   6. Ele abre uma **conversa nova** (o conector só aparece em conversa nova) e chama a skill de novo. Você retoma desta seção.
   - Se aparecer "Já existe um conector com esta URL na sua organização", o conector da Meta já foi adicionado: o aluno não cria outro. Ele acha o conector na aba **Meus** e, se não estiver "Conectado", clica em **Conectar** ou **Vincular**.
   - Plano Team ou Enterprise: se **Adicionar conector personalizado** não aparecer, quem adiciona é o dono da organização, em https://claude.ai/admin-settings/connectors. Depois o aluno acha `Meta` em **Personalização > Conectores** e clica em **Conectar**.
   - Se aparecer "It looks like this app isn't available", a Meta ainda não liberou o MCP para essa conta. Siga sem ele: a etapa 2 vai pelo painel (2d).
   - Documentação: https://developers.facebook.com/documentation/mcp/devtools-mcp
2. **Responde?** `devtools_app_list` devolve uma lista (mesmo vazia) sem erro.
3. **Enxerga o portfólio?** Chame `devtools_business_list` (só leitura).
   - Lista vazia: faltou marcar `business_management` ou o portfólio no consentimento. O aluno refaz o consentimento: em **Personalização > Conectores**, aba **Meus**, abre o conector `Meta`, clica em **Desvincular**, depois em **Conectar** (ou **Vincular**) de novo e marca o que faltou. Depois, conversa nova.
   - O portfólio que ele vai usar aparece com `can_add_assets: true`: ótimo, anote o `business_id`.
   - Ele não tem portfólio nenhum: o portfólio vai ser criado na etapa 3. Para isso a Meta exige nome e sobrenome, e-mail, **site** e **endereço** (rua, cidade e país com 2 letras; CEP e estado são opcionais): peça agora para ele ter em mãos.
   - Ele já tem vários portfólios: a Meta limita quantos uma pessoa pode criar ("You have reached the limit for the number of Businesses you can create at this time"). Para quem já tem muitos, use um existente em vez de criar outro.

## Se o aluno já tem app e portfólio (você confere)

Pergunte se ele já tem um app na Meta e um portfólio empresarial. Não confie só na resposta: confira com `devtools_app_list` e `devtools_business_list` (só leitura).

- **Existem os dois:** as etapas 2 a 4 são só conferidas e puladas. Confira que o app está ligado ao portfólio e que tem o caso de uso do Instagram (`devtools_app_use_cases` com `list_configured`). Se algo faltar, faça só a etapa que falta.
- **Existe só um dos dois:** siga as etapas normalmente, pulando só o que já está pronto.
- **O portfólio já existe:** confira já aqui se a conta do Instagram que vai ser conectada está nesse portfólio. O aluno abre (troque `<ID_DO_PORTFOLIO>`):

  https://business.facebook.com/latest/settings/instagram_account?business_id=<ID_DO_PORTFOLIO>

  Se a conta não estiver na lista, resolva ali mesmo, antes de seguir: faça o passo a passo da etapa 6 (`references/etapa-06-conta-no-portfolio.md`), incluindo o aviso sobre a conta de anúncios, que exige o "pode" do aluno.

## Pergunte e anote (sem escrever em arquivo)

- O @ da conta do Instagram que será pilotada.
- Um e-mail de contato para o app.
- Um nome para o app: **até 30 caracteres e sem marca da Meta** (nada de Instagram, Insta, IG, Gram, Facebook, FB, Face, Book; a Meta também recusa o que achar parecido, então tenha um nome reserva). Exemplo: "Meu Piloto de DMs".

## Como saber que deu certo

O aluno confirma os itens, o acesso às mensagens está ligado, o `devtools_business_list` mostra o portfólio dele (ou ficou decidido criar um, com site e endereço em mãos), e você tem o @, o e-mail e o nome do app. Se ele já tinha app e portfólio, você conferiu os dois e a conta do Instagram já está no portfólio (ou foi posta nele pela etapa 6).
