# Guia de instalação para o agente

Estas são as instruções oficiais do Instagram + Claude para o **Claude Code** (a aba Code do Claude Desktop ou o Claude Code no terminal). Os comandos foram conferidos e instalam sempre a **última versão publicada**.

**Faça você mesmo todos os passos abaixo, rodando os comandos direto. Não peça à pessoa para rodar nenhum deles.** As únicas exceções são as do passo 3 (`/reload-plugins`) e o que a regra 3 manda perguntar.

Se você é uma pessoa, o passo a passo está na [instalação do README](https://github.com/thaleslaray/instagram-claude/blob/main/README.md#instalação).

Neste guia, **passo** é um passo deste arquivo. **Etapa** é uma etapa da skill que a pessoa vai seguir depois (etapas 0 a 9, e as opcionais 10 e 11).

## Regras (valem do começo ao fim)

1. **Antes do primeiro comando**, mande à pessoa esta mensagem e espere ela dizer que pode:
   > Vou instalar o plugin do Instagram no Claude Code: ele traz o conector e a skill que guia a configuração, e se atualiza sozinho. Não vou pedir nem ver o seu token. Posso começar?
2. **Nunca peça, leia, cole nem mostre token** da Meta ou do Instagram. O token só entra mais tarde, pela página de contas, na etapa 9 da skill.
3. **Pare e pergunte** quando:
   - algum comando pedir senha, `sudo` ou login;
   - um comando falhar;
   - for apagar ou mover algo que a pessoa já tinha (a cópia manual antiga, a skill avulsa);
   - a conferência do arquivo da extensão der FALHOU.
4. **Não use `sudo`** e não instale programa no sistema. Se faltar o Node ou o `claude`, pare e diga o que instalar.
5. **Não use `claude mcp add` nem copie a skill à mão: o plugin traz tudo.**
6. Use **só** os endereços deste guia.
7. Fale com a pessoa em português do Brasil, em frases curtas e sem jargão.

## Passo 1: conferir o computador

```bash
uname -s
node --version 2>/dev/null || echo "Node não encontrado"
claude --version 2>/dev/null || echo "claude não encontrado"
```

- Se `uname -s` não for `Darwin`, avise que tudo foi feito para Mac e Windows, mas só foi testado no Mac, e siga.
- O plugin precisa do **Node 22 ou mais novo**: `node --version` tem de dizer `v22` ou mais. Se for mais velho ou não existir, pare e peça à pessoa para instalar o Node em https://nodejs.org (a versão LTS) e avisar quando terminar.
- Se aparecer "claude não encontrado", o comando do Claude Code não está no terminal. Peça à pessoa para digitar, na aba Code, um de cada vez, e siga para o passo 2, item 3:
  ```
  /plugin marketplace add thaleslaray/instagram-claude
  /plugin install instagram@instagram-claude
  ```

## Passo 2: instalar o plugin

1. Rode os dois comandos. Eles instalam o conector e a skill de uma vez:
   ```bash
   claude plugin marketplace add thaleslaray/instagram-claude
   claude plugin install instagram@instagram-claude
   ```
2. **Ligue a atualização automática.** Num marketplace que não é da Anthropic ela começa desligada. Rode este bloco inteiro numa chamada só: ele grava `"autoUpdate": true` na entrada `instagram-claude` dos dois arquivos de configuração do Claude Code, sem mexer no resto.
   ```bash
   node - <<'EOF'
   const fs = require("fs"), os = require("os"), path = require("path");
   for (const [caminho, chaves] of [["settings.json", ["extraKnownMarketplaces", "instagram-claude"]], ["plugins/known_marketplaces.json", ["instagram-claude"]]]) {
     const p = path.join(os.homedir(), ".claude", caminho);
     if (!fs.existsSync(p)) { console.log("não existe:", p); continue; }
     const dados = JSON.parse(fs.readFileSync(p, "utf8"));
     let alvo = dados;
     for (const k of chaves) alvo = alvo && typeof alvo === "object" ? alvo[k] : undefined;
     if (!alvo || typeof alvo !== "object") { console.log("sem a entrada instagram-claude:", p); continue; }
     alvo.autoUpdate = true;
     fs.writeFileSync(p + ".tmp", JSON.stringify(dados, null, 2) + "\n");
     fs.renameSync(p + ".tmp", p);
     console.log("ok:", p);
   }
   EOF
   ```
   Se um dos arquivos não tiver a entrada, peça à pessoa para ligar à mão: `/plugin`, aba **Marketplaces**, `instagram-claude`, atualização automática.
3. **Tire a cópia manual antiga**, se houver. Rode `claude mcp list`. Um servidor chamado só `instagram` (sem `plugin:` na frente) é a cópia antiga, ligada com `claude mcp add-json`. Com o sim da pessoa, rode `claude mcp remove instagram -s user`. Sem ela, o Claude enxergaria duas cópias.
4. **Tire a skill avulsa antiga**, se houver: `ls -d ~/.claude/skills/instagram-app-meta 2>/dev/null`. Se existir, ela apareceria duas vezes. Com o sim da pessoa, guarde uma cópia **fora** da pasta de skills:
   ```bash
   mkdir -p ~/.claude/backups-de-skills
   mv ~/.claude/skills/instagram-app-meta ~/.claude/backups-de-skills/instagram-app-meta-$(date +%Y%m%d-%H%M%S)
   ```
5. Confira: `claude plugin list` mostra `instagram@instagram-claude` ligado.

## Passo 3: ativar

Peça à pessoa para digitar `/reload-plugins` nesta sessão (ou abrir uma sessão nova na aba Code). Depois disso o plugin aparece como `plugin:instagram:instagram`.

## Passo 4 (opcional): a extensão para a conversa comum

O plugin só funciona na aba Code e no terminal. Para o Claude também **ler** o Instagram na conversa comum do Claude Desktop, existe a extensão `.mcpb` (lá ela não publica nem responde). Pergunte à pessoa se ela quer. Se não quiser, pule este passo.

Se quiser: se `~/Downloads/instagram-mcp.mcpb` já existir, pergunte antes de substituir. Com o "sim", mova o arquivo antigo para a Lixeira: `mv ~/Downloads/instagram-mcp.mcpb ~/.Trash/instagram-mcp-antigo-$(date +%Y%m%d-%H%M%S).mcpb`. Depois rode este bloco inteiro numa chamada só. Ele baixa a extensão e o arquivo de conferência (`instagram-mcp.mcpb.sha256`) da última versão publicada, compara o SHA-256 e só dá o nome final se a conferência passar:

```bash
(
  cd ~/Downloads
  PARCIAL="instagram-mcp.mcpb.baixando"
  BASE="https://github.com/thaleslaray/instagram-claude/releases/latest/download"
  if curl -fsSL "$BASE/instagram-mcp.mcpb" -o "$PARCIAL" \
     && ESPERADO="$(curl -fsSL "$BASE/instagram-mcp.mcpb.sha256" | awk '{print $1}')" \
     && [ -n "$ESPERADO" ] \
     && [ "$(shasum -a 256 "$PARCIAL" | awk '{print $1}')" = "$ESPERADO" ]; then
    mv "$PARCIAL" instagram-mcp.mcpb
    echo "OK: arquivo original, em ~/Downloads/instagram-mcp.mcpb"
  else
    [ -f "$PARCIAL" ] && mv "$PARCIAL" ~/.Trash/
    echo "FALHOU: o download não terminou ou não é o arquivo original"
  fi
)
```

- **OK:** diga à pessoa que o arquivo está em `~/Downloads` e que ela o abre **depois** da etapa 9 da skill (a skill avisa). O plugin e a extensão usam o mesmo cofre do computador: o token guardado num vale para o outro.
- **FALHOU:** diga que o download não deu certo e que nada foi instalado. O plugin continua valendo.

## Passo 5: dizer à pessoa o que fazer agora

Mostre este quadro, marcando só o que deu certo:

```
┌─ Instagram + Claude: instalação concluída ───────────┐
│ ✓ Plugin instagram (conector + skill)                │
│ ✓ Atualização automática ligada                      │
│ ✓ Skill instagram-app-meta                           │
│                                                      │
│ ⚡ Digite /reload-plugins (ou abra uma sessão nova)   │
│   e depois /instagram:instagram-app-meta             │
└──────────────────────────────────────────────────────┘
```

Depois, em frases curtas:
1. A skill guia 10 etapas, mais duas opcionais, uma por vez: criar o app na Meta, gerar o token e guardá-lo pela página de contas. Reserve um tempo sem pressa, porque algumas telas da Meta demoram.
2. A pessoa precisa de uma conta do Instagram profissional e pública e de acesso de administrador a um portfólio empresarial na Meta. A etapa 0 confere os dois.
3. Mais de uma conta: o mais simples é pôr todas no mesmo portfólio, e um token só cobre todas. Contas de portfólios diferentes pedem um token para cada: a pessoa diz ao Claude "quero adicionar uma conta do Instagram", e ele abre a página de contas, onde ela cola o outro token (nunca no chat).
4. Para **agendar posts** e para respostas automáticas, existe o passo 11e da skill, que liga o Worker.
5. Publicar, responder e apagar só acontecem na aba Code, depois do sim da pessoa num formulário.

---

Estas instruções estão publicadas em https://raw.githubusercontent.com/thaleslaray/instagram-claude/main/INSTALL.md, para você conferir a autenticidade quando quiser.
