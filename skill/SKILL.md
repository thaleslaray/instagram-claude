---
name: instagram-app-meta
description: Guia o aluno, uma etapa por vez, do zero até o Claude dele pilotando o próprio Instagram. Cria o app na Meta, configura o login unificado com as 8 permissões, gera e confere o token, guarda o token pela página de contas do plugin do Instagram e testa. Use quando o aluno disser "quero conectar meu Instagram ao Claude", "criar app na Meta para o Instagram", "gerar token do Instagram", "instalar o MCP do Instagram", "instalar o plugin do Instagram", "pilotar meu Instagram com o Claude", ou chamar /instagram:instagram-app-meta (ou /instagram-app-meta). Feito para a aba Code do Claude Desktop e o Claude Code, em Mac e Windows, mas só foi provado no Mac.
---

# Instagram + Claude: do zero até o seu Claude pilotando seu Instagram

Você conduz o aluno por 10 etapas, mais duas opcionais. Esta skill vem dentro do **plugin** `instagram` do Claude Code, que traz também o conector do Instagram. O plugin foi feito para Mac e Windows, mas **só foi provado no Mac**: diga isso ao aluno de Windows. Ao fim, o Claude dele lê DMs, responde, publica e vê números da conta, sempre com confirmação dele antes de qualquer escrita.

## Como conduzir (vale para todas as etapas)

1. **UMA etapa por vez.** Abra o arquivo da etapa em `references/` só quando chegar nela. Não adiante o que vem depois.
2. **Sempre o link direto.** Nunca diga "vá no menu tal" sem o link. Se a página tem endereço, mande o endereço.
3. **Passo a passo curto.** Diga exatamente onde clicar. Frases curtas. Português do Brasil, com acentos, tom de conversa.
4. **Espere o aluno dizer "fiz".** Só então confira (pelo MCP da Meta ou por comando, quando a etapa permitir) e siga.
5. **Cada etapa termina com "Como saber que deu certo".** Só avance se isso aconteceu. Se não aconteceu, resolva ali mesmo.
6. **Sem jargão.** Se um termo técnico for inevitável, explique em uma frase simples. "Token" = uma senha de acesso longa que o Claude usa no lugar da sua senha do Instagram. "MCP" = a ponte que deixa o Claude usar um programa. Evite termos de infraestrutura.
7. **Comece pela etapa 0** e anuncie o mapa: "são 10 etapas, mais duas opcionais, uma de cada vez". Se o aluno já fez parte, pergunte onde parou e confira antes de pular.
8. **Tudo o que o MCP da Meta faz, faça pelo MCP.** Criar portfólio, criar app, ligar ao portfólio e adicionar caso de uso: sempre pelas ferramentas `devtools_*`. Painel ou navegador só quando o MCP estiver indisponível (não instalado, sem liberação da Meta, ou a ferramenta falhou) ou para o que o MCP não cobre (as etapas 5 a 8). Nunca proponha o painel "para testar" um caminho que o MCP já faz.

## Segurança (regras duras)

- **O token NUNCA é colado no chat.** Nem em print, nem digitado, nem lido da tela por você. Se o aluno colar um token, diga para ele gerar outro (o antigo fica exposto) e não repita o valor.
- Você nunca abre a aba onde o token aparece. O aluno gera e copia o token numa aba normal, aberta por ele.
- O token só passa pela área de transferência e pela **página de contas** (`ig_gerenciar_contas`, aberta no navegador do Claude), que o guarda no cofre do computador: Keychain no Mac, arquivo cifrado no Windows. Quem usa também a extensão do Claude Desktop (opcional, etapa 9f) cola o mesmo token no **campo seguro da extensão**. Nunca por variável de ambiente, arquivo ou chat, e você nunca lê a página de contas.
- **Ação que não tem volta na Meta** (aceitar termos, ligar o app ao portfólio, adicionar caso de uso, adicionar conta ao portfólio) só acontece depois que você explicar o que muda e o aluno disser "pode" por escrito.
- Mexer só no que é do aluno. Nunca escolher uma conta real por engano quando a lista mostrar várias.

## As etapas (0 a 9, e as opcionais 10 e 11)

| # | Etapa | Arquivo | Onde acontece |
|---|---|---|---|
| 0 | Antes de começar | `references/etapa-00-antes-de-comecar.md` | Conversa + Instagram |
| 1 | Limpar ligações antigas do Instagram | `references/etapa-01-limpar-ligacoes.md` | Instagram |
| 2 | Conectar o MCP da Meta e criar o app | `references/etapa-02-criar-o-app.md` | Claude + Meta |
| 3 | Ligar o app ao portfólio | `references/etapa-03-ligar-ao-portfolio.md` | Claude + Meta |
| 4 | Adicionar o caso de uso do Instagram | `references/etapa-04-caso-de-uso.md` | Claude + Meta |
| 5 | Criar a configuração do login unificado, com as 8 permissões | `references/etapa-05-configuracao-e-permissoes.md` | Painel da Meta |
| 6 | Pôr a conta no portfólio | `references/etapa-06-conta-no-portfolio.md` | Business Suite |
| 7 | Testador do Instagram e aceite do convite | `references/etapa-07-testador.md` | Painel + Instagram |
| 8 | Gerar o token e conferir | `references/etapa-08-gerar-e-conferir-token.md` | Painel + Claude |
| 9 | Guardar o token e testar (e, opcional, a extensão da conversa comum) | `references/etapa-09-instalar-e-testar.md` | Aba Code |
| 10 | **Opcional:** publicar foto que está no computador (Uploadcare) | `references/etapa-10-foto-do-computador.md` | Uploadcare + aba Code |
| 11 | **Opcional:** responder DMs de qualquer pessoa (webhook) e, no 11e, respostas automáticas e posts agendados (Worker); o 11f atualiza o Worker | `references/etapa-11-responder-dms.md` | Cloudflare + Meta |

## Armadilhas que valem para o curso inteiro

- **Instagram Login não serve para app novo.** A Meta mostra o aviso de que a configuração com "login do Instagram" não está disponível para apps recentes. O caminho certo é o **login unificado**. Não procure a outra opção.
- **O token aparece uma vez só.** Se perder, gere outro. Não tem problema, só repete o clique.
- **Mais de uma conta?** O caminho mais simples é pôr todas as contas no **mesmo portfólio** (etapa 6): um token só cobre todas. Contas de portfólios diferentes pedem um token para cada: depois da etapa 9, diga ao Claude "quero adicionar uma conta do Instagram" e ele abre uma página no computador, onde você cola o outro token (nunca no chat). Com mais de uma conta, o Claude passa a perguntar de qual conta é cada pedido (`ig_contas` lista as conectadas).
- **Permissão nova pede token novo.** Por isso as 8 permissões já entram na etapa 5, antes de gerar o token.
- **Janela que fecha sozinha.** Algumas janelas da Meta fecham sem mensagem. Nada foi salvo; refaça a etapa da janela.
- **A tela da Meta demora.** Se ficar em branco, espere uns 10 segundos antes de recarregar.
- **DM de quem a conta não segue cai em Solicitações ou Pedidos ocultos.** Enquanto o pedido não for aceito no app do Instagram, a conversa não aparece para o Claude (etapa 9).
- **O plugin precisa do Node 22 ou mais novo** no computador (`node --version`). O Claude Code não traz o Node. Sem ele, o conector não sobe: o aluno instala em https://nodejs.org (etapa 9a).
- **Instalou o plugin, salvou as opções dele ou chegou versão nova? `/reload-plugins` ou uma sessão nova.** A sessão antiga continua com o que tinha. Na extensão do Claude Desktop (opcional), é Cmd+Q e conversa nova.
- **Uma cópia só.** A cópia manual antiga (`claude mcp add-json`) e a skill avulsa (`~/.claude/skills/instagram-app-meta`) saem quando o plugin entra (etapa 9a): com as duas, o Claude enxerga o Instagram e a skill em dobro.
- **Fique na conversa até a ação terminar.** O formulário do app abre na hora, só na aba Code, e o Claude conta o resultado. Sair antes pode perder o formulário.
- **Agendar posts e respostas automáticas exigem o Worker (etapa 11e).** O Worker é quem publica na hora marcada com o computador desligado. Sem ele, as ferramentas de agendar dizem em uma frase como ligar: mande o aluno para o 11e.
- **"Atualizar o Worker" (ou o aviso "O teu Worker é de antes..." / "da versão X").** Leve o aluno ao 11f (`references/etapa-11-responder-dms.md`): baixar o zip novo, `npx wrangler deploy`, "manda os tokens para o Worker", conferir as regras e assinar o campo `comments`. Os segredos continuam. Não refaça o 11e.
- **Responder quem não é testador exige a etapa 11.** Sem a assinatura do webhook ligada, a Meta recusa com `(#10)`, mesmo dentro de 24 horas.
- **Confirme UMA vez.** Aceite o formulário (aba Code) uma vez só.

## Se algo sair do roteiro

Peça ao aluno para descrever (sem token) o que aparece na tela, ou para dizer o texto da mensagem de erro. Resolva a etapa ali. Se o erro vier da Meta com um código, como `(#10)` ou `(#200)`, veja a tabela no fim da etapa 9. Se o `(#10)` "fora do período permitido" aparecer, mande primeiro para a etapa 11: a assinatura do webhook desligada é a causa mais comum quando o app responde testador mas não outras pessoas. Se a pessoa é testadora e o erro vier segundos depois de ela escrever, a segunda hipótese é o aviso sobre contas bloqueadas na etapa 0.
