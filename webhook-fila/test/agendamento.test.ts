// Agendamento de posts (0.10.0, etapa C2): o Worker de verdade, com o Durable Object sobre SQLite em memória, o relógio na mão do teste
// e uma Graph falsa que fala o jeito da Meta (container, status, publicar). Sem rede e sem token real.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { beforeEach, describe, it } from "node:test";
import worker from "../src/index.ts";
import { horaNoFuso } from "../src/publicador.ts";
import { admin, AGORA, graphFalsa, montarEnvDeRegras, TOKEN_DO_SEGREDO, type ChamadaDaGraph } from "./ajuda.ts";

type Corpo = Record<string, any>;
const ler = async (r: Response): Promise<Corpo> => (await r.json()) as Corpo;

const LOJA = "17841400000000111";
const FILIAL = "17841400000000222";
const ESTUDIO = "17841400000000333";
const TOKEN_1 = "EAAtokenUmDeTesteMARCADO0123456789abcdef"; // LOJA e FILIAL
const TOKEN_2 = "EAAtokenDoisDeTesteMARCADO0123456789abcde"; // ESTUDIO
const MIN = 60_000;
const H = 60 * MIN;
const FUSO = "America/Sao_Paulo";
const FOTO = "https://exemplo.ucarecd.net/aaaa-bbbb/foto.jpg";
const FOTO2 = "https://exemplo.ucarecd.net/cccc-dddd/foto.jpg";
const VIDEO = "https://exemplo.ucarecd.net/eeee-ffff/video.mp4";

const TOKENS = {
  tokens: [
    { token: TOKEN_1, contas: [{ id: LOJA, arroba: "lojadaana" }, { id: FILIAL, arroba: "filial_sul" }] },
    { token: TOKEN_2, contas: [{ id: ESTUDIO, arroba: "estudio_mia" }] },
  ],
};

/** A Graph falsa do agendamento: cria containers, responde o status de cada um e publica. `ctl` muda o que ela responde. */
function graphDoAgendamento() {
  const ctl = {
    containers: 0,
    publicacoes: 0,
    /** O status de cada container (padrão: FINISHED). */
    status: new Map<string, { status_code: string; status?: unknown }>(),
    statusPadrao: { status_code: "FINISHED" } as { status_code: string; status?: unknown },
    cota: 0,
    cotaTotal: 100,
    permalink: "https://www.instagram.com/p/ABC123/",
    /** Sobrescreve a resposta de uma rota (retorna undefined para seguir o padrão). */
    forcar: (_c: ChamadaDaGraph, _rota: string): Response | Promise<Response> | undefined => undefined,
  };
  const g = graphFalsa({
    responder: (c) => {
      const u = new URL(c.url);
      const [, , alvo, resto] = u.pathname.split("/");
      const rota = resto ?? `#${alvo}`;
      const forcada = ctl.forcar(c, rota);
      if (forcada) return forcada;
      if (c.metodo === "POST" && rota === "media") return Response.json({ id: `cont-${++ctl.containers}` });
      if (c.metodo === "POST" && rota === "media_publish") return Response.json({ id: `midia-${++ctl.publicacoes}` });
      if (c.metodo === "GET" && rota === "content_publishing_limit") return Response.json({ data: [{ quota_usage: ctl.cota, config: { quota_total: ctl.cotaTotal, quota_duration: 86400 } }] });
      if (c.metodo === "GET" && u.searchParams.get("fields") === "permalink") return Response.json({ permalink: ctl.permalink });
      if (c.metodo === "GET" && u.searchParams.get("fields") === "status_code,status") return Response.json(ctl.status.get(alvo!) ?? ctl.statusPadrao);
      return Response.json({ error: { message: "rota desconhecida do teste", code: 100 } }, { status: 400 });
    },
  });
  /** As chamadas que mexem: criar container e publicar. */
  const escritas = () => g.chamadas.filter((c) => c.metodo === "POST").map((c) => `${new URL(c.url).pathname.split("/").slice(2).join("/")}`);
  return { g, ctl, escritas };
}

type Montagem = ReturnType<typeof montarEnvDeRegras> & { graphDoAg: ReturnType<typeof graphDoAgendamento> };

function montarAgendamento(extra: Parameters<typeof montarEnvDeRegras>[0] = {}): Montagem {
  const graphDoAg = graphDoAgendamento();
  const m = montarEnvDeRegras({ IG_TOKEN: undefined, ESPERAR: async () => {}, ...extra }, { graph: graphDoAg.g });
  return Object.assign(m, { graphDoAg });
}

const ligar = async (m: Montagem, corpo: Corpo = TOKENS): Promise<void> => {
  const r = await admin(m.env, "PUT", "/tokens", corpo);
  assert.equal(r.status, 200, JSON.stringify(await r.clone().json()));
};
const iso = (ms: number): string => new Date(ms).toISOString();
const pedidoDePost = (extra: Corpo = {}): Corpo => ({ tipo: "post", itens: [{ url: FOTO, tipo: "IMAGE" }], legenda: "Olá, mundo", ...extra });

async function agendar(m: Montagem, extra: { conta?: string; quando?: number; pedido?: Corpo } = {}): Promise<Corpo> {
  const r = await admin(m.env, "POST", "/agendamentos", { conta: extra.conta ?? LOJA, quando: iso(extra.quando ?? AGORA + 2 * H), fuso: FUSO, pedido: extra.pedido ?? pedidoDePost() });
  assert.equal(r.status, 201, JSON.stringify(await r.clone().json()));
  return ((await ler(r)) as { agendamento: Corpo }).agendamento;
}
const ver = async (m: Montagem, id: string): Promise<Corpo> => ((await ler(await admin(m.env, "GET", `/agendamentos/${id}`))) as { agendamento: Corpo }).agendamento;
const rodada = (m: Montagem): Promise<void> => worker.scheduled(null, m.env);
const irPara = (m: Montagem, ms: number): void => {
  m.relogio.agora = ms;
};
const semSegredo = (valor: unknown): void => {
  const t = typeof valor === "string" ? valor : JSON.stringify(valor);
  for (const s of [TOKEN_1, TOKEN_2, TOKEN_DO_SEGREDO]) assert.ok(!t.includes(s), "um token apareceu");
};

describe("as rotas /agendamentos", () => {
  let m: Montagem;
  beforeEach(async () => {
    m = montarAgendamento();
    await ligar(m);
  });

  it("cria, guarda o horário em UTC com o fuso de quem agendou e lista; o @ vem do Worker", async () => {
    const a = await agendar(m, { quando: Date.parse("2027-01-15T22:00:00-03:00") });
    assert.equal(a.quando, "2027-01-16T01:00:00.000Z");
    assert.equal(a.fuso, FUSO);
    assert.equal(a.estado, "agendado");
    assert.equal(a.arroba, "lojadaana");
    assert.equal(a.tipo, "post");
    assert.equal(a.itens, 1);
    assert.equal(a.tentativas, 0);
    const { agendamentos, total } = await ler(await admin(m.env, "GET", "/agendamentos"));
    assert.equal(total, 1);
    assert.equal(agendamentos[0].id, a.id);
    assert.ok(!JSON.stringify(agendamentos).includes("ucarecd.net"), "a lista não traz o endereço das mídias");
    // O horário fica em UTC no banco, em milissegundos.
    assert.equal(m.sql.exec("SELECT quando FROM agendamentos").toArray()[0]!.quando, Date.parse("2027-01-16T01:00:00Z"));
  });

  it("filtra por conta e por estado; ativos primeiro, do mais próximo ao mais distante", async () => {
    await agendar(m, { conta: LOJA, quando: AGORA + 5 * H });
    await agendar(m, { conta: ESTUDIO, quando: AGORA + 1 * H });
    await agendar(m, { conta: LOJA, quando: AGORA + 2 * H });
    const todos = (await ler(await admin(m.env, "GET", "/agendamentos"))).agendamentos as Corpo[];
    assert.deepEqual(todos.map((a) => a.conta), [ESTUDIO, LOJA, LOJA]);
    assert.deepEqual((await ler(await admin(m.env, "GET", `/agendamentos?conta=${LOJA}`))).agendamentos.map((a: Corpo) => a.conta), [LOJA, LOJA]);
    assert.equal((await ler(await admin(m.env, "GET", "/agendamentos?estado=publicado"))).total, 0);
    assert.equal((await admin(m.env, "GET", "/agendamentos?estado=qualquer")).status, 400);
    assert.equal((await admin(m.env, "GET", "/agendamentos?conta=abc")).status, 400);
  });

  it("recusa o que não serve, com frase em português e sem guardar nada", async () => {
    const base = { conta: LOJA, quando: iso(AGORA + 2 * H), fuso: FUSO, pedido: pedidoDePost() };
    const ruins: Array<[Corpo | string, number, RegExp]> = [
      ["isto não é json", 400, /não é um JSON válido/],
      [{ ...base, extra: 1 }, 400, /Mande \{"conta"/],
      [{ ...base, conta: "abc" }, 400, /ID numérico/],
      [{ ...base, conta: "17841400000009999" }, 409, /não está no Worker/],
      [{ ...base, quando: "ontem" }, 400, /data com hora e fuso/],
      [{ ...base, quando: iso(AGORA - MIN) }, 400, /já passou/],
      [{ ...base, quando: iso(AGORA + 400 * 24 * H) }, 400, /mais de um ano/],
      [{ ...base, fuso: "Marte/Olimpo" }, 400, /fuso válido/],
      [{ ...base, pedido: { ...pedidoDePost(), tipo: "vídeo" } }, 400, /`tipo` é post/],
      [{ ...base, pedido: { ...pedidoDePost(), itens: [{ url: "http://x.com/a.jpg", tipo: "IMAGE" }] } }, 400, /só aceito endereço https/],
      [{ ...base, pedido: { ...pedidoDePost(), itens: [] } }, 400, /um item só/],
      [{ ...base, pedido: { tipo: "carrossel", itens: [{ url: FOTO, tipo: "IMAGE" }] } }, 400, /2 a 20 itens/],
      [{ ...base, pedido: { ...pedidoDePost(), legenda: "x".repeat(2201) } }, 400, /2200 caracteres/],
      [{ ...base, pedido: { tipo: "story", itens: [{ url: FOTO, tipo: "IMAGE" }], legenda: "oi" } }, 400, /Story não tem legenda/],
      [{ ...base, pedido: { ...pedidoDePost(), capa_ms: 100 } }, 400, /só valem para Reels/],
      [{ ...base, pedido: { ...pedidoDePost(), campo_novo: true } }, 400, /Campo desconhecido/],
      [{ ...base, pedido: { ...pedidoDePost(), complemento: { tipo: "enquete", opcoes: ["só uma"] } } }, 400, /2 a 4 opções/],
    ];
    for (const [corpo, status, frase] of ruins) {
      const r = await admin(m.env, "POST", "/agendamentos", corpo);
      assert.equal(r.status, status, JSON.stringify(corpo));
      assert.match((await ler(r)).erro, frase);
    }
    assert.equal(m.sql.exec("SELECT COUNT(*) AS n FROM agendamentos").toArray()[0]!.n, 0);
  });

  it("precisa do ADMIN_SECRET e da assinatura para escrever; ler só pede o Bearer", async () => {
    const sem = montarAgendamento({ ADMIN_SECRET: undefined });
    assert.equal((await admin(sem.env, "POST", "/agendamentos", {}, { segredo: null })).status, 503);
    assert.equal((await admin(sem.env, "GET", "/agendamentos", undefined, { segredo: null })).status, 200);
    assert.equal((await admin(m.env, "POST", "/agendamentos", {}, { assinatura: "0".repeat(64) })).status, 401);
    assert.equal((await admin(m.env, "GET", "/agendamentos", undefined, { bearer: "errado" })).status, 401);
  });

  it("um Worker de token único (sem contas) aceita agendar: o token único responde por qualquer conta", async () => {
    const unico = montarAgendamento({ IG_TOKEN: TOKEN_DO_SEGREDO });
    const a = await agendar(unico, { conta: LOJA });
    assert.equal(a.conta, LOJA);
  });

  it("reagendar muda o horário e a legenda; falhou volta a agendado; quem está sendo publicado não muda", async () => {
    const a = await agendar(m, { quando: AGORA + 2 * H });
    const r = await admin(m.env, "PUT", `/agendamentos/${a.id}`, { quando: iso(AGORA + 3 * H), legenda: "Legenda nova" });
    assert.equal(r.status, 200);
    const nova = (await ler(r)).agendamento;
    assert.equal(nova.quando, iso(AGORA + 3 * H));
    assert.equal(nova.legenda, "Legenda nova");
    // legenda vazia tira a legenda
    assert.equal(((await ler(await admin(m.env, "PUT", `/agendamentos/${a.id}`, { legenda: "  " }))).agendamento as Corpo).legenda, null);
    // passado e fuso ruim
    assert.match((await ler(await admin(m.env, "PUT", `/agendamentos/${a.id}`, { quando: iso(AGORA - MIN) }))).erro, /já passou/);
    assert.match((await ler(await admin(m.env, "PUT", `/agendamentos/${a.id}`, { fuso: "Marte/Olimpo" }))).erro, /fuso válido/);
    assert.match((await ler(await admin(m.env, "PUT", `/agendamentos/${a.id}`, {}))).erro, /Mande `quando`/);
    assert.equal((await admin(m.env, "PUT", "/agendamentos/naoexiste", { legenda: "x" })).status, 404);
    // falhou: precisa de horário novo e volta zerado
    m.sql.exec("UPDATE agendamentos SET estado = 'falhou', motivo = 'x', tentativas = 3 WHERE id = ?", a.id);
    assert.match((await ler(await admin(m.env, "PUT", `/agendamentos/${a.id}`, { legenda: "só legenda" }))).erro, /novo horário/);
    const revivido = (await ler(await admin(m.env, "PUT", `/agendamentos/${a.id}`, { quando: iso(AGORA + 4 * H) }))).agendamento;
    assert.deepEqual([revivido.estado, revivido.tentativas, revivido.motivo], ["agendado", 0, undefined]);
    // sendo publicado
    m.sql.exec("UPDATE agendamentos SET estado = 'processando' WHERE id = ?", a.id);
    const ocupado = await admin(m.env, "PUT", `/agendamentos/${a.id}`, { legenda: "x" });
    assert.equal(ocupado.status, 409);
    assert.match((await ler(ocupado)).erro, /sendo publicado agora/);
  });

  it("cancelar tira da lista; publicado e em publicação não cancelam", async () => {
    const a = await agendar(m);
    const b = await agendar(m);
    const c = await agendar(m);
    assert.deepEqual(await ler(await admin(m.env, "DELETE", `/agendamentos/${a.id}`)), { cancelado: true, id: a.id });
    assert.equal((await admin(m.env, "GET", `/agendamentos/${a.id}`)).status, 404);
    assert.equal((await admin(m.env, "DELETE", `/agendamentos/${a.id}`)).status, 404);
    m.sql.exec("UPDATE agendamentos SET estado = 'publicado' WHERE id = ?", b.id);
    const jaSaiu = await admin(m.env, "DELETE", `/agendamentos/${b.id}`);
    assert.equal(jaSaiu.status, 409);
    assert.match((await ler(jaSaiu)).erro, /já foi publicado/);
    m.sql.exec("UPDATE agendamentos SET estado = 'processando', fase = 'publicando' WHERE id = ?", c.id);
    assert.equal((await admin(m.env, "DELETE", `/agendamentos/${c.id}`)).status, 409);
  });

  it("até 300 agendados ativos", async () => {
    const corpo = { conta: LOJA, quando: iso(AGORA + H), fuso: FUSO, pedido: pedidoDePost() };
    for (let i = 0; i < 300; i++) m.sql.exec("INSERT INTO agendamentos(id, conta_id, tipo, pedido, quando, fuso, estado, proxima_em, criado_em, atualizado_em) VALUES (?, ?, 'post', ?, ?, ?, 'agendado', ?, ?, ?)", `x${i}`, LOJA, JSON.stringify(pedidoDePost()), AGORA + H, FUSO, AGORA + H, AGORA, AGORA);
    const r = await admin(m.env, "POST", "/agendamentos", corpo);
    assert.equal(r.status, 409);
    assert.match((await ler(r)).erro, /300 posts agendados/);
  });
});

describe("o Cron: publica na hora", () => {
  let m: Montagem;
  beforeEach(async () => {
    m = montarAgendamento();
    await ligar(m);
  });

  it("o Worker agenda o disparo a cada minuto (wrangler.jsonc)", () => {
    const wrangler = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8");
    assert.match(wrangler, /"crons":\s*\[\s*"\* \* \* \* \*"\s*\]/);
  });

  it("antes da hora, não faz nada e nem chama a Graph", async () => {
    await agendar(m, { quando: AGORA + 2 * H });
    irPara(m, AGORA + 2 * H - MIN);
    await rodada(m);
    assert.equal(m.graph.chamadas.length, 0);
  });

  it("post: cria o container, espera ficar pronto, publica com o token da conta; guarda o link; a lista mostra publicado", async () => {
    const a = await agendar(m, { conta: ESTUDIO, quando: AGORA + 2 * H, pedido: pedidoDePost({ itens: [{ url: FOTO, tipo: "IMAGE", alt: "Uma foto" }], marcacoes: [{ usuario: "fulano", x: 0.1, y: 0.2 }], local_id: "123", colaboradores: ["colega"], feito_com_ia: true }) });
    irPara(m, AGORA + 2 * H + 20_000);
    await rodada(m);
    const chamadas = m.graph.chamadas;
    const criar = chamadas.find((c) => c.metodo === "POST" && c.url.endsWith(`/${ESTUDIO}/media`))!;
    assert.equal(criar.autorizacao, `Bearer ${TOKEN_2}`, "o token do estúdio, não o da loja");
    assert.deepEqual(criar.corpo, {
      image_url: FOTO,
      caption: "Olá, mundo",
      alt_text: "Uma foto",
      user_tags: [{ username: "fulano", x: 0.1, y: 0.2 }],
      location_id: "123",
      collaborators: ["colega"],
      is_ai_generated: true,
    });
    assert.ok(chamadas.some((c) => c.metodo === "GET" && c.url.includes("/cont-1?") && c.url.includes("status_code")));
    const publicar = chamadas.find((c) => c.url.endsWith(`/${ESTUDIO}/media_publish`))!;
    assert.deepEqual(publicar.corpo, { creation_id: "cont-1" });
    assert.equal(publicar.url, `https://graph.facebook.com/v27.0/${ESTUDIO}/media_publish`);
    const depois = await ver(m, a.id);
    assert.equal(depois.estado, "publicado");
    assert.equal(depois.midia_id, "midia-1");
    assert.equal(depois.permalink, "https://www.instagram.com/p/ABC123/");
    assert.equal(depois.publicado_em, iso(AGORA + 2 * H + 20_000));
    assert.equal(depois.motivo, undefined);
    semSegredo(depois);
  });

  it("não publica duas vezes: a rodada seguinte não repete um post publicado", async () => {
    await agendar(m);
    irPara(m, AGORA + 2 * H);
    await rodada(m);
    await rodada(m);
    irPara(m, AGORA + 3 * H);
    await rodada(m);
    assert.equal(m.graphDoAg.ctl.publicacoes, 1);
    assert.equal(m.graphDoAg.ctl.containers, 1);
  });

  it("carrossel: cria os filhos, espera, cria o pai com a legenda e o complemento no pai, e publica o pai", async () => {
    await agendar(m, {
      pedido: { tipo: "carrossel", itens: [{ url: FOTO, tipo: "IMAGE", alt: "A" }, { url: VIDEO, tipo: "VIDEO" }, { url: FOTO2, tipo: "IMAGE" }], legenda: "Qual?", complemento: { tipo: "enquete", opcoes: ["Sim", "Não"], duracao_estendida: true } },
    });
    irPara(m, AGORA + 2 * H);
    await rodada(m);
    const posts = m.graph.chamadas.filter((c) => c.metodo === "POST" && c.url.endsWith("/media"));
    assert.equal(posts.length, 4);
    assert.deepEqual(posts[0]!.corpo, { image_url: FOTO, is_carousel_item: true, alt_text: "A" });
    assert.deepEqual(posts[1]!.corpo, { media_type: "VIDEO", video_url: VIDEO, is_carousel_item: true });
    assert.deepEqual(posts[2]!.corpo, { image_url: FOTO2, is_carousel_item: true });
    assert.deepEqual(posts[3]!.corpo, {
      media_type: "CAROUSEL",
      children: ["cont-1", "cont-2", "cont-3"],
      caption: "Qual?",
      poll_attachment: { option_a: "Sim", option_b: "Não" },
      is_poll_duration_extended: true,
    });
    for (const f of posts.slice(0, 3)) assert.ok(!("poll_attachment" in f.corpo), "o complemento nunca vai nos filhos");
    assert.deepEqual(m.graph.chamadas.find((c) => c.url.endsWith("/media_publish"))!.corpo, { creation_id: "cont-4" });
    assert.equal((await ler(await admin(m.env, "GET", "/agendamentos"))).agendamentos[0].estado, "publicado");
  });

  it("carrossel com vídeo: espera os filhos nas rodadas seguintes, sem criar de novo", async () => {
    const a = await agendar(m, { pedido: { tipo: "carrossel", itens: [{ url: FOTO, tipo: "IMAGE" }, { url: VIDEO, tipo: "VIDEO" }] } });
    m.graphDoAg.ctl.status.set("cont-2", { status_code: "IN_PROGRESS" });
    irPara(m, AGORA + 2 * H);
    await rodada(m);
    assert.equal((await ver(m, a.id)).estado, "processando");
    assert.equal(m.graphDoAg.ctl.containers, 2, "os dois filhos, e o pai ainda não");
    irPara(m, AGORA + 2 * H + MIN);
    await rodada(m);
    assert.equal(m.graphDoAg.ctl.containers, 2);
    m.graphDoAg.ctl.status.set("cont-2", { status_code: "FINISHED" });
    irPara(m, AGORA + 2 * H + 2 * MIN);
    await rodada(m);
    assert.equal((await ver(m, a.id)).estado, "publicado");
    assert.equal(m.graphDoAg.ctl.containers, 3);
    assert.equal(m.graphDoAg.ctl.publicacoes, 1);
  });

  it("Reels: vídeo leva minutos; o Worker guarda o estado, confere nas rodadas seguintes e só então publica (um container só)", async () => {
    const a = await agendar(m, { pedido: { tipo: "reels", itens: [{ url: VIDEO, tipo: "VIDEO" }], legenda: "Novo reels", capa_ms: 1500, mostrar_no_feed: false, nome_do_audio: "Som original" } });
    m.graphDoAg.ctl.status.set("cont-1", { status_code: "IN_PROGRESS" });
    irPara(m, AGORA + 2 * H);
    await rodada(m);
    const criar = m.graph.chamadas.find((c) => c.url.endsWith("/media"))!;
    assert.deepEqual(criar.corpo, { media_type: "REELS", video_url: VIDEO, share_to_feed: false, caption: "Novo reels", thumb_offset: 1500, audio_name: "Som original" });
    assert.equal((await ver(m, a.id)).estado, "processando");
    assert.equal(m.graphDoAg.ctl.publicacoes, 0);
    // a rodada do minuto seguinte (ainda dentro dos 30 s de espera: nada acontece; depois dela, confere)
    irPara(m, AGORA + 2 * H + 10_000);
    await rodada(m);
    assert.equal(m.graph.chamadas.filter((c) => c.metodo === "GET" && c.url.includes("status_code")).length, 1, "ainda não venceu a espera de 30 s");
    irPara(m, AGORA + 2 * H + MIN);
    await rodada(m);
    assert.equal((await ver(m, a.id)).estado, "processando");
    m.graphDoAg.ctl.status.set("cont-1", { status_code: "FINISHED" });
    irPara(m, AGORA + 2 * H + 2 * MIN);
    await rodada(m);
    const fim = await ver(m, a.id);
    assert.equal(fim.estado, "publicado");
    assert.equal(m.graphDoAg.ctl.containers, 1);
    assert.equal(m.graphDoAg.ctl.publicacoes, 1);
  });

  it("story de foto sai na hora, sem legenda; Reels com capa por endereço", async () => {
    await agendar(m, { pedido: { tipo: "story", itens: [{ url: FOTO, tipo: "IMAGE" }], marcacoes: [{ usuario: "fulano", x: 0.5, y: 0.5 }] } });
    await agendar(m, { pedido: { tipo: "reels", itens: [{ url: VIDEO, tipo: "VIDEO" }], capa_url: FOTO2 } });
    irPara(m, AGORA + 2 * H);
    await rodada(m);
    const criados = m.graph.chamadas.filter((c) => c.metodo === "POST" && c.url.endsWith("/media")).map((c) => c.corpo);
    assert.deepEqual(criados[0], { media_type: "STORIES", image_url: FOTO, user_tags: [{ username: "fulano", x: 0.5, y: 0.5 }] });
    assert.deepEqual(criados[1], { media_type: "REELS", video_url: VIDEO, share_to_feed: true, cover_url: FOTO2 });
  });

  it("a hora de dois posts de contas diferentes chega junta: cada um sai com o token da conta", async () => {
    await agendar(m, { conta: LOJA });
    await agendar(m, { conta: ESTUDIO });
    irPara(m, AGORA + 2 * H);
    await rodada(m);
    const auth = m.graph.chamadas.filter((c) => c.url.endsWith("/media")).map((c) => [new URL(c.url).pathname.split("/")[2], c.autorizacao]);
    assert.deepEqual(auth, [[LOJA, `Bearer ${TOKEN_1}`], [ESTUDIO, `Bearer ${TOKEN_2}`]]);
  });

  it("duas rodadas ao mesmo tempo (o Cron demorou): o agendado é pego uma vez só", async () => {
    const a = await agendar(m);
    irPara(m, AGORA + 2 * H);
    await Promise.all([rodada(m), rodada(m)]);
    assert.equal(m.graphDoAg.ctl.containers, 1);
    assert.equal(m.graphDoAg.ctl.publicacoes, 1);
    assert.equal((await ver(m, a.id)).estado, "publicado");
  });

  it("uma rodada leva só 10 agendados; os outros ficam para a seguinte", async () => {
    for (let i = 0; i < 12; i++) await agendar(m);
    irPara(m, AGORA + 2 * H);
    await rodada(m);
    assert.equal(m.graphDoAg.ctl.publicacoes, 10);
    await rodada(m);
    assert.equal(m.graphDoAg.ctl.publicacoes, 12);
  });
});

describe("quando dá errado", () => {
  let m: Montagem;
  beforeEach(async () => {
    m = montarAgendamento();
    await ligar(m);
  });

  it("falhou: tenta de novo, de 5 em 5 minutos, 3 vezes; depois marca falhou com o motivo", async () => {
    const a = await agendar(m);
    m.graphDoAg.ctl.forcar = (c, rota) => (rota === "media" ? Response.json({ error: { message: "token ruim", code: 190 } }, { status: 401 }) : undefined);
    irPara(m, AGORA + 2 * H);
    await rodada(m);
    let v = await ver(m, a.id);
    assert.deepEqual([v.estado, v.tentativas], ["agendado", 1]);
    assert.match(v.motivo, /token da conta venceu/);
    // 4 minutos depois ainda não é hora de tentar
    irPara(m, AGORA + 2 * H + 4 * MIN);
    await rodada(m);
    assert.equal(m.graph.chamadas.filter((c) => c.url.endsWith("/media")).length, 1);
    // 5 minutos depois: segunda
    irPara(m, AGORA + 2 * H + 5 * MIN);
    await rodada(m);
    v = await ver(m, a.id);
    assert.deepEqual([v.estado, v.tentativas], ["agendado", 2]);
    // 10 minutos depois: terceira e última
    irPara(m, AGORA + 2 * H + 10 * MIN);
    await rodada(m);
    v = await ver(m, a.id);
    assert.deepEqual([v.estado, v.tentativas], ["falhou", 3]);
    assert.match(v.motivo, /token da conta venceu.*3 tentativas/);
    assert.equal(m.graph.chamadas.filter((c) => c.url.endsWith("/media")).length, 3);
    // depois de falhar, nunca mais tenta sozinho
    irPara(m, AGORA + 3 * H);
    await rodada(m);
    assert.equal(m.graph.chamadas.filter((c) => c.url.endsWith("/media")).length, 3);
  });

  it("a segunda tentativa que dá certo publica (e zera o motivo)", async () => {
    const a = await agendar(m);
    let falhas = 1;
    m.graphDoAg.ctl.forcar = (c, rota) => (rota === "media" && falhas-- > 0 ? Response.json({ error: { message: "x", code: 2 } }, { status: 500 }) : undefined);
    irPara(m, AGORA + 2 * H);
    await rodada(m);
    assert.equal((await ver(m, a.id)).estado, "agendado");
    irPara(m, AGORA + 2 * H + 5 * MIN);
    await rodada(m);
    const v = await ver(m, a.id);
    assert.equal(v.estado, "publicado");
    assert.equal(v.motivo, undefined);
  });

  it("container com erro da Meta: a frase traduz o subcódigo (vídeo em formato errado)", async () => {
    const a = await agendar(m, { pedido: { tipo: "reels", itens: [{ url: VIDEO, tipo: "VIDEO" }] } });
    m.graphDoAg.ctl.status.set("cont-1", { status_code: "ERROR", status: "Error: 2207026" });
    irPara(m, AGORA + 2 * H);
    await rodada(m);
    const v = await ver(m, a.id);
    assert.equal(v.estado, "agendado");
    assert.match(v.motivo, /não conseguiu processar a mídia \(ERROR: o formato do vídeo não é aceito/);
  });

  it("vídeo que não fica pronto em 15 minutos: desiste desta tentativa (e conta como tentativa)", async () => {
    const a = await agendar(m, { pedido: { tipo: "reels", itens: [{ url: VIDEO, tipo: "VIDEO" }] } });
    m.graphDoAg.ctl.statusPadrao = { status_code: "IN_PROGRESS" };
    irPara(m, AGORA + 2 * H);
    await rodada(m);
    for (let min = 1; min <= 14; min++) {
      irPara(m, AGORA + 2 * H + min * MIN);
      await rodada(m);
    }
    assert.equal((await ver(m, a.id)).estado, "processando");
    irPara(m, AGORA + 2 * H + 16 * MIN);
    await rodada(m);
    const v = await ver(m, a.id);
    assert.deepEqual([v.estado, v.tentativas], ["agendado", 1]);
    assert.match(v.motivo, /15 minutos/);
  });

  it("atrasou mais de 1 hora (Worker fora do ar): não publica e marca 'passou da hora'", async () => {
    const a = await agendar(m, { quando: Date.parse("2027-01-15T22:00:00-03:00") });
    irPara(m, Date.parse("2027-01-15T22:00:00-03:00") + 61 * MIN);
    await rodada(m);
    const v = await ver(m, a.id);
    assert.equal(v.estado, "falhou");
    assert.equal(v.tentativas, 0);
    assert.match(v.motivo, /Passou da hora: era para sair sex 15\/01 às 22:00, mas o Worker só pôde olhar mais de 1 hora depois\. Nada foi publicado\./);
    assert.equal(m.graph.chamadas.length, 0, "nem falou com a Graph");
  });

  it("atrasou menos de 1 hora: publica", async () => {
    const a = await agendar(m);
    irPara(m, AGORA + 2 * H + 59 * MIN);
    await rodada(m);
    assert.equal((await ver(m, a.id)).estado, "publicado");
  });

  it("a hora da frase do motivo vem do fuso de quem agendou", () => {
    assert.equal(horaNoFuso(Date.parse("2027-01-16T01:00:00Z"), "America/Sao_Paulo"), "sex 15/01 às 22:00");
    assert.equal(horaNoFuso(Date.parse("2027-01-16T01:00:00Z"), "America/Manaus"), "sex 15/01 às 21:00");
    assert.equal(horaNoFuso(Date.parse("2027-01-16T01:00:00Z"), "Europe/Lisbon"), "sáb 16/01 às 01:00");
  });

  it("limite de 100 em 24 h: a Meta já contou 100, então não cria nada e marca falhou", async () => {
    const a = await agendar(m);
    m.graphDoAg.ctl.cota = 100;
    irPara(m, AGORA + 2 * H);
    await rodada(m);
    const v = await ver(m, a.id);
    assert.equal(v.estado, "falhou");
    assert.match(v.motivo, /100 publicações nas últimas 24 h \(o limite é 100\)/);
    assert.equal(m.graphDoAg.ctl.containers, 0);
  });

  it("limite de 100: a conta tem 99 na Meta, o último passa; a contagem do Worker conta também", async () => {
    m.graphDoAg.ctl.cota = 99;
    const a = await agendar(m, { quando: AGORA + 2 * H });
    irPara(m, AGORA + 2 * H);
    await rodada(m);
    assert.equal((await ver(m, a.id)).estado, "publicado");
    // a Meta ainda diz 99 (atraso da cota), mas o Worker já publicou 1: o próximo post é o 101º do ponto de vista dele
    m.sql.exec("INSERT INTO agendamentos(id, conta_id, tipo, pedido, quando, fuso, estado, proxima_em, criado_em, atualizado_em, publicado_em) SELECT 'sombra' || value, ?, 'post', ?, ?, ?, 'publicado', ?, ?, ?, ? FROM (WITH RECURSIVE n(value) AS (SELECT 1 UNION ALL SELECT value + 1 FROM n WHERE value < 99) SELECT value FROM n)", LOJA, JSON.stringify(pedidoDePost()), AGORA, FUSO, AGORA, AGORA, AGORA, AGORA + 2 * H - H);
    const b = await agendar(m, { quando: AGORA + 4 * H });
    irPara(m, AGORA + 4 * H);
    await rodada(m);
    const v = await ver(m, b.id);
    assert.equal(v.estado, "falhou");
    assert.match(v.motivo, /limite é 100/);
  });

  it("a cota de uma conta não segura as outras", async () => {
    m.graphDoAg.ctl.forcar = (c, rota) => (rota === "content_publishing_limit" && c.url.includes(`/${LOJA}/`) ? Response.json({ data: [{ quota_usage: 100, config: { quota_total: 100 } }] }) : undefined);
    const a = await agendar(m, { conta: LOJA });
    const b = await agendar(m, { conta: ESTUDIO });
    irPara(m, AGORA + 2 * H);
    await rodada(m);
    assert.equal((await ver(m, a.id)).estado, "falhou");
    assert.equal((await ver(m, b.id)).estado, "publicado");
  });

  it("rede que cai na hora de publicar NÃO vira tentativa nova: o post pode ter saído", async () => {
    const a = await agendar(m);
    m.graphDoAg.ctl.forcar = (c, rota) => {
      if (rota === "media_publish") throw new TypeError("fetch failed");
      return undefined;
    };
    irPara(m, AGORA + 2 * H);
    await rodada(m);
    const v = await ver(m, a.id);
    assert.equal(v.estado, "falhou");
    assert.match(v.motivo, /não dá para saber se o post saiu/);
    irPara(m, AGORA + 3 * H);
    await rodada(m);
    assert.equal(m.graphDoAg.ctl.containers, 1, "nunca cria de novo");
    assert.equal(m.graphDoAg.ctl.publicacoes, 0);
  });

  it("o Worker caiu no meio da publicação (trava vencida): marca falhou sem repetir", async () => {
    const a = await agendar(m);
    m.sql.exec("UPDATE agendamentos SET estado = 'processando', fase = 'publicando', trava_ate = ?, proxima_em = ? WHERE id = ?", AGORA + 2 * H + MIN, AGORA + 2 * H, a.id);
    irPara(m, AGORA + 2 * H + 10 * MIN);
    await rodada(m);
    const v = await ver(m, a.id);
    assert.equal(v.estado, "falhou");
    assert.match(v.motivo, /parou na hora de publicar/);
    assert.equal(m.graphDoAg.ctl.publicacoes, 0);
  });

  it("a Meta recusa publicar (resposta de erro): é tentativa que falhou, e a próxima cria um container novo", async () => {
    const a = await agendar(m);
    let recusas = 1;
    m.graphDoAg.ctl.forcar = (c, rota) => (rota === "media_publish" && recusas-- > 0 ? Response.json({ error: { message: "x", code: 9007, error_subcode: 2207027 } }, { status: 400 }) : undefined);
    irPara(m, AGORA + 2 * H);
    await rodada(m);
    assert.deepEqual([(await ver(m, a.id)).estado, (await ver(m, a.id)).tentativas], ["agendado", 1]);
    irPara(m, AGORA + 2 * H + 5 * MIN);
    await rodada(m);
    assert.equal((await ver(m, a.id)).estado, "publicado");
    assert.equal(m.graphDoAg.ctl.containers, 2);
  });

  it("conta sem token no Worker: a tentativa falha dizendo como resolver", async () => {
    const a = await agendar(m, { conta: ESTUDIO });
    m.sql.exec("DELETE FROM tokens WHERE posicao = 2");
    irPara(m, AGORA + 2 * H);
    await rodada(m);
    const v = await ver(m, a.id);
    assert.equal(v.estado, "agendado");
    assert.match(v.motivo, /não tem o token desta conta/);
    assert.equal(m.graph.chamadas.length, 0);
  });

  it("cancelar no meio da espera do vídeo: não publica", async () => {
    const a = await agendar(m, { pedido: { tipo: "reels", itens: [{ url: VIDEO, tipo: "VIDEO" }] } });
    m.graphDoAg.ctl.status.set("cont-1", { status_code: "IN_PROGRESS" });
    irPara(m, AGORA + 2 * H);
    await rodada(m);
    assert.equal((await admin(m.env, "DELETE", `/agendamentos/${a.id}`)).status, 200);
    m.graphDoAg.ctl.status.set("cont-1", { status_code: "FINISHED" });
    irPara(m, AGORA + 2 * H + 2 * MIN);
    await rodada(m);
    assert.equal(m.graphDoAg.ctl.publicacoes, 0);
  });

  it("reagendado antes da hora: sai na hora nova, não na antiga", async () => {
    const a = await agendar(m, { quando: AGORA + 2 * H, pedido: pedidoDePost({ legenda: "antiga" }) });
    assert.equal((await admin(m.env, "PUT", `/agendamentos/${a.id}`, { quando: iso(AGORA + 5 * H), legenda: "nova" })).status, 200);
    irPara(m, AGORA + 2 * H);
    await rodada(m);
    assert.equal(m.graph.chamadas.length, 0);
    irPara(m, AGORA + 5 * H);
    await rodada(m);
    assert.equal(m.graph.chamadas.find((c) => c.url.endsWith("/media"))!.corpo.caption, "nova");
  });

  it("o agendado que falhou 'passou da hora' sai se for reagendado", async () => {
    const a = await agendar(m, { quando: AGORA + 2 * H });
    irPara(m, AGORA + 4 * H);
    await rodada(m);
    assert.equal((await ver(m, a.id)).estado, "falhou");
    assert.equal((await admin(m.env, "PUT", `/agendamentos/${a.id}`, { quando: iso(AGORA + 5 * H) })).status, 200);
    irPara(m, AGORA + 5 * H);
    await rodada(m);
    assert.equal((await ver(m, a.id)).estado, "publicado");
  });

  it("uma rodada com erro inesperado num agendado não derruba os outros", async () => {
    const a = await agendar(m, { conta: LOJA });
    const b = await agendar(m, { conta: ESTUDIO });
    m.graphDoAg.ctl.forcar = (c, rota) => {
      if (rota === "media" && c.url.includes(`/${LOJA}/`)) throw new Error("explodiu");
      return undefined;
    };
    irPara(m, AGORA + 2 * H);
    await rodada(m);
    assert.equal((await ver(m, a.id)).tentativas, 1);
    assert.equal((await ver(m, b.id)).estado, "publicado");
  });

  it("o que saiu ou falhou é esquecido depois de 30 dias", async () => {
    const a = await agendar(m);
    irPara(m, AGORA + 2 * H);
    await rodada(m);
    assert.equal((await ver(m, a.id)).estado, "publicado");
    irPara(m, AGORA + 2 * H + 31 * 24 * H);
    await rodada(m);
    assert.equal((await admin(m.env, "GET", `/agendamentos/${a.id}`)).status, 404);
  });

  it("nenhum token nem endereço de mídia vai para o log", async () => {
    const linhas: string[] = [];
    const original = console.log;
    console.log = (...args: unknown[]) => void linhas.push(args.join(" "));
    try {
      const a = await agendar(m, { pedido: pedidoDePost({ legenda: "legenda secreta do cliente" }) });
      m.graphDoAg.ctl.forcar = (c, rota) => (rota === "media" ? Response.json({ error: { message: "x", code: 190 } }, { status: 401 }) : undefined);
      irPara(m, AGORA + 2 * H);
      await rodada(m);
      assert.equal((await ver(m, a.id)).tentativas, 1);
    } finally {
      console.log = original;
    }
    const tudo = linhas.join("\n");
    for (const proibido of [TOKEN_1, TOKEN_2, "legenda secreta", "ucarecd.net", "lojadaana", LOJA]) assert.ok(!tudo.includes(proibido), `apareceu no log: ${proibido}`);
  });
});
