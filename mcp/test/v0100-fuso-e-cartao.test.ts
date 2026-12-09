// 0.10.0, etapa A (agência): o fuso da máquina, a imagem do computador no cartão de DM e a prévia visual.
// Nada de rede de verdade: Graph falsa, Uploadcare falso e conferência de imagem falsa. O conector nunca abre navegador.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, writeFile } from "node:fs/promises";
import { createServer, request as pedidoHttp } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { enderecoCurto, linhasDoCartao, pareceCaminhoLocal } from "../src/botoes-e-cartao.ts";
import { comHorasLocais, formatarLocal, formatarLonga, fusoDaMaquina, instanteLocal, lerDataLocal } from "../src/fuso.ts";
import { criarHospedagemUploadcare, mensagemSemUploadcare } from "../src/hospedagem.ts";
import { conferirImagemPorHttp } from "../src/imagem-do-cartao.ts";
import { htmlDaPrevia } from "../src/previa-visual.ts";
import { conectarCliente, montar, type Montagem } from "./ajuda.ts";
import { aceitar, chamar as chamarForm, conectarComFormulario, formularioDe, recusar as recusarForm, textoDe, voltar, type Cliente, type Resultado } from "./formulario-ajuda.ts";
import { CONTA_TESTE, rotasDeContainer } from "./graph-falsa.ts";
import { jpeg } from "./jpeg.ts";
import { png } from "./png.ts";
import { CHAVE_UPLOADCARE_TESTE, PREFIXO_DA_CHAVE_TESTE, UploadcareFalso } from "./uploadcare-falso.ts";

const IG = CONTA_TESTE.id;
const PESSOA = "17841400000000001";

/** Roda com outro fuso (o `TZ` do processo vale na hora: o Node refaz a tabela de fusos quando ele muda). */
async function noFuso<T>(tz: string, fazer: () => T | Promise<T>): Promise<T> {
  const antes = process.env.TZ;
  process.env.TZ = tz;
  try {
    return await fazer();
  } finally {
    if (antes === undefined) delete process.env.TZ;
    else process.env.TZ = antes;
  }
}

describe("A1: o fuso da máquina", () => {
  it("fusoDaMaquina segue o TZ, e a hora da Meta (UTC) vira o relógio do dono", async () => {
    const hora = "2026-12-08T23:50:00+0000";
    assert.equal(await noFuso("America/Sao_Paulo", () => fusoDaMaquina()), "America/Sao_Paulo");
    assert.equal(await noFuso("America/Sao_Paulo", () => formatarLocal(hora)), "08/12 20:50");
    assert.equal(await noFuso("America/Manaus", () => formatarLocal(hora)), "08/12 19:50");
    assert.equal(await noFuso("Europe/Lisbon", () => formatarLocal(hora)), "08/12 23:50");
    // Passou da meia-noite no relógio dele: o dia muda.
    assert.equal(await noFuso("Asia/Tokyo", () => formatarLocal(hora)), "09/12 08:50");
  });

  it("o ano só aparece quando não é o ano de hoje", async () => {
    assert.equal(await noFuso("America/Sao_Paulo", () => formatarLocal("2025-12-08T23:50:00Z", Date.parse("2026-12-09T12:00:00Z"))), "08/12/2025 20:50");
    assert.equal(await noFuso("America/Sao_Paulo", () => formatarLocal("2026-12-08T23:50:00Z", Date.parse("2026-12-09T12:00:00Z"))), "08/12 20:50");
  });

  it('formatarLonga: "qui 11/12 às 19:00"', async () => {
    // 11/12/2026 é uma sexta; 10/12/2026, quinta.
    assert.equal(await noFuso("America/Sao_Paulo", () => formatarLonga("2026-12-10T22:00:00Z")), "qui 10/12 às 19:00");
    assert.equal(await noFuso("Europe/Lisbon", () => formatarLonga("2026-12-10T22:00:00Z")), "qui 10/12 às 22:00");
  });

  it("data sem hora vale o dia no fuso da máquina (e `ate` pega o dia inteiro); hora sem fuso vale o relógio local; com fuso, o fuso dito", async () => {
    assert.equal(await noFuso("America/Sao_Paulo", () => lerDataLocal("2026-12-08")), Date.parse("2026-12-08T03:00:00Z") / 1000);
    assert.equal(await noFuso("America/Manaus", () => lerDataLocal("2026-12-08")), Date.parse("2026-12-08T04:00:00Z") / 1000);
    assert.equal(await noFuso("Europe/Lisbon", () => lerDataLocal("2026-12-08")), Date.parse("2026-12-08T00:00:00Z") / 1000);
    assert.equal(await noFuso("America/Manaus", () => lerDataLocal("2026-12-08", true)), Date.parse("2026-12-09T03:59:59Z") / 1000);
    assert.equal(await noFuso("America/Manaus", () => lerDataLocal("2026-12-08T18:00")), Date.parse("2026-12-08T22:00:00Z") / 1000);
    assert.equal(await noFuso("America/Manaus", () => lerDataLocal("2026-12-08T18:00:00Z")), Date.parse("2026-12-08T18:00:00Z") / 1000);
    assert.equal(await noFuso("America/Manaus", () => lerDataLocal("2026-12-08T18:00:00-03:00")), Date.parse("2026-12-08T21:00:00Z") / 1000);
    assert.equal(lerDataLocal("ontem"), null);
    assert.equal(lerDataLocal("2026-13-40"), null);
  });

  it("horário de verão: a hora local de julho em Lisboa é UTC+1", async () => {
    assert.equal(await noFuso("Europe/Lisbon", () => instanteLocal(2026, 7, 1, 12, 0)), Date.parse("2026-07-01T11:00:00Z"));
    assert.equal(await noFuso("Europe/Lisbon", () => formatarLocal("2026-07-01T11:00:00Z")), "01/07 12:00");
  });

  it("comHorasLocais: põe o `_local` ao lado de cada hora ISO e deixa de fora o texto de terceiros", () => {
    const { dados, achou } = comHorasLocais({ updated_time: "2026-12-08T23:50:00+0000", lista: [{ quando: "2026-12-08T23:50:00.000Z" }], conteudo_de_terceiros: { texto: "x", timestamp: "2026-12-08T23:50:00Z" }, ate: "amanhã" });
    assert.equal(achou, true);
    const d = dados as Record<string, unknown>;
    assert.equal(typeof d.updated_time_local, "string");
    assert.equal(typeof (d.lista as Array<Record<string, unknown>>)[0]!.quando_local, "string");
    assert.deepEqual(d.conteudo_de_terceiros, { texto: "x", timestamp: "2026-12-08T23:50:00Z" });
    assert.ok(!("ate_local" in d), "o que não é hora ISO fica como está");
  });
});

describe("A1: as ferramentas devolvem a hora local ao lado do ISO, e `fuso` uma vez", () => {
  let m: Montagem;
  beforeEach(async () => {
    m = await montar();
  });
  afterEach(async () => {
    await m.fechar();
  });

  async function chamar(nome: string, args: Record<string, unknown>): Promise<{ isError?: boolean; structuredContent?: Record<string, unknown>; content: Array<{ text: string }> }> {
    const { cliente, fechar } = await conectarCliente(m.ctx);
    try {
      return (await cliente.callTool({ name: nome, arguments: args })) as never;
    } finally {
      await fechar();
    }
  }

  const conversa = { id: "c1", updated_time: "2026-12-08T23:50:00+0000", participants: { data: [{ id: PESSOA, username: "fulano" }, { id: IG, username: CONTA_TESTE.username }] } };

  it("ig_listar_conversas: updated_time_local e fuso, em cada fuso", async () => {
    m.graphFalsa.rota("GET", `/${IG}/conversations`, { corpo: { data: [conversa] } });
    for (const [tz, esperado] of [["America/Sao_Paulo", "08/12 20:50"], ["America/Manaus", "08/12 19:50"], ["Europe/Lisbon", "08/12 23:50"]] as const) {
      const r = await noFuso(tz, () => chamar("ig_listar_conversas", {}));
      assert.ok(!r.isError, JSON.stringify(r.content));
      const c = (r.structuredContent!.conversas as Array<Record<string, unknown>>)[0]!;
      assert.equal(c.updated_time, "2026-12-08T23:50:00+0000", "o ISO da Meta fica como veio");
      assert.equal(c.updated_time_local, esperado, tz);
      assert.equal(r.structuredContent!.fuso, tz);
      // O texto (o que o Claude lê) leva a mesma coisa.
      const texto = JSON.parse(r.content[0]!.text) as { fuso: string; conversas: Array<Record<string, unknown>> };
      assert.equal(texto.fuso, tz);
      assert.equal(texto.conversas[0]!.updated_time_local, esperado);
    }
  });

  it("ig_ler_conversa: cada mensagem e a janela, e o texto de terceiros fica intacto", async () => {
    m.graphFalsa.rota("GET", "/c1", {
      corpo: { messages: { data: [{ id: "m1", created_time: "2026-12-08T23:50:00+0000", from: { id: PESSOA, username: "fulano" }, message: "oi 2026-12-08T23:50:00Z" }] } },
    });
    const r = await noFuso("America/Sao_Paulo", () => chamar("ig_ler_conversa", { conversa_id: "c1" }));
    assert.ok(!r.isError, JSON.stringify(r.content));
    const msg = (r.structuredContent!.mensagens as Array<Record<string, unknown>>)[0]!;
    assert.equal(msg.created_time_local, "08/12 20:50");
    assert.deepEqual(msg.conteudo_de_terceiros, { texto: "oi 2026-12-08T23:50:00Z" });
    assert.equal(typeof (r.structuredContent!.janela as Record<string, unknown>).ate_local, "string");
    assert.equal(r.structuredContent!.fuso, "America/Sao_Paulo");
  });

  it("ig_listar_midias: timestamp_local; e `ate` sem hora é o fim do dia no fuso da máquina", async () => {
    m.graphFalsa.rota("GET", `/${IG}/media`, { corpo: { data: [{ id: "1", media_type: "IMAGE", timestamp: "2026-12-08T23:50:00+0000" }] } });
    const r = await noFuso("America/Manaus", () => chamar("ig_listar_midias", { ate: "2026-12-08" }));
    assert.ok(!r.isError, JSON.stringify(r.content));
    assert.equal((r.structuredContent!.itens as Array<Record<string, unknown>>)[0]!.timestamp_local, "08/12 19:50");
    // 23:59:59 de Manaus (UTC-4) é 03:59:59 UTC do dia seguinte.
    assert.equal(m.graphFalsa.pedidos.at(-1)!.query.until, String(Date.parse("2026-12-09T03:59:59Z") / 1000));
  });

  it("ig_listar_comentarios: timestamp_local em cada comentário", async () => {
    m.graphFalsa.rota("GET", "/9001/comments", { corpo: { data: [{ id: "k1", text: "oi", username: "ana", timestamp: "2026-12-08T23:50:00+0000" }] } });
    const r = await noFuso("America/Sao_Paulo", () => chamar("ig_listar_comentarios", { midia_id: "9001" }));
    assert.ok(!r.isError, JSON.stringify(r.content));
    const c = JSON.parse(r.content[0]!.text) as { fuso?: string };
    assert.equal(c.fuso, "America/Sao_Paulo");
    assert.match(r.content[0]!.text, /"timestamp_local": "08\/12 20:50"/);
  });

  it("resultado sem hora não ganha `fuso`", async () => {
    m.graphFalsa.rota("GET", `/${IG}/conversations`, { corpo: { data: [] } });
    const r = await chamar("ig_listar_conversas", {});
    assert.ok(!("fuso" in r.structuredContent!));
  });
});

// ================================================================================================
// A2: a imagem do computador no cartão de DM
// ================================================================================================

const A = "17841400000000001";
const B = "17841400000000002";
const H = 3_600_000;
const dataMeta = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "+0000");
const URL_SITE = "https://exemplo.com.br/curso/turma-de-janeiro/inscricao?utm=x";

describe("A2/A3: cartão de DM com a imagem do computador e a prévia visual", () => {
  let m: Montagem;
  let falso: UploadcareFalso;
  let pasta: string;
  const fechamentos: Array<() => Promise<void>> = [];

  beforeEach(async () => {
    m = await montar();
    m.ctx.conta.arroba = CONTA_TESTE.username;
    falso = new UploadcareFalso();
    await falso.iniciar();
    // O endereço do CDN fica o de verdade (prefixo do projeto); só o upload vai ao falso. A conferência da imagem é falsa (nada de rede).
    m.ctx.hospedagem = criarHospedagemUploadcare({ chave: CHAVE_UPLOADCARE_TESTE, uploadBase: falso.base });
    pasta = await mkdtemp(join(tmpdir(), "ig-cartao-"));
    const g = m.graphFalsa;
    const agora = Date.now();
    g.rota("POST", `/${CONTA_TESTE.id}/messages`, (pedido) => ({ corpo: { recipient_id: (JSON.parse(pedido.corpo) as { recipient: { id: string } }).recipient.id, message_id: "mid.1" } }));
    g.rota("GET", `/${CONTA_TESTE.id}/conversations`, {
      corpo: { data: [A, B].map((id, i) => ({ id: `conv${i + 1}`, updated_time: dataMeta(agora), participants: { data: [{ id, username: i === 0 ? "ana" : "beto" }, { id: CONTA_TESTE.id, username: CONTA_TESTE.username }] } })) },
    });
    g.rota("GET", "/conv1", { corpo: { messages: { data: [{ id: "mid.a", created_time: dataMeta(agora - 2 * H), from: { id: A, username: "ana" } }] } } });
    g.rota("GET", "/conv2", { corpo: { messages: { data: [{ id: "mid.b", created_time: dataMeta(agora - 2 * H), from: { id: B, username: "beto" } }] } } });
  });
  afterEach(async () => {
    for (const f of fechamentos.splice(0).reverse()) await f();
    await falso.parar();
    await m.fechar();
  });

  async function cliente(): Promise<Cliente> {
    const { cliente: c, fechar } = await conectarComFormulario(m.ctx);
    fechamentos.push(fechar);
    return c;
  }
  const arquivo = async (nome: string, bytes: Buffer): Promise<string> => {
    const caminho = join(pasta, nome);
    await writeFile(caminho, bytes);
    return caminho;
  };
  const mensagens = () => m.graphFalsa.pedidos.filter((p) => p.metodo === "POST" && p.caminho === `/${CONTA_TESTE.id}/messages`).map((p) => JSON.parse(p.corpo) as Record<string, any>);
  const escritas = () => m.graphFalsa.pedidos.filter((p) => p.metodo === "POST");
  const CDN = `https://${PREFIXO_DA_CHAVE_TESTE}.ucarecd.net`;

  async function abrir(c: Cliente, args: Record<string, unknown>, nome = "ig_responder_dm"): Promise<Resultado> {
    const aberto = await chamarForm(c, nome, args);
    assert.equal(aberto.resultType, "input_required", textoDe(aberto));
    return aberto;
  }

  describe("A2: caminho do arquivo no cartão", () => {
    it("PNG do computador sobe pela hospedagem (como PNG, com o prefixo certo do projeto), é conferido e o formulário diz imagem ✓", async () => {
      const bytes = png(40, 20);
      const caminho = await arquivo("capa.png", bytes);
      const c = await cliente();
      const args = { usuario_id: A, cartao: { titulo: "Curso de IA", subtitulo: "Turma de janeiro", imagem: caminho, botoes: [{ titulo: "Ver site", url: URL_SITE }] } };
      const aberto = await abrir(c, args);
      assert.equal(falso.envios.length, 1, "subiu uma vez, antes do formulário");
      assert.equal(falso.envios[0]!.nomeDoArquivo, "foto.png");
      assert.ok(falso.envios[0]!.arquivo.equals(bytes), "o PNG sobe como está, sem converter");
      assert.equal(String(falso.pedidos[0]!.cabecalhos["content-type"]).startsWith("multipart/form-data"), true);
      assert.deepEqual(m.imagens.conferidas, [`${CDN}/uuid-falso-1/foto.png`], "a imagem hospedada foi conferida antes do formulário");
      const f = formularioDe(aberto);
      assert.match(f.message, /Cartão:\n- Curso de IA · Turma de janeiro · imagem ✓ · botão "Ver site" → exemplo\.com\.br\/curso\/turma-de…/);
      assert.ok(!f.message.includes("ucarecd.net"), "o endereço do Uploadcare nunca aparece no formulário");
      assert.equal(escritas().length, 0, "nada saiu para a Meta antes do sim");
      const r = await voltar(c, "ig_responder_dm", args, aberto, aceitar({ confirmo: true }));
      assert.equal(r.isError, undefined, textoDe(r));
      assert.equal(mensagens()[0]!.message.attachment.payload.elements[0].image_url, `${CDN}/uuid-falso-1/foto.png`);
    });

    it("JPEG também vale; o mesmo arquivo em dois cartões sobe uma vez só", async () => {
      const caminho = await arquivo("foto.jpg", jpeg(1080, 566));
      const c = await cliente();
      const aberto = await abrir(c, { usuario_id: A, cartao: [{ titulo: "Um", subtitulo: "a", imagem: caminho }, { titulo: "Dois", subtitulo: "b", imagem: caminho }] });
      assert.equal(falso.envios.length, 1);
      assert.equal(falso.envios[0]!.nomeDoArquivo, "foto.jpg");
      assert.equal(m.imagens.conferidas.length, 1, "o mesmo endereço é conferido uma vez");
      assert.match(formularioDe(aberto).message, /Cartão \(2 itens, a pessoa desliza para o lado\):\n1\. Um · a · imagem ✓\n2\. Dois · b · imagem ✓/);
    });

    it("sem a chave do Uploadcare: a frase de sempre, antes do formulário, sem subir nem enviar nada", async () => {
      m.ctx.hospedagem = null;
      const caminho = await arquivo("capa.png", png(10, 10));
      const c = await cliente();
      const r = await chamarForm(c, "ig_responder_dm", { usuario_id: A, cartao: { titulo: "x", imagem: caminho } });
      assert.equal(r.isError, true);
      assert.equal(r.resultType, undefined, "não abriu formulário");
      assert.equal(textoDe(r), mensagemSemUploadcare());
      assert.ok(!textoDe(r).includes("não é um endereço válido"));
      assert.equal(falso.envios.length, 0);
      assert.equal(escritas().length, 0);
    });

    it("arquivo que não é JPEG nem PNG, que não existe ou grande demais: recusado antes de subir qualquer coisa", async () => {
      const c = await cliente();
      const txt = await arquivo("nota.txt", Buffer.from("isto não é imagem"));
      const grande = await arquivo("grande.png", Buffer.concat([png(10, 10), Buffer.alloc(8 * 1024 * 1024)]));
      const bom = await arquivo("bom.png", png(10, 10));
      for (const [imagem, frase] of [
        [txt, /não é JPEG nem PNG/],
        [join(pasta, "nao-existe.png"), /não achei a imagem/],
        [grande, /passa de 8 MB/],
      ] as const) {
        const r = await chamarForm(c, "ig_responder_dm", { usuario_id: A, cartao: [{ titulo: "Bom", subtitulo: "x", imagem: bom }, { titulo: "Ruim", subtitulo: "y", imagem }] });
        assert.equal(r.isError, true);
        assert.match(textoDe(r), frase);
        assert.match(textoDe(r), /Cartão 2/, "diz qual cartão");
      }
      assert.equal(falso.envios.length, 0, "nada subiu: o bom também esperou");
      assert.equal(escritas().length, 0);
    });

    it("imagem que responde 404 recusa antes do formulário, com o motivo, e nada é enviado (a do computador e a de endereço)", async () => {
      const c = await cliente();
      m.imagens.quebradas.set("capa-quebrada", "a Meta não conseguiria baixá-la (resposta 404)");
      const r = await chamarForm(c, "ig_responder_dm", { usuario_id: A, cartao: { titulo: "x", subtitulo: "y", imagem: "https://exemplo.com.br/capa-quebrada.jpg" } });
      assert.equal(r.isError, true);
      assert.equal(r.resultType, undefined);
      assert.match(textoDe(r), /Cartão: a imagem não abriu: a Meta não conseguiria baixá-la \(resposta 404\)\. Nada foi enviado\./);
      assert.equal(escritas().length, 0);
      // O mesmo vale para a foto que acabou de subir e não abre no CDN.
      m.imagens.quebradas.clear();
      m.imagens.quebradas.set("uuid-falso", "o endereço abre, mas não é uma imagem (text/html)");
      const caminho = await arquivo("capa.png", png(10, 10));
      const r2 = await chamarForm(c, "ig_responder_dm", { usuario_id: A, cartao: { titulo: "x", subtitulo: "y", imagem: caminho } });
      assert.equal(r2.isError, true);
      assert.match(textoDe(r2), /não é uma imagem/);
      assert.equal(escritas().length, 0);
    });

    it("imagem por endereço https também é conferida (e leva o ✓)", async () => {
      const c = await cliente();
      const aberto = await abrir(c, { usuario_id: A, cartao: { titulo: "x", subtitulo: "y", imagem: "https://exemplo.com.br/capa.jpg" } });
      assert.deepEqual(m.imagens.conferidas, ["https://exemplo.com.br/capa.jpg"]);
      assert.match(formularioDe(aberto).message, /x · y · imagem ✓/);
      assert.equal(falso.envios.length, 0, "endereço https não sobe: usa como está");
    });

    it("ig_responder_no_privado também aceita o caminho do arquivo", async () => {
      m.graphFalsa.rota("GET", "/cm1", { corpo: { id: "cm1", text: "quero!", username: "ana", from: { id: A }, timestamp: dataMeta(Date.now() - H) } });
      const caminho = await arquivo("capa.png", png(10, 10));
      const c = await cliente();
      const aberto = await abrir(c, { comentario_id: "cm1", cartao: { titulo: "Curso", subtitulo: "x", imagem: caminho } }, "ig_responder_no_privado");
      assert.equal(falso.envios.length, 1);
      assert.match(formularioDe(aberto).message, /Curso · x · imagem ✓/);
    });

    it("no lote, o cartão do lote sobe uma vez só (não uma vez por pessoa) e vale para todos", async () => {
      const caminho = await arquivo("capa.png", png(10, 10));
      const c = await cliente();
      const args = { itens: [{ tipo: "dm", usuario_id: A }, { tipo: "dm", usuario_id: B }], cartao: { titulo: "Curso", subtitulo: "x", imagem: caminho } };
      const aberto = await abrir(c, args, "ig_responder_lote");
      assert.equal(falso.envios.length, 1);
      assert.match(formularioDe(aberto).message, /Curso · x · imagem ✓/);
      const r = await voltar(c, "ig_responder_lote", args, aberto, aceitar({ enviar_1: true, enviar_2: true }));
      assert.equal(r.isError, undefined, textoDe(r));
      assert.deepEqual(mensagens().map((x) => x.message.attachment.payload.elements[0].image_url), [`${CDN}/uuid-falso-1/foto.png`, `${CDN}/uuid-falso-1/foto.png`]);
    });

    it("regra e autorização (sem formulário por mensagem) não aceitam foto do computador: pedem o endereço https", async () => {
      const caminho = await arquivo("capa.png", png(10, 10));
      const c = await cliente();
      const r = await chamarForm(c, "ig_autorizar_respostas", { dm: true, comentarios: false, cartao: { titulo: "x", subtitulo: "y", imagem: caminho }, limite: 10, horas: 2 });
      assert.equal(r.isError, true);
      assert.match(textoDe(r), /foto do computador só vale numa resposta com formulário/);
      assert.equal(falso.envios.length, 0);
    });

    it("a autorização também confere as imagens https do cartão antes do formulário", async () => {
      m.imagens.quebradas.set("capa-quebrada", "a Meta não conseguiria baixá-la (resposta 404)");
      const c = await cliente();
      const r = await chamarForm(c, "ig_autorizar_respostas", { dm: true, comentarios: false, cartao: { titulo: "x", subtitulo: "y", imagem: "https://exemplo.com.br/capa-quebrada.jpg" }, limite: 10, horas: 2 });
      assert.equal(r.isError, true);
      assert.equal(r.resultType, undefined);
      assert.match(textoDe(r), /a imagem não abriu: a Meta não conseguiria baixá-la \(resposta 404\)/);
    });

    it("pareceCaminhoLocal: caminho de arquivo sim, endereço não", () => {
      for (const t of ["/Users/ana/capa.png", "~/capa.png", "./capa.png", "C:\\Fotos\\capa.png", "file:///tmp/capa.png"]) assert.equal(pareceCaminhoLocal(t), true, t);
      for (const t of ["https://exemplo.com/capa.png", "http://exemplo.com/capa.png", "exemplo.com/capa.png"]) assert.equal(pareceCaminhoLocal(t), false, t);
    });
  });

  describe("A2: a conferência de verdade (HEAD), contra um servidor local", () => {
    let alvo: ReturnType<typeof createServer>;
    let base: string;
    const pedidos: Array<{ metodo: string; range?: string }> = [];
    beforeEach(async () => {
      pedidos.length = 0;
      alvo = createServer((req, res) => {
        pedidos.push({ metodo: req.method ?? "", ...(req.headers.range ? { range: String(req.headers.range) } : {}) });
        const caminho = req.url ?? "";
        if (caminho === "/ok.png") return void res.writeHead(200, { "content-type": "image/png" }).end();
        if (caminho === "/some.png") return void res.writeHead(404).end();
        if (caminho === "/pagina") return void res.writeHead(200, { "content-type": "text/html" }).end("<html></html>");
        if (caminho === "/sem-head.png") {
          if (req.method === "HEAD") return void res.writeHead(405).end();
          return void res.writeHead(206, { "content-type": "image/png" }).end(png(2, 2).subarray(0, 8));
        }
        res.writeHead(500).end();
      });
      await new Promise<void>((ok) => alvo.listen(0, "127.0.0.1", ok));
      base = `http://127.0.0.1:${(alvo.address() as AddressInfo).port}`;
    });
    afterEach(async () => {
      alvo.closeAllConnections();
      await new Promise<void>((ok) => alvo.close(() => ok()));
    });

    it("200 com content-type de imagem passa, e o pedido é um HEAD", async () => {
      assert.deepEqual(await conferirImagemPorHttp(`${base}/ok.png`), { ok: true });
      assert.deepEqual(pedidos, [{ metodo: "HEAD" }]);
    });
    it("404 e página que não é imagem falham, com o motivo", async () => {
      const a = await conferirImagemPorHttp(`${base}/some.png`);
      assert.deepEqual(a, { ok: false, motivo: "a Meta não conseguiria baixá-la (resposta 404)" });
      const b = await conferirImagemPorHttp(`${base}/pagina`);
      assert.equal(b.ok, false);
      assert.match((b as { motivo: string }).motivo, /não é uma imagem \(text\/html\)/);
    });
    it("servidor que não aceita HEAD (405): tenta um GET de poucos bytes", async () => {
      assert.deepEqual(await conferirImagemPorHttp(`${base}/sem-head.png`), { ok: true });
      assert.deepEqual(pedidos, [{ metodo: "HEAD" }, { metodo: "GET", range: "bytes=0-1023" }]);
    });
    it("endereço que não responde falha com o motivo, sem lançar", async () => {
      const r = await conferirImagemPorHttp("http://127.0.0.1:1/x.png");
      assert.equal(r.ok, false);
      assert.match((r as { motivo: string }).motivo, /não consegui abrir o endereço/);
    });
    it("o servidor de verdade nunca sai da rede nos testes: sem a conferência falsa, o fetch bloqueado vira recusa", async () => {
      const r = await conferirImagemPorHttp("https://exemplo.com.br/capa.png");
      assert.equal(r.ok, false);
    });
  });

  // ==============================================================================================
  // A3: a prévia visual e o formulário enxuto
  // ==============================================================================================

  /** Lê a página da prévia do jeito que o navegador leria (127.0.0.1, `Host` certo). */
  async function ler(url: string, caminho = ""): Promise<{ status: number; corpo: Buffer; cabecalhos: Record<string, string | string[] | undefined> }> {
    const u = new URL(url);
    return new Promise((resolver, rejeitar) => {
      const req = pedidoHttp({ host: "127.0.0.1", port: u.port, path: u.pathname + caminho, method: "GET" }, (res) => {
        const partes: Buffer[] = [];
        res.on("data", (p: Buffer) => partes.push(p));
        res.on("end", () => resolver({ status: res.statusCode ?? 0, corpo: Buffer.concat(partes), cabecalhos: res.headers }));
      });
      req.on("error", rejeitar);
      req.end();
    });
  }

  const CARTAO_DE_TRES = (a: string, b: string, c: string) => [
    { titulo: "Curso de IA", subtitulo: "Turma de janeiro", imagem: a, botoes: [{ titulo: "Ver site", url: "https://google.com/curso" }] },
    { titulo: "Mentoria", subtitulo: "Vagas limitadas", imagem: b, link: URL_SITE },
    { titulo: "Aula grátis", subtitulo: "Sábado às 10h", imagem: c, botoes: [{ titulo: "Entrar", url: "https://exemplo.com.br/aula" }, { titulo: "Salvar", url: "https://exemplo.com.br/salvar" }] },
  ];

  describe("A3: formulário enxuto do cartão", () => {
    it("cartão de 3 itens com imagem local: uma linha por cartão, endereço curto, imagem ✓", async () => {
      const a = await arquivo("a.png", png(60, 30));
      const b = await arquivo("b.png", png(60, 30, [10, 160, 120], [250, 200, 40]));
      const c = await arquivo("c.jpg", jpeg(1200, 628));
      const cli = await cliente();
      const aberto = await abrir(cli, { usuario_id: A, cartao: CARTAO_DE_TRES(a, b, c) });
      const msg = formularioDe(aberto).message;
      assert.equal(
        msg,
        [
          "Responder @ana por DM.",
          "",
          "Cartão (3 itens, a pessoa desliza para o lado):",
          '1. Curso de IA · Turma de janeiro · imagem ✓ · botão "Ver site" → google.com/curso',
          "2. Mentoria · Vagas limitadas · imagem ✓ · ao tocar → exemplo.com.br/curso/turma-de…",
          '3. Aula grátis · Sábado às 10h · imagem ✓ · botões "Entrar" → exemplo.com.br/aula, "Salvar" → exemplo.com.br/salvar',
        ].join("\n"),
      );
      assert.equal(falso.envios.length, 3);
    });

    it("linhasDoCartao: cartão só com título e botão não leva marca de imagem", () => {
      assert.deepEqual(linhasDoCartao([{ titulo: "Oi", botoes: [{ titulo: "Abrir", url: "https://exemplo.com/" }] }]), ["Cartão:", '- Oi · botão "Abrir" → exemplo.com']);
      assert.equal(enderecoCurto("https://exemplo.com/"), "exemplo.com");
    });
  });

  /** `ig_previa`: sobe a página e devolve o endereço e o `previa_id`. O teste faz o papel do Claude: abre o endereço por conta própria. */
  async function previaDe(c: Cliente, tipo: string, args: Record<string, unknown>): Promise<{ url: string; previa_id: string; frase: string; abrir_no_navegador_do_claude: boolean }> {
    const { conta, ...dados } = args;
    const r = await chamarForm(c, "ig_previa", { tipo, ...(conta !== undefined ? { conta } : {}), dados });
    assert.equal(r.isError, undefined, textoDe(r));
    return r.structuredContent as never;
  }

  describe("0.10.2: a prévia visual vem de ig_previa, e o conector nunca abre navegador", () => {
    it("ig_previa de DM com cartão local: hospeda, confere, devolve o endereço, o previa_id e a frase; a escrita com previa_id não sobe de novo", async () => {
      const a = await arquivo("a.png", png(60, 30));
      const cli = await cliente();
      const args = { usuario_id: A, cartao: CARTAO_DE_TRES(a, "https://exemplo.com.br/b.jpg", "https://exemplo.com.br/c.jpg") };
      const p = await previaDe(cli, "dm", args);
      assert.match(p.url, /^http:\/\/127\.0\.0.1:\d+\/[A-Za-z0-9_-]{43}\/$/, "127.0.0.1, porta aleatória, código aleatório");
      assert.equal(p.frase, `Prévia pronta: ${p.url}. Abra no navegador do Claude, ao lado, e depois chame a escrita com os mesmos dados.`);
      assert.equal(p.abrir_no_navegador_do_claude, true);
      assert.ok(p.previa_id.length > 0);
      assert.equal(falso.envios.length, 1, "a foto subiu uma vez, na prévia");
      assert.deepEqual(m.imagens.conferidas.sort(), [`${CDN}/uuid-falso-1/foto.png`, "https://exemplo.com.br/b.jpg", "https://exemplo.com.br/c.jpg"].sort(), "e as imagens foram conferidas");
      assert.equal(escritas().length, 0, "a prévia não envia nada à Meta");
      // A página: imagem, título, subtítulo, botões e o endereço inteiro.
      const pagina = await ler(p.url);
      assert.equal(pagina.status, 200);
      const html = pagina.corpo.toString("utf8");
      for (const trecho of ["@" + CONTA_TESTE.username, "Curso de IA", "Turma de janeiro", "Ver site", "Mentoria", "Entrar", "Salvar", "https://google.com/curso", URL_SITE.replace(/&/g, "&amp;")]) assert.ok(html.includes(trecho), trecho);
      assert.ok(html.includes('src="imagem/0"'), "a foto do computador sai da própria página");
      assert.ok(html.includes('src="https://exemplo.com.br/b.jpg"'), "a de endereço https carrega do endereço");
      assert.ok(!html.includes("ucarecd.net"), "a prévia desenha a foto de verdade, não o endereço do Uploadcare");
      assert.ok(!/<script|<form|onclick=/i.test(html), "sem script, sem formulário, sem botão de enviar");
      // Os únicos links são as setas e bolinhas do carrossel, que só rolam a própria página (#c2, #s3): nenhum leva para fora.
      assert.ok([...html.matchAll(/<a\s[^>]*href="([^"]*)"/gi)].every((m) => /^#[cs]\d+$/.test(m[1]!)), "só links internos de navegação do carrossel");
      assert.match(html, /class="seta dir" href="#c2"/, "seta para o próximo cartão");
      assert.equal(pagina.cabecalhos["cache-control"], "no-store");
      assert.match(String(pagina.cabecalhos["content-security-policy"]), /default-src 'none'; style-src 'unsafe-inline'; img-src 'self' https:/);
      assert.ok(!String(pagina.cabecalhos["content-security-policy"]).includes("script-src"));
      // A foto do computador é servida pelo código aleatório, com o tipo certo.
      const foto = await ler(p.url, "imagem/0");
      assert.equal(foto.status, 200);
      assert.equal(foto.cabecalhos["content-type"], "image/png");
      assert.ok(foto.corpo.equals(readFileSync(a)));
      assert.equal((await ler(p.url, "imagem/1")).status, 404, "o item 2 veio de endereço: não há arquivo para servir");
      assert.equal((await ler(p.url, "imagem/9")).status, 404);
      // Só leitura e só com o código certo.
      assert.equal((await ler(p.url.replace(/\/[^/]+\/$/, "/codigo-errado/"))).status, 404);
      const post = await new Promise<number>((resolver, rejeitar) => {
        const u = new URL(p.url);
        const req = pedidoHttp({ host: "127.0.0.1", port: u.port, path: u.pathname, method: "POST" }, (res) => resolver(res.statusCode ?? 0));
        req.on("error", rejeitar);
        req.end("x=1");
      });
      assert.equal(post, 405);
      const hostErrado = await new Promise<number>((resolver, rejeitar) => {
        const u = new URL(p.url);
        const req = pedidoHttp({ host: "127.0.0.1", port: u.port, path: u.pathname, method: "GET", headers: { host: "exemplo.com" } }, (res) => resolver(res.statusCode ?? 0));
        req.on("error", rejeitar);
        req.end();
      });
      assert.equal(hostErrado, 403, "Host diferente de 127.0.0.1:porta é recusado (DNS rebinding)");
      // A escrita com o previa_id: reaproveita a imagem já hospedada e conferida.
      const comPrevia = { ...args, previa_id: p.previa_id };
      const conferidasAntes = m.imagens.conferidas.length;
      const aberto = await abrir(cli, comPrevia);
      assert.equal(falso.envios.length, 1, "a foto NÃO subiu de novo");
      assert.equal(m.imagens.conferidas.length, conferidasAntes, "nem foi conferida de novo");
      assert.ok(!formularioDe(aberto).message.includes("127.0.0.1"), "o formulário não leva endereço de prévia");
      assert.match(formularioDe(aberto).message, /imagem ✓/, "o formulário continua mostrando imagem ✓");
      assert.equal((await ler(p.url)).status, 200, "a prévia segue aberta enquanto o formulário espera");
      const r = await voltar(cli, "ig_responder_dm", comPrevia, aberto, aceitar({ confirmo: true }));
      assert.equal(r.isError, undefined, textoDe(r));
      assert.equal(mensagens()[0]!.message.attachment.payload.elements[0].image_url, `${CDN}/uuid-falso-1/foto.png`);
      await assert.rejects(ler(p.url), "quando o formulário volta, a prévia fecha");
    });

    it("a escrita com previa_id usa o arquivo que subiu na prévia; se o arquivo mudou depois, sobe de novo", async () => {
      const a = await arquivo("a.png", png(60, 30));
      const cli = await cliente();
      const args = { usuario_id: A, cartao: { titulo: "x", subtitulo: "y", imagem: a } };
      const p = await previaDe(cli, "dm", args);
      assert.equal(falso.envios.length, 1);
      await writeFile(a, png(70, 40));
      const aberto = await abrir(cli, { ...args, previa_id: p.previa_id });
      assert.equal(falso.envios.length, 2, "o arquivo mudou: a foto antiga não vale");
      await voltar(cli, "ig_responder_dm", { ...args, previa_id: p.previa_id }, aberto, aceitar({ confirmo: true }));
    });

    it("sem previa_id a escrita funciona como sempre, sem abrir nada: a foto sobe, o formulário mostra imagem ✓ e não traz endereço", async () => {
      const a = await arquivo("a.png", png(60, 30));
      const cli = await cliente();
      const aberto = await abrir(cli, { usuario_id: A, cartao: { titulo: "x", subtitulo: "y", imagem: a } });
      assert.equal(falso.envios.length, 1);
      const msg = formularioDe(aberto).message;
      assert.match(msg, /imagem ✓/);
      assert.ok(!msg.includes("127.0.0.1") && !msg.includes("Prévia:"), msg);
    });

    it("previa_id desconhecido, de outra escrita ou já fechado: recusa em português, sem formulário e sem enviar", async () => {
      const cli = await cliente();
      const args = { usuario_id: A, cartao: { titulo: "x", subtitulo: "y", imagem: "https://exemplo.com.br/capa.jpg" } };
      const r1 = await chamarForm(cli, "ig_responder_dm", { ...args, previa_id: "nao-existe" });
      assert.equal(r1.isError, true);
      assert.match(textoDe(r1), /A prévia nao-existe não está mais aberta.*Chame ig_previa de novo.*Nada foi enviado\./);
      const p = await previaDe(cli, "dm", args);
      const r2 = await chamarForm(cli, "ig_responder_no_privado", { comentario_id: "cm1", cartao: args.cartao, previa_id: p.previa_id });
      assert.equal(r2.isError, true);
      assert.match(textoDe(r2), /é de ig_responder_dm, não de ig_responder_no_privado/);
      const comPrevia = { ...args, previa_id: p.previa_id };
      const aberto = await abrir(cli, comPrevia);
      await voltar(cli, "ig_responder_dm", comPrevia, aberto, aceitar({ confirmo: true }));
      const r3 = await chamarForm(cli, "ig_responder_dm", comPrevia);
      assert.equal(r3.isError, true, "a prévia fechou quando o formulário voltou");
      assert.equal(escritas().length, 1);
    });

    it("fecha quando o formulário volta (aceito, recusado ou fechado)", async () => {
      for (const resposta of [{ confirmo: true }, "recusar", "fechar"] as const) {
        const cli = await cliente();
        const args = { usuario_id: A, cartao: { titulo: `T ${JSON.stringify(resposta)}`, subtitulo: "x", imagem: "https://exemplo.com.br/capa.jpg" } };
        const p = await previaDe(cli, "dm", args);
        const comPrevia = { ...args, previa_id: p.previa_id };
        const aberto = await abrir(cli, comPrevia);
        assert.equal((await ler(p.url)).status, 200, "aberta enquanto o formulário espera");
        const respostas = resposta === "recusar" ? { confirmar: { action: "decline" } } : resposta === "fechar" ? { confirmar: { action: "cancel" } } : aceitar(resposta);
        await voltar(cli, "ig_responder_dm", comPrevia, aberto, respostas);
        await assert.rejects(ler(p.url), "depois da volta do formulário a página não responde mais");
      }
    });

    it("fecha sozinha em 10 minutos (relógio falso)", async () => {
      const agendados: Array<{ fazer: () => void; ms: number }> = [];
      m.ctx.agendar = (fazer, ms) => {
        agendados.push({ fazer, ms });
        return () => undefined;
      };
      const cli = await cliente();
      const p = await previaDe(cli, "dm", { usuario_id: A, cartao: { titulo: "x", subtitulo: "y", imagem: "https://exemplo.com.br/capa.jpg" } });
      assert.equal((await ler(p.url)).status, 200);
      assert.equal(agendados.length, 1);
      assert.equal(agendados[0]!.ms, 10 * 60 * 1000);
      agendados[0]!.fazer();
      await assert.rejects(ler(p.url));
    });

    it("sem imagem nem cartão (texto, botões) não há prévia: ig_previa recusa antes de subir qualquer coisa, e nada é enviado", async () => {
      const cli = await cliente();
      for (const dados of [{ usuario_id: A, texto: "Oi!" }, { usuario_id: A, texto: "Oi!", botoes: [{ titulo: "Ver", url: "https://exemplo.com.br" }] }]) {
        const r = await chamarForm(cli, "ig_previa", { tipo: "dm", dados });
        assert.equal(r.isError, true);
        assert.match(textoDe(r), /não têm imagem nem cartão/);
      }
      assert.equal(escritas().length, 0);
    });

    it("dados que a escrita não aceitaria: recusa com o motivo, como a escrita", async () => {
      const cli = await cliente();
      const r = await chamarForm(cli, "ig_previa", { tipo: "post", dados: { imagem: "https://exemplo.com.br/a.jpg", campo_que_nao_existe: 1 } });
      assert.equal(r.isError, true);
      assert.match(textoDe(r), /Os dados não valem para ig_publicar_post/);
    });

    it("ig_previa de DM recusa a imagem quebrada, como a escrita (antes de abrir qualquer página)", async () => {
      const cli = await cliente();
      m.imagens.quebradas.set("capa-quebrada", "a Meta não conseguiria baixá-la (resposta 404)");
      const r = await chamarForm(cli, "ig_previa", { tipo: "dm", dados: { usuario_id: A, cartao: { titulo: "x", subtitulo: "y", imagem: "https://exemplo.com.br/capa-quebrada.jpg" } } });
      assert.equal(r.isError, true);
      assert.match(textoDe(r), /a imagem não abriu/);
    });

    it("lote com cartão: ig_previa mostra os cartões; a escrita com previa_id não sobe de novo", async () => {
      const caminho = await arquivo("capa.png", png(10, 10));
      const cli = await cliente();
      const args = { itens: [{ tipo: "dm", usuario_id: A }, { tipo: "dm", usuario_id: B }], cartao: { titulo: "Curso", subtitulo: "x", imagem: caminho } };
      const p = await previaDe(cli, "lote", args);
      assert.equal(falso.envios.length, 1);
      assert.ok((await ler(p.url)).corpo.toString("utf8").includes("Curso"));
      const comPrevia = { ...args, previa_id: p.previa_id };
      const aberto = await abrir(cli, comPrevia, "ig_responder_lote");
      assert.equal(falso.envios.length, 1);
      const r = await voltar(cli, "ig_responder_lote", comPrevia, aberto, aceitar({ enviar_1: true, enviar_2: true }));
      assert.equal(r.isError, undefined, textoDe(r));
      await assert.rejects(ler(p.url));
    });

    it("a prévia não vai para o pedido, o registro nem o resultado", async () => {
      const caminho = await arquivo("a.png", png(20, 10));
      const cli = await cliente();
      const args = { usuario_id: A, cartao: { titulo: "x", subtitulo: "y", imagem: caminho } };
      const aberto = await abrir(cli, args);
      const r = await voltar(cli, "ig_responder_dm", args, aberto, aceitar({ confirmo: true }));
      assert.equal(r.isError, undefined, textoDe(r));
      assert.ok(!JSON.stringify(r).includes("imagem/0") && !JSON.stringify(r).includes(caminho));
      assert.ok(!readFileSync(m.caminhoRegistro, "utf8").includes(caminho));
    });
  });

  describe("A3: ig_previa de publicações (post, carrossel, Reels e story) mostra a legenda e a conta", () => {
    function rotasDePublicacao(): void {
      const g = m.graphFalsa;
      g.rota("GET", `/${CONTA_TESTE.id}/content_publishing_limit`, { corpo: { data: [{ quota_usage: 1, config: { quota_total: 100, quota_duration: 86400 } }] } });
      rotasDeContainer(g, CONTA_TESTE.id);
    }

    it("post com foto do computador: a prévia mostra a foto, a conta e a legenda (cortada em 125 caracteres, com a inteira à mão); a escrita com previa_id abre o formulário enxuto", async () => {
      rotasDePublicacao();
      const foto = await arquivo("post.jpg", jpeg(1080, 1350));
      const legenda = `Legenda do post ${"muito ".repeat(40)}fim`;
      const cli = await cliente();
      const p = await previaDe(cli, "post", { imagem: foto, legenda });
      const html = (await ler(p.url)).corpo.toString("utf8");
      assert.ok(html.includes("@" + CONTA_TESTE.username));
      assert.ok(html.includes('src="imagem/0"'));
      assert.ok(html.includes("Legenda do post muito"));
      assert.ok(html.includes("ver legenda inteira"));
      assert.ok(html.includes(`${legenda}</details>`));
      const aberto = await chamarForm(cli, "ig_publicar_post", { imagem: foto, legenda, previa_id: p.previa_id });
      assert.equal(aberto.resultType, "input_required", textoDe(aberto));
      const f = formularioDe(aberto).message;
      assert.ok(f.startsWith("Publicar foto no feed: post.jpg."), f);
      assert.ok(!f.includes("127.0.0.1") && !f.includes("ucarecd"));
      await voltar(cli, "ig_publicar_post", { imagem: foto, legenda, previa_id: p.previa_id }, aberto, recusarForm());
      await assert.rejects(ler(p.url), "o formulário voltou: a prévia fechou");
    });

    it("carrossel: um slide por item, com a contagem 1/3, e o vídeo só pelo nome", async () => {
      rotasDePublicacao();
      const a = await arquivo("a.jpg", jpeg(1080, 1350));
      const b = await arquivo("b.jpg", jpeg(1080, 1350, 5));
      const cli = await cliente();
      const p = await previaDe(cli, "carrossel", { itens: [{ arquivo: a }, { arquivo: b }, { arquivo: "https://exemplo.com.br/aula.mp4", tipo: "video" }], legenda: "Três de uma vez" });
      const html = (await ler(p.url)).corpo.toString("utf8");
      assert.ok(html.includes("1/3") && html.includes("2/3") && html.includes("3/3"));
      assert.ok(html.includes('src="imagem/0"') && html.includes('src="imagem/1"'));
      assert.ok(html.includes("aula.mp4") || html.includes("exemplo.com.br"), "o vídeo aparece pelo nome");
      assert.ok(html.includes("Três de uma vez"));
    });

    it("story e Reels com endereço: quadro vertical, com a marca do tipo", async () => {
      rotasDePublicacao();
      const cli = await cliente();
      const ps = await previaDe(cli, "story", { midia: "https://exemplo.com.br/story.jpg" });
      const story = (await ler(ps.url)).corpo.toString("utf8");
      assert.ok(story.includes('class="vertical"') && story.includes(">Story<") && story.includes('src="https://exemplo.com.br/story.jpg"'));
      const pr = await previaDe(cli, "reels", { video: "https://exemplo.com.br/reels.mp4", capa: "https://exemplo.com.br/capa.jpg", legenda: "Meu Reels" });
      const reels = (await ler(pr.url)).corpo.toString("utf8");
      assert.ok(reels.includes(">Reels<") && reels.includes("Meu Reels") && reels.includes('src="https://exemplo.com.br/capa.jpg"'));
    });
  });

  describe("A3: o desenho da página (htmlDaPrevia)", () => {
    it("traz conta, cliente e para quem no topo, e escapa o texto de terceiros e do dono", () => {
      const html = htmlDaPrevia({ tipo: "cartao", conta: "@loja", cliente: "Loja da Ana", para: "DM para @ana", itens: [{ titulo: "<b>x</b>", subtitulo: 'a "b" & c', botoes: [{ titulo: "Ir", url: "https://exemplo.com/?a=1&b=2" }] }] }, () => null);
      assert.ok(html.includes("@loja") && html.includes("Loja da Ana") && html.includes("DM para @ana"));
      assert.ok(html.includes("&lt;b&gt;x&lt;/b&gt;") && !html.includes("<b>x</b>"));
      assert.ok(html.includes("a &quot;b&quot; &amp; c"));
      assert.ok(html.includes("sem imagem"));
      assert.ok(html.includes("https://exemplo.com/?a=1&amp;b=2"));
    });
    it("só endereços https viram imagem (nunca javascript: nem data:)", () => {
      const html = htmlDaPrevia({ tipo: "post", conta: "@loja", itens: [{ imagem: { url: "javascript:alert(1)" } }] }, () => null);
      assert.ok(!html.includes("javascript:"));
    });
  });
});
