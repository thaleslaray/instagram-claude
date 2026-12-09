# Aluno com Windows

**A extensão `.mcpb` é o caminho também no Windows** (ela foi feita para Mac e Windows): o token vai no campo da extensão e o Claude Desktop o guarda no cofre do Windows. **Nada disso foi provado num Windows.** Diga isso ao aluno com franqueza antes de começar, e peça que ele avise se algo sair diferente do roteiro.

As etapas 1 a 8 acontecem na Meta e no Instagram e funcionam em qualquer sistema.

## O que muda no Windows

| Passo | Mac | Windows (PowerShell) |
|---|---|---|
| Conferir o token (etapa 8b) | `curl` com `pbpaste` | `curl.exe` (nunca `curl`: no PowerShell 5.1 é outro comando), com o token lido por `Get-Clipboard -Raw` |
| Colar o token na extensão (etapa 9b) | Cmd+V | Ctrl+V |
| Onde o token fica guardado | cofre do Mac | cofre do Windows, pelo Claude Desktop |

## Conferir o token no Windows (etapa 8b)

Você roda no PowerShell (troque `<ID_DA_CONTA>`). Ele avisa `NAO_E_TOKEN` quando o copiado não é o token, sem mostrar o conteúdo:

```powershell
$T = (Get-Clipboard -Raw).Trim(); if ($T.Length -lt 100 -or -not ($T.StartsWith("EA") -or $T.StartsWith("IGAA"))) { "NAO_E_TOKEN tamanho=$($T.Length)" } else { foreach ($u in "me/permissions", "<ID_DA_CONTA>?fields=id,username", "<ID_DA_CONTA>/conversations?platform=instagram&limit=1&fields=id") { "== $u"; curl.exe -s "https://graph.facebook.com/v27.0/$u" -H "Authorization: Bearer $T"; "" } }; Remove-Variable T
```

## Instalar a extensão no Windows

Dos três jeitos da etapa 9b, prefira o menu: **Configurações › Aplicativo de desktop › Gerenciar** (ao lado de Extensões; no menu antigo, Configurações > Extensões), depois **Configurações avançadas** > seção Extension Developer > **Instalar extensão…** e escolher o `instagram-mcp.mcpb`. Para reiniciar o Claude Desktop, sair pelo ícone da bandeja do sistema: fechar a janela não basta.
