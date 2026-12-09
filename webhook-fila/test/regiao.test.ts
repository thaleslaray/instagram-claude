// Todo pedido à Meta sai de DENTRO do Durable Object (0.10.1): o Cron e o handler do webhook só o acordam. Sem rede e sem token real.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import worker from "../src/index.ts";
import type { Env } from "../src/tipos.ts";
import { admin, AGORA, assinar, ctxFalso, graphDoAgendamento, graphFalsa, itemDeAgora, montarEnvDeRegras, postar, traceFalso, webhook } from "./ajuda.ts";

type Corpo = Record<string, any>;
const ler = async (r: Response): Promise<Corpo> => (await r.json()) as Corpo;
const LOJA = "17841400000000999";
const TOKEN = "EAAtokenDeTesteMARCADO0123456789abcdefgh";
const H = 60 * 60_000;

/** Marca, a cada pedido à Graph, se ele saiu de dentro de uma chamada ao objeto. Guarda também o que o Worker pediu ao objeto. */
function vigiar(env: Env, graph: { fetchFalso: typeof fetch }) {
  let dentro = 0;
  const pedidos: Array<{ dentro: boolean; url: string }> = [];
  const ao_objeto: string[] = [];
  const get = env.FILA.get.bind(env.FILA);
  env.FILA.get = (id, opcoes) => {
    const o = get(id, opcoes);
    return {
      fetch: async (url, init) => {
        ao_objeto.push(`${init?.method ?? "GET"} ${new URL(url).pathname}`);
        dentro++;
        try {
          return await o.fetch(url, init);
        } finally {
          dentro--;
        }
      },
    };
  };
  // O objeto já tem o env dele: quem vigia é o `fetch` da Graph que o próprio objeto chama.
  return { pedidos, ao_objeto, marcar: (): typeof fetch => ((u: string, i: RequestInit) => (pedidos.push({ dentro: dentro > 0, url: String(u) }), graph.fetchFalso(u, i))) as typeof fetch };
}

describe("pedidos à Meta saem de dentro do objeto", () => {
  it("o `scheduled` só acorda o objeto: nenhum pedido à Graph sai do handler do Cron", async () => {
    const ag = graphDoAgendamento();
    const base = montarEnvDeRegras({ IG_TOKEN: undefined, ESPERAR: async () => {} }, { graph: ag.g });
    const v = vigiar(base.env, ag.g);
    // O objeto de verdade usa o env dele (o mesmo objeto): troca o `fetch` da Graph por um que marca de onde o pedido saiu.
    base.env.FETCH_GRAPH = v.marcar();
    assert.equal((await admin(base.env, "PUT", "/tokens", { tokens: [{ token: TOKEN, contas: [{ id: LOJA, arroba: "loja" }] }] })).status, 200);
    const r = await admin(base.env, "POST", "/agendamentos", { conta: LOJA, quando: new Date(AGORA + 2 * H).toISOString(), fuso: "America/Sao_Paulo", pedido: { tipo: "post", itens: [{ url: "https://exemplo.ucarecd.net/a/foto.jpg", tipo: "IMAGE" }], legenda: "Oi" } });
    assert.equal(r.status, 201);
    v.ao_objeto.length = 0;

    base.relogio.agora = AGORA + 2 * H + 1000;
    await worker.scheduled(null, base.env);

    assert.deepEqual(v.ao_objeto, ["POST /motor/agendamentos/rodar"], "o Worker só acorda o objeto");
    assert.ok(v.pedidos.length > 0, "o post foi publicado, então a Graph foi chamada");
    assert.ok(v.pedidos.every((p) => p.dentro), "todo pedido à Graph saiu de dentro do objeto");
    assert.equal(ag.ctl.publicacoes, 1);
  });

  it("o `scheduled` usa `waitUntil` quando o Worker o entrega, e o trabalho termina", async () => {
    const ag = graphDoAgendamento();
    const m = montarEnvDeRegras({ IG_TOKEN: undefined, ESPERAR: async () => {} }, { graph: ag.g });
    await admin(m.env, "PUT", "/tokens", { tokens: [{ token: TOKEN, contas: [{ id: LOJA, arroba: "loja" }] }] });
    await admin(m.env, "POST", "/agendamentos", { conta: LOJA, quando: new Date(AGORA + 2 * H).toISOString(), fuso: "America/Sao_Paulo", pedido: { tipo: "post", itens: [{ url: "https://exemplo.ucarecd.net/a/foto.jpg", tipo: "IMAGE" }], legenda: "Oi" } });
    m.relogio.agora = AGORA + 2 * H + 1000;
    const { ctx, esperar } = ctxFalso();
    await worker.scheduled(null, m.env, ctx);
    await esperar();
    assert.equal(ag.ctl.publicacoes, 1);
  });

  it("a resposta automática sai de dentro do objeto, e o webhook responde 200 e grava na hora", async () => {
    const g = graphFalsa();
    const m = montarEnvDeRegras({}, { graph: g });
    const v = vigiar(m.env, g);
    m.env.FETCH_GRAPH = v.marcar();
    const nova = await admin(m.env, "POST", "/regras", { nome: "Preço", gatilho: { tipo: "postback", payload: "PRECO" }, acao: { texto: "O preço é R$ 10." } });
    assert.equal(nova.status, 201);
    v.ao_objeto.length = 0;
    const { ctx, esperar } = ctxFalso();

    const resposta = await worker.fetch(new Request("https://webhook.exemplo.workers.dev/webhook", { method: "POST", headers: { "x-hub-signature-256": await assinar(JSON.stringify(webhook(itemDeAgora("postback", "PRECO", "mid.1")))) }, body: JSON.stringify(webhook(itemDeAgora("postback", "PRECO", "mid.1"))) }), m.env, ctx);
    assert.equal(resposta.status, 200);
    assert.equal(v.pedidos.length, 0, "nada saiu antes do 200: o envio vai para o objeto em segundo plano");
    await esperar();

    assert.deepEqual(v.ao_objeto, ["POST /inserir", "POST /motor/processar-eventos"]);
    assert.equal(v.pedidos.length, 1);
    assert.ok(v.pedidos.every((p) => p.dentro));
    assert.match(v.pedidos[0]!.url, /\/messages$/);
  });
});

describe("REGIAO (locationHint)", () => {
  const nomes = (env: Env): Array<string | undefined> => env.DICAS_DE_REGIAO!;

  it("sem REGIAO o `get()` do objeto leva a dica padrão \"sam\" (o Cron não pode decidir onde o objeto nasce)", async () => {
    const m = montarEnvDeRegras({ DICAS_DE_REGIAO: [] });
    await admin(m.env, "GET", "/estado");
    await worker.scheduled(null, m.env);
    assert.ok(nomes(m.env).length >= 2);
    assert.ok(nomes(m.env).every((d) => d === "sam"));
  });

  it("com REGIAO a dica vai no `get()` (admin, webhook e Cron)", async () => {
    const m = montarEnvDeRegras({ REGIAO: " sam ", DICAS_DE_REGIAO: [] });
    await admin(m.env, "GET", "/estado");
    await postar(m.env, webhook(itemDeAgora("postback", "X", "mid.9")));
    await worker.scheduled(null, m.env);
    assert.ok(nomes(m.env).length >= 3);
    assert.ok(nomes(m.env).every((d) => d === "sam"));
  });
});

describe("/estado: onde o objeto está", () => {
  it("traz `regiao_do_objeto` (o colo do trace, feito de dentro do objeto) e a região pedida", async () => {
    const m = montarEnvDeRegras({ FETCH_TRACE: traceFalso("GRU"), REGIAO: "sam" });
    const e = await ler(await admin(m.env, "GET", "/estado"));
    assert.equal(e.regiao_do_objeto, "GRU");
    assert.equal(e.regiao_pedida, "sam");
    assert.equal(e.regiao_do_ultimo_pedido_a_meta, null, "ainda não saiu pedido à Meta deste objeto");
  });

  it("depois de um pedido à Meta, diz a região de onde ele saiu", async () => {
    const m = montarEnvDeRegras({ FETCH_TRACE: traceFalso("GRU") });
    await admin(m.env, "POST", "/regras", { nome: "Preço", gatilho: { tipo: "postback", payload: "PRECO" }, acao: { texto: "Oi" } });
    await postar(m.env, webhook(itemDeAgora("postback", "PRECO", "mid.2")));
    const e = await ler(await admin(m.env, "GET", "/estado"));
    assert.equal(e.regiao_do_ultimo_pedido_a_meta, "GRU");
    assert.match(e.ultimo_pedido_a_meta_em, /^\d{4}-\d{2}-\d{2}T/);
  });

  it("trace que falha (ou sem colo) não derruba o /estado", async () => {
    for (const trace of [(async () => { throw new TypeError("sem rede"); }) as typeof fetch, (async () => new Response("sem colo aqui")) as typeof fetch]) {
      const m = montarEnvDeRegras({ FETCH_TRACE: trace });
      const r = await admin(m.env, "GET", "/estado");
      assert.equal(r.status, 200);
      assert.equal((await ler(r)).regiao_do_objeto, null);
    }
  });
});
