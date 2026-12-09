// 0.10.1 (N4 e O1/N8): as instruções do servidor sobre esconder e ligar comentários, e as frases do agendamento (estado com tentativas, concordância do cancelamento).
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

describe("0.10.1: instruções e frases", () => {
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
  describe("N4: as instruções do servidor dizem a verdade sobre esconder e ligar comentários", () => {
    it("esconder, mostrar e ligar/desligar comentários são diretos e dá para desfazer; publicar, responder e apagar pedem formulário", () => {
      assert.match(INSTRUCOES, /Esconder, mostrar e ligar ou desligar comentários são feitos direto, sem formulário, e dá para desfazer/);
      assert.match(INSTRUCOES, /publicar, responder e apagar pedem formulário/);
      assert.doesNotMatch(INSTRUCOES, /apagar, esconder e comentar no post nunca saem sem o formulário/);
      assert.match(INSTRUCOES, /Mídia, publicação, apagar e comentar no post nunca saem sem o formulário/);
    });

    it("de fato: as duas ferramentas agem sem abrir formulário (e dizem como desfazer)", async () => {
      await ligar({ [T1]: { contas: [LOJA] } });
      m.graphFalsa.padrao((p: PedidoRegistrado) => (p.metodo === "POST" ? { corpo: { success: true } } : { corpo: { id: p.caminho.slice(1), hidden: false, is_comment_enabled: true } }));
      const { c, formularios } = await cliente();
      const a = await chamar(c, "ig_esconder_comentario", { comentario_id: "18117530081147443", esconder: true });
      assert.equal(dados(a).mudou, true);
      assert.match(dados(a).para_desfazer, /chame ig_esconder_comentario de novo com o valor oposto/);
      const b = await chamar(c, "ig_ligar_comentarios", { midia_id: "17924999541463507", ligado: false });
      assert.equal(dados(b).mudou, true);
      assert.equal(formularios.length, 0);
      assert.ok(!("resultType" in a) && !("resultType" in b));
    });
  });

  // =============================================================================================
  describe("O1 e N8: frases do agendamento (as do Worker e do cancelamento têm teste de ponta a ponta em v0100-worker-e-agendamento)", () => {
    const base = { id: "a1", conta: LOJA.id, arroba: "lojadaana", tipo: "post", itens: 1, legenda: null, quando: "2026-12-12T13:00:00.000Z", fuso: "America/Sao_Paulo", criado_em: "2026-12-09T13:00:00.000Z" } as const;
    const com = (extra: Partial<AgendadoDoWorker>): AgendadoDoWorker => ({ ...base, estado: "agendado", tentativas: 0, ...extra }) as AgendadoDoWorker;

    it("O1: quem já falhou e vai tentar de novo mostra quantas tentativas e o último motivo; quem nunca falhou, não", () => {
      assert.equal(estadoEmTexto(com({})), "agendado");
      assert.equal(estadoEmTexto(com({ tentativas: 1, motivo: "O token da conta venceu." })), "agendado (falhou na tentativa 1 de 3: O token da conta venceu.; vai tentar de novo)");
      assert.equal(estadoEmTexto(com({ tentativas: 2, motivo: "A Meta não respondeu a tempo." })), "agendado (falhou na tentativa 2 de 3: A Meta não respondeu a tempo.; vai tentar de novo)");
      assert.equal(estadoEmTexto(com({ estado: "processando", tentativas: 1, motivo: "x" })), "publicando agora (falhou na tentativa 1 de 3: x; vai tentar de novo)");
      assert.equal(estadoEmTexto(com({ estado: "processando" })), "publicando agora");
      assert.equal(estadoEmTexto(com({ estado: "falhou", tentativas: 3, motivo: "x (3 tentativas)" })), "falhou: x (3 tentativas)");
      assert.equal(estadoEmTexto(com({ estado: "publicado" })), "publicado");
    });

    it("N8: a foto no feed estava agendada; o carrossel, o Reels e o story estavam agendados", () => {
      assert.deepEqual((["post", "carrossel", "reels", "story"] as const).map((tipo) => agendadoComo({ tipo })), ["agendada", "agendado", "agendado", "agendado"]);
    });
  });
});
