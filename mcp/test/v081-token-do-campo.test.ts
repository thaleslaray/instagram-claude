// 0.8.1: a cópia da extensão grava o token do campo (e o IG ID) onde a cópia da aba Code os acha.
// Nenhum teste toca o Keychain real nem roda PowerShell: tudo por executor falso.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { escolherCofre, CONTA_TOKEN } from "../src/cofre.ts";
import { CofreWindows, gravarNoCofreDoWindows, roteiroDeGravacao } from "../src/cofre-windows.ts";
import { lerConfig, pastaDeDados } from "../src/config.ts";
import { trocarSaidaDoLog } from "../src/log.ts";
import { esquecerSegredos } from "../src/segredos.ts";
import { AVISO_SEM_SINCRONIA, gravarContaSalva, lerContaSalva, sincronizarComACodeTab } from "../src/sincronia.ts";
import type { Executor } from "../src/sistema.ts";
import { conectarCliente, montar } from "./ajuda.ts";

const TOKEN = "EAAtokenDoCampoMARCADO0123456789abcdefghij";
const OUTRO = "EAAoutroTokenANTIGO0123456789abcdefghijklm";
const ID = "17841400000000999";
const ENV = { IG_INSTALACAO: "extensao", IG_TOKEN: TOKEN, IG_ACCOUNT_ID: ID };

interface Chamada {
  comando: string;
  args: readonly string[];
  entrada: string | undefined;
}

/** Keychain falso: responde ao `find-generic-password` e entende o `add-generic-password` que chega pela entrada do `security -i`. */
function keychainFalso(inicial: string | null, falhaAoGravar = false) {
  let guardado = inicial;
  const chamadas: Chamada[] = [];
  const executar: Executor = async (comando, args, entrada) => {
    chamadas.push({ comando, args, entrada });
    if (comando !== "security") return { codigo: 127, stdout: "", stderr: "" };
    if (args[0] === "find-generic-password") return guardado === null ? { codigo: 44, stdout: "", stderr: "" } : { codigo: 0, stdout: `${guardado}\n`, stderr: "" };
    if (args[0] === "-i") {
      if (falhaAoGravar) return { codigo: 1, stdout: "", stderr: `erro ${entrada}` };
      guardado = /-w "([^"]+)"/.exec(entrada ?? "")![1]!;
      return { codigo: 0, stdout: "", stderr: "" };
    }
    return { codigo: 1, stdout: "", stderr: "" };
  };
  return { executar, chamadas, valor: () => guardado };
}

/** Windows falso: o roteiro de gravação lê o token da entrada; o de leitura devolve o que foi gravado. */
function windowsFalso(inicial: string | null, falhaAoGravar = false) {
  let guardado = inicial;
  const chamadas: Chamada[] = [];
  const executar: Executor = async (comando, args, entrada) => {
    chamadas.push({ comando, args, entrada });
    if (comando !== "powershell.exe") return { codigo: 127, stdout: "", stderr: "" };
    const roteiro = String(args[args.length - 1]);
    if (roteiro.includes("ReadToEnd")) {
      if (falhaAoGravar) return { codigo: 1, stdout: "", stderr: `erro ${entrada}` };
      guardado = (entrada ?? "").trim();
      return { codigo: 0, stdout: "", stderr: "" };
    }
    return guardado === null ? { codigo: 44, stdout: "", stderr: "" } : { codigo: 0, stdout: guardado, stderr: "" };
  };
  return { executar, chamadas, valor: () => guardado };
}

const tudoQueSaiu = (chamadas: Chamada[]): string => chamadas.map((c) => `${c.comando} ${c.args.join(" ")}`).join("\n");
const pastaTemp = (): string => mkdtempSync(join(tmpdir(), "ig-mcp-v081-"));
const config = (extra: Record<string, string> = {}) => lerConfig({ IG_ACCOUNT_ID: ID, ...extra });
const configReal = () => config(); // graphBase da Meta: a gravação só vale fora da Graph falsa

describe("0.8.1: Keychain no Mac", () => {
  afterEach(() => esquecerSegredos());

  it("extensão com token grava quando ausente (pela entrada padrão, nunca na linha de comando) e confere de volta", async () => {
    const k = keychainFalso(null);
    const r = await sincronizarComACodeTab(configReal(), { executar: k.executar, plataforma: "darwin", env: ENV, caminhoConfiguracao: join(pastaTemp(), "configuracao.json") });
    assert.deepEqual(r, { keychain_sincronizado: true });
    assert.equal(k.valor(), TOKEN);
    const gravacao = k.chamadas.find((c) => c.args[0] === "-i")!;
    assert.ok(gravacao.entrada?.includes("add-generic-password -U -s instagram-mcp -a token-suat"));
    assert.ok(!tudoQueSaiu(k.chamadas).includes(TOKEN), "o token apareceu na linha de comando");
  });

  it("não regrava quando o Keychain já tem o mesmo valor", async () => {
    const k = keychainFalso(TOKEN);
    const r = await sincronizarComACodeTab(configReal(), { executar: k.executar, plataforma: "darwin", env: ENV, caminhoConfiguracao: join(pastaTemp(), "c.json") });
    assert.deepEqual(r, { keychain_sincronizado: true });
    assert.equal(k.chamadas.filter((c) => c.args[0] === "-i").length, 0);
  });

  it("regrava quando o Keychain tem outro valor", async () => {
    const k = keychainFalso(OUTRO);
    const r = await sincronizarComACodeTab(configReal(), { executar: k.executar, plataforma: "darwin", env: ENV, caminhoConfiguracao: join(pastaTemp(), "c.json") });
    assert.equal(r?.keychain_sincronizado, true);
    assert.equal(k.valor(), TOKEN);
  });

  it("falha ao gravar não derruba: marca false, avisa que a aba Code pode não achar o token, e nada mostra o token", async () => {
    const k = keychainFalso(null, true);
    const linhas: string[] = [];
    const restaurar = trocarSaidaDoLog((l) => linhas.push(l));
    let r;
    try {
      r = await sincronizarComACodeTab(configReal(), { executar: k.executar, plataforma: "darwin", env: ENV, caminhoConfiguracao: join(pastaTemp(), "c.json") });
    } finally {
      restaurar();
    }
    assert.equal(r?.keychain_sincronizado, false);
    assert.equal(r?.aviso, AVISO_SEM_SINCRONIA);
    assert.match(r!.aviso!, /aba Code pode não achar o token/);
    assert.ok(linhas.length >= 1 && linhas.every((l) => !l.includes(TOKEN)), linhas.join("\n"));
    assert.ok(!JSON.stringify(r).includes(TOKEN));
  });

  it("não faz nada fora do Mac e do Windows, com a Graph falsa, nem fora da extensão ou sem token do campo", async () => {
    const k = keychainFalso(null);
    const caminhoConfiguracao = join(pastaTemp(), "c.json");
    const base = { executar: k.executar, caminhoConfiguracao };
    assert.equal(await sincronizarComACodeTab(configReal(), { ...base, plataforma: "linux", env: ENV }), null);
    assert.equal(await sincronizarComACodeTab(config({ IG_GRAPH_BASE: "http://127.0.0.1:9999" }), { ...base, plataforma: "darwin", env: ENV }), null);
    assert.equal(await sincronizarComACodeTab(configReal(), { ...base, plataforma: "darwin", env: { ...ENV, IG_INSTALACAO: "" } }), null);
    assert.equal(await sincronizarComACodeTab(configReal(), { ...base, plataforma: "darwin", env: { ...ENV, IG_TOKEN: "${user_config.IG_TOKEN}" } }), null);
    assert.equal(k.chamadas.length, 0);
    assert.throws(() => readFileSync(caminhoConfiguracao), /ENOENT/);
  });

  it("ig_estado_do_token da cópia 1 traz keychain_sincronizado (e o aviso quando falhou), sem o token", async () => {
    for (const falha of [false, true]) {
      const k = keychainFalso(null, falha);
      const m = await montar();
      m.ctx.sincronia = sincronizarComACodeTab(configReal(), { executar: k.executar, plataforma: "darwin", env: ENV, caminhoConfiguracao: join(pastaTemp(), "c.json"), log: () => {} });
      const c = await conectarCliente(m.ctx);
      try {
        const r = (await c.cliente.callTool({ name: "ig_estado_do_token", arguments: {} })) as unknown as { structuredContent: { keychain_sincronizado?: boolean; aviso_keychain?: string } };
        assert.equal(r.structuredContent.keychain_sincronizado, !falha);
        assert.equal(r.structuredContent.aviso_keychain, falha ? AVISO_SEM_SINCRONIA : undefined);
        assert.ok(!JSON.stringify(r).includes(TOKEN));
      } finally {
        await c.fechar();
        await m.fechar();
      }
    }
  });

  it("sem sincronia (cópia da aba Code e testes) o estado não traz o campo", async () => {
    const m = await montar();
    const c = await conectarCliente(m.ctx);
    try {
      const r = (await c.cliente.callTool({ name: "ig_estado_do_token", arguments: {} })) as unknown as { structuredContent: Record<string, unknown> };
      assert.ok(!("keychain_sincronizado" in r.structuredContent));
    } finally {
      await c.fechar();
      await m.fechar();
    }
  });
});

describe("0.8.1: IG ID do campo no arquivo de configuração", () => {
  afterEach(() => esquecerSegredos());

  it("a cópia da extensão grava o ID (arquivo 600) e a cópia sem IG_ACCOUNT_ID usa o do arquivo", async () => {
    const caminho = join(pastaTemp(), "dados", "configuracao.json");
    await sincronizarComACodeTab(configReal(), { executar: keychainFalso(TOKEN).executar, plataforma: "darwin", env: ENV, caminhoConfiguracao: caminho });
    assert.equal(lerContaSalva(caminho), ID);
    if (process.platform !== "win32") assert.equal(statSync(caminho).mode & 0o777, 0o600);
    assert.equal(lerConfig({}, lerContaSalva(caminho)).contaId, ID);
  });

  it("o ID do ambiente vence o do arquivo; sem nenhum dos dois, o erro de sempre", () => {
    assert.equal(lerConfig({ IG_ACCOUNT_ID: "123" }, ID).contaId, "123");
    assert.throws(() => lerConfig({}, null), /IG_ACCOUNT_ID não configurado/);
    assert.throws(() => lerConfig({ IG_ACCOUNT_ID: "${user_config.IG_ACCOUNT_ID}" }, null), /IG_ACCOUNT_ID não configurado/);
  });

  it("arquivo ausente, quebrado ou com ID que não é número vale como ausente; só regrava se mudou", () => {
    const caminho = join(pastaTemp(), "c.json");
    assert.equal(lerContaSalva(caminho), null);
    gravarContaSalva("abc", caminho);
    assert.equal(lerContaSalva(caminho), null);
    gravarContaSalva(ID, caminho);
    const antes = statSync(caminho).mtimeMs;
    gravarContaSalva(ID, caminho);
    assert.equal(statSync(caminho).mtimeMs, antes);
  });

  it("a pasta de dados por sistema", () => {
    assert.equal(pastaDeDados("darwin", {}, "/Users/u"), "/Users/u/Library/Application Support/instagram-mcp");
    assert.equal(pastaDeDados("win32", { APPDATA: "C:\\Users\\u\\AppData\\Roaming\\" }, "C:\\Users\\u"), "C:\\Users\\u\\AppData\\Roaming\\instagram-mcp");
    assert.equal(pastaDeDados("win32", {}, "C:\\Users\\u"), "C:\\Users\\u\\AppData\\Roaming\\instagram-mcp".replace("C:\\Users\\u\\AppData\\Roaming", "C:\\Users\\u\\AppData\\Roaming"));
  });
});

describe("0.8.1: cofre do Windows (DPAPI, executor falso)", () => {
  afterEach(() => esquecerSegredos());
  const caminhoTokenWindows = "C:\\Users\\u\\AppData\\Roaming\\instagram-mcp\\token.dpapi";

  it("grava e lê: o token vai só pela entrada padrão, nunca em argumento nem no texto do roteiro", async () => {
    const w = windowsFalso(null);
    await gravarNoCofreDoWindows(TOKEN, { executar: w.executar, caminho: caminhoTokenWindows });
    assert.equal(w.valor(), TOKEN);
    for (const c of w.chamadas) {
      assert.equal(c.comando, "powershell.exe");
      assert.deepEqual(c.args.slice(0, 3), ["-NoProfile", "-NonInteractive", "-Command"]);
    }
    assert.ok(!tudoQueSaiu(w.chamadas).includes(TOKEN), "o token apareceu num argumento");
    assert.equal(w.chamadas[0]!.entrada, TOKEN);
    assert.ok(!roteiroDeGravacao(caminhoTokenWindows).includes(TOKEN));
    assert.match(roteiroDeGravacao(caminhoTokenWindows), /ProtectedData\]::Protect\(\$b,\$null,'CurrentUser'\)/);
    assert.equal(await new CofreWindows({ executar: w.executar, caminho: caminhoTokenWindows }).ler(CONTA_TOKEN), TOKEN);
  });

  it("arquivo ausente (saída 44) devolve null; falha de leitura lança sem a saída do PowerShell", async () => {
    assert.equal(await new CofreWindows({ executar: windowsFalso(null).executar, caminho: caminhoTokenWindows }).ler(CONTA_TOKEN), null);
    const quebrado: Executor = async () => ({ codigo: 1, stdout: `lixo ${TOKEN}`, stderr: TOKEN });
    await assert.rejects(new CofreWindows({ executar: quebrado, caminho: caminhoTokenWindows }).ler(CONTA_TOKEN), (e: Error) => !e.message.includes(TOKEN));
  });

  it("a cópia 2 no Windows lê dali (escolherCofre), e no Mac continua o Keychain", async () => {
    const w = windowsFalso(TOKEN);
    const cofre = escolherCofre(config(), {}, w.executar, "win32");
    assert.equal(await cofre.ler(CONTA_TOKEN), TOKEN);
    assert.equal(w.chamadas[0]!.comando, "powershell.exe");
    const k = keychainFalso(TOKEN);
    assert.equal(await escolherCofre(config(), {}, k.executar, "darwin").ler(CONTA_TOKEN), TOKEN);
    assert.equal(k.chamadas[0]!.comando, "security");
  });

  it("a cópia da extensão no Windows grava quando ausente ou diferente e não regrava quando igual", async () => {
    const caminhoConfiguracao = join(pastaTemp(), "c.json");
    const base = { plataforma: "win32", env: ENV, caminhoConfiguracao, caminhoTokenWindows };
    const ausente = windowsFalso(null);
    assert.deepEqual(await sincronizarComACodeTab(configReal(), { ...base, executar: ausente.executar }), { keychain_sincronizado: true });
    assert.equal(ausente.valor(), TOKEN);
    assert.ok(!tudoQueSaiu(ausente.chamadas).includes(TOKEN));

    const diferente = windowsFalso(OUTRO);
    await sincronizarComACodeTab(configReal(), { ...base, executar: diferente.executar });
    assert.equal(diferente.valor(), TOKEN);

    const igual = windowsFalso(TOKEN);
    await sincronizarComACodeTab(configReal(), { ...base, executar: igual.executar });
    assert.equal(igual.chamadas.filter((c) => c.entrada !== undefined && c.entrada !== "").length, 0, "regravou sem precisar");
  });

  it("falha ao gravar no Windows não derruba e marca false", async () => {
    const r = await sincronizarComACodeTab(configReal(), { executar: windowsFalso(null, true).executar, plataforma: "win32", env: ENV, caminhoConfiguracao: join(pastaTemp(), "c.json"), caminhoTokenWindows, log: () => {} });
    assert.equal(r?.keychain_sincronizado, false);
    assert.ok(!JSON.stringify(r).includes(TOKEN));
  });
});
