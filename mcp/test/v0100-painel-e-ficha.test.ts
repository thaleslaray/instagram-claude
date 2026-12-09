// 0.10.0, etapa B (agência): ig_painel (o que pede ação em cada cliente, numa chamada) e ig_ficha (a nota de cada cliente).
// Tudo contra a Graph falsa em 127.0.0.1, cofre em memória, relógio falso e pasta temporária: nada toca a Meta, o Keychain nem a pasta de dados.

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { descobrirContas } from "../src/contas.ts";
import { esquecerSegredos } from "../src/segredos.ts";
import { instrucoes } from "../src/servidor.ts";
import { refDoToken } from "../src/tokens-extras.ts";
import { montar, type Montagem } from "./ajuda.ts";
import { chamar, conectarComFormulario, textoDe, type Cliente, type FormularioPedido } from "./formulario-ajuda.ts";
import { erroMeta, rotasDeDescoberta, type ContaDoToken, type PedidoRegistrado } from "./graph-falsa.ts";

const T1 = "EAAtokenUmDeTesteMARCADO0123456789abcdef";
const T2 = "EAAtokenDoisDeTesteMARCADO0123456789abcde";
const T3 = "EAAtokenVencidoDeTesteMARCADO0123456789a";

const LOJA: ContaDoToken = { id: "17841400000000111", username: "lojadaana" };
const FILIAL: ContaDoToken = { id: "17841400000000222", username: "filial_sul" };
const ESTUDIO: ContaDoToken = { id: "17841400000000333", username: "estudio_mia" };

const H = 3_600_000;
const D = 24 * H;
const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "+0000");

type Rotas = Record<string, { usuario?: string; contas: ContaDoToken[] } | { erro: ReturnType<typeof erroMeta> }>;
const TRES: Rotas = { [T1]: { usuario: "Portfólio da Ana", contas: [LOJA, FILIAL] }, [T2]: { usuario: "Studio Mia", contas: [ESTUDIO] } };

describe("0.10.0 (agência): ig_painel e ig_ficha", () => {
  let m: Montagem;
  let pasta: string;
  let agora: number;
  const fechamentos: Array<() => Promise<void>> = [];

  beforeEach(async () => {
    esquecerSegredos();
    agora = Date.parse("2026-12-09T15:00:00Z");
    m = await montar({ token: T1, agora: () => agora });
    pasta = mkdtempSync(join(tmpdir(), "ig-painel-"));
  });
  afterEach(async () => {
    for (const f of fechamentos.splice(0).reverse()) await f();
    await m.fechar();
    rmSync(pasta, { recursive: true, force: true });
  });

  async function ligar(rotas: Rotas, clientes: Record<string, string> = {}): Promise<void> {
    rotasDeDescoberta(m.graphFalsa, rotas);
    void m.ctx.contas.descobrir(() => descobrirContas({ config: m.config, tokens: Object.keys(rotas), preferida: null, pasta }).then((r) => ({ ...r, clientes })));
    await m.ctx.contas.esperar();
  }

  async function cliente(): Promise<{ c: Cliente; formularios: FormularioPedido[] }> {
    const { cliente: c, formularios, fechar } = await conectarComFormulario(m.ctx, { aoFormulario: () => ({ acao: "recusar" }) });
    fechamentos.push(fechar);
    return { c: c as Cliente, formularios };
  }

  const pessoa = (n: number) => ({ id: `pessoa${n}`, username: `cliente${n}` });
  /** Uma conversa cuja última mensagem é de `de`, `horas` atrás. */
  const conversa = (id: string, de: { id: string; username: string }, horas: number) => ({ id, updated_time: iso(agora - horas * H), participants: { data: [de] }, messages: { data: [{ id: `m.${id}`, created_time: iso(agora - horas * H), from: de }] } });

  /** A conta da Loja: 4 DMs esperando, 3 comentários sem resposta; a Filial: tudo em dia; o Estúdio: o token caiu. */
  function rotasDoCenario(): void {
    const g = m.graphFalsa;
    g.rota("GET", `/${LOJA.id}/conversations`, {
      corpo: {
        data: [
          conversa("c1", pessoa(1), 2),
          conversa("c2", pessoa(2), 3),
          conversa("c3", pessoa(3), 10),
          conversa("c4", pessoa(4), 20),
          conversa("c5", { id: LOJA.id, username: LOJA.username }, 1), // a última é da própria conta
          conversa("c6", pessoa(6), 30), // passou das 24 h
        ],
      },
    });
    g.rota("GET", `/${LOJA.id}/media`, { corpo: { data: [{ id: "p1", comments_count: 6 }, { id: "p2", comments_count: 0 }, { id: "p3", comments_count: 1 }] } });
    g.rota("GET", "/p1/comments", {
      corpo: {
        data: [
          { id: "k1", username: "ana_fan", timestamp: iso(agora - 1 * D) },
          { id: "k2", username: "outra", timestamp: iso(agora - 2 * D), replies: { data: [{ username: "lojadaana" }] } }, // já respondido
          { id: "k3", username: "antiga", timestamp: iso(agora - 10 * D) }, // passou dos 7 dias
          { id: "k4", username: "lojadaana", timestamp: iso(agora - 1 * D) }, // da própria conta
          { id: "k5", username: "spam", timestamp: iso(agora - 1 * D), hidden: true },
          { id: "k6", username: "novata", timestamp: iso(agora - 3 * H) },
        ],
      },
    });
    g.rota("GET", "/p3/comments", { corpo: { data: [{ id: "k7", username: "mais_um", timestamp: iso(agora - 5 * D) }] } });
    g.rota("GET", `/${FILIAL.id}/conversations`, { corpo: { data: [conversa("f1", pessoa(9), 5), conversa("f2", { id: FILIAL.id, username: FILIAL.username }, 1)].slice(1) } });
    g.rota("GET", `/${FILIAL.id}/media`, { corpo: { data: [{ id: "p9", comments_count: 0 }] } });
    g.rota("GET", `/${ESTUDIO.id}/conversations`, erroMeta(190, "Error validating access token: Session has expired"));
    g.rota("GET", `/${ESTUDIO.id}/media`, erroMeta(190, "Error validating access token: Session has expired"));
  }

  const chamadasDeLeitura = (): PedidoRegistrado[] => m.graphFalsa.pedidos.filter((p) => p.metodo === "GET" && p.caminho !== "/me" && p.caminho !== "/me/assigned_instagram_accounts");

  describe("ig_painel", () => {
    it("3 contas em 2 clientes (uma com token caído, uma com ficha): um bloco por cliente, a frase só com o que pede ação", async () => {
      await ligar(TRES, { [refDoToken(T1)]: "Loja da Ana" });
      rotasDoCenario();
      const { c } = await cliente();
      await chamar(c, "ig_ficha", { conta: "@filial_sul", acao: "gravar", texto: "Trata por você. Não fala preço por DM." });
      const r = await chamar(c, "ig_painel");
      assert.ok(!r.isError, textoDe(r));
      const d = r.structuredContent as { clientes: Array<Record<string, unknown> & { contas: Array<Record<string, unknown>> }>; frase: string; total: Record<string, number>; do_cache: boolean; gerado_em: string; gerado_em_local?: string; fuso?: string };
      assert.equal(d.frase, "Loja da Ana: @lojadaana 4 DMs, 3 comentários · Studio Mia: token caiu");
      assert.equal(d.do_cache, false);
      assert.ok(!("conta" in d), "ig_painel não leva `conta`");
      assert.equal(typeof d.gerado_em_local, "string");
      assert.equal(typeof d.fuso, "string");
      assert.equal(d.clientes.length, 2);
      const [ana, mia] = d.clientes as [(typeof d.clientes)[number], (typeof d.clientes)[number]];
      assert.equal(ana.cliente, "Loja da Ana");
      assert.equal(ana.token_caiu, false);
      assert.deepEqual(ana.contas, [
        { arroba: "lojadaana", id: LOJA.id, dms_sem_resposta: 4, comentarios_sem_resposta: 3, em_dia: false, tem_ficha: false },
        { arroba: "filial_sul", id: FILIAL.id, dms_sem_resposta: 0, comentarios_sem_resposta: 0, em_dia: true, tem_ficha: true },
      ]);
      assert.equal(mia.cliente, "Studio Mia");
      assert.equal(mia.token_caiu, true);
      assert.equal(mia.contas.length, 1);
      assert.equal(mia.contas[0]!.token_caiu, true);
      assert.equal(mia.contas[0]!.em_dia, false);
      assert.ok(typeof mia.contas[0]!.erro === "string" && !(mia.contas[0]!.erro as string).includes("\n"));
      assert.deepEqual(d.total, { contas: 3, dms: 4, comentarios: 3, com_pendencia: 1, com_problema: 1 });
      // O post sem comentários não gastou chamada; nenhum token na saída.
      assert.ok(!chamadasDeLeitura().some((p) => p.caminho === "/p2/comments"));
      for (const t of [T1, T2, T3]) assert.ok(!textoDe(r).includes(t));
    });

    it("cliente em dia e cliente com várias contas: a frase mostra só as contas que pedem ação", async () => {
      await ligar({ [T1]: { usuario: "Portfólio da Ana", contas: [LOJA, FILIAL] }, [T2]: { usuario: "Pet Shop Zé", contas: [ESTUDIO] } });
      const g = m.graphFalsa;
      g.rota("GET", `/${LOJA.id}/conversations`, { corpo: { data: [conversa("c1", pessoa(1), 2)] } });
      g.rota("GET", `/${LOJA.id}/media`, { corpo: { data: [] } });
      g.rota("GET", `/${FILIAL.id}/conversations`, { corpo: { data: [] } });
      g.rota("GET", `/${FILIAL.id}/media`, { corpo: { data: [] } });
      g.rota("GET", `/${ESTUDIO.id}/conversations`, { corpo: { data: [] } });
      g.rota("GET", `/${ESTUDIO.id}/media`, { corpo: { data: [] } });
      const { c } = await cliente();
      const r = await chamar(c, "ig_painel");
      assert.equal((r.structuredContent as { frase: string }).frase, "Portfólio da Ana: @lojadaana 1 DM · Pet Shop Zé: em dia");
    });

    it("token que falhou na partida vira o cliente com `token caiu` e o motivo, sem derrubar o painel", async () => {
      await ligar({ ...TRES, [T3]: { erro: erroMeta(190, "Error validating access token: Session has expired") } }, { [refDoToken(T3)]: "Café do Zé" });
      rotasDoCenario();
      const { c } = await cliente();
      const r = await chamar(c, "ig_painel");
      assert.ok(!r.isError, textoDe(r));
      const d = r.structuredContent as { clientes: Array<{ cliente: string; token_caiu: boolean; motivo?: string; contas: unknown[] }>; frase: string };
      const cafe = d.clientes.find((x) => x.cliente === "Café do Zé")!;
      assert.equal(cafe.token_caiu, true);
      assert.deepEqual(cafe.contas, []);
      assert.ok(cafe.motivo);
      assert.match(d.frase, /Café do Zé: token caiu$/);
    });

    it("uma conta que falha por outro motivo vira uma linha com o motivo; as outras seguem", async () => {
      await ligar(TRES, { [refDoToken(T1)]: "Loja da Ana" });
      rotasDoCenario();
      m.graphFalsa.rota("GET", `/${FILIAL.id}/conversations`, erroMeta(2, "Service temporarily unavailable"));
      m.graphFalsa.rota("GET", `/${FILIAL.id}/media`, erroMeta(2, "Service temporarily unavailable"));
      const { c } = await cliente();
      const r = await chamar(c, "ig_painel");
      assert.ok(!r.isError, textoDe(r));
      const d = r.structuredContent as { clientes: Array<{ contas: Array<Record<string, unknown>> }>; frase: string; total: Record<string, number> };
      const filial = d.clientes[0]!.contas[1]!;
      assert.equal(filial.token_caiu, undefined);
      assert.match(String(filial.erro), /\S/);
      assert.match(d.frase, /Loja da Ana: @lojadaana 4 DMs, 3 comentários; @filial_sul não consegui ler \(/);
      assert.equal(d.total.dms, 4, "a conta que leu continua somando");
    });

    it("quando só os comentários falham, as DMs aparecem e o aviso diz o que ficou sem ler", async () => {
      await ligar({ [T1]: { usuario: "Portfólio da Ana", contas: [LOJA] } });
      m.graphFalsa.rota("GET", `/${LOJA.id}/conversations`, { corpo: { data: [conversa("c1", pessoa(1), 2)] } });
      m.graphFalsa.rota("GET", `/${LOJA.id}/media`, erroMeta(10, "Permission denied"));
      const { c } = await cliente();
      const r = await chamar(c, "ig_painel");
      const d = r.structuredContent as { clientes: Array<{ contas: Array<Record<string, unknown>> }>; frase: string };
      const loja = d.clientes[0]!.contas[0]!;
      assert.equal(loja.dms_sem_resposta, 1);
      assert.equal(loja.comentarios_sem_resposta, undefined);
      assert.equal((loja.avisos as string[]).length, 1);
      assert.equal(loja.erro, undefined);
      assert.equal(d.frase, "Portfólio da Ana: 1 DM, não li comentários");
    });

    it("com muitas conversas, o número vem como \"pelo menos\" (4 páginas no máximo)", async () => {
      await ligar({ [T1]: { usuario: "Portfólio da Ana", contas: [LOJA] } });
      let n = 0;
      m.graphFalsa.rota("GET", `/${LOJA.id}/conversations`, () => {
        n++;
        return { corpo: { data: [conversa(`c${n}`, pessoa(n), 2)], paging: { cursors: { after: `cursor${n}` }, next: `${m.graphFalsa.base}/mais?after=cursor${n}` } } };
      });
      m.graphFalsa.rota("GET", `/${LOJA.id}/media`, { corpo: { data: [] } });
      const { c } = await cliente();
      const r = await chamar(c, "ig_painel");
      const d = r.structuredContent as { clientes: Array<{ contas: Array<Record<string, unknown>> }>; frase: string };
      assert.equal(n, 4);
      assert.equal(d.clientes[0]!.contas[0]!.dms_sem_resposta, 4);
      assert.equal(d.clientes[0]!.contas[0]!.dms_parcial, true);
      assert.equal(d.frase, "Portfólio da Ana: 4+ DMs");
    });

    it("guarda o resultado por 5 minutos (relógio falso); `atualizar: true` lê de novo; ficha gravada aparece sem reler", async () => {
      await ligar(TRES, { [refDoToken(T1)]: "Loja da Ana" });
      rotasDoCenario();
      const { c } = await cliente();
      const primeira = await chamar(c, "ig_painel");
      const lidas = chamadasDeLeitura().length;
      assert.ok(lidas > 0);

      agora += 4 * 60_000;
      const segunda = await chamar(c, "ig_painel");
      assert.equal((segunda.structuredContent as { do_cache: boolean }).do_cache, true);
      assert.equal(chamadasDeLeitura().length, lidas, "dentro dos 5 minutos não vai à Meta");
      assert.equal((segunda.structuredContent as { gerado_em: string }).gerado_em, (primeira.structuredContent as { gerado_em: string }).gerado_em);

      await chamar(c, "ig_ficha", { conta: "@lojadaana", acao: "gravar", texto: "Só fala de preço pelo site." });
      const comFicha = await chamar(c, "ig_painel");
      assert.equal((comFicha.structuredContent as { clientes: Array<{ contas: Array<{ tem_ficha: boolean }> }> }).clientes[0]!.contas[0]!.tem_ficha, true);
      assert.equal(chamadasDeLeitura().length, lidas);

      const forcada = await chamar(c, "ig_painel", { atualizar: true });
      assert.equal((forcada.structuredContent as { do_cache: boolean }).do_cache, false);
      assert.ok(chamadasDeLeitura().length > lidas);

      const depoisDaForcada = chamadasDeLeitura().length;
      agora += 5 * 60_000 + 1;
      const velha = await chamar(c, "ig_painel");
      assert.equal((velha.structuredContent as { do_cache: boolean }).do_cache, false);
      assert.ok(chamadasDeLeitura().length > depoisDaForcada, "passados os 5 minutos, lê de novo");
    });

    it("cada leitura passa pelo espaçador de leitura", async () => {
      await ligar(TRES, { [refDoToken(T1)]: "Loja da Ana" });
      rotasDoCenario();
      let esperas = 0;
      m.ctx.espacador = { esperar: async () => void esperas++ };
      const { c } = await cliente();
      await chamar(c, "ig_painel");
      assert.equal(esperas, chamadasDeLeitura().length);
    });

    it("com uma conta só (sem descoberta), o painel funciona e o cliente é \"token 1\"", async () => {
      const id = m.config.contaId;
      m.graphFalsa.rota("GET", `/${id}/conversations`, { corpo: { data: [conversa("c1", pessoa(1), 2)] } });
      m.graphFalsa.rota("GET", `/${id}/media`, { corpo: { data: [] } });
      m.graphFalsa.rota("GET", `/${id}`, { corpo: { id, username: "conta_de_teste" } });
      const { c } = await cliente();
      const r = await chamar(c, "ig_painel");
      assert.ok(!r.isError, textoDe(r));
      assert.equal((r.structuredContent as { frase: string }).frase, "token 1: 1 DM");
    });
  });

  describe("ig_ficha", () => {
    it("ler sem ficha, gravar, ler, substituir e apagar; fica em contas/<id>/ficha.md na pasta de dados e sem formulário", async () => {
      await ligar(TRES, { [refDoToken(T1)]: "Loja da Ana" });
      const { c, formularios } = await cliente();
      const vazia = await chamar(c, "ig_ficha", { conta: "@lojadaana", acao: "ler" });
      assert.ok(!vazia.isError, textoDe(vazia));
      assert.deepEqual({ ...(vazia.structuredContent as object) }, { conta: "@lojadaana", cliente: "Loja da Ana", acao: "ler", tem_ficha: false, frase: "@lojadaana ainda não tem ficha." });

      const g = await chamar(c, "ig_ficha", { conta: "@lojadaana", acao: "gravar", texto: "Trata por você.\nNão fala preço por DM." });
      assert.ok(!g.isError, textoDe(g));
      const caminho = join(dirname(m.caminhoConfiguracao), "contas", LOJA.id, "ficha.md");
      assert.equal(readFileSync(caminho, "utf8"), "Trata por você.\nNão fala preço por DM.");
      assert.match((g.structuredContent as { frase: string }).frase, /^Ficha de @lojadaana guardada \(38 caracteres\)\.$/);

      const lida = await chamar(c, "ig_ficha", { conta: "lojadaana", acao: "ler" });
      assert.equal((lida.structuredContent as { texto: string }).texto, "Trata por você.\nNão fala preço por DM.");
      assert.equal((lida.structuredContent as { tem_ficha: boolean }).tem_ficha, true);

      await chamar(c, "ig_ficha", { conta: "@lojadaana", acao: "gravar", texto: "Só isto agora." });
      assert.equal(readFileSync(caminho, "utf8"), "Só isto agora.", "gravar substitui");

      const apagada = await chamar(c, "ig_ficha", { conta: "@lojadaana", acao: "gravar", texto: "" });
      assert.match((apagada.structuredContent as { frase: string }).frase, /apagada/);
      assert.ok(!existsSync(caminho));
      assert.ok(!existsSync(dirname(caminho)), "a pasta da conta, vazia, também some");
      assert.equal(formularios.length, 0, "nenhum formulário");
    });

    it("apagar a ficha não mexe na pasta da conta quando há outro arquivo nela", async () => {
      await ligar(TRES, { [refDoToken(T1)]: "Loja da Ana" });
      const { c } = await cliente();
      await chamar(c, "ig_ficha", { conta: "@lojadaana", acao: "gravar", texto: "Trata por você." });
      const pastaDaConta = join(dirname(m.caminhoConfiguracao), "contas", LOJA.id);
      writeFileSync(join(pastaDaConta, "outro.json"), "{}");
      await chamar(c, "ig_ficha", { conta: "@lojadaana", acao: "gravar", texto: "" });
      assert.ok(!existsSync(join(pastaDaConta, "ficha.md")));
      assert.ok(existsSync(join(pastaDaConta, "outro.json")), "a pasta com outro arquivo fica");
    });

    it("a ficha é de cada conta: gravar numa não mexe na outra", async () => {
      await ligar(TRES);
      const { c } = await cliente();
      await chamar(c, "ig_ficha", { conta: "@lojadaana", acao: "gravar", texto: "Loja." });
      await chamar(c, "ig_ficha", { conta: "@estudio_mia", acao: "gravar", texto: "Estúdio." });
      assert.equal((await chamar(c, "ig_ficha", { conta: "@lojadaana", acao: "ler" })).structuredContent!.texto, "Loja.");
      assert.equal((await chamar(c, "ig_ficha", { conta: "@estudio_mia", acao: "ler" })).structuredContent!.texto, "Estúdio.");
      assert.equal((await chamar(c, "ig_ficha", { conta: "@filial_sul", acao: "ler" })).structuredContent!.tem_ficha, false);
    });

    it("até 4.000 caracteres; 4.001 recusa e a ficha de antes fica; gravar sem texto recusa", async () => {
      await ligar(TRES);
      const { c } = await cliente();
      const cheia = "á".repeat(4000);
      const ok = await chamar(c, "ig_ficha", { conta: "@lojadaana", acao: "gravar", texto: cheia });
      assert.ok(!ok.isError, textoDe(ok));
      const grande = await chamar(c, "ig_ficha", { conta: "@lojadaana", acao: "gravar", texto: `${cheia}x` });
      assert.equal(grande.isError, true);
      assert.match(textoDe(grande), /4\.001 caracteres; o máximo é 4\.000.*Nada foi guardado/);
      assert.equal((await chamar(c, "ig_ficha", { conta: "@lojadaana", acao: "ler" })).structuredContent!.texto, cheia);
      const semTexto = await chamar(c, "ig_ficha", { conta: "@lojadaana", acao: "gravar" });
      assert.equal(semTexto.isError, true);
      assert.match(textoDe(semTexto), /Nada foi guardado/);
    });

    it("com mais de uma conta, sem `conta` recusa listando os @; aceita o nome do cliente", async () => {
      await ligar(TRES, { [refDoToken(T2)]: "Studio Mia" });
      const { c } = await cliente();
      const r = await chamar(c, "ig_ficha", { acao: "ler" });
      assert.equal(r.isError, true);
      assert.match(textoDe(r), /@lojadaana, @filial_sul e @estudio_mia/);
      await chamar(c, "ig_ficha", { conta: "Studio Mia", acao: "gravar", texto: "Tom leve." });
      assert.equal((await chamar(c, "ig_ficha", { conta: "@estudio_mia", acao: "ler" })).structuredContent!.texto, "Tom leve.");
    });

    it("ig_contas marca `tem_ficha` em cada conta", async () => {
      await ligar(TRES);
      m.graphFalsa.padrao((p) => ({ corpo: { id: p.caminho.slice(1), username: "x", followers_count: 1, media_count: 1 } }));
      const { c } = await cliente();
      await chamar(c, "ig_ficha", { conta: "@filial_sul", acao: "gravar", texto: "Nota." });
      const r = await chamar(c, "ig_contas");
      const d = r.structuredContent as { contas: Array<{ id: string; tem_ficha: boolean }> };
      assert.deepEqual(d.contas.map((x) => [x.id, x.tem_ficha]), [[LOJA.id, false], [FILIAL.id, true], [ESTUDIO.id, false]]);
    });
  });

  describe("instruções, perfil e manifesto", () => {
    it("as instruções mandam usar o painel e ler a ficha antes de escrever, e ig_painel está entre as que não pedem `conta`", () => {
      const t = instrucoes(false);
      assert.match(t, /use ig_painel \(uma chamada/);
      assert.match(t, /ANTES de escrever qualquer coisa por uma conta \(responder, publicar, agendar\), leia a ficha dela com ig_ficha/);
      assert.match(t, /ofereça guardar na ficha/);
      assert.match(t, /Não pedem `conta`: ig_contas, ig_painel,/);
    });

    it("ig_painel não ganha o parâmetro `conta`; ig_ficha ganha", async () => {
      const { c } = await cliente();
      const { tools } = await c.listTools();
      const campos = (nome: string) => Object.keys((tools.find((t) => t.name === nome)!.inputSchema as { properties: object }).properties);
      assert.deepEqual(campos("ig_painel"), ["atualizar"]);
      assert.deepEqual(campos("ig_ficha").sort(), ["acao", "conta", "texto"]);
    });
  });
});
