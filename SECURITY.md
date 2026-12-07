# Segurança

## Como avisar de uma falha

**Não abra issue pública.** Use o botão **Report a vulnerability**, na aba [Security](https://github.com/thaleslaray/instagram-claude/security) deste repositório. A mensagem chega só para o mantenedor.

Diga o que acontece, como reproduzir e qual versão você usa. A versão aparece em Configurações > Extensões > Instagram.

**Nunca mande token, print com token ou dado de conta de outra pessoa.** Se o seu token vazou, gere outro no painel da Meta: o antigo para de valer.

## O que conta como falha

- O Claude publicar, responder ou apagar sem o seu sim: a resposta no formulário do app, que só existe na aba Code. Na conversa comum essas ações não aparecem e, se chamadas, respondem "Bloqueado". A única exceção é a autorização em massa, que é uma escolha do dono: ele a dá uma vez, no formulário, com limite de respostas (até 1.000, DMs e comentários juntos) e prazo (até 24 horas), e ela só libera DM de texto como resposta (uma por pessoa) e resposta pública a comentários de primeiro nível (uma por comentário), de todos os posts ou só dos que o dono escolheu. Nos comentários, ou o texto é o modelo exato que o dono aprovou, trocando só o @ de quem comentou, ou, sem modelo, o Claude escreve cada resposta seguindo as instruções do dono, e cada texto passa pelas mesmas regras de um comentário comum (tamanho e limpeza de segredos). A autorização fica num arquivo do computador do dono (permissão 600, só o dono lê) e vale até o prazo, mesmo se o servidor reiniciar.
- A autorização em massa valer sem o sim do formulário, passar do limite ou do prazo (nem com duas cópias do servidor abertas ao mesmo tempo, que dividem o mesmo arquivo com trava e escrita atômica), liberar mídia, publicação, apagar, esconder, comentar no post ou responder no privado, responder duas vezes à mesma pessoa ou ao mesmo comentário, continuar valendo depois de `ig_parar_autorizacao` ou do prazo (parar e vencer apagam o arquivo), ou um pedido escrito dentro de uma DM ou de um comentário mudar as instruções ou o modelo do dono.
- A autorização de comentário responder comentário de um post fora da lista que o dono escolheu, comentário de resposta, oculto ou da própria conta, mudar o texto do modelo aprovado (com modelo, o texto que o Claude manda é ignorado, e o texto de um comentário nunca entra na resposta), ou o texto escrito pelo Claude, sem modelo, escapar das regras de tamanho e de segredos.
- Uma ação de escrita aparecer ou rodar num app que não abre formulário (a conversa comum do Claude Desktop), pelo cartão ou pela janela do Mac.
- O Claude conseguir produzir a resposta de um formulário, ou uma resposta valer para outra ferramenta, outros argumentos, mais de uma vez ou depois de 30 minutos.
- O token aparecer em conversa, log, arquivo ou endereço.
- Texto de terceiro (DM, comentário, bio) conseguir dar ordem ao Claude.
- Uma ferramenta de escrita aparecer no perfil `leitura`.

## Versões cobertas

Só a [versão mais recente](https://github.com/thaleslaray/instagram-claude/releases/latest).
