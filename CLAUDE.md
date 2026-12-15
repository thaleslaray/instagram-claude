# instagram-claude

- **O que vale direto da `main`:** o `INSTALL.md` e o `README.md`. Não têm versão nenhuma e baixam da última release (`releases/latest/download`), então correção de texto chega com um push, sem versão nova.
- **O que só chega por release:** a skill, a extensão e o plugin do Claude Code, nos quatro arquivos da release: `instagram-mcp.mcpb`, `instagram-mcp.mcpb.sha256`, `instagram-app-meta.skill` e `instagram-plugin.zip`. Mudou a skill ou o código do `mcp/`? Só chega ao público com versão nova.
- **O repositório é o marketplace do plugin.** O `.claude-plugin/marketplace.json` da raiz aponta para o `instagram-plugin.zip` da release (versão e SHA-256 fixados) e só muda pelo `npm run lancar`: nunca edite nem commite esse arquivo à mão.
- **Versão nova só por `npm run lancar`** (em `mcp/`): `preparar X.Y.Z`, revisar o diff, `publicar X.Y.Z --notas "..."`. Nunca crie tag, release nem aumente versão à mão. Os quatro arquivos (e o marketplace.json, numa versão ainda sem tag) saem de `npm run pacote-da-release`. O repositório é público; a conferência final do publicado baixa pelo `gh`.
- **Não existe "ponto solto" depois da tag.** A tag e a release não se movem: o que foi achado se corrige antes de publicar; erro depois só sai com versão nova.
- **A pasta `skill/` é a skill `instagram-app-meta` do conector.** A skill do ManyCraft mora no repositório do ManyCraft (`.claude/skills/instagram-manycraft`) e nunca é editada aqui.
- **Mudou a skill, o INSTALL ou o README?** Rode `npm run conferir-lancamento` em `mcp/`.

## Agent skills

### Issue tracker

As issues ficam no GitHub Issues de thaleslaray/instagram-claude (pelo `gh`). See `docs/agents/issue-tracker.md`.

### Triage labels

As cinco etiquetas padrão: needs-triage, needs-info, ready-for-agent, ready-for-human, wontfix. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: um `GLOSSARY.md` e `docs/adr/` na raiz. See `docs/agents/domain.md`.
