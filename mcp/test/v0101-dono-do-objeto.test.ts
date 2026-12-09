// 0.10.1 (N2): o dono do objeto (mídia ou comentário) contra a conta pedida. Leitura de objeto de outra conta conectada sai com o rótulo da dona; escrita é recusada.
// Tudo contra a Graph falsa em 127.0.0.1, cofre em memória e pasta temporária: nada toca a Meta, o Keychain nem a pasta de dados.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { agendadoComo, estadoEmTexto, type AgendadoDoWorker } from "../src/agendamento.ts";
import { descobrirContas, frasePorTerSaido, RegistroDeContas } from "../src/contas.ts";
import { esquecerSegredos } from "../src/segredos.ts";
import { INSTRUCOES } from "../src/servidor.ts";
import { gravarContasSalvas, lerContasQueSairam, lerContasSalvas } from "../src/sincronia.ts";
import { refDoToken } from "../src/tokens-extras.ts";
import { montar, type Montagem } from "./ajuda.ts";
import { chamar, conectarComFormulario, textoDe, type Cliente, type FormularioPedido } from "./formulario-ajuda.ts";
import { rotasDeDescoberta, type ContaDoToken, type PedidoRegistrado } from "./graph-falsa.ts";

const T1 = "EAAtokenUmDeTesteMARCADO0123456789abcdef";
const T2 = "EAAtokenDoisDeTesteMARCADO0123456789abcde";
const LOJA: ContaDoToken = { id: "17841400000000111", username: "lojadaana" };
const FILIAL: ContaDoToken = { id: "17841400000000222", username: "filial_sul" };
const ESTUDIO: ContaDoToken = { id: "17841400000000333", username: "estudio_mia" };

type Rotas = Record<string, { usuario?: string; contas: ContaDoToken[] }>;

describe("0.10.1: o dono do objeto", () => {
  let m: Montagem;
  let pasta: string;
  const fechamentos: Array<() => Promise<void>> = [];

  beforeEach(async () => {
    esquecerSegredos();
    m = await montar({ token: T1, executar: async () => ({ codigo: 0, stdout: "", stderr: "" }) });
    pasta = mkdtempSync(join(tmpdir(), "ig-v0101-"));
    m.graphFalsa.rota("GET", "/me/permissions", { corpo: { data: [{ permission: "instagram_basic", status: "granted" }] } });
  });
  afterEach(async () => {
    for (const f of fechamentos.splice(0).reverse()) await f();
    await m.fechar();
    rmSync(pasta, { recursive: true, force: true });
  });

  /** Liga a descoberta com as rotas (o objeto é mutável: mudar `rotas` e chamar `recarregar` simula a Meta mudando). */
  async function ligar(rotas: Rotas, opcoes: { preferida?: string | null; clientes?: Record<string, string> } = {}): Promise<void> {
    rotasDeDescoberta(m.graphFalsa, rotas);
    void m.ctx.contas.descobrir(() => descobrirContas({ config: m.config, tokens: Object.keys(rotas), preferida: opcoes.preferida ?? null, pasta }).then((r) => ({ ...r, clientes: opcoes.clientes ?? m.ctx.contas.clientes })));
    await m.ctx.contas.esperar();
  }
  async function cliente(aoFormulario: (f: FormularioPedido) => { acao: "recusar" } | { acao: "aceitar" } = () => ({ acao: "recusar" })): Promise<{ c: Cliente; formularios: FormularioPedido[] }> {
    const { cliente: c, formularios, fechar } = await conectarComFormulario(m.ctx, { aoFormulario: aoFormulario });
    fechamentos.push(fechar);
    return { c: c as Cliente, formularios };
  }
  const dados = (r: { structuredContent?: Record<string, unknown> }) => r.structuredContent as Record<string, any>;

  // =============================================================================================
  describe("N2: o dono do objeto contra a conta pedida", () => {
    const MIDIA_DA_LOJA = "17924999541463507";
    const MIDIA_DA_FILIAL = "17988172961896072";
    const COMENTARIO_DA_LOJA = "18117530081147443";
    const DONOS: Record<string, string> = { [MIDIA_DA_LOJA]: LOJA.id, [MIDIA_DA_FILIAL]: FILIAL.id };
    let comOwner: boolean;
    let expansaoDoComentario: boolean;

    beforeEach(async () => {
      comOwner = true;
      expansaoDoComentario = true;
      // Um token só alcança as duas contas: a Meta devolve o objeto de qualquer uma delas, qualquer que seja a conta da chamada.
      await ligar({ [T1]: { usuario: "Portfólio", contas: [LOJA, FILIAL] } });
      m.graphFalsa.padrao((p: PedidoRegistrado) => {
        const id = p.caminho.slice(1);
        const campos = String(p.query.fields ?? "");
        if (id in DONOS) {
          if (campos.includes("owner")) return comOwner ? { corpo: { id, owner: { id: DONOS[id] } } } : { corpo: { id } };
          return { corpo: { id, media_type: "IMAGE", caption: "legenda", permalink: "https://instagram.com/p/x", timestamp: "2026-12-09T01:05:34+0000", comments_count: 0, is_comment_enabled: true } };
        }
        if (id === COMENTARIO_DA_LOJA) {
          if (campos.includes("owner")) {
            if (!expansaoDoComentario) return { status: 400, corpo: { error: { message: "(#100) Tried accessing nonexisting field (owner) on node type (IGMedia)", type: "OAuthException", code: 100 } } };
            return { corpo: { id, media: { id: MIDIA_DA_LOJA, ...(comOwner ? { owner: { id: LOJA.id } } : {}) } } };
          }
          if (campos === "id,media") return { corpo: { id, media: { id: MIDIA_DA_LOJA } } };
          if (campos === "id,hidden") return { corpo: { id, hidden: false } };
          return { corpo: { id, text: "oi", username: "cliente_x", timestamp: "2026-12-09T01:05:34+0000", like_count: 0, hidden: false, media: { id: MIDIA_DA_LOJA } } };
        }
        if (id === LOJA.id || id === FILIAL.id) return { corpo: { id, username: id === LOJA.id ? LOJA.username : FILIAL.username } };
        return { corpo: { data: [] } };
      });
    });

    it("leitura de mídia de OUTRA conta conectada: sai rotulada com a conta dona, não com a pedida", async () => {
      const { c } = await cliente();
      const r = await chamar(c, "ig_ver_midia", { midia_id: MIDIA_DA_LOJA, conta: "filial_sul" });
      assert.equal(r.isError, undefined, textoDe(r));
      assert.equal(dados(r).conta, "@lojadaana");
      assert.equal(dados(r).id, MIDIA_DA_LOJA);
      // a mídia da própria conta continua com o rótulo da conta pedida
      assert.equal(dados(await chamar(c, "ig_ver_midia", { midia_id: MIDIA_DA_FILIAL, conta: "filial_sul" })).conta, "@filial_sul");
    });

    it("leitura de comentário: o dono vem da mídia do comentário (uma leitura só com `media{id,owner{id}}`)", async () => {
      const { c } = await cliente();
      m.graphFalsa.pedidos.length = 0;
      const r = await chamar(c, "ig_ver_comentario", { comentario_id: COMENTARIO_DA_LOJA, conta: "filial_sul" });
      assert.equal(r.isError, undefined, textoDe(r));
      assert.equal(dados(r).conta, "@lojadaana");
      assert.deepEqual(m.graphFalsa.pedidos.map((p) => String(p.query.fields)), ["id,media{id,owner{id}}", "id,text,username,timestamp,like_count,hidden,media,parent_id,from"]);
      // as outras leituras de objeto seguem a mesma regra
      assert.equal(dados(await chamar(c, "ig_listar_respostas", { comentario_id: COMENTARIO_DA_LOJA, conta: "filial_sul" })).conta, "@lojadaana");
      assert.equal(dados(await chamar(c, "ig_listar_comentarios", { midia_id: MIDIA_DA_LOJA, conta: "filial_sul" })).conta, "@lojadaana");
    });

    it("se a Meta recusa a expansão do comentário, lê a mídia dele e depois o dono dela", async () => {
      expansaoDoComentario = false;
      const { c } = await cliente();
      m.graphFalsa.pedidos.length = 0;
      const r = await chamar(c, "ig_ver_comentario", { comentario_id: COMENTARIO_DA_LOJA, conta: "filial_sul" });
      assert.equal(dados(r).conta, "@lojadaana", textoDe(r));
      assert.deepEqual(m.graphFalsa.pedidos.map((p) => String(p.query.fields)), ["id,media{id,owner{id}}", "id,media", "id,owner{id}", "id,text,username,timestamp,like_count,hidden,media,parent_id,from"]);
    });

    it("escrita em comentário de outra conta: recusa com \"este comentário é da @y, não da @x; chame com conta @y\", sem abrir formulário nem escrever", async () => {
      const { c, formularios } = await cliente();
      for (const [ferramenta, args] of [
        ["ig_esconder_comentario", { comentario_id: COMENTARIO_DA_LOJA, esconder: true }],
        ["ig_apagar_comentario", { comentario_id: COMENTARIO_DA_LOJA }],
        ["ig_responder_comentario", { comentario_id: COMENTARIO_DA_LOJA, texto: "Valeu!" }],
        ["ig_responder_no_privado", { comentario_id: COMENTARIO_DA_LOJA, texto: "Oi, obrigada!" }],
      ] as const) {
        const r = await chamar(c, ferramenta, { ...args, conta: "filial_sul" });
        assert.equal(r.isError, true, ferramenta);
        assert.equal(textoDe(r), "Este comentário é da @lojadaana, não da @filial_sul: chame com a conta @lojadaana. Nada foi feito.", ferramenta);
      }
      assert.equal(formularios.length, 0);
      assert.deepEqual(m.graphFalsa.pedidos.filter((p) => p.metodo !== "GET"), [], "nenhuma escrita chegou à Meta");
    });

    it("escrita em mídia de outra conta: ig_ligar_comentarios e ig_comentar_midia recusam", async () => {
      const { c, formularios } = await cliente();
      const ligar = await chamar(c, "ig_ligar_comentarios", { midia_id: MIDIA_DA_LOJA, ligado: false, conta: "filial_sul" });
      assert.equal(textoDe(ligar), "Esta mídia é da @lojadaana, não da @filial_sul: chame com a conta @lojadaana. Nada foi feito.");
      const comentar = await chamar(c, "ig_comentar_midia", { midia_id: MIDIA_DA_LOJA, texto: "Oi!", conta: "filial_sul" });
      assert.equal(textoDe(comentar), "Esta mídia é da @lojadaana, não da @filial_sul: chame com a conta @lojadaana. Nada foi feito.");
      assert.equal(formularios.length, 0);
      assert.deepEqual(m.graphFalsa.pedidos.filter((p) => p.metodo !== "GET"), []);
    });

    it("chamando com a conta dona, a escrita segue normalmente (esconder age direto, com a conta certa)", async () => {
      m.graphFalsa.rota("POST", `/${COMENTARIO_DA_LOJA}`, { corpo: { success: true } });
      const { c } = await cliente();
      const r = await chamar(c, "ig_esconder_comentario", { comentario_id: COMENTARIO_DA_LOJA, esconder: true, conta: "lojadaana" });
      assert.equal(r.isError, undefined, textoDe(r));
      assert.equal(dados(r).conta, "@lojadaana");
      assert.equal(dados(r).mudou, true);
      assert.equal(m.graphFalsa.pedidos.filter((p) => p.metodo === "POST").length, 1);
    });

    it("lote: um item de comentário de outra conta recusa o lote inteiro, antes do formulário", async () => {
      const { c, formularios } = await cliente();
      const r = await chamar(c, "ig_responder_lote", { conta: "filial_sul", itens: [{ tipo: "comentario", comentario_id: COMENTARIO_DA_LOJA, texto: "Valeu!" }] });
      assert.equal(r.isError, true);
      assert.equal(textoDe(r), `Item 1 (comentário ${COMENTARIO_DA_LOJA}): Este comentário é da @lojadaana, não da @filial_sul: chame com a conta @lojadaana. O lote foi recusado antes do formulário. Nada foi enviado.`);
      assert.equal(formularios.length, 0);
    });

    it("sem saber o dono (a Meta não devolve `owner`), segue como sempre: lê com a conta pedida e escreve sem recusar", async () => {
      comOwner = false;
      m.graphFalsa.rota("POST", `/${COMENTARIO_DA_LOJA}`, { corpo: { success: true } });
      const { c } = await cliente();
      assert.equal(dados(await chamar(c, "ig_ver_midia", { midia_id: MIDIA_DA_LOJA, conta: "filial_sul" })).conta, "@filial_sul");
      const r = await chamar(c, "ig_esconder_comentario", { comentario_id: COMENTARIO_DA_LOJA, esconder: true, conta: "filial_sul" });
      assert.equal(r.isError, undefined, textoDe(r));
    });

    it("dono que não é nenhuma conta conectada nunca bloqueia", async () => {
      DONOS["17777777777777777"] = "17841499999999999";
      m.graphFalsa.rota("GET", "/17777777777777777", (p: PedidoRegistrado) =>
        String(p.query.fields).includes("owner") ? { corpo: { id: "17777777777777777", owner: { id: "17841499999999999" } } } : { corpo: { id: "17777777777777777", media_type: "IMAGE" } },
      );
      m.graphFalsa.rota("POST", "/17777777777777777", { corpo: { success: true } });
      const { c } = await cliente();
      const r = await chamar(c, "ig_ligar_comentarios", { midia_id: "17777777777777777", ligado: true, conta: "filial_sul" });
      assert.doesNotMatch(textoDe(r), /é da @/);
      delete DONOS["17777777777777777"];
    });

    it("o dono descoberto fica guardado: a segunda chamada no mesmo objeto não lê o dono de novo", async () => {
      const { c } = await cliente();
      await chamar(c, "ig_ver_midia", { midia_id: MIDIA_DA_FILIAL, conta: "filial_sul" });
      m.graphFalsa.pedidos.length = 0;
      await chamar(c, "ig_ver_midia", { midia_id: MIDIA_DA_FILIAL, conta: "filial_sul" });
      assert.deepEqual(m.graphFalsa.pedidos.map((p) => String(p.query.fields)).filter((f) => f.includes("owner")), []);
    });

    it("com uma conta só não há leitura a mais (nada a conferir)", async () => {
      await ligar({ [T1]: { usuario: "Portfólio", contas: [LOJA] } });
      const { c } = await cliente();
      m.graphFalsa.pedidos.length = 0;
      const r = await chamar(c, "ig_ver_midia", { midia_id: MIDIA_DA_LOJA });
      assert.equal(r.isError, undefined, textoDe(r));
      assert.equal(m.graphFalsa.pedidos.length, 1);
    });
  });
});
