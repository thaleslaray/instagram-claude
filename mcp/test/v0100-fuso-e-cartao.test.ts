// 0.10.0, etapa A (agência): o fuso da máquina, a imagem do computador no cartão de DM e a prévia visual.
// Nada de rede de verdade: Graph falsa, Uploadcare falso, conferência de imagem falsa e navegador falso.

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { comHorasLocais, formatarLocal, formatarLonga, fusoDaMaquina, instanteLocal, lerDataLocal } from "../src/fuso.ts";
import { conectarCliente, montar, type Montagem } from "./ajuda.ts";
import { CONTA_TESTE } from "./graph-falsa.ts";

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
