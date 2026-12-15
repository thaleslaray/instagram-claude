// 0.11.3: o aviso do assistente de IA da Meta (Meta Business Agent) e a janela de 7 dias de quem veio de anúncio Click-to-Direct.
// Sem rede: a Graph é falsa e o relógio é do teste.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { extrairEventos } from "../src/eventos.ts";
import { admin, AGORA, graphFalsa, itemDeAgora, MEU_ID, montarEnvDeRegras, PESSOA, postar, puxar, webhook } from "./ajuda.ts";

type Corpo = Record<string, any>;
const ler = async (r: Response): Promise<Corpo> => (await r.json()) as Corpo;
const DIA = 24 * 60 * 60 * 1000;

const aviso = (message: Corpo, extra: { timestamp?: number } = {}) => ({ sender: { id: PESSOA }, recipient: { id: MEU_ID }, timestamp: extra.timestamp ?? AGORA - 5_000, message });

const regraDeOi = (): Corpo => ({ nome: "Oi", gatilho: { tipo: "palavra_chave_dm", palavras: ["oi"] }, acao: { texto: "Olá!" }, travas: { uma_vez_por_pessoa: false } });
async function criar(m: ReturnType<typeof montarEnvDeRegras>, dados: Corpo): Promise<void> {
  const r = await admin(m.env, "POST", "/regras", dados);
  assert.equal(r.status, 201, JSON.stringify(await r.clone().json()));
}
const disparos = async (m: ReturnType<typeof montarEnvDeRegras>): Promise<Corpo[]> => (await ler(await admin(m.env, "GET", "/disparos"))).disparos;

/** Mensagem de quem clicou num anúncio Click-to-Direct: o `referral` da doc (source ADS, type OPEN_THREAD). */
const doAnuncio = (mid: string, timestamp: number, texto = "oi", source = "ADS") => ({
  sender: { id: PESSOA },
  recipient: { id: MEU_ID },
  timestamp,
  message: { mid, text: texto, referral: { ref: "campanha", ad_id: "120000000000001", source, type: "OPEN_THREAD", ads_context_data: { ad_title: "Oferta", photo_url: "https://exemplo.com/f.jpg" } } },
});

describe("aviso do assistente de IA da Meta: leitura do webhook", () => {
  it("message com admin_text e handoff_reason, sem mid e sem texto, vira `aviso_do_assistente`", () => {
    const eventos = extrairEventos(webhook(aviso({ admin_text: "O assistente passou a conversa.", handoff_reason: "purchase_intent" })));
    assert.equal(eventos.length, 1);
    const e = eventos[0]!;
    assert.equal(e.tipo, "aviso_do_assistente");
    assert.equal(e.sender_id, PESSOA);
    assert.equal(e.recipient_id, MEU_ID);
    assert.equal(e.titulo, "purchase_intent");
    assert.equal(e.texto, "O assistente passou a conversa.");
    assert.equal(e.payload, null);
    assert.match(e.chave, /^a:/);
  });

  it("só admin_text (sem handoff_reason) e só handoff_reason (sem admin_text) também valem; valor novo da Meta passa como veio", () => {
    assert.equal(extrairEventos(webhook(aviso({ admin_text: "Aviso" })))[0]!.tipo, "aviso_do_assistente");
    const so = extrairEventos(webhook(aviso({ handoff_reason: "motivo_novo_de_2027" })))[0]!;
    assert.equal(so.tipo, "aviso_do_assistente");
    assert.equal(so.titulo, "motivo_novo_de_2027");
    assert.equal(so.texto, null);
  });

  it("o mesmo aviso reenviado tem a mesma chave (dedupe); outro horário tem outra", () => {
    const a = extrairEventos(webhook(aviso({ admin_text: "x" })))[0]!;
    const b = extrairEventos(webhook(aviso({ admin_text: "x" })))[0]!;
    const c = extrairEventos(webhook(aviso({ admin_text: "x" }, { timestamp: AGORA - 1_000 })))[0]!;
    assert.equal(a.chave, b.chave);
    assert.notEqual(a.chave, c.chave);
  });

  it("mensagem de verdade (com mid e texto) que traz admin_text continua sendo mensagem", () => {
    const e = extrairEventos(webhook(aviso({ mid: "m1", text: "oi", admin_text: "contexto" })))[0]!;
    assert.equal(e.tipo, "mensagem");
    assert.equal(e.texto, "oi");
  });

  it("mensagem sem mid e sem texto e sem os campos do assistente continua sem quebrar", () => {
    assert.doesNotThrow(() => extrairEventos(webhook(aviso({ attachments: [{ type: "ig_post", payload: { ig_post_media_id: "1", url: "https://exemplo.com" } }] }))));
  });
});

describe("aviso do assistente de IA da Meta: o motor", () => {
  it("não quebra, não dispara regra e fica registrado como pulo com o motivo", async () => {
    const graph = graphFalsa();
    const m = montarEnvDeRegras({}, { graph });
    await criar(m, regraDeOi());
    const r = await postar(m.env, webhook(aviso({ admin_text: "O assistente passou a conversa.", handoff_reason: "human_requested" })));
    assert.equal(r.status, 200);
    assert.equal(graph.chamadas.length, 0, "nenhuma resposta saiu");
    const lista = await disparos(m);
    assert.equal(lista.length, 1);
    assert.equal(lista[0]!.resultado, "pulado");
    assert.equal(lista[0]!.codigo, "assistente_da_meta");
    assert.equal(lista[0]!.pessoa, PESSOA);
  });

  it("sem nenhuma regra também não quebra, e o aviso aparece na fila de eventos", async () => {
    const m = montarEnvDeRegras();
    assert.equal((await postar(m.env, webhook(aviso({ handoff_reason: "other" })))).status, 200);
    const { eventos } = (await (await puxar(m.env)).json()) as { eventos: Corpo[] };
    assert.equal(eventos.length, 1);
    assert.equal(eventos[0]!.tipo, "aviso_do_assistente");
    assert.equal(eventos[0]!.titulo, "other");
    assert.equal(eventos[0]!.texto, null);
  });

  it("a mensagem de verdade que vem depois do aviso ainda dispara a regra", async () => {
    const graph = graphFalsa();
    const m = montarEnvDeRegras({}, { graph });
    await criar(m, regraDeOi());
    await postar(m.env, webhook(aviso({ admin_text: "x", handoff_reason: "other" })));
    await postar(m.env, webhook(itemDeAgora("texto", "oi", "mid.1")));
    assert.equal(graph.chamadas.length, 1);
  });

  it("na pausa, o aviso não registra nada", async () => {
    const m = montarEnvDeRegras();
    await admin(m.env, "POST", "/pausa", { pausado: true });
    await postar(m.env, webhook(aviso({ admin_text: "x" })));
    assert.equal((await disparos(m)).length, 0);
  });

  it("erro 100 com subcódigo 2534037 (conta com assistente da Meta) vira o código `100/2534037` no disparo", async () => {
    const graph = graphFalsa({ responder: () => Response.json({ error: { message: "x", type: "OAuthException", code: 100, error_subcode: 2534037 } }, { status: 400 }) });
    const m = montarEnvDeRegras({}, { graph });
    await criar(m, regraDeOi());
    await postar(m.env, webhook(itemDeAgora("texto", "oi", "mid.1")));
    assert.equal(graph.chamadas.length, 1, "uma tentativa só");
    const lista = await disparos(m);
    assert.equal(lista[0]!.resultado, "erro");
    assert.equal(lista[0]!.codigo, "100/2534037");
  });
});

describe("quem veio de anúncio Click-to-Direct: janela de 7 dias", () => {
  it("guarda a origem por conta e pessoa, com a hora, só quando o `source` é ADS", async () => {
    const m = montarEnvDeRegras();
    await postar(m.env, webhook(doAnuncio("a1", AGORA - 5_000)));
    const linhas = m.sql.exec("SELECT conta_id, pessoa, quando FROM origem_anuncio").toArray();
    assert.deepEqual(linhas.map((l) => ({ ...l })), [{ conta_id: MEU_ID, pessoa: PESSOA, quando: AGORA - 5_000 }]);
    const outro = montarEnvDeRegras();
    await postar(outro.env, webhook(doAnuncio("s1", AGORA - 5_000, "oi", "SHORTLINKS")));
    assert.equal(outro.sql.exec("SELECT * FROM origem_anuncio").toArray().length, 0);
  });

  it("mensagem de 3 dias atrás de quem veio de anúncio ainda é respondida; a mesma, sem anúncio, não", async () => {
    const graph = graphFalsa();
    const m = montarEnvDeRegras({}, { graph });
    await criar(m, regraDeOi());
    await postar(m.env, webhook(doAnuncio("a1", AGORA - 3 * DIA)));
    assert.equal(graph.chamadas.length, 1);

    const g2 = graphFalsa();
    const sem = montarEnvDeRegras({}, { graph: g2 });
    await criar(sem, regraDeOi());
    await postar(sem.env, webhook(itemDeAgora("texto", "oi", "mid.1", { timestamp: AGORA - 3 * DIA })));
    assert.equal(g2.chamadas.length, 0, "sem anúncio vale só 24 h");
  });

  it("a janela do anúncio começa na primeira mensagem: o que veio antes dela não entra, o que veio depois entra", async () => {
    const graph = graphFalsa();
    const m = montarEnvDeRegras({}, { graph });
    await criar(m, regraDeOi());
    await postar(m.env, webhook(doAnuncio("a1", AGORA - 3 * DIA)));
    graph.chamadas.length = 0;
    await postar(m.env, webhook(itemDeAgora("texto", "oi", "depois", { timestamp: AGORA - 2 * DIA })));
    assert.equal(graph.chamadas.length, 1, "depois do clique: dentro dos 7 dias");
    graph.chamadas.length = 0;
    await postar(m.env, webhook(itemDeAgora("texto", "oi", "antes", { timestamp: AGORA - 4 * DIA })));
    assert.equal(graph.chamadas.length, 0, "antes do clique: só valeriam 24 h");
  });

  it("passados 7 dias do clique, volta a valer 24 h", async () => {
    const graph = graphFalsa();
    const m = montarEnvDeRegras({}, { graph });
    await criar(m, regraDeOi());
    m.sql.exec("INSERT INTO origem_anuncio(conta_id, pessoa, quando) VALUES(?,?,?)", MEU_ID, PESSOA, AGORA - 8 * DIA);
    await postar(m.env, webhook(itemDeAgora("texto", "oi", "velha", { timestamp: AGORA - 2 * DIA })));
    assert.equal(graph.chamadas.length, 0);
  });

  it("outra pessoa não herda a janela de quem veio de anúncio", async () => {
    const graph = graphFalsa();
    const m = montarEnvDeRegras({}, { graph });
    await criar(m, regraDeOi());
    await postar(m.env, webhook(doAnuncio("a1", AGORA - 3 * DIA)));
    graph.chamadas.length = 0;
    const outra = itemDeAgora("texto", "oi", "outra", { timestamp: AGORA - 2 * DIA, sender: "17841400000000222" });
    await postar(m.env, webhook(outra));
    assert.equal(graph.chamadas.length, 0);
  });

  it("um clique em anúncio mais novo vale mais que um antigo (a hora nunca anda para trás)", async () => {
    const m = montarEnvDeRegras();
    await postar(m.env, webhook(doAnuncio("a2", AGORA - 2 * DIA)));
    await postar(m.env, webhook(doAnuncio("a1", AGORA - 3 * DIA)));
    assert.equal(m.sql.exec("SELECT quando FROM origem_anuncio").toArray()[0]!.quando, AGORA - 2 * DIA);
  });

  it("a origem com mais de 7 dias é apagada na limpeza", async () => {
    const m = montarEnvDeRegras();
    m.sql.exec("INSERT INTO origem_anuncio(conta_id, pessoa, quando) VALUES(?,?,?)", MEU_ID, "velho", AGORA - 9 * DIA);
    await postar(m.env, webhook(itemDeAgora("texto", "oi", "mid.1")));
    assert.equal(m.sql.exec("SELECT * FROM origem_anuncio").toArray().length, 0);
  });
});
