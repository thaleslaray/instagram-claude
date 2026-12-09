// 0.10.0: várias contas do Instagram no mesmo conector. Tudo contra a Graph falsa em 127.0.0.1 e com executor falso: nenhum teste toca a
// Meta, o Keychain ou a pasta de dados de verdade.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { cofreDosCamposDoDesktop, CONTA_TOKEN, lerTokensDoCofre, separarTokens } from "../src/cofre.ts";
import { pastaDaConta } from "../src/config.ts";
import { descobrirContas, FRASE_SO_A_PRIMEIRA, migrarArquivosDeAntes, RegistroDeContas, resolverConta } from "../src/contas.ts";
import { trocarSaidaDoLog } from "../src/log.ts";
import { esquecerSegredos } from "../src/segredos.ts";
import { lerContasSalvas, gravarContasSalvas, sincronizarComACodeTab } from "../src/sincronia.ts";
import type { Executor } from "../src/sistema.ts";
import { lerConfig } from "../src/config.ts";
import { montar, type Montagem } from "./ajuda.ts";
import { aceitar, chamar, conectarComFormulario, textoDe, type Cliente, type FormularioPedido, type RespostaDoDono } from "./formulario-ajuda.ts";
import { CONTA_TESTE, erroMeta, rotasDeDescoberta, type ContaDoToken } from "./graph-falsa.ts";

// Tokens de teste (não são reais). Os que começam com EAA servem ao campo da extensão.
const T1 = "EAAtokenUmDeTesteMARCADO0123456789abcdef";
const T2 = "EAAtokenDoisDeTesteMARCADO0123456789abcde";
const T3 = "EAAtokenTresDeTesteMARCADO0123456789abcd";
const TODOS = [T1, T2, T3];

const LOJA: ContaDoToken = { id: "17841400000000111", username: "lojadaana" };
const FILIAL: ContaDoToken = { id: "17841400000000222", username: "filial_sul" };
const ESTUDIO: ContaDoToken = { id: "17841400000000333", username: "estudio_mia" };
const PESSOA_LOJA = "17841400000001111";
const PESSOA_FILIAL = "17841400000002222";
const PESSOA_FILIAL_2 = "17841400000002223";
const H = 3_600_000;
const data = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "+0000");

const semTokenNoTexto = (valor: unknown): void => {
  const texto = typeof valor === "string" ? valor : JSON.stringify(valor);
  for (const t of TODOS) assert.ok(!texto.includes(t), "um token apareceu na saída");
};

describe("0.10.0: a lista de tokens", () => {
  afterEach(() => esquecerSegredos());

  it("separa por vírgula, espaço, ponto e vírgula e linha; tira os repetidos; mantém a ordem", () => {
    const { tokens, avisos } = separarTokens(`${T1}, ${T2}\n${T3};${T1}   `);
    assert.deepEqual(tokens, [T1, T2, T3]);
    assert.deepEqual(avisos, ["1 token estava repetido no campo e foi contado uma vez só."]);
  });

  it("um token só vale como lista de um, igual a de antes", () => {
    assert.deepEqual(separarTokens(T1).tokens, [T1]);
    assert.deepEqual(separarTokens("").tokens, []);
  });

  it("no campo da extensão, o que não começa com EAA é descartado com aviso, e o aviso nunca mostra o valor", () => {
    const lixo = "segredo-que-nao-comeca-com-EAA-9999";
    const { tokens, avisos } = separarTokens(`${T1}, ${lixo}`, { exigirEAA: true });
    assert.deepEqual(tokens, [T1]);
    assert.equal(avisos.length, 1);
    assert.match(avisos[0]!, /1 item do campo não parece um token da Meta \(todo token começa com EAA\) e foi ignorado/);
    assert.ok(!avisos[0]!.includes(lixo));
  });

  it("o cofre do campo guarda a lista (separador vírgula); só com tokens inválidos, a partida recusa; o log não traz valor", async () => {
    const linhas: string[] = [];
    const restaurar = trocarSaidaDoLog((l) => linhas.push(l));
    try {
      const cofre = cofreDosCamposDoDesktop({ IG_TOKEN: `${T1}\n${T2} lixo-sem-prefixo-123456` });
      assert.equal(await cofre!.ler(CONTA_TOKEN), `${T1},${T2}`);
      assert.deepEqual(await lerTokensDoCofre(cofre!), [T1, T2]);
      assert.match(linhas.join("\n"), /1 item do campo não parece um token da Meta/);
      assert.ok(!linhas.join("\n").includes("lixo-sem-prefixo"));
      assert.throws(() => cofreDosCamposDoDesktop({ IG_TOKEN: "so-lixo-123456789" }), /todo token começa com EAA/);
    } finally {
      restaurar();
    }
  });

  it("a cópia da extensão grava a lista inteira no cofre (uma vez só, pela entrada padrão) e não regrava se já está igual", async () => {
    let guardado: string | null = null;
    const comandos: string[] = [];
    const executar: Executor = async (comando, args, entrada) => {
      comandos.push(`${comando} ${args.join(" ")}`);
      if (args[0] === "find-generic-password") return guardado === null ? { codigo: 44, stdout: "", stderr: "" } : { codigo: 0, stdout: `${guardado}\n`, stderr: "" };
      if (args[0] === "-i") {
        guardado = /-w "([^"]+)"/.exec(entrada ?? "")![1]!;
        return { codigo: 0, stdout: "", stderr: "" };
      }
      return { codigo: 1, stdout: "", stderr: "" };
    };
    const pasta = mkdtempSync(join(tmpdir(), "ig-multi-sinc-"));
    const caminhoConfiguracao = join(pasta, "configuracao.json");
    const env = { IG_INSTALACAO: "extensao", IG_TOKEN: `${T1}\n${T2}` };
    const r = await sincronizarComACodeTab(lerConfig({}), { executar, plataforma: "darwin", env, caminhoConfiguracao });
    assert.equal(r?.keychain_sincronizado, true);
    assert.equal(guardado, `${T1},${T2}`);
    assert.ok(!comandos.join("\n").includes(T1), "o token nunca vai na linha de comando");
    assert.equal(existsSync(caminhoConfiguracao), false, "sem IG_ACCOUNT_ID não há conta preferida para guardar");
    const antes = comandos.length;
    await sincronizarComACodeTab(lerConfig({}), { executar, plataforma: "darwin", env, caminhoConfiguracao });
    assert.equal(comandos.slice(antes).filter((c) => c.includes("-i")).length, 0, "já estava igual: não regrava");
    rmSync(pasta, { recursive: true, force: true });
  });
});

describe("0.10.0: descoberta e escolha da conta", () => {
  let m: Montagem;
  let pasta: string;
  beforeEach(async () => {
    esquecerSegredos();
    m = await montar();
    pasta = mkdtempSync(join(tmpdir(), "ig-multi-"));
  });
  afterEach(async () => {
    await m.fechar();
    rmSync(pasta, { recursive: true, force: true });
  });

  /** Dois tokens bons (T1: loja e filial; T2: estúdio e a loja de novo) e um terceiro que falha. */
  const rotasDeTres = () =>
    rotasDeDescoberta(m.graphFalsa, {
      [T1]: { usuario: "Portfólio da Ana", contas: [LOJA, FILIAL] },
      [T2]: { usuario: "Portfólio do Estúdio", contas: [ESTUDIO, LOJA] },
      [T3]: { erro: erroMeta(190, "Error validating access token: Session has expired") },
    });
  const descobrir = (tokens: string[], preferida: string | null = null) => descobrirContas({ config: m.config, tokens, preferida, pasta });

  it("2 tokens e 3 contas: ordem dos tokens e da Meta; a conta repetida vale a do primeiro token e é avisada", async () => {
    rotasDeTres();
    const r = await descobrir([T1, T2]);
    assert.deepEqual(r.contas.map((c) => [c.conta.arroba, c.indiceDoToken]), [["lojadaana", 0], ["filial_sul", 0], ["estudio_mia", 1]]);
    assert.deepEqual(r.tokens.map((t) => [t.posicao, t.usuario, t.ok, t.contas.length]), [[1, "Portfólio da Ana", true, 2], [2, "Portfólio do Estúdio", true, 2]]);
    assert.deepEqual(r.repetidas, [{ id: LOJA.id, arroba: "lojadaana", token_mantido: 1, token_ignorado: 2 }]);
  });

  it("a conta de IG_ACCOUNT_ID fica em primeiro, sem limitar as outras", async () => {
    rotasDeTres();
    const r = await descobrir([T1, T2], ESTUDIO.id);
    assert.deepEqual(r.contas.map((c) => c.conta.arroba), ["estudio_mia", "lojadaana", "filial_sul"]);
    const fora = await descobrir([T1, T2], "99999");
    assert.deepEqual(fora.contas.map((c) => c.conta.arroba), ["lojadaana", "filial_sul", "estudio_mia"], "ID desconhecido não muda nada");
  });

  it("o token que falha deixa as contas dos outros, com o motivo; o valor do token não aparece em lugar nenhum", async () => {
    rotasDeTres();
    const r = await descobrir([T1, T3, T2]);
    assert.deepEqual(r.contas.map((c) => c.conta.arroba), ["lojadaana", "filial_sul", "estudio_mia"]);
    const t3 = r.tokens[1]!;
    assert.equal(t3.ok, false);
    assert.match(t3.motivo ?? "", /./);
    semTokenNoTexto(JSON.stringify(r.tokens.map((t) => ({ posicao: t.posicao, usuario: t.usuario, motivo: t.motivo, contas: t.contas }))));
  });

  it("o registro da pasta: cada conta ganha contas/<id>/ para publicacoes.json e privados.json", async () => {
    rotasDeTres();
    const r = await descobrirContas({ config: m.config, tokens: [T1], preferida: null, pasta });
    assert.equal(r.contas[0]!.caminhoPrivados, join(pastaDaConta(LOJA.id, pasta), "privados.json"));
    assert.equal(r.contas[1]!.caminhoPublicacoes, join(pastaDaConta(FILIAL.id, pasta), "publicacoes.json"));
  });

  describe("resolverConta", () => {
    async function registro(tokens: string[], extra: (r: RegistroDeContas) => void = () => undefined, agora?: () => number): Promise<RegistroDeContas> {
      const r = new RegistroDeContas(agora ? { agora } : {});
      extra(r);
      await r.descobrir(() => descobrir(tokens));
      return r;
    }

    it("por @, por @ com a arroba, sem diferenciar maiúscula, e por ID", async () => {
      rotasDeTres();
      const r = await registro([T1, T2]);
      assert.equal((await resolverConta(r, "filial_sul")).id, FILIAL.id);
      assert.equal((await resolverConta(r, "@filial_sul")).id, FILIAL.id);
      assert.equal((await resolverConta(r, "@Filial_Sul")).id, FILIAL.id);
      assert.equal((await resolverConta(r, ESTUDIO.id)).id, ESTUDIO.id);
    });

    it("sem `conta`: com uma conta é ela; com três, recusa e lista os @", async () => {
      rotasDeDescoberta(m.graphFalsa, { [T1]: { contas: [LOJA] } });
      const uma = await registro([T1]);
      assert.equal((await resolverConta(uma)).id, LOJA.id);
      rotasDeTres();
      const tres = await registro([T1, T2]);
      await assert.rejects(() => resolverConta(tres), /Há 3 contas conectadas: @lojadaana, @filial_sul e @estudio_mia\. Diga qual usar no parâmetro `conta`/);
    });

    it("conta desconhecida: recusa e lista as conectadas; conta de token que falhou: devolve o motivo", async () => {
      rotasDeTres();
      const r = await registro([T1, T3], (reg) => {
        reg.conhecidasDeAntes = [{ id: ESTUDIO.id, arroba: "estudio_mia" }];
      });
      await assert.rejects(() => resolverConta(r, "@nao_existe"), /Não achei a conta "@nao_existe"\. As contas conectadas são: @lojadaana e @filial_sul\. Nada foi feito\. Ficaram de fora: token 2: /);
      await assert.rejects(() => resolverConta(r, "@estudio_mia"), /A conta @estudio_mia está fora agora, porque o token dela falhou: token 2: /);
    });

    it("sem nenhuma conta: diz por que (token que falhou) ou que falta o token", async () => {
      rotasDeTres();
      const falhou = await registro([T3]);
      await assert.rejects(() => resolverConta(falhou), /Nenhuma conta do Instagram está disponível agora\. Ficaram de fora: token 1: /);
      const semToken = await registro([]);
      await assert.rejects(() => resolverConta(semToken), /Token não cadastrado/);
    });

    it("um token que falhou na partida é tentado de novo depois de 30 s (a Meta pode ter caído só na hora)", async () => {
      let t3: { usuario?: string; contas: ContaDoToken[] } | { erro: ReturnType<typeof erroMeta> } = { erro: erroMeta(190, "token vencido") };
      const rotas = () => rotasDeDescoberta(m.graphFalsa, { [T1]: { contas: [LOJA] }, [T3]: t3 });
      rotas();
      let agora = 1_000_000;
      const r = await registro([T1, T3], () => undefined, () => agora);
      assert.deepEqual(r.contas.map((c) => c.conta.arroba), ["lojadaana"]);
      t3 = { usuario: "Ana de novo", contas: [FILIAL] };
      rotas();
      agora += 10_000;
      await r.esperar();
      assert.deepEqual(r.contas.map((c) => c.conta.arroba), ["lojadaana"], "antes de 30 s não tenta de novo");
      agora += 25_000;
      await r.esperar();
      assert.deepEqual(r.contas.map((c) => c.conta.arroba), ["lojadaana", "filial_sul"]);
      assert.equal(r.falhas().length, 0);
    });
  });
});

describe("0.10.0: as ferramentas com várias contas", () => {
  let m: Montagem;
  let pasta: string;
  const fechamentos: Array<() => Promise<void>> = [];

  beforeEach(async () => {
    esquecerSegredos();
    m = await montar();
    pasta = mkdtempSync(join(tmpdir(), "ig-multi-ferr-"));
  });
  afterEach(async () => {
    for (const f of fechamentos.splice(0).reverse()) await f();
    await m.fechar();
    rmSync(pasta, { recursive: true, force: true });
  });

  /** Liga o contexto da montagem a tokens e contas (a Graph falsa responde a descoberta e o que cada teste registrar). */
  async function ligar(tokens: Record<string, { usuario?: string; contas: ContaDoToken[] } | { erro: ReturnType<typeof erroMeta> }>, preferida: string | null = null): Promise<void> {
    rotasDeDescoberta(m.graphFalsa, tokens);
    void m.ctx.contas.descobrir(() => descobrirContas({ config: m.config, tokens: Object.keys(tokens), preferida, pasta }));
    await m.ctx.contas.esperar();
  }

  const DUAS = { [T1]: { usuario: "Portfólio da Ana", contas: [LOJA, FILIAL] } };
  const TRES = {
    [T1]: { usuario: "Portfólio da Ana", contas: [LOJA, FILIAL] },
    [T2]: { usuario: "Portfólio do Estúdio", contas: [ESTUDIO, LOJA] },
    [T3]: { erro: erroMeta(190, "Error validating access token: Session has expired") },
  };

  async function cliente(aoFormulario?: (f: FormularioPedido) => RespostaDoDono | Promise<RespostaDoDono>): Promise<{ c: Cliente; formularios: FormularioPedido[] }> {
    const { cliente: c, formularios, fechar } = await conectarComFormulario(m.ctx, aoFormulario ? { aoFormulario } : { aoFormulario: () => ({ acao: "recusar" }) });
    fechamentos.push(fechar);
    return { c: c as Cliente, formularios };
  }

  describe("ig_contas e ig_estado_do_token", () => {
    it("ig_contas: 2 tokens, 3 contas, um token falhando e uma conta repetida; sem nenhum token na saída", async () => {
      await ligar(TRES);
      const leituras: Record<string, Record<string, unknown>> = {
        [LOJA.id]: { ...LOJA, followers_count: 1200, media_count: 80 },
        [FILIAL.id]: { ...FILIAL, followers_count: 340, media_count: 12 },
        [ESTUDIO.id]: { ...ESTUDIO, followers_count: 5100, media_count: 230 },
      };
      for (const [id, corpo] of Object.entries(leituras)) m.graphFalsa.rota("GET", `/${id}`, (p) => ({ corpo: { ...corpo, _lido_com: String(p.cabecalhos.authorization) } }));
      const { c } = await cliente();
      const r = await chamar(c, "ig_contas");
      assert.ok(!r.isError, textoDe(r));
      const d = r.structuredContent as { contas: Array<Record<string, unknown>>; tokens_fora: Array<Record<string, unknown>>; repetidas: unknown[]; frase: string };
      assert.deepEqual(d.contas, [
        { arroba: "lojadaana", id: LOJA.id, seguidores: 1200, midias: 80, cliente: "Portfólio da Ana", token: "token 1", tem_ficha: false },
        { arroba: "filial_sul", id: FILIAL.id, seguidores: 340, midias: 12, cliente: "Portfólio da Ana", token: "token 1", tem_ficha: false },
        { arroba: "estudio_mia", id: ESTUDIO.id, seguidores: 5100, midias: 230, cliente: "Portfólio do Estúdio", token: "token 2", tem_ficha: false },
      ]);
      assert.equal(d.tokens_fora.length, 1);
      assert.equal(d.tokens_fora[0]!.token, "token 3");
      assert.deepEqual(d.repetidas, [{ conta: "@lojadaana", valeu: "token 1", ignorado: "token 2" }]);
      assert.match(d.frase, /3 contas conectadas: @lojadaana, @filial_sul e @estudio_mia\./);
      assert.match(d.frase, /token 3 ficou fora: /);
      assert.doesNotMatch(d.frase, /dois tokens/);
      semTokenNoTexto(r);
      // Cada conta foi lida com o token dela (uma leitura por conta).
      const lidas = m.graphFalsa.pedidos.filter((p) => Object.hasOwn(leituras, p.caminho.slice(1)));
      assert.deepEqual(lidas.map((p) => [p.caminho.slice(1), p.cabecalhos.authorization]), [[LOJA.id, `Bearer ${T1}`], [FILIAL.id, `Bearer ${T1}`], [ESTUDIO.id, `Bearer ${T2}`]]);
    });

    it("ig_contas avisa quando a lista passa de 50 contas", async () => {
      const muitas = Array.from({ length: 51 }, (_, i) => ({ id: `178414000009${String(i).padStart(5, "0")}`, username: `conta_${i}` }));
      await ligar({ [T1]: { contas: muitas } });
      m.graphFalsa.padrao((p) => ({ corpo: { id: p.caminho.slice(1), username: "x", followers_count: 1, media_count: 1 } }));
      const { c } = await cliente();
      const r = await chamar(c, "ig_contas");
      assert.match((r.structuredContent as { aviso: string }).aviso, /A lista está longa \(51 contas\)/);
    });

    it("ig_estado_do_token: um bloco por token (usuário, contas, permissões, motivo); sem nenhum token na saída", async () => {
      await ligar(TRES);
      m.graphFalsa.rota("GET", "/me/permissions", (p) => ({ corpo: { data: [{ permission: p.cabecalhos.authorization === `Bearer ${T1}` ? "instagram_basic" : "instagram_manage_messages", status: "granted" }] } }));
      const { c } = await cliente();
      const r = await chamar(c, "ig_estado_do_token");
      assert.ok(!r.isError, textoDe(r));
      const e = r.structuredContent as { saudavel: boolean; tokens: Array<Record<string, any>>; problemas: string[]; conta: { username: string } };
      assert.deepEqual(e.tokens.map((t) => [t.token, t.usuario, t.ok, t.contas.map((x: { username: string }) => x.username)]), [
        ["token 1", "Portfólio da Ana", true, ["lojadaana", "filial_sul"]],
        ["token 2", "Portfólio do Estúdio", true, ["estudio_mia", "lojadaana"]],
        ["token 3", null, false, []],
      ]);
      assert.deepEqual(e.tokens[0]!.permissoes, { concedidas: ["instagram_basic"] });
      assert.deepEqual(e.tokens[1]!.permissoes, { concedidas: ["instagram_manage_messages"] });
      assert.match(e.tokens[2]!.motivo, /./);
      assert.equal(e.saudavel, false);
      assert.ok(e.problemas.some((p) => /^token 3: /.test(p)));
      assert.ok(e.problemas.some((p) => /aparece nos tokens 1 e 2/.test(p)));
      assert.equal(e.conta.username, "lojadaana");
      semTokenNoTexto(r);
    });
  });

  describe("o parâmetro `conta`", () => {
    it("com várias contas, a ferramenta exige `conta` e a frase lista os @; com `conta`, a leitura usa o ID e o token certos", async () => {
      await ligar(TRES);
      m.graphFalsa.rota("GET", `/${ESTUDIO.id}/media`, { corpo: { data: [{ id: "m1", media_type: "IMAGE", permalink: "https://instagram.com/p/x/", timestamp: data(Date.now()) }] } });
      m.graphFalsa.rota("GET", `/${FILIAL.id}/media`, { corpo: { data: [] } });
      const { c } = await cliente();
      const sem = await chamar(c, "ig_listar_midias");
      assert.equal(sem.isError, true);
      assert.match(textoDe(sem), /Há 3 contas conectadas: @lojadaana, @filial_sul e @estudio_mia\. Diga qual usar no parâmetro `conta`/);
      assert.equal(m.graphFalsa.pedidos.filter((p) => p.caminho.endsWith("/media")).length, 0, "nada foi lido sem a conta");

      m.graphFalsa.limparPedidos();
      const r = await chamar(c, "ig_listar_midias", { conta: "@estudio_mia" });
      assert.ok(!r.isError, textoDe(r));
      assert.equal((r.structuredContent as { quantidade: number }).quantidade, 1);
      const pedido = m.graphFalsa.pedidos.find((p) => p.caminho === `/${ESTUDIO.id}/media`)!;
      assert.equal(pedido.cabecalhos.authorization, `Bearer ${T2}`, "o estúdio é do token 2");
      assert.equal(m.graphFalsa.pedidos.filter((p) => p.caminho === `/${LOJA.id}/media` || p.caminho === `/${FILIAL.id}/media`).length, 0);

      m.graphFalsa.limparPedidos();
      await chamar(c, "ig_listar_midias", { conta: FILIAL.id });
      const daFilial = m.graphFalsa.pedidos.find((p) => p.caminho === `/${FILIAL.id}/media`)!;
      assert.equal(daFilial.cabecalhos.authorization, `Bearer ${T1}`, "a filial é do token 1");
    });

    it("conta desconhecida e conta de token que falhou: o motivo, sem derrubar o servidor", async () => {
      await ligar(TRES);
      m.ctx.contas.conhecidasDeAntes = [{ id: "17841400000000999", arroba: "conta_do_t3" }];
      const { c } = await cliente();
      const desconhecida = await chamar(c, "ig_listar_midias", { conta: "@ninguem" });
      assert.equal(desconhecida.isError, true);
      assert.match(textoDe(desconhecida), /Não achei a conta "@ninguem"\. As contas conectadas são: @lojadaana, @filial_sul e @estudio_mia\./);
      const fora = await chamar(c, "ig_listar_midias", { conta: "@conta_do_t3" });
      assert.equal(fora.isError, true);
      assert.match(textoDe(fora), /A conta @conta_do_t3 está fora agora, porque o token dela falhou: token 3/);
      const viva = await chamar(c, "ig_contas");
      assert.ok(!viva.isError, "o servidor continua de pé");
    });

    it("com uma conta só, `conta` é opcional e nada muda", async () => {
      await ligar({ [T1]: { contas: [LOJA] } });
      m.graphFalsa.rota("GET", `/${LOJA.id}/media`, { corpo: { data: [] } });
      const { c } = await cliente();
      const r = await chamar(c, "ig_listar_midias");
      assert.ok(!r.isError, textoDe(r));
    });

    it("a lista de ferramentas traz `conta` (opcional) em todas, menos nas que não pedem", async () => {
      await ligar(DUAS);
      const { c } = await cliente();
      const { tools } = await c.listTools();
      const SEM = ["ig_contas", "ig_painel", "ig_gerenciar_contas", "ig_estado_do_token", "ig_confirmar", "ig_confirmar_tela", "ig_cancelar_pedido", "ig_estado_pedido_tela", "ig_cancelar", "ig_autorizar_respostas", "ig_estado_da_autorizacao", "ig_parar_autorizacao"];
      for (const t of tools) {
        const schema = t.inputSchema as { properties?: Record<string, { description?: string }>; required?: string[] };
        if (SEM.includes(t.name)) {
          assert.ok(!schema.properties || !("conta" in schema.properties), `${t.name} não leva conta`);
          continue;
        }
        assert.ok(schema.properties && "conta" in schema.properties, `${t.name} leva conta`);
        assert.ok(!(schema.required ?? []).includes("conta"), `${t.name}: conta é opcional no esquema (a frase exige, quando há várias)`);
      }
      const ig = tools.find((t) => t.name === "ig_conta")!;
      assert.match((ig.inputSchema as unknown as { properties: { conta: { description: string } } }).properties.conta.description, /obrigatório quando há mais de uma/);
    });
  });

  describe("o formulário de DM", () => {
    function rotasDeDm(conta: ContaDoToken, pessoa: string, usuario: string, conv: string) {
      const g = m.graphFalsa;
      g.rota("GET", `/${conta.id}/conversations`, { corpo: { data: [{ id: conv, updated_time: data(Date.now()), participants: { data: [{ id: pessoa, username: usuario }, { id: conta.id, username: conta.username }] } }] } });
      g.rota("GET", `/${conv}`, { corpo: { messages: { data: [{ id: `mid.${conv}`, created_time: data(Date.now() - 2 * H), from: { id: pessoa, username: usuario } }] } } });
      g.rota("POST", `/${conta.id}/messages`, { corpo: { recipient_id: pessoa, message_id: `mid.enviada.${conv}` } });
    }

    it("com uma conta só, o formulário é o de sempre (sem prefixo)", async () => {
      await ligar({ [T1]: { contas: [LOJA] } });
      rotasDeDm(LOJA, PESSOA_LOJA, "fulano", "convLoja");
      const { c, formularios } = await cliente();
      await chamar(c, "ig_responder_dm", { usuario_id: PESSOA_LOJA, texto: "Oi, Fulano!" });
      assert.equal(formularios.length, 1);
      assert.equal(formularios[0]!.message, "Responder @fulano por DM.");
      assert.deepEqual(Object.fromEntries(Object.entries(formularios[0]!.requestedSchema.properties).map(([k, p]) => [k, p.title])), { texto: "Mensagem" });
    });

    it("com duas contas, exige `conta` e o corpo começa com \"No @conta: \"; o envio sai pela conta e o token dela", async () => {
      await ligar(DUAS);
      rotasDeDm(LOJA, PESSOA_LOJA, "fulano", "convLoja");
      rotasDeDm(FILIAL, PESSOA_FILIAL, "beltrana", "convFilial");
      const { cliente: semForm, fechar: fecharSemForm } = await conectarComFormulario(m.ctx, { comFormulario: false, cartaoSemFormulario: true });
      fechamentos.push(fecharSemForm);
      const sem = await chamar(semForm as Cliente, "ig_responder_dm", { usuario_id: PESSOA_FILIAL, texto: "Oi!" });
      assert.equal(sem.isError, true);
      assert.match(textoDe(sem), /Há 2 contas conectadas: @lojadaana e @filial_sul\./, "sem formulário no app, sem `conta` ainda recusa");
      const { c, formularios } = await cliente((f) => ({ acao: "aceitar", conteudo: { texto: String(f.requestedSchema.properties.texto?.default ?? "") } }));

      const r = await chamar(c, "ig_responder_dm", { usuario_id: PESSOA_FILIAL, texto: "Oi, Beltrana!", conta: "@filial_sul" });
      assert.ok(!r.isError, textoDe(r));
      assert.equal(formularios.length, 1);
      assert.equal(formularios[0]!.message, "No @filial_sul: Responder @beltrana por DM.");
      assert.deepEqual(Object.fromEntries(Object.entries(formularios[0]!.requestedSchema.properties).map(([k, p]) => [k, p.title])), { texto: "Mensagem" });
      const envio = m.graphFalsa.pedidos.find((p) => p.metodo === "POST" && p.caminho === `/${FILIAL.id}/messages`);
      assert.ok(envio, "a DM saiu pela rota da filial");
      assert.equal(envio!.cabecalhos.authorization, `Bearer ${T1}`);
      assert.equal(m.graphFalsa.pedidos.filter((p) => p.caminho === `/${LOJA.id}/messages`).length, 0);
    });
  });

  describe("regras, eventos e o token do webhook (só a primeira conta nesta etapa)", () => {
    it("com 2 contas, `conta` que não é a primeira recusa com a frase; a primeira (ou nenhuma) passa da trava", async () => {
      await ligar(DUAS);
      const { c } = await cliente();
      const frase = FRASE_SO_A_PRIMEIRA("@lojadaana");
      assert.equal(frase, "Respostas automáticas e eventos ainda funcionam só com @lojadaana. As outras contas chegam numa próxima versão.");
      for (const [nome, args] of [
        ["ig_listar_regras", {}],
        ["ig_disparos_das_regras", {}],
        ["ig_eventos_recebidos", {}],
        ["ig_pausar_regras", { pausar: true }],
      ] as const) {
        const segunda = await chamar(c, nome, { ...args, conta: "@filial_sul" });
        assert.equal(segunda.isError, true, nome);
        assert.equal(textoDe(segunda), frase, nome);
        for (const valida of [{}, { conta: "@lojadaana" }, { conta: LOJA.id }]) {
          const r = await chamar(c, nome, { ...args, ...valida });
          assert.doesNotMatch(textoDe(r), /ainda funcionam só com/, `${nome} ${JSON.stringify(valida)}`);
        }
      }
    });

    it("a conta que não existe continua sendo o erro de conta desconhecida", async () => {
      await ligar(DUAS);
      const { c } = await cliente();
      const r = await chamar(c, "ig_listar_regras", { conta: "@ninguem" });
      assert.match(textoDe(r), /Não achei a conta "@ninguem"/);
    });
  });

  describe("a autorização em massa com 2 contas", () => {
    const ARGS = { dm: true, comentarios: false, instrucoes: "Agradeça e mande o link da aula.", limite: 2, horas: 2 };
    const arquivo = () => JSON.parse(readFileSync(m.caminhoAutorizacao, "utf8")) as { versao: number; contas: Record<string, { respondidas: Array<{ id: string }>; reservas: unknown[] }>; limite: number; horas: number };

    function rotasDeDuasContasDeDm() {
      const g = m.graphFalsa;
      for (const [conta, pessoas, conv] of [[LOJA, [PESSOA_LOJA], "convLoja"], [FILIAL, [PESSOA_FILIAL, PESSOA_FILIAL_2], "convFilial"]] as const) {
        g.rota("GET", `/${conta.id}/conversations`, {
          corpo: {
            data: pessoas.map((p, i) => ({ id: `${conv}${i}`, updated_time: data(Date.now()), participants: { data: [{ id: p, username: `pessoa${i}` }, { id: conta.id, username: conta.username }] } })),
          },
        });
        pessoas.forEach((p, i) => g.rota("GET", `/${conv}${i}`, { corpo: { messages: { data: [{ id: `mid.${conv}${i}`, created_time: data(Date.now() - 2 * H), from: { id: p, username: `pessoa${i}` } }] } } }));
        g.rota("POST", `/${conta.id}/messages`, (p) => ({ corpo: { recipient_id: JSON.parse(p.corpo).recipient.id, message_id: `mid.${Math.random()}` } }));
      }
    }

    async function autorizar(c: Cliente, formularios: FormularioPedido[], conta2Marcada = true) {
      const r = await chamar(c, "ig_autorizar_respostas", ARGS);
      assert.ok(!r.isError, textoDe(r));
      return { r, f: formularios[0]! };
    }

    it("o formulário traz uma caixa por conta (conta_N, título @conta), todas marcadas; a decisão leva as contas; o limite vale para cada uma", async () => {
      await ligar(DUAS);
      const { c, formularios } = await cliente((f) => ({ acao: "aceitar", conteudo: { ...Object.fromEntries(Object.entries(f.requestedSchema.properties).map(([k, p]) => [k, p.default])), confirmo: true } }));
      const { f } = await autorizar(c, formularios);
      const props = f.requestedSchema.properties;
      assert.deepEqual([props.conta_1, props.conta_2].map((p) => [p?.title, p?.default]), [["@lojadaana", true], ["@filial_sul", true]]);
      assert.deepEqual(Object.keys(props).slice(0, 2), ["conta_1", "conta_2"]);
      assert.match(f.message, /^Em @lojadaana e @filial_sul: liberar o Claude para responder sem pedir seu sim a cada resposta\./);
      assert.match(f.message, /- O limite de respostas vale para cada conta\./);
      const g = arquivo();
      assert.equal(g.versao, 2);
      assert.deepEqual(Object.keys(g.contas), [LOJA.id, FILIAL.id]);
      assert.equal(g.limite, 2);
    });

    it("com uma conta só, nenhuma caixa nova e a decisão não leva `contas`", async () => {
      await ligar({ [T1]: { contas: [LOJA] } });
      const { c, formularios } = await cliente((f) => ({ acao: "aceitar", conteudo: { ...Object.fromEntries(Object.entries(f.requestedSchema.properties).map(([k, p]) => [k, p.default])), confirmo: true } }));
      const { f } = await autorizar(c, formularios);
      assert.ok(!Object.keys(f.requestedSchema.properties).some((k) => k.startsWith("conta_")));
      assert.match(f.message, /^Liberar o Claude para responder sem pedir seu sim a cada resposta\./);
      assert.deepEqual(Object.keys(arquivo().contas), [LOJA.id]);
    });

    it("a contagem é por conta: 2 em cada; a terceira da loja é pulada e a filial segue; ig_estado_da_autorizacao mostra cada uma", async () => {
      await ligar(DUAS);
      rotasDeDuasContasDeDm();
      const { c, formularios } = await cliente((f) => ({ acao: "aceitar", conteudo: { ...Object.fromEntries(Object.entries(f.requestedSchema.properties).map(([k, p]) => [k, p.default])), confirmo: true } }));
      await autorizar(c, formularios);
      // O limite é 2 em cada conta: a loja só tem uma pessoa, então o limite se prova com a contagem da filial e a reserva direta da loja.
      const loja = m.ctx.autorizacoes.daConta(LOJA.id);
      assert.equal((await loja.reservar("17841400000009001")).ok, true);
      await loja.confirmarEnvio("17841400000009001", null, "dm");
      assert.equal((await loja.reservar("17841400000009002")).ok, true);
      await loja.confirmarEnvio("17841400000009002", null, "dm");
      const terceira = await loja.reservar("17841400000009003");
      assert.equal(terceira.ok, false);
      assert.match((terceira as { motivo: string }).motivo, /limite de 2 respostas/);
      // A filial é outra contagem.
      const r = await chamar(c, "ig_responder_dms_autorizado", { conta: "@filial_sul", itens: [{ usuario_id: PESSOA_FILIAL, texto: "Oi!" }, { usuario_id: PESSOA_FILIAL_2, texto: "Oi também!" }] });
      assert.ok(!r.isError, textoDe(r));
      const d = r.structuredContent as { enviados: number; saldo: { usadas: number; restantes: number }; frase: string };
      assert.equal(d.enviados, 2);
      assert.deepEqual([d.saldo.usadas, d.saldo.restantes], [2, 0]);
      assert.match(d.frase, /Saldo de @filial_sul: 2 de 2 usadas, 0 restantes|A autorização acabou|autorização acabou/);
      const e = (await chamar(c, "ig_estado_da_autorizacao")).structuredContent as { contas?: Array<{ conta: string; usadas: number; restantes: number }>; usadas: number };
      assert.deepEqual(e.contas, [{ conta: "@lojadaana", id: LOJA.id, usadas: 2, restantes: 0 }, { conta: "@filial_sul", id: FILIAL.id, usadas: 2, restantes: 0 }]);
      assert.equal(e.usadas, 4);
      assert.equal(arquivo().contas[FILIAL.id]!.respondidas.length, 2);
      assert.equal(arquivo().contas[LOJA.id]!.respondidas.length, 2);
    });

    it("conta desmarcada no formulário fica de fora, e o envio nela é recusado; a marcada funciona", async () => {
      await ligar(DUAS);
      rotasDeDuasContasDeDm();
      const { c } = await cliente((f) => ({ acao: "aceitar", conteudo: { ...Object.fromEntries(Object.entries(f.requestedSchema.properties).map(([k, p]) => [k, p.default])), conta_2: false, confirmo: true } }));
      const r = await chamar(c, "ig_autorizar_respostas", ARGS);
      assert.ok(!r.isError, textoDe(r));
      assert.deepEqual(Object.keys(arquivo().contas), [LOJA.id]);
      const recusada = await chamar(c, "ig_responder_dms_autorizado", { conta: "@filial_sul", itens: [{ usuario_id: PESSOA_FILIAL, texto: "Oi!" }] });
      assert.equal(recusada.isError, true);
      assert.match(textoDe(recusada), /A autorização ativa não inclui @filial_sul: ela vale só para @lojadaana\. Nada foi enviado\./);
      assert.equal(m.graphFalsa.pedidos.filter((p) => p.metodo === "POST" && p.caminho === `/${FILIAL.id}/messages`).length, 0);
      const ok = await chamar(c, "ig_responder_dms_autorizado", { conta: "@lojadaana", itens: [{ usuario_id: PESSOA_LOJA, texto: "Oi!" }] });
      assert.ok(!ok.isError, textoDe(ok));
      assert.equal((ok.structuredContent as { enviados: number }).enviados, 1);
    });

    it("o envio em massa exige `conta` quando há mais de uma", async () => {
      await ligar(DUAS);
      const { c } = await cliente();
      const r = await chamar(c, "ig_responder_dms_autorizado", { itens: [{ usuario_id: PESSOA_FILIAL, texto: "Oi!" }] });
      assert.equal(r.isError, true);
      assert.match(textoDe(r), /Há 2 contas conectadas/);
    });

    it("`contas` limita a autorização às contas pedidas; parar encerra tudo", async () => {
      await ligar(DUAS);
      const { c } = await cliente((f) => ({ acao: "aceitar", conteudo: { ...Object.fromEntries(Object.entries(f.requestedSchema.properties).map(([k, p]) => [k, p.default])), confirmo: true } }));
      const r = await chamar(c, "ig_autorizar_respostas", { ...ARGS, contas: ["filial_sul"] });
      assert.ok(!r.isError, textoDe(r));
      assert.deepEqual(Object.keys(arquivo().contas), [FILIAL.id]);
      const parar = await chamar(c, "ig_parar_autorizacao");
      assert.equal((parar.structuredContent as { parada: boolean }).parada, true);
      assert.equal(existsSync(m.caminhoAutorizacao), false);
    });

    it("o arquivo da versão 1 é lido e convertido para a conta atual (a primeira), sem perder o que já foi respondido", async () => {
      await ligar(DUAS);
      const agora = Date.now();
      writeFileSync(
        m.caminhoAutorizacao,
        JSON.stringify({
          versao: 1,
          id: "abcd1234",
          dm: true,
          comentarios: false,
          posts: "todos",
          instrucoes: "Agradeça.",
          modelo: null,
          limite: 3,
          horas: 6,
          criadaEm: agora - 1000,
          ateMs: agora + 6 * H,
          respondidas: [{ t: "dm", id: PESSOA_LOJA, username: "fulano", quando: agora - 500 }],
          reservas: [],
        }),
      );
      const ultima = await m.ctx.autorizacoes.ultima();
      assert.equal(ultima?.ativa, true);
      assert.deepEqual(ultima?.contas, [LOJA.id], "a conta atual é a primeira da lista");
      assert.equal(ultima?.usadas, 1);
      assert.equal(ultima?.restantes, 2);
      const daLoja = m.ctx.autorizacoes.daConta(LOJA.id);
      const repetida = await daLoja.reservar(PESSOA_LOJA);
      assert.equal(repetida.ok, false);
      assert.match((repetida as { motivo: string }).motivo, /já respondida/);
      assert.equal((await daLoja.reservar("17841400000009777")).ok, true);
      const gravado = arquivo();
      assert.equal(gravado.versao, 2, "a próxima escrita grava a versão 2");
      assert.deepEqual(Object.keys(gravado.contas), [LOJA.id]);
      assert.equal(gravado.contas[LOJA.id]!.respondidas.length, 1);
      // A filial não está na autorização que veio da versão 1.
      assert.equal((await m.ctx.autorizacoes.daConta(FILIAL.id).reservar("17841400000009778")).ok, false);
    });
  });
});

describe("0.10.0: os dados guardados por conta", () => {
  let pasta: string;
  beforeEach(() => {
    pasta = mkdtempSync(join(tmpdir(), "ig-multi-dados-"));
  });
  afterEach(() => rmSync(pasta, { recursive: true, force: true }));

  const gravarAntigos = () => {
    writeFileSync(join(pasta, "publicacoes.json"), '{"publicacoes":[1]}');
    writeFileSync(join(pasta, "privados.json"), '{"privados":[2]}');
    writeFileSync(join(pasta, "eventos-cursor.json"), '{"cursor":3}');
  };

  it("move publicacoes.json e privados.json para contas/<id>/ da conta configurada; o resto fica onde está", () => {
    gravarAntigos();
    const r = migrarArquivosDeAntes([{ id: LOJA.id }, { id: FILIAL.id }], FILIAL.id, pasta);
    assert.deepEqual(r, { conta: FILIAL.id, movidos: ["publicacoes.json", "privados.json"] });
    assert.equal(readFileSync(join(pastaDaConta(FILIAL.id, pasta), "publicacoes.json"), "utf8"), '{"publicacoes":[1]}');
    assert.equal(readFileSync(join(pastaDaConta(FILIAL.id, pasta), "privados.json"), "utf8"), '{"privados":[2]}');
    assert.equal(existsSync(join(pasta, "publicacoes.json")), false);
    assert.equal(existsSync(join(pasta, "privados.json")), false);
    assert.equal(existsSync(join(pasta, "eventos-cursor.json")), true, "o cursor de eventos não muda de lugar");
  });

  it("sem conta configurada, vão para a primeira descoberta; e não sobrescreve o que já está na pasta da conta", () => {
    gravarAntigos();
    mkdirSync(pastaDaConta(LOJA.id, pasta), { recursive: true });
    writeFileSync(join(pastaDaConta(LOJA.id, pasta), "privados.json"), '{"privados":["novo"]}');
    const r = migrarArquivosDeAntes([{ id: LOJA.id }, { id: FILIAL.id }], null, pasta);
    assert.deepEqual(r, { conta: LOJA.id, movidos: ["publicacoes.json"] });
    assert.equal(readFileSync(join(pastaDaConta(LOJA.id, pasta), "privados.json"), "utf8"), '{"privados":["novo"]}');
    assert.equal(existsSync(join(pasta, "privados.json")), true, "o antigo fica, sem apagar nada");
  });

  it("se a descoberta falhar, nada é movido; na próxima partida, com a conta achada, move", async () => {
    gravarAntigos();
    const m = await montar();
    try {
      const config = m.config;
      rotasDeDescoberta(m.graphFalsa, { [T1]: { erro: erroMeta(190, "token vencido") } });
      const registro = new RegistroDeContas();
      await registro.descobrir(
        () => descobrirContas({ config, tokens: [T1], preferida: LOJA.id, pasta }),
        (r) => void migrarArquivosDeAntes(r.contas, config.contaId, pasta),
      );
      assert.equal(registro.contas.length, 0);
      assert.equal(existsSync(join(pasta, "publicacoes.json")), true, "nada movido");
      assert.equal(existsSync(join(pasta, "privados.json")), true, "nada movido");
      assert.equal(existsSync(join(pasta, "contas")), false);
      rotasDeDescoberta(m.graphFalsa, { [T1]: { contas: [{ id: CONTA_TESTE.id, username: CONTA_TESTE.username }] } });
      const proxima = new RegistroDeContas();
      await proxima.descobrir(
        () => descobrirContas({ config, tokens: [T1], preferida: null, pasta }),
        (r) => void migrarArquivosDeAntes(r.contas, config.contaId, pasta),
      );
      assert.equal(existsSync(join(pastaDaConta(CONTA_TESTE.id, pasta), "publicacoes.json")), true);
      assert.equal(existsSync(join(pasta, "publicacoes.json")), false);
    } finally {
      await m.fechar();
      esquecerSegredos();
    }
  });

  it("conta configurada que não está na lista (o token dela falhou): nada se move", () => {
    gravarAntigos();
    assert.deepEqual(migrarArquivosDeAntes([{ id: LOJA.id }], FILIAL.id, pasta), { conta: null, movidos: [] });
    assert.equal(existsSync(join(pasta, "publicacoes.json")), true);
  });

  it("a lista de contas guardada em configuracao.json não mexe no resto do arquivo e só regrava se mudou", () => {
    const caminho = join(pasta, "configuracao.json");
    writeFileSync(caminho, JSON.stringify({ conta_id: LOJA.id, webhook_url: "https://exemplo.workers.dev" }));
    gravarContasSalvas([{ id: LOJA.id, arroba: "lojadaana" }, { id: FILIAL.id, arroba: null }], caminho);
    const dados = JSON.parse(readFileSync(caminho, "utf8"));
    assert.equal(dados.conta_id, LOJA.id);
    assert.equal(dados.webhook_url, "https://exemplo.workers.dev");
    assert.deepEqual(lerContasSalvas(caminho), [{ id: LOJA.id, arroba: "lojadaana" }, { id: FILIAL.id, arroba: null }]);
    assert.deepEqual(lerContasSalvas(join(pasta, "nao-existe.json")), []);
  });
});
