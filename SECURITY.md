# Segurança

## Como avisar de uma falha

**Não abra issue pública.** Use o botão **Report a vulnerability**, na aba [Security](https://github.com/thaleslaray/instagram-claude/security) deste repositório. A mensagem chega só para o mantenedor.

Diga o que acontece, como reproduzir e qual versão você usa. A versão aparece em Configurações > Extensões > Instagram.

**Nunca mande token, print com token ou dado de conta de outra pessoa.** Se o seu token vazou, gere outro no painel da Meta: o antigo para de valer.

## O que conta como falha

- O Claude publicar, responder ou apagar sem o seu sim: a resposta no formulário do app, que só existe na aba Code. Na conversa comum essas ações não aparecem e, se chamadas, respondem "Bloqueado". A única exceção é a autorização em massa, que é uma escolha do dono: ele a dá uma vez, no formulário, com limite de respostas (até 500) e prazo (até 12 horas), e ela só libera DM de texto como resposta (uma por pessoa) ou resposta pública a comentários de UM post, com o texto modelo exato que o dono aprovou, trocando só o @ de quem comentou (uma por comentário, só de primeiro nível).
- A autorização em massa valer sem o sim do formulário, passar do limite ou do prazo, liberar mídia, publicação ou apagar (ou, na de DM, comentário), responder duas vezes à mesma pessoa ou ao mesmo comentário, continuar valendo depois de `ig_parar_autorizacao` ou de o servidor reiniciar, ou um pedido escrito dentro de uma DM mudar as instruções do dono.
- A autorização de comentário responder comentário de outro post, comentário de resposta, oculto ou da própria conta, mudar o texto do modelo aprovado (o Claude não manda texto, e o texto de um comentário nunca entra na resposta), esconder, apagar, comentar no post ou responder no privado, ou uma autorização de um tipo parar, substituir ou usar a do outro.
- Uma ação de escrita aparecer ou rodar num app que não abre formulário (a conversa comum do Claude Desktop), pelo cartão ou pela janela do Mac.
- O Claude conseguir produzir a resposta de um formulário, ou uma resposta valer para outra ferramenta, outros argumentos, mais de uma vez ou depois de 10 minutos.
- O token aparecer em conversa, log, arquivo ou endereço.
- Texto de terceiro (DM, comentário, bio) conseguir dar ordem ao Claude.
- Uma ferramenta de escrita aparecer no perfil `leitura`.

## Versões cobertas

Só a [versão mais recente](https://github.com/thaleslaray/instagram-claude/releases/latest).
