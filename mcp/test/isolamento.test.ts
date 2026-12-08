// Nenhum teste pode gravar nos arquivos reais do Thales (cota de publicação, registro de ações, privados.json, autorizacao.json).
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, it } from "node:test";
import { estadoDePublicacao } from "../src/publicacao.ts";
import { montar } from "./ajuda.ts";

const PASTA_DOS_TESTES = new URL(".", import.meta.url).pathname;

describe("isolamento dos testes", () => {
  it("a montagem comum aponta todo arquivo de estado para a pasta temporária", async () => {
    const m = await montar();
    try {
      const caminhos = [m.ctx.registro.caminho, m.ctx.caminhoPrivados, estadoDePublicacao(m.ctx).contagem.caminho, m.ctx.autorizacoes.caminho, m.ctx.caminhoEventos];
      for (const c of caminhos) {
        assert.ok(resolve(c).startsWith(resolve(tmpdir())), `${c} não está em ${tmpdir()}`);
        assert.ok(!resolve(c).startsWith(join(homedir(), "Library")), `${c} está em ~/Library`);
      }
    } finally {
      await m.fechar();
    }
  });

  it("só test/ajuda.ts monta o Contexto e ninguém usa contagem ou registro sem caminho", () => {
    for (const nome of readdirSync(PASTA_DOS_TESTES).filter((n) => n.endsWith(".ts") && n !== "isolamento.test.ts" && n !== "ajuda.ts")) {
      const texto = readFileSync(join(PASTA_DOS_TESTES, nome), "utf8");
      assert.doesNotMatch(texto, /criarContexto\(/, `${nome} monta o Contexto à mão: use montar() de ajuda.ts`);
      assert.doesNotMatch(texto, /new ContagemPublicacoes\(\s*\)/, `${nome} cria a contagem sem caminho`);
      assert.doesNotMatch(texto, /new RegistroAcoes\(\s*\)/, `${nome} cria o registro sem caminho`);
    }
  });

  it("só o teste do Keychain real usa o executor de verdade: nenhum outro teste grava no Keychain nem roda PowerShell", () => {
    for (const nome of readdirSync(PASTA_DOS_TESTES).filter((n) => n.endsWith(".ts") && n !== "isolamento.test.ts")) {
      const texto = readFileSync(join(PASTA_DOS_TESTES, nome), "utf8");
      if (nome !== "keychain-real.test.ts") assert.doesNotMatch(texto, /executarReal/, `${nome} usa o executor real`);
      assert.doesNotMatch(texto, /sincronizarComACodeTab\([^)]*executarReal/, `${nome} sincroniza com o executor real`);
    }
  });

  it("a sincronia do token só é chamada pelo stdio.ts, sempre com executor, e nunca roda com a Graph falsa", () => {
    const fonte = (n: string) => readFileSync(new URL(`../src/${n}`, import.meta.url), "utf8");
    assert.match(fonte("sincronia.ts"), /ehBaseLocal\(config\.graphBase\)\) return null/);
    assert.match(fonte("stdio.ts"), /sincronizarComACodeTab\(config, \{ executar: executarReal, env: ambienteDoProcesso\(\) \}\)/);
  });

  it("nenhum teste lê ou grava a pasta de dados real: sem caminho padrão, sem lerContaSalva() solto", () => {
    for (const nome of readdirSync(PASTA_DOS_TESTES).filter((n) => n.endsWith(".ts") && n !== "isolamento.test.ts")) {
      const texto = readFileSync(join(PASTA_DOS_TESTES, nome), "utf8");
      assert.doesNotMatch(texto, /CAMINHO_[A-Z_]+_PADRAO|pastaDeDados\(\)|lerContaSalva\(\s*\)|gravarContaSalva\(\s*[^,)]+\s*\)/, `${nome} usa a pasta de dados real`);
    }
  });

  it("o autoteste sobe o servidor sempre com HOME, USERPROFILE e APPDATA isolados", () => {
    const texto = readFileSync(new URL("../scripts/autoteste.mjs", import.meta.url), "utf8");
    assert.match(texto, /ISOLADO = \{ HOME: CASA_TEMPORARIA, USERPROFILE: CASA_TEMPORARIA, APPDATA:/);
    assert.equal((texto.match(/\.\.\.ISOLADO/g) ?? []).length, 2, "os dois jeitos de subir o servidor (conectar e rodarAteSair) usam o ambiente isolado");
    assert.match(texto, /rmSync\(CASA_TEMPORARIA/);
  });
});
