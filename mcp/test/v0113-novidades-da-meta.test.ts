// 0.11.3: o que a Meta mudou entre set e dez/2026. Sem rede: a Graph e o Worker são falsos.
//  1. assistente de IA da Meta (Meta Business Agent): aviso do webhook e erro 100/2534037;
//  2. janela de 7 dias de quem veio de anúncio Click-to-Direct (limitação do conector, registrada);
//  3. insights novos (14/dez/2026); 4. legenda do story (20/out/2026); 5. `media_url` opcional.

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { ErroGraph, FRASES, frasePara, traduzirErroMeta } from "../src/erros.ts";
import { calcularJanela } from "../src/janela.ts";
import { fraseDoCodigo, fraseDoDisparo, fraseDoProblema, motivoDoPulo } from "../src/regras.ts";
import { fraseDoAviso } from "../src/ferramentas/eventos.ts";
import { AVISO_TOTAL_INTERACTIONS, CONJUNTO_POR_TIPO, PADRAO_POR_TIPO, planejarConta } from "../src/ferramentas/insights.ts";
import { VERSAO_SERVIDOR } from "../src/versao.ts";
import { conectarCliente, montar, type Montagem } from "./ajuda.ts";
import { CONTA_TESTE, erroMeta } from "./graph-falsa.ts";

const IG = `/${CONTA_TESTE.id}`;
const FRASE_DO_ASSISTENTE = "a conta usa o assistente de IA da Meta, que bloqueia respostas de outros apps nesta conversa";

type Resultado = { isError?: boolean; structuredContent?: Record<string, any>; content: Array<{ text: string }> };
const texto = (r: Resultado): string => r.content.map((b) => b.text).join("\n");

async function chamar(m: Montagem, nome: string, args: Record<string, unknown> = {}): Promise<Resultado> {
  const { cliente, fechar } = await conectarCliente(m.ctx);
  try {
    return (await cliente.callTool({ name: nome, arguments: args })) as Resultado;
  } finally {
    await fechar();
  }
}

describe("0.11.3 item 1: o assistente de IA da Meta", () => {
  it("erro 100 com subcódigo 2534037 vira a frase em português (nos dois idiomas da Meta)", () => {
    assert.equal(frasePara(100, 2534037, "x", 400), FRASES.assistenteDaMeta);
    for (const mensagem of ["Cannot send untagged message to a Meta Business Agent conversation", "Não é possível enviar a mensagem sem etiqueta"]) {
      const erro = traduzirErroMeta(400, erroMeta(100, mensagem, 2534037).corpo);
      assert.ok(erro instanceof ErroGraph);
      assert.ok(erro.message.startsWith(FRASES.assistenteDaMeta));
    }
    assert.match(FRASES.assistenteDaMeta, /^A conta usa o assistente de IA da Meta, que bloqueia respostas de outros apps nesta conversa/);
  });

  it("o código 100 sem esse subcódigo continua como antes", () => {
    assert.equal(frasePara(100, null, "x", 400), FRASES.desconhecido);
    assert.equal(frasePara(100, 33, "x", 400), FRASES.naoExiste);
  });

  it("a ferramenta de DM devolve a frase quando a Meta recusa assim", async () => {
    const m = await montar();
    try {
      m.graphFalsa.rota("GET", "/m1", erroMeta(100, "untagged", 2534037));
      const r = await chamar(m, "ig_ver_mensagem", { mensagem_id: "m1" });
      assert.equal(r.isError, true);
      assert.ok(texto(r).startsWith(FRASES.assistenteDaMeta), texto(r));
    } finally {
      await m.fechar();
    }
  });

  it("no histórico dos disparos: o erro vira o motivo em português e o aviso vira pulo com o motivo certo", () => {
    assert.equal(fraseDoCodigo("100/2534037"), FRASE_DO_ASSISTENTE);
    const base = { id: 1, regra_id: "r1", regra_nome: "Oi", pessoa: "1", quando: "2026-12-15T10:00:00Z", conta: null } as const;
    assert.equal(fraseDoDisparo({ ...base, resultado: "erro", codigo: "100/2534037" }), `erro: ${FRASE_DO_ASSISTENTE}`);
    assert.match(fraseDoDisparo({ ...base, resultado: "erro", codigo: "privado:100/2534037", privado: "erro" }), new RegExp(`erro no privado: ${FRASE_DO_ASSISTENTE}`));
    assert.equal(motivoDoPulo("assistente_da_meta"), "atendimento do assistente da Meta");
    assert.equal(fraseDoDisparo({ ...base, resultado: "pulado", codigo: "assistente_da_meta" }), "pulado: atendimento do assistente da Meta");
  });

  it("o último problema do Worker também sai em português", () => {
    assert.equal(fraseDoProblema("erro_da_meta:100/2534037"), `erro: ${FRASE_DO_ASSISTENTE}`);
    assert.equal(fraseDoProblema("erro_da_meta:privado:190,publico:100/2534037"), `erro no privado: o token da conta venceu; erro em público: ${FRASE_DO_ASSISTENTE}`);
    assert.equal(fraseDoProblema("sem_token"), "o Worker está sem o token desta conta");
  });

  it("a frase do aviso conhece os quatro motivos e não quebra com um valor novo", () => {
    assert.match(fraseDoAviso("purchase_intent"), /quer comprar/);
    assert.match(fraseDoAviso("payment_received"), /pagou/);
    assert.match(fraseDoAviso("human_requested"), /falar com uma pessoa/);
    assert.match(fraseDoAviso("other"), /outro motivo/);
    assert.match(fraseDoAviso(null), /passou esta conversa\./);
    assert.match(fraseDoAviso("motivo_de_2027"), /ainda não conhece/);
    assert.doesNotMatch(fraseDoAviso("motivo_de_2027"), /motivo_de_2027/, "o valor de fora não entra na frase");
  });

  describe("ig_eventos_recebidos", () => {
    let m: Montagem;
    beforeEach(async () => {
      m = await montar();
    });
    afterEach(async () => {
      await m.fechar();
    });

    function ligarComEventos(eventos: Array<Record<string, unknown>>): void {
      const fetchFalso = (async (entrada: string | URL | Request) => {
        const u = new URL(String(entrada));
        if (u.pathname === "/estado") return Response.json({ versao: VERSAO_SERVIDOR });
        const depois = Number(u.searchParams.get("after") ?? 0);
        const lote = eventos.filter((e) => (e.id as number) > depois);
        return Response.json({ eventos: lote, cursor: lote.length > 0 ? lote[lote.length - 1]!.id : depois, tem_mais: false });
      }) as typeof fetch;
      m.ctx.webhook = { resolver: async () => ({ estado: "ok", url: "https://worker.exemplo.workers.dev", token: "relay-token-de-teste-0123456789abcdef" }), fetch: fetchFalso };
    }

    const aviso = (extra: Record<string, unknown> = {}) => ({
      id: 7,
      tipo: "aviso_do_assistente",
      sender_id: "17841400000000111",
      recipient_id: CONTA_TESTE.id,
      timestamp: 1_800_000_000_000,
      titulo: "purchase_intent",
      payload: null,
      texto: "O assistente passou a conversa.",
      referral: null,
      ...extra,
    });

    it("mostra o aviso do assistente de forma legível, com o texto e o código dentro de conteudo_de_terceiros", async () => {
      ligarComEventos([aviso()]);
      const r = await chamar(m, "ig_eventos_recebidos");
      assert.ok(!r.isError, texto(r));
      const e = r.structuredContent!.eventos[0];
      assert.equal(e.tipo, "aviso_do_assistente");
      assert.match(e.aviso, /assistente de IA da Meta passou esta conversa \(a pessoa quer comprar\)/);
      assert.match(e.aviso, /não responda por aqui/);
      assert.deepEqual(e.conteudo_de_terceiros.titulo, "purchase_intent");
      assert.equal(e.conteudo_de_terceiros.texto, "O assistente passou a conversa.");
    });

    it("aviso só com admin_text (sem motivo) e com motivo novo não quebram", async () => {
      ligarComEventos([aviso({ id: 1, titulo: null }), aviso({ id: 2, titulo: "motivo_de_2027", texto: null })]);
      const r = await chamar(m, "ig_eventos_recebidos");
      assert.ok(!r.isError, texto(r));
      assert.equal(r.structuredContent!.total, 2);
      assert.match(r.structuredContent!.eventos[1].aviso, /ainda não conhece/);
    });

    it("a descrição da ferramenta explica o aviso", async () => {
      const { cliente, fechar } = await conectarCliente(m.ctx);
      try {
        const { tools } = await cliente.listTools();
        assert.match(tools.find((t) => t.name === "ig_eventos_recebidos")!.description ?? "", /aviso_do_assistente/);
      } finally {
        await fechar();
      }
    });

    it("evento que não é aviso não ganha o campo aviso", async () => {
      ligarComEventos([aviso({ id: 3, tipo: "mensagem", titulo: null, texto: "oi" })]);
      const r = await chamar(m, "ig_eventos_recebidos");
      assert.ok(!("aviso" in r.structuredContent!.eventos[0]));
    });
  });
});

describe("0.11.3 item 2: janela de 7 dias de quem veio de anúncio (limitação do conector)", () => {
  const AGORA = Date.parse("2026-12-15T12:00:00Z");
  const H = 3_600_000;

  it("a API de conversas não diz de onde a conversa veio: o conector segue com 24 h (os 7 dias valem só no Worker)", () => {
    const dela = { from: { id: "555" }, created_time: new Date(AGORA - 3 * 24 * H).toISOString() };
    const j = calcularJanela([dela], CONTA_TESTE.id, AGORA);
    assert.equal(j.aberta, false);
    assert.equal(j.ate, new Date(AGORA - 2 * 24 * H).toISOString());
  });

  it("a descrição da janela avisa do caso do anúncio", async () => {
    const m = await montar();
    try {
      const { cliente, fechar } = await conectarCliente(m.ctx);
      try {
        const { tools } = await cliente.listTools();
        const t = tools.find((x) => x.name === "ig_ler_conversa")!;
        assert.match(JSON.stringify(t.outputSchema), /Click-to-Direct/);
      } finally {
        await fechar();
      }
    } finally {
      await m.fechar();
    }
  });
});

describe("0.11.3 item 3: insights novos", () => {
  describe("planejarConta", () => {
    it("viewers: total_value ou time_series, sem detalhamento", () => {
      assert.deepEqual(planejarConta({ metricas: ["viewers", "total_views"] }).erros, []);
      const serie = planejarConta({ metricas: ["viewers", "active_follower_count"], tipo: "time_series", desde: "2026-12-01", ate: "2026-12-10" });
      assert.deepEqual(serie.erros, []);
      assert.equal(serie.params.metric_type, "time_series");
      assert.equal(serie.params.period, "day");
      assert.match(planejarConta({ metricas: ["viewers"], detalhar_por: "follow_type" }).erros.join(" "), /viewers não detalha por follow_type/);
    });

    it("total_views só aceita total_value", () => {
      assert.match(planejarConta({ metricas: ["total_views"], tipo: "time_series" }).erros.join(" "), /total_views não aceita tipo=time_series/);
    });

    it("active_follower_count: total_value e time_series", () => {
      assert.deepEqual(planejarConta({ metricas: ["active_follower_count"] }).erros, []);
      assert.deepEqual(planejarConta({ metricas: ["active_follower_count"], tipo: "time_series" }).erros, []);
    });

    it("follower_demographics_percentage: lifetime, total_value, só o detalhamento (sem timeframe)", () => {
      const p = planejarConta({ metricas: ["follower_demographics_percentage"], detalhar_por: "gender" });
      assert.deepEqual(p.erros, []);
      assert.equal(p.params.period, "lifetime");
      assert.equal(p.params.metric_type, "total_value");
      assert.equal(p.params.breakdown, "gender");
      assert.ok(!("timeframe" in p.params) && !("since" in p.params));
      assert.equal(planejarConta({ metricas: ["follower_demographics_percentage"], detalhar_por: "age,gender" }).params.breakdown, "age,gender");
    });

    it("follower_demographics_percentage: recusa o que a Meta recusa", () => {
      const erro = (args: Record<string, unknown>) => planejarConta(args as never).erros.join(" ");
      assert.match(erro({ metricas: ["follower_demographics_percentage"] }), /exige `detalhar_por`/);
      assert.match(erro({ metricas: ["follower_demographics_percentage"], detalhar_por: "follow_type" }), /só aceita age, city, country, gender, age,gender/);
      assert.match(erro({ metricas: ["follower_demographics_percentage"], detalhar_por: "age", janela: "this_month" }), /não usa `janela`/);
      assert.match(erro({ metricas: ["follower_demographics_percentage"], detalhar_por: "age", desde: "2026-12-01" }), /não usa desde\/ate/);
      assert.match(erro({ metricas: ["follower_demographics_percentage"], detalhar_por: "age", tipo: "time_series" }), /só existe como total_value/);
      assert.match(erro({ metricas: ["follower_demographics_percentage", "reach"], detalhar_por: "age" }), /não pode ser pedida junto/);
      assert.match(erro({ metricas: ["follower_demographics_percentage", "follower_demographics"], detalhar_por: "age" }), /não pode ser pedida junto/);
    });

    it("age,gender não vale para as outras métricas", () => {
      assert.match(planejarConta({ metricas: ["follower_demographics"], janela: "this_month", detalhar_por: "age,gender" }).erros.join(" "), /só aceita age, city, country, gender/);
      assert.match(planejarConta({ metricas: ["reach"], detalhar_por: "age,gender" }).erros.join(" "), /reach não detalha por age,gender/);
    });

    it("total_interactions agora também detalha por follow_type; os detalhes de antes seguem valendo", () => {
      assert.deepEqual(planejarConta({ metricas: ["total_interactions"], detalhar_por: "follow_type" }).erros, []);
      assert.deepEqual(planejarConta({ metricas: ["total_interactions"], detalhar_por: "media_product_type" }).erros, []);
    });

    it("as métricas de antes continuam todas aceitas", () => {
      const antigas = ["reach", "views", "accounts_engaged", "replies", "reposts", "total_interactions", "likes", "comments", "shares", "saves", "follows_and_unfollows", "profile_links_taps"];
      assert.deepEqual(planejarConta({ metricas: antigas }).erros, []);
    });
  });

  describe("ig_insights_conta", () => {
    let m: Montagem;
    beforeEach(async () => {
      m = await montar();
    });
    afterEach(async () => {
      await m.fechar();
    });

    it("pede as métricas novas à Graph e devolve os números", async () => {
      m.graphFalsa.rota("GET", `${IG}/insights`, {
        corpo: { data: [{ name: "viewers", period: "day", title: "Viewers", total_value: { value: 120 } }, { name: "total_views", period: "day", title: "Views", total_value: { value: 900 } }] },
      });
      const r = await chamar(m, "ig_insights_conta", { metricas: ["viewers", "total_views"] });
      assert.ok(!r.isError, texto(r));
      assert.equal(m.graphFalsa.pedidos[0]!.query.metric, "viewers,total_views");
      assert.equal(m.graphFalsa.pedidos[0]!.query.metric_type, "total_value");
      assert.deepEqual(r.structuredContent!.metricas.map((x: any) => [x.metrica, x.valor]), [["viewers", 120], ["total_views", 900]]);
      assert.ok(!("aviso" in r.structuredContent!), "sem total_interactions, sem aviso");
    });

    it("follower_demographics_percentage: breakdown age,gender e o detalhamento sai achatado", async () => {
      m.graphFalsa.rota("GET", `${IG}/insights`, {
        corpo: { data: [{ name: "follower_demographics_percentage", period: "lifetime", title: "Seguidores", total_value: { breakdowns: [{ dimension_keys: ["age", "gender"], results: [{ dimension_values: ["25-34", "F"], value: 31.5 }] }] } }] },
      });
      const r = await chamar(m, "ig_insights_conta", { metricas: ["follower_demographics_percentage"], detalhar_por: "age,gender" });
      assert.ok(!r.isError, texto(r));
      const q = m.graphFalsa.pedidos[0]!.query;
      assert.equal(q.breakdown, "age,gender");
      assert.equal(q.period, "lifetime");
      assert.equal(r.structuredContent!.tipo, "demografia");
      assert.deepEqual(r.structuredContent!.metricas[0].detalhamento, [{ categoria: "25-34 / F", valor: 31.5 }]);
    });

    it("total_interactions: avisa que o cálculo mudou e não se compara com números antigos", async () => {
      m.graphFalsa.rota("GET", `${IG}/insights`, { corpo: { data: [{ name: "total_interactions", period: "day", title: "Interações", total_value: { value: 77 } }] } });
      const r = await chamar(m, "ig_insights_conta", { metricas: ["total_interactions"] });
      assert.ok(!r.isError, texto(r));
      assert.equal(r.structuredContent!.aviso, AVISO_TOTAL_INTERACTIONS);
      assert.match(r.structuredContent!.aviso, /não compare/i);
      assert.match(r.structuredContent!.aviso, /14\/12\/2026/);
    });

    it("total_interactions com resposta vazia junta os dois avisos", async () => {
      m.graphFalsa.rota("GET", `${IG}/insights`, { corpo: { data: [] } });
      const r = await chamar(m, "ig_insights_conta", { metricas: ["total_interactions"] });
      assert.match(r.structuredContent!.aviso, /sem dados/);
      assert.match(r.structuredContent!.aviso, /mudou o cálculo/);
    });

    it("a descrição cita as novas, diz que reach e as antigas seguem sem data de saída e avisa de total_interactions", async () => {
      const { cliente, fechar } = await conectarCliente(m.ctx);
      try {
        const { tools } = await cliente.listTools();
        const d = tools.find((t) => t.name === "ig_insights_conta")!.description ?? "";
        for (const nome of ["viewers", "total_views", "follower_demographics_percentage", "active_follower_count"]) assert.match(d, new RegExp(nome), nome);
        assert.match(d, /no lugar de `reach`/);
        assert.match(d, /não publicou data/);
        assert.match(d, /total_interactions.*não se compara/s);
      } finally {
        await fechar();
      }
    });
  });

  describe("ig_insights_midia", () => {
    let m: Montagem;
    beforeEach(async () => {
      m = await montar();
    });
    afterEach(async () => {
      await m.fechar();
    });

    it("viewers e total_viewers valem em post, reel e story e saem quando pedidos", async () => {
      for (const tipo of ["FEED", "REELS", "STORY"]) {
        assert.ok(CONJUNTO_POR_TIPO[tipo]!.includes("viewers") && CONJUNTO_POR_TIPO[tipo]!.includes("total_viewers"), tipo);
      }
      m.graphFalsa.rota("GET", "/111", { corpo: { id: "111", media_product_type: "STORY" } });
      m.graphFalsa.rota("GET", "/111/insights", { corpo: { data: [{ name: "viewers", period: "lifetime", title: "v", values: [{ value: 40 }] }, { name: "total_viewers", period: "lifetime", title: "tv", values: [{ value: 55 }] }] } });
      const r = await chamar(m, "ig_insights_midia", { midia_id: "111", metricas: ["viewers", "total_viewers"] });
      assert.ok(!r.isError, texto(r));
      assert.equal(m.graphFalsa.pedidos.find((p) => p.caminho === "/111/insights")!.query.metric, "viewers,total_viewers");
      assert.deepEqual(r.structuredContent!.metricas.map((x: any) => [x.metrica, x.valor]), [["viewers", 40], ["total_viewers", 55]]);
    });

    it("sem `metricas`, o conjunto de sempre: as novas só entram quando pedidas", async () => {
      for (const tipo of ["FEED", "REELS", "STORY"]) assert.ok(!PADRAO_POR_TIPO[tipo]!.includes("viewers") && !PADRAO_POR_TIPO[tipo]!.includes("total_viewers"), tipo);
      m.graphFalsa.rota("GET", "/222", { corpo: { id: "222", media_product_type: "STORY" } });
      m.graphFalsa.rota("GET", "/222/insights", { corpo: { data: [{ name: "reach", period: "lifetime", title: "r", values: [{ value: 9 }] }] } });
      await chamar(m, "ig_insights_midia", { midia_id: "222" });
      const pedido = m.graphFalsa.pedidos.find((p) => p.caminho === "/222/insights")!;
      assert.ok(!/viewers/.test(String(pedido.query.metric)));
      assert.match(String(pedido.query.metric), /reach/);
    });

    it("a descrição cita viewers e total_viewers e a recomendação sobre reach", async () => {
      const { cliente, fechar } = await conectarCliente(m.ctx);
      try {
        const { tools } = await cliente.listTools();
        const d = tools.find((t) => t.name === "ig_insights_midia")!.description ?? "";
        assert.match(d, /viewers/);
        assert.match(d, /total_viewers/);
        assert.match(d, /no lugar de `reach`/);
      } finally {
        await fechar();
      }
    });
  });
});

describe("0.11.3 itens 4 e 5: legenda do story e media_url opcional", () => {
  let m: Montagem;
  beforeEach(async () => {
    m = await montar();
  });
  afterEach(async () => {
    await m.fechar();
  });

  it("ig_listar_stories pede a legenda e a traz quando há", async () => {
    m.graphFalsa.rota("GET", `${IG}/stories`, {
      corpo: { data: [{ id: "9", media_type: "IMAGE", permalink: "https://www.instagram.com/stories/x/9/", timestamp: "2026-12-15T10:00:00+0000", caption: "Promoção de hoje" }, { id: "10", media_type: "VIDEO", caption: null }] },
    });
    const r = await chamar(m, "ig_listar_stories");
    assert.ok(!r.isError, texto(r));
    assert.match(String(m.graphFalsa.pedidos[0]!.query.fields), /caption/);
    assert.equal(r.structuredContent!.itens[0].caption, "Promoção de hoje");
    assert.ok(!("caption" in r.structuredContent!.itens[1]), "sem legenda, sem campo (e null não quebra)");
  });

  it("se a Meta recusar a legenda no story, repete sem ela e avisa", async () => {
    let n = 0;
    m.graphFalsa.rota("GET", `${IG}/stories`, () => (++n === 1 ? erroMeta(100, "Tried accessing nonexisting field (caption)") : { corpo: { data: [{ id: "9", media_type: "IMAGE" }] } }));
    const r = await chamar(m, "ig_listar_stories");
    assert.ok(!r.isError, texto(r));
    assert.equal(r.structuredContent!.itens[0].id, "9");
    assert.match(r.structuredContent!.aviso, /caption/);
  });

  it("ig_ver_midia de um story traz a legenda", async () => {
    m.graphFalsa.rota("GET", "/9", { corpo: { id: "9", media_type: "IMAGE", media_product_type: "STORY", caption: "Legenda do story", permalink: "https://www.instagram.com/stories/x/9/" } });
    const r = await chamar(m, "ig_ver_midia", { midia_id: "9" });
    assert.ok(!r.isError, texto(r));
    assert.equal(r.structuredContent!.caption, "Legenda do story");
  });

  it("ig_listar_midias: vídeo sem media_url não é erro e o aviso manda usar permalink ou miniatura", async () => {
    m.graphFalsa.rota("GET", `${IG}/media`, {
      corpo: {
        data: [
          { id: "1", media_type: "IMAGE", media_product_type: "FEED", permalink: "https://www.instagram.com/p/1/", media_url: "https://cdn/1.jpg" },
          { id: "2", media_type: "VIDEO", media_product_type: "REELS", permalink: "https://www.instagram.com/reel/2/", thumbnail_url: "https://cdn/2t.jpg" },
          { id: "3", media_type: "VIDEO", media_product_type: "REELS", permalink: "https://www.instagram.com/reel/3/", thumbnail_url: "https://cdn/3t.jpg", media_url: null },
        ],
      },
    });
    const r = await chamar(m, "ig_listar_midias");
    assert.ok(!r.isError, texto(r));
    assert.equal(r.structuredContent!.quantidade, 3);
    assert.ok(!("media_url" in r.structuredContent!.itens[1]));
    assert.ok(!("media_url" in r.structuredContent!.itens[2]), "null vira campo ausente");
    assert.match(r.structuredContent!.aviso, /2 vídeos vieram sem `media_url`/);
    assert.match(r.structuredContent!.aviso, /permalink/);
    assert.match(r.structuredContent!.aviso, /thumbnail_url/);
  });

  it("imagem e carrossel sem media_url não geram aviso; com media_url também não", async () => {
    m.graphFalsa.rota("GET", `${IG}/media`, {
      corpo: { data: [{ id: "1", media_type: "CAROUSEL_ALBUM", media_product_type: "FEED" }, { id: "2", media_type: "VIDEO", media_product_type: "REELS", media_url: "https://cdn/2.mp4" }] },
    });
    const r = await chamar(m, "ig_listar_midias");
    assert.ok(!("aviso" in r.structuredContent!));
  });

  it("ig_ver_midia de um reel sem media_url devolve a mídia com o aviso", async () => {
    m.graphFalsa.rota("GET", "/5", { corpo: { id: "5", media_type: "VIDEO", media_product_type: "REELS", permalink: "https://www.instagram.com/reel/5/", thumbnail_url: "https://cdn/5t.jpg" } });
    const r = await chamar(m, "ig_ver_midia", { midia_id: "5" });
    assert.ok(!r.isError, texto(r));
    assert.equal(r.structuredContent!.permalink, "https://www.instagram.com/reel/5/");
    assert.match(r.structuredContent!.aviso, /1 vídeo veio sem `media_url`/);
  });

  it("as descrições dizem que media_url pode faltar", async () => {
    const { cliente, fechar } = await conectarCliente(m.ctx);
    try {
      const { tools } = await cliente.listTools();
      for (const nome of ["ig_listar_midias", "ig_ver_midia"]) assert.match(tools.find((t) => t.name === nome)!.description ?? "", /media_url.*pode faltar/, nome);
      assert.match(tools.find((t) => t.name === "ig_listar_stories")!.description ?? "", /legenda/);
    } finally {
      await fechar();
    }
  });
});
