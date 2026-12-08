// 0.10.0: complementos de legenda (Caption Add-ons): enquete (`poll_attachment`, `is_poll_duration_extended`) e pergunta nos
// comentários (`is_comment_prompt_used`) em ig_publicar_post, ig_publicar_carrossel e ig_publicar_reels.
// (1) regras (sem rede); (2) formulário e Graph falsa: o corpo exato do container, só no container do carrossel (nunca nos filhos),
// o aviso quando a Meta publica sem o complemento, as recusas. Nada sai de verdade.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { ContagemPublicacoes } from "../src/contagem-publicacoes.ts";
import { avisoDoComplemento, complementoParaMeta, conferirComplemento, configurarPublicacao, enqueteParaMeta, estadoDePublicacao, linhasDoComplemento } from "../src/publicacao.ts";
import { esquecerSegredos } from "../src/segredos.ts";
import { montar, type Montagem } from "./ajuda.ts";
import { aceitar, chamar, conectarComFormulario, formularioDe, textoDe, voltar, type Cliente, type Resultado } from "./formulario-ajuda.ts";
import { CONTA_TESTE, rotasDeContainer } from "./graph-falsa.ts";

const IG = CONTA_TESTE.id;
const URL_FOTO = "https://exemplo.com/foto.jpg";
const URL_FOTO_2 = "https://exemplo.com/foto2.jpg";
const URL_VIDEO = "https://exemplo.com/v.mp4";
const ENQUETE = { opcoes: ["Espresso", "Cold brew"] };

// ================================================================================================
// Regras (sem rede)
// ================================================================================================

describe("0.10.0: complemento de legenda: regras", () => {
  it("enquete: poll_attachment com option_a a option_d; a duração estendida vai junto", () => {
    assert.deepEqual(enqueteParaMeta(["Espresso", "Cold brew"]), { option_a: "Espresso", option_b: "Cold brew" });
    assert.deepEqual(enqueteParaMeta(["A", "B", "C", "D"]), { option_a: "A", option_b: "B", option_c: "C", option_d: "D" });
    const c = conferirComplemento({ enquete: { opcoes: [" Espresso ", "Cold brew", "Filtrado"], duracao_estendida: true } }, "Qual entra no cardápio?");
    assert.deepEqual(c.erros, []);
    assert.deepEqual(c.complemento, { tipo: "enquete", opcoes: ["Espresso", "Cold brew", "Filtrado"], duracao_estendida: true });
    assert.deepEqual(complementoParaMeta(c.complemento), { poll_attachment: { option_a: "Espresso", option_b: "Cold brew", option_c: "Filtrado" }, is_poll_duration_extended: true });
    assert.deepEqual(complementoParaMeta({ tipo: "enquete", opcoes: ["A", "B"], duracao_estendida: false }), { poll_attachment: { option_a: "A", option_b: "B" } }, "sem duração estendida, o campo nem vai");
  });

  it("pergunta nos comentários: is_comment_prompt_used true; sem complemento não vai nada", () => {
    const c = conferirComplemento({ pergunta_nos_comentarios: true }, "O que entra no cardápio?");
    assert.deepEqual(c, { complemento: { tipo: "pergunta" }, erros: [] });
    assert.deepEqual(complementoParaMeta(c.complemento), { is_comment_prompt_used: true });
    assert.deepEqual(complementoParaMeta(undefined), {});
    assert.deepEqual(conferirComplemento({}, "Oi"), { erros: [] });
    assert.deepEqual(conferirComplemento({ pergunta_nos_comentarios: false }, "Oi"), { erros: [] });
  });

  it("enquete: de 2 a 4 opções, cada uma de 1 a 25 caracteres (emoji conta um), e o poll_attachment serializado até 200 caracteres", () => {
    const erros = (opcoes: unknown, legenda: string | undefined = "Qual?") => conferirComplemento({ enquete: { opcoes } }, legenda).erros;
    assert.deepEqual(erros(["A", "B"]), []);
    assert.deepEqual(erros(["A", "B", "C", "D"]), []);
    assert.match(erros(["A"])[0]!, /precisa de 2 a 4 opções \(recebi 1\)/);
    assert.match(erros(["A", "B", "C", "D", "E"])[0]!, /precisa de 2 a 4 opções \(recebi 5\)/);
    assert.match(erros("A")[0]!, /precisa de 2 a 4 opções \(recebi 0\)/);
    assert.deepEqual(erros(["a".repeat(25), "b"]), []);
    assert.match(erros(["a".repeat(26), "b"])[0]!, /A opção 1 da enquete precisa ter de 1 a 25 caracteres \(tem 26\)/);
    assert.deepEqual(erros(["🎁".repeat(25), "b"]), []);
    assert.match(erros(["🎁".repeat(26), "b"])[0]!, /opção 1.*\(tem 26\)/);
    assert.match(erros(["", "b"])[0]!, /A opção 1 .* \(tem 0\)/);
    assert.match(erros(["   ", "b"])[0]!, /A opção 1 .* \(tem 0\)/, "espaços nas pontas são cortados");
    // O limite de 200 caracteres do poll_attachment serializado não é alcançável com os limites por opção: 4 de 25 dão 157.
    assert.deepEqual(erros(["a".repeat(25), "b".repeat(25), "c".repeat(25), "d".repeat(25)]), []);
    assert.ok(JSON.stringify(enqueteParaMeta(["a".repeat(25), "b".repeat(25), "c".repeat(25), "d".repeat(25)])).length <= 200);
  });

  it("exige legenda (ela é a pergunta) e um complemento só", () => {
    assert.match(conferirComplemento({ enquete: ENQUETE }, undefined).erros[0]!, /A enquete precisa de legenda: a legenda é a pergunta da enquete/);
    assert.match(conferirComplemento({ enquete: ENQUETE }, "   ").erros[0]!, /precisa de legenda/);
    assert.match(conferirComplemento({ pergunta_nos_comentarios: true }, undefined).erros[0]!, /A pergunta nos comentários precisa de legenda/);
    assert.match(conferirComplemento({ enquete: ENQUETE, pergunta_nos_comentarios: true }, "Oi").erros[0]!, /`enquete` OU `pergunta_nos_comentarios`/);
  });

  it("o formulário lê o complemento, e o aviso da Meta (caption_add_on_attachment_status) vira frase", () => {
    assert.deepEqual(linhasDoComplemento({ tipo: "enquete", opcoes: ["Espresso", "Cold brew"], duracao_estendida: true }), ["Enquete (a legenda é a pergunta): Espresso / Cold brew (votação estendida)"]);
    assert.deepEqual(linhasDoComplemento({ tipo: "pergunta" }), ["Pergunta nos comentários: a legenda é a pergunta que a pessoa responde nos comentários"]);
    assert.deepEqual(linhasDoComplemento(undefined), []);
    assert.match(avisoDoComplemento("POLL_CREATION_FAILURE")!, /não conseguiu anexar a enquete/);
    assert.match(avisoDoComplemento("PROMPT_CREATION_FAILURE")!, /não conseguiu anexar a pergunta nos comentários/);
    assert.match(avisoDoComplemento("OUTRO")!, /\(OUTRO\)/);
    assert.equal(avisoDoComplemento(undefined), null);
  });
});

// ================================================================================================
// Com a Graph falsa
// ================================================================================================

describe("0.10.0: complemento de legenda com a Graph falsa", () => {
  let m: Montagem;
  let pasta: string;
  const fechamentos: Array<() => Promise<void>> = [];

  beforeEach(async () => {
    esquecerSegredos();
    m = await montar();
    m.ctx.conta.arroba = CONTA_TESTE.username;
    pasta = mkdtempSync(join(tmpdir(), "compl-"));
    configurarPublicacao(m.ctx, { contagem: new ContagemPublicacoes(join(pasta, "publicacoes.json")), esperar: async () => undefined });
    const g = m.graphFalsa;
    g.rota("GET", `/${IG}/content_publishing_limit`, { corpo: { data: [{ quota_usage: 0, config: { quota_total: 100, quota_duration: 86400 } }] } });
    rotasDeContainer(g, IG);
    g.rota("POST", `/${IG}/media_publish`, { corpo: { id: "midia1" } });
    g.rota("GET", "/midia1", { corpo: { id: "midia1", permalink: "https://www.instagram.com/p/ABC/" } });
    for (const id of ["c1", "c2", "c3", "c4"]) g.rota("GET", `/${id}`, { corpo: { id, status_code: "FINISHED" } });
  });
  afterEach(async () => {
    for (const f of fechamentos.splice(0).reverse()) await f();
    await m.fechar();
    rmSync(pasta, { recursive: true, force: true });
  });

  async function cliente(opcoes: Parameters<typeof conectarComFormulario>[1] = {}): Promise<Cliente> {
    const { cliente: c, fechar } = await conectarComFormulario(m.ctx, opcoes);
    fechamentos.push(fechar);
    return c;
  }
  const escritas = () => m.graphFalsa.pedidos.filter((p) => p.metodo === "POST");
  const containers = () => escritas().filter((p) => p.caminho === `/${IG}/media`).map((p) => JSON.parse(p.corpo) as Record<string, any>);
  const resultadoDe = (r: Resultado) => r.structuredContent as Record<string, any>;

  /** Abre o formulário, o dono diz sim (com a legenda como veio) e devolve a resposta. */
  async function publicar(c: Cliente, nome: string, args: Record<string, unknown>): Promise<{ aberto: Resultado; r: Resultado }> {
    const aberto = await chamar(c, nome, args);
    assert.equal(aberto.resultType, "input_required", textoDe(aberto));
    const f = formularioDe(aberto);
    const padrao = Object.fromEntries(Object.entries(f.requestedSchema.properties).filter(([, p]) => "default" in p).map(([k, p]) => [k, p.default]));
    return { aberto, r: await voltar(c, nome, args, aberto, aceitar({ ...padrao, ...("confirmo" in f.requestedSchema.properties ? { confirmo: true } : {}) })) };
  }

  // ----------------------------------------------------------------------------------------------
  describe("ig_publicar_post", () => {
    it("enquete: o formulário mostra as opções, nada sai antes do sim, e o container leva poll_attachment (e a duração estendida)", async () => {
      const c = await cliente();
      const args = { imagem: URL_FOTO, legenda: "Qual entra no cardápio?", enquete: { opcoes: ["Espresso", "Cold brew", "Filtrado"], duracao_estendida: true } };
      const aberto = await chamar(c, "ig_publicar_post", args);
      assert.equal(aberto.resultType, "input_required");
      assert.match(formularioDe(aberto).message, /Enquete \(a legenda é a pergunta\): Espresso \/ Cold brew \/ Filtrado \(votação estendida\)/);
      assert.deepEqual(escritas(), [], "nada escrito antes do sim");
      const { r } = await publicar(c, "ig_publicar_post", args);
      assert.equal(r.isError, undefined, textoDe(r));
      assert.equal(resultadoDe(r).resultado.estado, "publicado");
      assert.deepEqual(containers(), [
        {
          image_url: URL_FOTO,
          caption: "Qual entra no cardápio?",
          poll_attachment: { option_a: "Espresso", option_b: "Cold brew", option_c: "Filtrado" },
          is_poll_duration_extended: true,
        },
      ]);
    });

    it("enquete sem duração estendida: só poll_attachment, sem `is_poll_duration_extended`", async () => {
      const c = await cliente();
      const { r } = await publicar(c, "ig_publicar_post", { imagem: URL_FOTO, legenda: "Qual?", enquete: ENQUETE });
      assert.equal(r.isError, undefined, textoDe(r));
      assert.deepEqual(containers(), [{ image_url: URL_FOTO, caption: "Qual?", poll_attachment: { option_a: "Espresso", option_b: "Cold brew" } }]);
    });

    it("pergunta nos comentários: o container leva is_comment_prompt_used true", async () => {
      const c = await cliente();
      const args = { imagem: URL_FOTO, legenda: "O que entra no cardápio?", pergunta_nos_comentarios: true };
      const aberto = await chamar(c, "ig_publicar_post", args);
      assert.match(formularioDe(aberto).message, /Pergunta nos comentários: a legenda é a pergunta que a pessoa responde nos comentários/);
      const { r } = await publicar(c, "ig_publicar_post", args);
      assert.equal(r.isError, undefined, textoDe(r));
      assert.deepEqual(containers(), [{ image_url: URL_FOTO, caption: "O que entra no cardápio?", is_comment_prompt_used: true }]);
    });

    it("a legenda editada pelo dono continua com o complemento", async () => {
      const c = await cliente();
      const args = { imagem: URL_FOTO, legenda: "Qual?", enquete: ENQUETE };
      const aberto = await chamar(c, "ig_publicar_post", args);
      const r = await voltar(c, "ig_publicar_post", args, aberto, aceitar({ texto: "Qual vence?" }));
      assert.equal(r.isError, undefined, textoDe(r));
      assert.deepEqual(containers(), [{ image_url: URL_FOTO, caption: "Qual vence?", poll_attachment: { option_a: "Espresso", option_b: "Cold brew" } }]);
    });

    it("sem complemento, o corpo continua exatamente como era", async () => {
      const c = await cliente();
      const { r } = await publicar(c, "ig_publicar_post", { imagem: URL_FOTO, legenda: "Oi" });
      assert.equal(r.isError, undefined, textoDe(r));
      assert.deepEqual(containers(), [{ image_url: URL_FOTO, caption: "Oi" }]);
    });

    it("recusas ANTES do formulário: sem legenda, os dois juntos, opções demais ou grandes, e nada vai à Graph", async () => {
      const c = await cliente();
      for (const [extra, frase] of [
        [{ enquete: ENQUETE }, /A enquete precisa de legenda/],
        [{ legenda: "Oi", pergunta_nos_comentarios: true, enquete: ENQUETE }, /`enquete` OU `pergunta_nos_comentarios`/],
        [{ legenda: "Oi", enquete: { opcoes: ["Só uma"] } }, /precisa de 2 a 4 opções \(recebi 1\)/],
        [{ legenda: "Oi", enquete: { opcoes: ["a", "b", "c", "d", "e"] } }, /precisa de 2 a 4 opções \(recebi 5\)/],
        [{ legenda: "Oi", enquete: { opcoes: ["a".repeat(26), "b"] } }, /opção 1 da enquete precisa ter de 1 a 25 caracteres \(tem 26\)/],
        [{ pergunta_nos_comentarios: true }, /A pergunta nos comentários precisa de legenda/],
      ] as const) {
        const r = await chamar(c, "ig_publicar_post", { imagem: URL_FOTO, ...extra } as unknown as Record<string, unknown>);
        assert.equal(r.isError, true, JSON.stringify(extra));
        assert.match(textoDe(r), frase);
        assert.equal(r.resultType, undefined, "nenhum formulário");
      }
      assert.deepEqual(m.graphFalsa.pedidos, []);
    });

    it("a Meta publica, mas avisa que a enquete não pegou: o resultado traz o aviso, e o trabalho também", async () => {
      m.graphFalsa.rota("POST", `/${IG}/media_publish`, { corpo: { id: "midia1", caption_add_on_attachment_status: "POLL_CREATION_FAILURE" } });
      const c = await cliente();
      const { r } = await publicar(c, "ig_publicar_post", { imagem: URL_FOTO, legenda: "Qual?", enquete: ENQUETE });
      assert.equal(r.isError, undefined, textoDe(r));
      assert.equal(resultadoDe(r).resultado.estado, "publicado");
      assert.match(resultadoDe(r).resultado.avisos.join(" "), /não conseguiu anexar a enquete \(POLL_CREATION_FAILURE\)/);
    });

    it("sem formulário (conversa comum) a publicação continua bloqueada: nada sai", async () => {
      const c = await cliente({ comFormulario: false });
      const r = await chamar(c, "ig_publicar_post", { imagem: URL_FOTO, legenda: "Qual?", enquete: ENQUETE });
      assert.equal(r.isError, true);
      assert.match(textoDe(r), /^Bloqueado: ig_publicar_post precisa do formulário do app/);
      assert.deepEqual(m.graphFalsa.pedidos, []);
    });
  });

  // ----------------------------------------------------------------------------------------------
  describe("ig_publicar_carrossel", () => {
    it("o complemento vai SÓ no container do carrossel, nunca nos filhos", async () => {
      const c = await cliente();
      const args = { itens: [{ arquivo: URL_FOTO }, { arquivo: URL_FOTO_2 }], legenda: "Qual foto?", enquete: ENQUETE };
      const aberto = await chamar(c, "ig_publicar_carrossel", args);
      assert.match(formularioDe(aberto).message, /Enquete \(a legenda é a pergunta\): Espresso \/ Cold brew/);
      const { r } = await publicar(c, "ig_publicar_carrossel", args);
      assert.equal(r.isError, undefined, textoDe(r));
      const [filho1, filho2, pai] = containers();
      assert.deepEqual(filho1, { image_url: URL_FOTO, is_carousel_item: true });
      assert.deepEqual(filho2, { image_url: URL_FOTO_2, is_carousel_item: true });
      assert.deepEqual(pai, { media_type: "CAROUSEL", children: ["c1", "c2"], caption: "Qual foto?", poll_attachment: { option_a: "Espresso", option_b: "Cold brew" } });
    });

    it("pergunta nos comentários também só no pai; sem legenda recusa antes do formulário", async () => {
      const c = await cliente();
      const args = { itens: [{ arquivo: URL_FOTO }, { arquivo: URL_FOTO_2 }], legenda: "O que acharam?", pergunta_nos_comentarios: true };
      const { r } = await publicar(c, "ig_publicar_carrossel", args);
      assert.equal(r.isError, undefined, textoDe(r));
      const [filho1, , pai] = containers();
      assert.equal("is_comment_prompt_used" in filho1!, false);
      assert.equal(pai!.is_comment_prompt_used, true);
      m.graphFalsa.limparPedidos();
      const sem = await chamar(c, "ig_publicar_carrossel", { itens: [{ arquivo: URL_FOTO }, { arquivo: URL_FOTO_2 }], pergunta_nos_comentarios: true });
      assert.equal(sem.isError, true);
      assert.match(textoDe(sem), /A pergunta nos comentários precisa de legenda/);
      assert.deepEqual(m.graphFalsa.pedidos, []);
    });
  });

  // ----------------------------------------------------------------------------------------------
  describe("ig_publicar_reels", () => {
    it("enquete no Reels: o container leva media_type REELS e o poll_attachment", async () => {
      const c = await cliente();
      const args = { video: URL_VIDEO, legenda: "Qual café?", enquete: { opcoes: ["Espresso", "Cold brew"], duracao_estendida: true } };
      const aberto = await chamar(c, "ig_publicar_reels", args);
      assert.equal(aberto.resultType, "input_required", textoDe(aberto));
      assert.match(formularioDe(aberto).message, /Enquete \(a legenda é a pergunta\): Espresso \/ Cold brew \(votação estendida\)/);
      const { r } = await publicar(c, "ig_publicar_reels", args);
      assert.equal(r.isError, undefined, textoDe(r));
      const id = resultadoDe(r).resultado.trabalho_id as string;
      await estadoDePublicacao(m.ctx).trabalhos.aguardar(id);
      assert.deepEqual(containers(), [
        { media_type: "REELS", video_url: URL_VIDEO, share_to_feed: true, caption: "Qual café?", poll_attachment: { option_a: "Espresso", option_b: "Cold brew" }, is_poll_duration_extended: true },
      ]);
    });

    it("pergunta nos comentários no Reels; os dois juntos recusam", async () => {
      const c = await cliente();
      const { r } = await publicar(c, "ig_publicar_reels", { video: URL_VIDEO, legenda: "O que acharam?", pergunta_nos_comentarios: true });
      assert.equal(r.isError, undefined, textoDe(r));
      await estadoDePublicacao(m.ctx).trabalhos.aguardar(resultadoDe(r).resultado.trabalho_id as string);
      assert.equal(containers()[0]!.is_comment_prompt_used, true);
      m.graphFalsa.limparPedidos();
      const dois = await chamar(c, "ig_publicar_reels", { video: URL_VIDEO, legenda: "Oi", pergunta_nos_comentarios: true, enquete: ENQUETE });
      assert.equal(dois.isError, true);
      assert.match(textoDe(dois), /`enquete` OU `pergunta_nos_comentarios`/);
      assert.deepEqual(m.graphFalsa.pedidos, []);
    });
  });

  // ----------------------------------------------------------------------------------------------
  describe("story não tem complemento", () => {
    it("ig_publicar_story recusa `enquete` e `pergunta_nos_comentarios` (a doc: stories não são suportados)", async () => {
      const c = await cliente();
      const r = await chamar(c, "ig_publicar_story", { midia: URL_FOTO, enquete: ENQUETE });
      assert.equal(r.isError, true);
      assert.equal(r.resultType, undefined);
      assert.deepEqual(m.graphFalsa.pedidos, []);
    });
  });
});
