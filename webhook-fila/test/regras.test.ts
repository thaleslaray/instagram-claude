// 0.12.0: o motor de regras (resposta automática) e as rotas de administração. Tudo sem rede: a Graph é falsa (fetch injetado no
// env), o relógio é do teste e o Durable Object roda de verdade sobre SQLite em memória.

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import worker from "../src/index.ts";
import { gatilhoCasa, normalizarTexto } from "../src/regra.ts";
import {
  ADMIN,
  admin,
  AGORA,
  ctxFalso,
  graphFalsa,
  itemDeAgora,
  MEU_ID,
  montarEnvDeRegras,
  PESSOA,
  postar,
  puxar,
  SEGREDOS,
  TOKEN_DO_SEGREDO,
  TOKEN_RENOVADO,
  webhook,
} from "./ajuda.ts";

const OUTRA = "17841400000000222";
const HORA = 60 * 60 * 1000;

type Corpo = Record<string, any>;
const ler = async (r: Response): Promise<Corpo> => (await r.json()) as Corpo;

const regraDePostback = (extra: Corpo = {}): Corpo => ({ nome: "Preço", gatilho: { tipo: "postback", payload: "PRECO" }, acao: { texto: "O preço é R$ 10." }, ...extra });
const regraDePalavra = (palavras: string[], extra: Corpo = {}): Corpo => ({ nome: "Palavra", gatilho: { tipo: "palavra_chave_dm", palavras }, acao: { texto: "Oi!" }, ...extra });

async function criar(env: ReturnType<typeof montarEnvDeRegras>["env"], dados: Corpo): Promise<Corpo> {
  const r = await admin(env, "POST", "/regras", dados);
  assert.equal(r.status, 201, JSON.stringify(await r.clone().json()));
  return ((await ler(r)) as { regra: Corpo }).regra;
}

describe("gatilhos: casamento", () => {
  const msg = (texto: string) => ({ tipo: "mensagem" as const, payload: null, texto });

  it("normaliza: sem acento, sem maiúsculas, sem pontuação", () => {
    assert.equal(normalizarTexto("  PREÇO, já?! "), "preco ja");
    assert.equal(normalizarTexto("Olá... São-Paulo"), "ola sao paulo");
  });

  it("postback e quick_reply: payload exato e só do tipo certo", () => {
    const g1 = { tipo: "postback" as const, payload: "PRECO" };
    assert.ok(gatilhoCasa(g1, { tipo: "postback", payload: "PRECO", texto: null }));
    assert.ok(!gatilhoCasa(g1, { tipo: "postback", payload: "preco", texto: null }));
    assert.ok(!gatilhoCasa(g1, { tipo: "postback", payload: "PRECO2", texto: null }));
    assert.ok(!gatilhoCasa(g1, { tipo: "quick_reply", payload: "PRECO", texto: "x" }));
    const g2 = { tipo: "quick_reply" as const, payload: "SIM" };
    assert.ok(gatilhoCasa(g2, { tipo: "quick_reply", payload: "SIM", texto: "Sim" }));
    assert.ok(!gatilhoCasa(g2, { tipo: "postback", payload: "SIM", texto: null }));
  });

  it("palavra-chave, modo contem: palavra inteira, sem acento e sem maiúsculas", () => {
    const g = { tipo: "palavra_chave_dm" as const, palavras: ["preço", "valor"], modo: "contem" as const };
    assert.ok(gatilhoCasa(g, msg("Qual o PRECO?")));
    assert.ok(gatilhoCasa(g, msg("quero saber o Valor, por favor")));
    assert.ok(gatilhoCasa(g, msg("preço")));
    assert.ok(!gatilhoCasa(g, msg("o precoso está aí?")), "pedaço de palavra não casa");
    assert.ok(!gatilhoCasa(g, msg("desvalorizado")));
    assert.ok(!gatilhoCasa(g, msg("oi tudo bem")));
    assert.ok(!gatilhoCasa(g, { tipo: "mensagem", payload: null, texto: null }));
  });

  it("palavra-chave com mais de uma palavra casa a frase inteira", () => {
    const g = { tipo: "palavra_chave_dm" as const, palavras: ["quero comprar"], modo: "contem" as const };
    assert.ok(gatilhoCasa(g, msg("Oi, QUERO comprar agora")));
    assert.ok(!gatilhoCasa(g, msg("quero muito comprar")));
  });

  it("modo igual: a mensagem inteira é a palavra (ignorando acento, caixa e pontuação)", () => {
    const g = { tipo: "palavra_chave_dm" as const, palavras: ["Sim", "quero"], modo: "igual" as const };
    assert.ok(gatilhoCasa(g, msg("SIM!")));
    assert.ok(gatilhoCasa(g, msg("  quero ")));
    assert.ok(!gatilhoCasa(g, msg("sim, quero")));
    assert.ok(!gatilhoCasa(g, msg("sim senhor")));
  });

  it("palavra-chave só vale para a mensagem escrita, nunca para o toque numa resposta rápida nem postback", () => {
    const g = { tipo: "palavra_chave_dm" as const, palavras: ["sim"], modo: "contem" as const };
    assert.ok(!gatilhoCasa(g, { tipo: "quick_reply", payload: "SIM", texto: "Sim" }));
    assert.ok(!gatilhoCasa(g, { tipo: "postback", payload: "SIM", texto: "sim" }));
  });
});

describe("validação forte da regra (o Worker não confia no cliente)", () => {
  let m: ReturnType<typeof montarEnvDeRegras>;
  beforeEach(() => {
    m = montarEnvDeRegras();
  });
  const recusa = async (dados: unknown, procurado: RegExp) => {
    const r = await admin(m.env, "POST", "/regras", dados);
    assert.equal(r.status, 400, JSON.stringify(dados));
    assert.match(((await ler(r)) as { erro: string }).erro, procurado);
  };

  it("uma regra válida volta completa, com padrões e sem lixo", async () => {
    const r = await criar(m.env, { nome: "  Preço  ", gatilho: { tipo: "palavra_chave_dm", palavras: [" preço ", "Valor"] }, acao: { texto: "R$ 10", botoes: [{ titulo: "Comprar", url: "https://exemplo.com/c" }] } });
    assert.match(r.id, /^[0-9a-f]{8}$/);
    assert.equal(r.nome, "Preço");
    assert.equal(r.ligada, true);
    assert.deepEqual(r.gatilho, { tipo: "palavra_chave_dm", palavras: ["preço", "Valor"], modo: "contem" });
    assert.deepEqual(r.travas, { uma_vez_por_pessoa: false, por_hora: 30, ate: null, so_para: null });
    assert.equal(r.criada_em, new Date(AGORA).toISOString());
    assert.equal(r.disparos, 0);
  });

  it("recusa o que não é regra", async () => {
    await recusa("oi", /Mande um objeto JSON|JSON válido/);
    await recusa([], /Mande um objeto JSON/);
    await recusa({ gatilho: { tipo: "postback", payload: "A" }, acao: { texto: "x" } }, /Falta o `nome`/);
    await recusa({ nome: "x", acao: { texto: "x" } }, /Falta o `gatilho`/);
    await recusa({ nome: "x", gatilho: { tipo: "postback", payload: "A" } }, /Falta a `acao`/);
    await recusa({ ...regraDePostback(), extra: 1 }, /Campo desconhecido \(`extra`\)/);
    await recusa({ ...regraDePostback(), nome: "a".repeat(81) }, /nome tem 81 caracteres/);
    await recusa({ ...regraDePostback(), ligada: "sim" }, /`ligada` é verdadeiro ou falso/);
  });

  it("gatilho: tipo, payload e palavras", async () => {
    await recusa({ ...regraDePostback(), gatilho: { tipo: "comentario", palavras: ["a"] } }, /`tipo` precisa ser/);
    await recusa({ ...regraDePostback(), gatilho: { tipo: "postback" } }, /falta o `payload`/);
    await recusa({ ...regraDePostback(), gatilho: { tipo: "postback", payload: "" } }, /falta o `payload`/);
    await recusa({ ...regraDePostback(), gatilho: { tipo: "postback", payload: "x".repeat(1001) } }, /1001 caracteres/);
    await recusa({ ...regraDePostback(), gatilho: { tipo: "postback", payload: "A", palavras: ["x"] } }, /só tem `tipo` e `payload`/);
    await recusa({ ...regraDePostback(), gatilho: { tipo: "palavra_chave_dm", palavras: [] } }, /lista de 1 a 20 palavras/);
    await recusa({ ...regraDePostback(), gatilho: { tipo: "palavra_chave_dm", palavras: Array.from({ length: 21 }, (_, i) => `p${i}`) } }, /21 palavras/);
    await recusa({ ...regraDePostback(), gatilho: { tipo: "palavra_chave_dm", palavras: ["!!!"] } }, /está vazia/);
    await recusa({ ...regraDePostback(), gatilho: { tipo: "palavra_chave_dm", palavras: ["Preço", "PRECO"] } }, /aparece duas vezes/);
    await recusa({ ...regraDePostback(), gatilho: { tipo: "palavra_chave_dm", palavras: ["a"], modo: "parecido" } }, /`modo` é `contem`/);
  });

  it("ação: texto, botões, cartão, respostas rápidas, so_marcar e os limites da Meta", async () => {
    const com = (acao: unknown) => ({ ...regraDePostback(), acao });
    await recusa(com({}), /falta o `texto`/);
    await recusa(com({ texto: "   " }), /falta o `texto`/);
    await recusa(com({ texto: "x".repeat(1001) }), /1001 bytes/);
    await recusa(com({ texto: "é".repeat(501) }), /1002 bytes/);
    await recusa(com({ texto: "Oi {nome}!" }), /{nome} e {usuario} não funcionam/);
    await recusa(com({ texto: "x", botoes: [] }), /lista de 1 a 3 botões/);
    await recusa(com({ texto: "x", botoes: Array.from({ length: 4 }, () => ({ titulo: "a", url: "https://a.com" })) }), /4 botões; o Instagram aceita no máximo 3/);
    await recusa(com({ texto: "x", botoes: [{ titulo: "a".repeat(21), url: "https://a.com" }] }), /21 caracteres; o máximo é 20/);
    await recusa(com({ texto: "x", botoes: [{ titulo: "a", url: "http://a.com" }] }), /precisa começar com https/);
    await recusa(com({ texto: "x", botoes: [{ titulo: "a", url: "https://u:s@a.com" }] }), /usuário e senha/);
    await recusa(com({ texto: "x", botoes: [{ titulo: "a", url: "https://a.com", tipo: "postback" }] }), /só tem `titulo` e `url`/);
    await recusa(com({ texto: "x".repeat(641), botoes: [{ titulo: "a", url: "https://a.com" }] }), /641 caracteres; o limite do Instagram é 640/);
    await recusa(com({ texto: "x", botoes: [{ titulo: "a", url: "https://a.com" }], cartao: { titulo: "t", subtitulo: "s" } }), /`botoes` OU `cartao`/);
    await recusa(com({ cartao: { titulo: "só título" } }), /precisa de mais que o título/);
    await recusa(com({ texto: "x", cartao: { titulo: "t", subtitulo: "s" } }), /o cartão não tem texto/);
    await recusa(com({ cartao: Array.from({ length: 11 }, () => ({ titulo: "t", subtitulo: "s" })) }), /11 cartões/);
    await recusa(com({ texto: "x", respostas_rapidas: Array.from({ length: 14 }, (_, i) => ({ titulo: `r${i}` })) }), /14 respostas rápidas/);
    await recusa(com({ texto: "x", respostas_rapidas: [{ titulo: "a" }, { titulo: "A" }] }), /aparece duas vezes/);
    await recusa(com({ texto: "x", respostas_rapidas: [{ titulo: "tel", tipo: "user_phone_number" }] }), /telefone ou e-mail/);
    await recusa(com({ texto: "x", respostas_rapidas: [{ titulo: "a" }], botoes: [{ titulo: "a", url: "https://a.com" }] }), /respostas_rapidas. OU botões/);
    await recusa(com({ so_marcar: true, texto: "x" }), /não responde/);
    await recusa(com({ so_marcar: "sim" }), /`so_marcar` é verdadeiro ou falso/);
    await recusa(com({ texto: "x", voar: 1 }), /campo desconhecido \(`voar`\)/);
  });

  it("travas: padrões, limites e validade", async () => {
    const com = (travas: unknown) => ({ ...regraDePostback(), travas });
    await recusa(com({ por_hora: 0 }), /`por_hora` é um número inteiro de 1 a 200/);
    await recusa(com({ por_hora: 201 }), /de 1 a 200/);
    await recusa(com({ por_hora: 1.5 }), /de 1 a 200/);
    await recusa(com({ uma_vez_por_pessoa: "sim" }), /verdadeiro ou falso/);
    await recusa(com({ ate: "amanhã" }), /data e hora de validade com fuso/);
    await recusa(com({ ate: "2026-12-31" }), /com fuso/);
    await recusa(com({ ate: new Date(AGORA - HORA).toISOString() }), /já passou/);
    await recusa(com({ so_para: "123" }), /lista de IGSIDs/);
    await recusa(com({ so_para: ["abc"] }), /IGSID só com dígitos/);
    await recusa(com({ so_para: Array.from({ length: 51 }, (_, i) => String(10000 + i)) }), /51 pessoas/);
    await recusa(com({ maximo: 3 }), /campo desconhecido \(`maximo`\)/);
    const r = await criar(m.env, { ...regraDePostback(), travas: { por_hora: 200, uma_vez_por_pessoa: false, ate: "2099-01-01T00:00:00-03:00", so_para: [PESSOA, PESSOA] } });
    assert.deepEqual(r.travas, { uma_vez_por_pessoa: false, por_hora: 200, ate: "2099-01-01T03:00:00.000Z", so_para: [PESSOA] });
  });

  it("editar travas de uma regra com validade já vencida funciona (só o que veio é conferido)", async () => {
    const regra = await criar(m.env, regraDePostback({ travas: { ate: new Date(AGORA + HORA).toISOString() } }));
    m.relogio.agora += 3 * HORA;
    const r = await admin(m.env, "PUT", `/regras/${regra.id}`, { travas: { por_hora: 5 } });
    assert.equal(r.status, 200);
    assert.equal(((await ler(r)) as { regra: Corpo }).regra.travas.por_hora, 5);
    const nova = await admin(m.env, "PUT", `/regras/${regra.id}`, { travas: { ate: new Date(m.relogio.agora - 1000).toISOString() } });
    assert.equal(nova.status, 400);
  });

  it("corpo grande demais: 413", async () => {
    const r = await admin(m.env, "POST", "/regras", "x".repeat(70_000));
    assert.equal(r.status, 413);
  });

  it("no máximo 50 regras", async () => {
    for (let i = 0; i < 50; i++) await criar(m.env, regraDePostback({ nome: `R${i}` }));
    const r = await admin(m.env, "POST", "/regras", regraDePostback());
    assert.equal(r.status, 409);
    assert.match((await ler(r)).erro, /50 regras/);
  });

  it("editar: troca só o que veio, junta as travas e valida de novo; apagar tira; id inexistente é 404", async () => {
    const regra = await criar(m.env, regraDePostback({ travas: { por_hora: 5, so_para: [PESSOA] } }));
    const ed = await admin(m.env, "PUT", `/regras/${regra.id}`, { nome: "Novo nome", travas: { por_hora: 7 } });
    assert.equal(ed.status, 200);
    const nova = ((await ler(ed)) as { regra: Corpo }).regra;
    assert.equal(nova.nome, "Novo nome");
    assert.deepEqual(nova.travas, { uma_vez_por_pessoa: false, por_hora: 7, ate: null, so_para: [PESSOA] });
    assert.deepEqual(nova.acao, regra.acao);
    assert.equal(nova.criada_em, regra.criada_em);
    const limpa = await ler(await admin(m.env, "PUT", `/regras/${regra.id}`, { travas: { so_para: null } }));
    assert.equal(limpa.regra.travas.so_para, null);
    const ruim = await admin(m.env, "PUT", `/regras/${regra.id}`, { acao: { texto: "" } });
    assert.equal(ruim.status, 400);
    assert.equal((await admin(m.env, "PUT", `/regras/${regra.id}`, {})).status, 400);
    assert.equal((await admin(m.env, "PUT", "/regras/naoexiste", { nome: "x" })).status, 404);
    assert.equal((await admin(m.env, "DELETE", `/regras/${regra.id}`)).status, 200);
    assert.equal((await admin(m.env, "DELETE", `/regras/${regra.id}`)).status, 404);
    assert.deepEqual((await ler(await admin(m.env, "GET", "/regras"))).regras, []);
  });
});

describe("disparo: o que sai para a Meta", () => {
  let m: ReturnType<typeof montarEnvDeRegras>;
  beforeEach(() => {
    m = montarEnvDeRegras();
  });
  const mandar = (...itens: Array<Record<string, unknown>>) => postar(m.env, webhook(...itens));

  it("postback: manda o texto à pessoa por POST /me/messages com Bearer, na versão da Graph", async () => {
    await criar(m.env, regraDePostback());
    assert.equal((await mandar(itemDeAgora("postback", "PRECO", "mid.1"))).status, 200);
    assert.equal(m.graph.chamadas.length, 1);
    const c = m.graph.chamadas[0]!;
    assert.equal(c.url, "https://graph.instagram.com/v27.0/me/messages");
    assert.equal(c.metodo, "POST");
    assert.equal(c.autorizacao, `Bearer ${TOKEN_DO_SEGREDO}`);
    assert.deepEqual(c.corpo, { recipient: { id: PESSOA }, message: { text: "O preço é R$ 10." } });
  });

  it("GRAPH_VERSION muda a versão (e valor estranho cai no padrão)", async () => {
    const outro = montarEnvDeRegras({ GRAPH_VERSION: "v29.0" });
    await criar(outro.env, regraDePostback());
    await postar(outro.env, webhook(itemDeAgora("postback", "PRECO", "mid.1")));
    assert.equal(outro.graph.chamadas[0]!.url, "https://graph.instagram.com/v29.0/me/messages");
    const estranho = montarEnvDeRegras({ GRAPH_VERSION: "../x" });
    await criar(estranho.env, regraDePostback());
    await postar(estranho.env, webhook(itemDeAgora("postback", "PRECO", "mid.1")));
    assert.match(estranho.graph.chamadas[0]!.url, /\/v27\.0\/me\/messages$/);
  });

  it("quick_reply e palavra-chave com acento disparam; o que não casa não manda nada", async () => {
    await criar(m.env, { nome: "Sim", gatilho: { tipo: "quick_reply", payload: "SIM" }, acao: { texto: "Ótimo!" } });
    await criar(m.env, regraDePalavra(["preço"], { acao: { texto: "Custa R$ 10" } }));
    await mandar(itemDeAgora("quick_reply", "SIM", "mid.q"), itemDeAgora("texto", "Qual o PRECO?", "mid.t", { sender: OUTRA }), itemDeAgora("texto", "bom dia", "mid.n", { sender: "17841400000000333" }));
    assert.deepEqual(m.graph.chamadas.map((c) => [c.corpo.recipient.id, c.corpo.message.text]), [[PESSOA, "Ótimo!"], [OUTRA, "Custa R$ 10"]]);
  });

  it("botões, cartão e respostas rápidas saem no formato da Messaging API", async () => {
    await criar(m.env, { nome: "A", gatilho: { tipo: "postback", payload: "BOTOES" }, acao: { texto: "Veja", botoes: [{ titulo: "Loja", url: "https://exemplo.com/loja" }] } });
    await criar(m.env, { nome: "B", gatilho: { tipo: "postback", payload: "CARTAO" }, acao: { cartao: { titulo: "Curso", subtitulo: "O melhor", imagem: "https://exemplo.com/i.jpg", link: "https://exemplo.com/c", botoes: [{ titulo: "Ver", url: "https://exemplo.com/c" }] } } });
    await criar(m.env, { nome: "C", gatilho: { tipo: "postback", payload: "RAPIDAS" }, acao: { texto: "Escolha", respostas_rapidas: [{ titulo: "Sim", payload: "S" }, { titulo: "Não" }] } });
    await mandar(itemDeAgora("postback", "BOTOES", "m1"), itemDeAgora("postback", "CARTAO", "m2"), itemDeAgora("postback", "RAPIDAS", "m3"));
    const msgs = m.graph.chamadas.map((c) => c.corpo.message);
    assert.deepEqual(msgs[0], { attachment: { type: "template", payload: { template_type: "button", text: "Veja", buttons: [{ type: "web_url", url: "https://exemplo.com/loja", title: "Loja" }] } } });
    assert.deepEqual(msgs[1], {
      attachment: {
        type: "template",
        payload: {
          template_type: "generic",
          elements: [{ title: "Curso", subtitle: "O melhor", image_url: "https://exemplo.com/i.jpg", default_action: { type: "web_url", url: "https://exemplo.com/c" }, buttons: [{ type: "web_url", url: "https://exemplo.com/c", title: "Ver" }] }],
        },
      },
    });
    assert.deepEqual(msgs[2], { text: "Escolha", quick_replies: [{ content_type: "text", title: "Sim", payload: "S" }, { content_type: "text", title: "Não", payload: "Não" }] });
  });

  it("0.10.4: sem pedir nada, a trava vem desligada e a pessoa é respondida toda vez", async () => {
    const livre = montarEnvDeRegras();
    const r = await criar(livre.env, regraDePostback());
    assert.equal((r.travas as { uma_vez_por_pessoa: boolean }).uma_vez_por_pessoa, false);
    for (const mid of ["a", "b"]) await postar(livre.env, webhook(itemDeAgora("postback", "PRECO", mid)));
    assert.equal(livre.graph.chamadas.length, 2);
  });

  it("uma vez por pessoa (pedida): a segunda vez não responde; outra pessoa responde; sem a trava, responde sempre", async () => {
    await criar(m.env, regraDePostback({ travas: { uma_vez_por_pessoa: true } }));
    await mandar(itemDeAgora("postback", "PRECO", "mid.1"));
    await mandar(itemDeAgora("postback", "PRECO", "mid.2"));
    assert.equal(m.graph.chamadas.length, 1);
    await mandar(itemDeAgora("postback", "PRECO", "mid.3", { sender: OUTRA }));
    assert.equal(m.graph.chamadas.length, 2);

    const livre = montarEnvDeRegras();
    await criar(livre.env, regraDePostback({ travas: { uma_vez_por_pessoa: false } }));
    for (const mid of ["a", "b", "c"]) await postar(livre.env, webhook(itemDeAgora("postback", "PRECO", mid)));
    assert.equal(livre.graph.chamadas.length, 3);
  });

  it("o reenvio da Meta (mesmo mid) não dispara de novo", async () => {
    await criar(m.env, regraDePostback({ travas: { uma_vez_por_pessoa: false } }));
    await mandar(itemDeAgora("postback", "PRECO", "mid.igual"));
    await mandar(itemDeAgora("postback", "PRECO", "mid.igual"));
    assert.equal(m.graph.chamadas.length, 1);
  });

  it("limite por hora da regra: segura o excesso e volta a responder quando a hora passa", async () => {
    await criar(m.env, regraDePostback({ travas: { uma_vez_por_pessoa: false, por_hora: 3 } }));
    for (let i = 0; i < 5; i++) await mandar(itemDeAgora("postback", "PRECO", `mid.${i}`, { timestamp: m.relogio.agora - 1000 }));
    assert.equal(m.graph.chamadas.length, 3);
    m.relogio.agora += HORA + 1000;
    await mandar(itemDeAgora("postback", "PRECO", "mid.depois", { timestamp: m.relogio.agora - 1000 }));
    assert.equal(m.graph.chamadas.length, 4);
  });

  it("limite global por hora (LIMITE_GLOBAL_POR_HORA) vale para todas as regras juntas", async () => {
    const g = montarEnvDeRegras({ LIMITE_GLOBAL_POR_HORA: "2" });
    await criar(g.env, regraDePostback({ nome: "A", travas: { uma_vez_por_pessoa: false } }));
    await criar(g.env, { nome: "B", gatilho: { tipo: "postback", payload: "OUTRO" }, acao: { texto: "b" }, travas: { uma_vez_por_pessoa: false } });
    await postar(g.env, webhook(itemDeAgora("postback", "PRECO", "1"), itemDeAgora("postback", "OUTRO", "2"), itemDeAgora("postback", "PRECO", "3")));
    assert.equal(g.graph.chamadas.length, 2);
  });

  it("o padrão global é 100 por hora", async () => {
    await criar(m.env, regraDePostback({ travas: { uma_vez_por_pessoa: false, por_hora: 200 } }));
    const itens = Array.from({ length: 105 }, (_, i) => itemDeAgora("postback", "PRECO", `g${i}`));
    await mandar(...itens);
    assert.equal(m.graph.chamadas.length, 100);
    assert.equal((await ler(await admin(m.env, "GET", "/estado"))).usados_na_ultima_hora, 100);
  });

  it("janela de 24 h: evento mais velho que 24 h é descartado (e continua na fila); de 23 h responde", async () => {
    await criar(m.env, regraDePostback({ travas: { uma_vez_por_pessoa: false } }));
    await mandar(itemDeAgora("postback", "PRECO", "velho", { timestamp: AGORA - 24 * HORA - 1000 }));
    assert.equal(m.graph.chamadas.length, 0);
    await mandar(itemDeAgora("postback", "PRECO", "ok", { timestamp: AGORA - 23 * HORA }));
    assert.equal(m.graph.chamadas.length, 1);
    assert.equal(((await (await puxar(m.env)).json()) as { eventos: unknown[] }).eventos.length, 2);
  });

  it("timestamp em segundos também é entendido", async () => {
    await criar(m.env, regraDePostback());
    await mandar(itemDeAgora("postback", "PRECO", "seg", { timestamp: Math.floor((AGORA - 1000) / 1000) }));
    assert.equal(m.graph.chamadas.length, 1);
  });

  it("nunca responde à própria conta (sender igual a recipient), nem a eco", async () => {
    await criar(m.env, regraDePalavra(["oi"], { travas: { uma_vez_por_pessoa: false } }));
    await mandar(itemDeAgora("texto", "oi", "eu", { sender: MEU_ID }));
    await mandar({ sender: { id: MEU_ID }, recipient: { id: PESSOA }, timestamp: AGORA - 1000, message: { mid: "eco", text: "oi", is_echo: true } });
    await mandar({ sender: { id: "" }, recipient: { id: MEU_ID }, timestamp: AGORA - 1000, message: { mid: "sem-remetente", text: "oi" } });
    assert.equal(m.graph.chamadas.length, 0);
  });

  it("pausa global: nenhuma regra dispara; despausar volta; a pausa só vale para o que chega depois", async () => {
    await criar(m.env, regraDePostback({ travas: { uma_vez_por_pessoa: false } }));
    assert.deepEqual(await ler(await admin(m.env, "POST", "/pausa", { pausado: true })), { pausado: true });
    await mandar(itemDeAgora("postback", "PRECO", "p1"));
    assert.equal(m.graph.chamadas.length, 0);
    assert.equal((await ler(await admin(m.env, "GET", "/estado"))).pausado, true);
    await admin(m.env, "POST", "/pausa", { pausado: false });
    await mandar(itemDeAgora("postback", "PRECO", "p2"));
    assert.equal(m.graph.chamadas.length, 1);
    assert.equal((await admin(m.env, "POST", "/pausa", { pausado: "sim" })).status, 400);
    assert.equal((await admin(m.env, "POST", "/pausa", { pausado: true, extra: 1 })).status, 400);
  });

  it("so_para (modo teste): só as pessoas da lista recebem", async () => {
    await criar(m.env, regraDePostback({ travas: { uma_vez_por_pessoa: false, so_para: [OUTRA] } }));
    await mandar(itemDeAgora("postback", "PRECO", "a"), itemDeAgora("postback", "PRECO", "b", { sender: OUTRA }));
    assert.deepEqual(m.graph.chamadas.map((c) => c.corpo.recipient.id), [OUTRA]);
  });

  it("validade (`ate`): depois dela a regra não dispara; regra desligada também não", async () => {
    const r = await criar(m.env, regraDePostback({ travas: { uma_vez_por_pessoa: false, ate: new Date(AGORA + HORA).toISOString() } }));
    await mandar(itemDeAgora("postback", "PRECO", "a"));
    assert.equal(m.graph.chamadas.length, 1);
    m.relogio.agora += 2 * HORA;
    await mandar(itemDeAgora("postback", "PRECO", "b", { timestamp: m.relogio.agora - 1000 }));
    assert.equal(m.graph.chamadas.length, 1);
    const desligada = montarEnvDeRegras();
    await criar(desligada.env, regraDePostback({ ligada: false }));
    await postar(desligada.env, webhook(itemDeAgora("postback", "PRECO", "c")));
    assert.equal(desligada.graph.chamadas.length, 0);
    assert.ok(r.id);
  });

  it("no máximo uma mensagem por evento: a primeira regra que passar vence", async () => {
    await criar(m.env, regraDePostback({ nome: "Primeira", acao: { texto: "um" } }));
    await criar(m.env, regraDePostback({ nome: "Segunda", acao: { texto: "dois" } }));
    await mandar(itemDeAgora("postback", "PRECO", "x"));
    assert.deepEqual(m.graph.chamadas.map((c) => c.corpo.message.text), ["um"]);
  });

  it("a regra travada deixa a próxima tentar", async () => {
    await criar(m.env, regraDePostback({ nome: "Primeira", acao: { texto: "um" }, travas: { so_para: [OUTRA] } }));
    await criar(m.env, regraDePostback({ nome: "Segunda", acao: { texto: "dois" } }));
    await mandar(itemDeAgora("postback", "PRECO", "x"));
    assert.deepEqual(m.graph.chamadas.map((c) => c.corpo.message.text), ["dois"]);
  });

  it("so_marcar: não responde; o evento sai da fila com para_o_claude", async () => {
    await criar(m.env, regraDePalavra(["humano", "atendente"], { acao: { so_marcar: true } }));
    await mandar(itemDeAgora("texto", "quero falar com um HUMANO", "h1"));
    assert.equal(m.graph.chamadas.length, 0);
    const { eventos } = (await (await puxar(m.env)).json()) as { eventos: Corpo[] };
    assert.equal(eventos[0]!.para_o_claude, true);
    assert.equal(eventos[0]!.respondido_por_regra, undefined);
  });

  it("so_marcar funciona sem token e junto de uma regra que responde", async () => {
    const semToken = montarEnvDeRegras({ IG_TOKEN: undefined });
    await criar(semToken.env, regraDePalavra(["humano"], { acao: { so_marcar: true } }));
    await postar(semToken.env, webhook(itemDeAgora("texto", "humano", "h")));
    assert.equal(((await (await puxar(semToken.env)).json()) as { eventos: Corpo[] }).eventos[0]!.para_o_claude, true);

    await criar(m.env, regraDePalavra(["oi"], { nome: "Responde", acao: { texto: "Olá" } }));
    await criar(m.env, regraDePalavra(["oi"], { nome: "Marca", acao: { so_marcar: true } }));
    await mandar(itemDeAgora("texto", "oi", "o1"));
    assert.equal(m.graph.chamadas.length, 1);
    const e = ((await (await puxar(m.env)).json()) as { eventos: Corpo[] }).eventos[0]!;
    assert.equal(e.para_o_claude, true);
    assert.ok(e.respondido_por_regra);
  });

  it("o evento que disparou uma regra ganha respondido_por_regra (o id dela); o que não disparou, não", async () => {
    const regra = await criar(m.env, regraDePostback());
    await mandar(itemDeAgora("postback", "PRECO", "a"), itemDeAgora("postback", "OUTRA-COISA", "b"));
    const { eventos } = (await (await puxar(m.env)).json()) as { eventos: Corpo[] };
    assert.equal(eventos[0]!.respondido_por_regra, regra.id);
    assert.ok(!("respondido_por_regra" in eventos[1]!));
    assert.ok(!("para_o_claude" in eventos[0]!));
  });
});

describe("erros da Meta e histórico", () => {
  it("erro da Meta: registra o código, não tenta de novo, e o evento fica sem respondido_por_regra", async () => {
    const graph = graphFalsa({ responder: () => Response.json({ error: { message: "Fora da janela", type: "OAuthException", code: 551, error_subcode: 1545041 } }, { status: 400 }) });
    const m = montarEnvDeRegras({}, { graph });
    await criar(m.env, regraDePostback({ travas: { uma_vez_por_pessoa: false } }));
    await postar(m.env, webhook(itemDeAgora("postback", "PRECO", "e1")));
    assert.equal(graph.chamadas.length, 1, "uma tentativa só");
    const { disparos } = await ler(await admin(m.env, "GET", "/disparos"));
    assert.equal(disparos.length, 1);
    assert.equal(disparos[0].resultado, "erro");
    assert.equal(disparos[0].codigo, "551/1545041");
    const { eventos } = (await (await puxar(m.env)).json()) as { eventos: Corpo[] };
    assert.ok(!("respondido_por_regra" in eventos[0]!));
    assert.match(JSON.stringify((await ler(await admin(m.env, "GET", "/estado"))).ultimo_problema), /erro_da_meta:551\/1545041/);
  });

  it("erro que não é da Meta (rede, HTTP sem JSON) também vira código e não derruba o webhook", async () => {
    const rede = montarEnvDeRegras({}, { graph: graphFalsa({ responder: () => Promise.reject(new TypeError("fetch failed")) }) });
    await criar(rede.env, regraDePostback());
    assert.equal((await postar(rede.env, webhook(itemDeAgora("postback", "PRECO", "e1")))).status, 200);
    assert.equal((await ler(await admin(rede.env, "GET", "/disparos"))).disparos[0].codigo, "rede");
    const http = montarEnvDeRegras({}, { graph: graphFalsa({ responder: () => new Response("caiu", { status: 502 }) }) });
    await criar(http.env, regraDePostback());
    await postar(http.env, webhook(itemDeAgora("postback", "PRECO", "e1")));
    assert.equal((await ler(await admin(http.env, "GET", "/disparos"))).disparos[0].codigo, "http_502");
  });

  it("depois de um erro, a pessoa ainda pode receber (uma vez por pessoa só conta o que deu certo)", async () => {
    let n = 0;
    const graph = graphFalsa({ responder: () => (++n === 1 ? Response.json({ error: { code: 2 } }, { status: 500 }) : Response.json({ message_id: "m" })) });
    const m = montarEnvDeRegras({}, { graph });
    await criar(m.env, regraDePostback());
    await postar(m.env, webhook(itemDeAgora("postback", "PRECO", "a")));
    await postar(m.env, webhook(itemDeAgora("postback", "PRECO", "b")));
    assert.equal(graph.chamadas.length, 2);
    assert.deepEqual((await ler(await admin(m.env, "GET", "/disparos"))).disparos.map((d: Corpo) => d.resultado), ["erro", "ok"]);
  });

  it("histórico: regra, pessoa, quando e resultado; nunca o texto da DM; paginação pelo cursor", async () => {
    const m = montarEnvDeRegras();
    const regra = await criar(m.env, regraDePalavra(["segredo"], { travas: { uma_vez_por_pessoa: false } }));
    for (const mid of ["a", "b", "c"]) await postar(m.env, webhook(itemDeAgora("texto", `meu segredo ${mid} cpf 123.456.789-00`, mid)));
    const tudo = await ler(await admin(m.env, "GET", "/disparos"));
    assert.equal(tudo.disparos.length, 3);
    assert.deepEqual(Object.keys(tudo.disparos[0]).sort(), ["codigo", "conta", "id", "pessoa", "quando", "regra_id", "regra_nome", "resultado"]);
    assert.equal(tudo.disparos[0].regra_id, regra.id);
    assert.equal(tudo.disparos[0].pessoa, PESSOA);
    assert.equal(tudo.disparos[0].resultado, "ok");
    assert.equal(tudo.disparos[0].quando, new Date(AGORA).toISOString());
    assert.ok(!JSON.stringify(tudo).includes("cpf"));
    const pagina = await ler(await admin(m.env, "GET", "/disparos?limite=2"));
    assert.equal(pagina.disparos.length, 2);
    assert.equal(pagina.tem_mais, true);
    const resto = await ler(await admin(m.env, "GET", `/disparos?after=${pagina.cursor}`));
    assert.equal(resto.disparos.length, 1);
    assert.equal(resto.tem_mais, false);
    assert.equal((await ler(await admin(m.env, "GET", "/regras"))).regras[0].disparos, 3);
  });
});

describe("responder 200 antes de processar (waitUntil)", () => {
  it("a resposta à Meta sai antes de a Graph responder; o envio termina dentro do waitUntil", async () => {
    let liberar!: () => void;
    const portao = new Promise<void>((r) => (liberar = r));
    const graph = graphFalsa({ portao });
    const m = montarEnvDeRegras({}, { graph });
    await criar(m.env, regraDePostback());
    const { ctx, esperar } = ctxFalso();
    const corpo = JSON.stringify(webhook(itemDeAgora("postback", "PRECO", "w1")));
    const { assinar } = await import("./ajuda.ts");
    const r = await worker.fetch(new Request("https://webhook.exemplo.workers.dev/webhook", { method: "POST", headers: { "x-hub-signature-256": await assinar(corpo) }, body: corpo }), m.env, ctx);
    assert.equal(r.status, 200);
    assert.equal(await r.text(), "EVENT_RECEIVED");
    // A Graph ainda está segurando a resposta: a Meta já recebeu o 200.
    await new Promise((res) => setTimeout(res, 20));
    assert.equal(graph.chamadas.length, 1, "o envio já começou, em segundo plano");
    assert.equal((await ler(await admin(m.env, "GET", "/disparos"))).disparos[0].resultado, "pendente");
    liberar();
    await esperar();
    assert.equal((await ler(await admin(m.env, "GET", "/disparos"))).disparos[0].resultado, "ok");
  });

  it("sem ctx (só os testes de antes), o envio é esperado dentro da própria chamada", async () => {
    const m = montarEnvDeRegras();
    await criar(m.env, regraDePostback());
    await postar(m.env, webhook(itemDeAgora("postback", "PRECO", "w2")));
    assert.equal(m.graph.chamadas.length, 1);
  });

  it("evento que não tem regra a ver (mensagem comum) não chama a Graph nem o waitUntil de mais", async () => {
    const m = montarEnvDeRegras();
    const { ctx, esperar } = ctxFalso();
    const corpo = JSON.stringify(webhook(itemDeAgora("texto", "bom dia", "w3")));
    const { assinar } = await import("./ajuda.ts");
    await worker.fetch(new Request("https://webhook.exemplo.workers.dev/", { method: "POST", headers: { "x-hub-signature-256": await assinar(corpo) }, body: corpo }), m.env, ctx);
    await esperar();
    assert.equal(m.graph.chamadas.length, 0);
  });
});

describe("assinatura das rotas de administração", () => {
  let m: ReturnType<typeof montarEnvDeRegras>;
  beforeEach(() => {
    m = montarEnvDeRegras();
  });

  it("válida: passa, em GET, POST, PUT e DELETE", async () => {
    assert.equal((await admin(m.env, "GET", "/regras")).status, 200);
    const r = await criar(m.env, regraDePostback());
    assert.equal((await admin(m.env, "PUT", `/regras/${r.id}`, { nome: "x" })).status, 200);
    assert.equal((await admin(m.env, "DELETE", `/regras/${r.id}`)).status, 200);
  });

  it("sem Bearer ou com Bearer errado: 401; sem RELAY_TOKEN no Worker: 503", async () => {
    assert.equal((await admin(m.env, "GET", "/regras", undefined, { bearer: null })).status, 401);
    assert.equal((await admin(m.env, "GET", "/regras", undefined, { bearer: "errado" })).status, 401);
    const sem = montarEnvDeRegras({ RELAY_TOKEN: undefined });
    assert.equal((await admin(sem.env, "GET", "/regras")).status, 503);
  });

  it("sem cabeçalhos de assinatura, 401", async () => {
    assert.equal((await admin(m.env, "GET", "/regras", undefined, { segredo: null })).status, 401);
    assert.equal((await admin(m.env, "POST", "/regras", regraDePostback(), { segredo: null })).status, 401);
  });

  it("assinatura inválida: segredo errado, lixo, mal formada", async () => {
    assert.equal((await admin(m.env, "GET", "/regras", undefined, { segredo: "outro-segredo" })).status, 401);
    assert.equal((await admin(m.env, "GET", "/regras", undefined, { assinatura: "a".repeat(64) })).status, 401);
    assert.equal((await admin(m.env, "GET", "/regras", undefined, { assinatura: "curta" })).status, 401);
  });

  it("assinatura de outro corpo, caminho ou método não vale (adulteração)", async () => {
    const dados = regraDePostback();
    assert.equal((await admin(m.env, "POST", "/regras", dados, { assinarCorpo: JSON.stringify({ ...dados, nome: "outro" }) })).status, 401);
    assert.equal((await admin(m.env, "POST", "/pausa", { pausado: true }, { assinarCaminho: "/regras" })).status, 401);
    assert.equal((await admin(m.env, "GET", "/disparos?after=0", undefined, { assinarCaminho: "/disparos?after=9" })).status, 401);
    assert.equal((await admin(m.env, "DELETE", "/regras/abc", undefined, { assinarMetodo: "GET" })).status, 401);
    assert.deepEqual((await ler(await admin(m.env, "GET", "/regras"))).regras, []);
  });

  it("assinatura velha (mais de 5 min) ou do futuro: 401; dentro da janela passa", async () => {
    const velha = await admin(m.env, "GET", "/regras", undefined, { carimbo: AGORA - 5 * 60 * 1000 - 1000 });
    assert.equal(velha.status, 401);
    assert.match((await ler(velha)).erro, /venceu/);
    assert.equal((await admin(m.env, "GET", "/regras", undefined, { carimbo: AGORA + 5 * 60 * 1000 + 1000 })).status, 401);
    assert.equal((await admin(m.env, "GET", "/regras", undefined, { carimbo: AGORA - 4 * 60 * 1000 })).status, 200);
  });

  it("anti-replay: a mesma assinatura não vale duas vezes", async () => {
    const carimbo = AGORA - 1234;
    assert.equal((await admin(m.env, "GET", "/regras", undefined, { carimbo })).status, 200);
    const repetida = await admin(m.env, "GET", "/regras", undefined, { carimbo });
    assert.equal(repetida.status, 401);
    assert.match((await ler(repetida)).erro, /já foi usada/);
  });

  it("sem ADMIN_SECRET: as rotas que escrevem respondem 503; as de leitura funcionam só com o Bearer", async () => {
    const sem = montarEnvDeRegras({ ADMIN_SECRET: undefined });
    for (const [metodo, caminho, corpo] of [["POST", "/regras", regraDePostback()], ["PUT", "/regras/x", {}], ["DELETE", "/regras/x", undefined], ["POST", "/pausa", { pausado: true }], ["PUT", "/token", { token: TOKEN_RENOVADO }]] as const) {
      const r = await admin(sem.env, metodo, caminho, corpo, { segredo: null });
      assert.equal(r.status, 503, `${metodo} ${caminho}`);
      assert.match((await ler(r)).erro, /ADMIN_SECRET/);
    }
    assert.equal((await admin(sem.env, "GET", "/regras", undefined, { segredo: null })).status, 200);
    assert.equal((await admin(sem.env, "GET", "/estado", undefined, { segredo: null })).status, 200);
    assert.equal((await admin(sem.env, "GET", "/disparos", undefined, { segredo: null })).status, 200);
    assert.equal((await ler(await admin(sem.env, "GET", "/estado", undefined, { segredo: null }))).admin_secret_configurado, false);
  });

  it("com ADMIN_SECRET, até a leitura exige a assinatura", async () => {
    assert.equal((await admin(m.env, "GET", "/regras", undefined, { segredo: null })).status, 401);
  });

  it("método errado numa rota conhecida: 405; rota desconhecida segue 404", async () => {
    assert.equal((await admin(m.env, "DELETE", "/regras")).status, 405);
    assert.equal((await admin(m.env, "GET", "/pausa")).status, 405);
    assert.equal((await admin(m.env, "POST", "/disparos", {})).status, 405);
    assert.equal((await admin(m.env, "GET", "/nada")).status, 404);
  });
});

describe("o token do Instagram: segredo, renovado e cifrado", () => {
  let logs: string[] = [];
  beforeEach(() => {
    logs = [];
    mock.method(console, "log", (...a: unknown[]) => void logs.push(a.join(" ")));
  });
  afterEach(() => mock.restoreAll());

  it("sem PUT /token, vale o segredo IG_TOKEN; depois do PUT, o renovado vence", async () => {
    const m = montarEnvDeRegras();
    await criar(m.env, regraDePostback({ travas: { uma_vez_por_pessoa: false } }));
    await postar(m.env, webhook(itemDeAgora("postback", "PRECO", "a")));
    assert.equal(m.graph.chamadas[0]!.autorizacao, `Bearer ${TOKEN_DO_SEGREDO}`);
    const r = await admin(m.env, "PUT", "/token", { token: TOKEN_RENOVADO });
    assert.equal(r.status, 200);
    await postar(m.env, webhook(itemDeAgora("postback", "PRECO", "b")));
    assert.equal(m.graph.chamadas[1]!.autorizacao, `Bearer ${TOKEN_RENOVADO}`);
  });

  it("no armazenamento o token fica cifrado (AES-GCM), nunca em texto, e muda a cada gravação (IV novo)", async () => {
    const m = montarEnvDeRegras();
    await admin(m.env, "PUT", "/token", { token: TOKEN_RENOVADO });
    const antes = m.sql.exec("SELECT valor FROM config WHERE chave = 'token_cifrado'").toArray()[0]!.valor as string;
    assert.match(antes, /^v1\.[A-Za-z0-9+/=]+\.[A-Za-z0-9+/=]+$/);
    await admin(m.env, "PUT", "/token", { token: TOKEN_RENOVADO });
    const depois = m.sql.exec("SELECT valor FROM config WHERE chave = 'token_cifrado'").toArray()[0]!.valor as string;
    assert.notEqual(antes, depois);
    // Varre o banco inteiro atrás do token em texto puro (e em base64).
    for (const tabela of ["config", "regras", "disparos", "eventos", "evento_marcas", "assinaturas_admin"]) {
      const tudo = JSON.stringify(m.sql.exec(`SELECT * FROM ${tabela}`).toArray());
      assert.ok(!tudo.includes(TOKEN_RENOVADO), `token em texto puro em ${tabela}`);
      assert.ok(!tudo.includes(Buffer.from(TOKEN_RENOVADO).toString("base64")), `token em base64 em ${tabela}`);
    }
  });

  it("nenhuma rota devolve o token, e nada do que ele toca vai para o log", async () => {
    const m = montarEnvDeRegras();
    const resposta = await admin(m.env, "PUT", "/token", { token: TOKEN_RENOVADO });
    const textos = [JSON.stringify(await ler(resposta))];
    await criar(m.env, regraDePostback());
    await postar(m.env, webhook(itemDeAgora("postback", "PRECO", "a")));
    for (const [metodo, caminho] of [["GET", "/estado"], ["GET", "/regras"], ["GET", "/disparos"]] as const) textos.push(JSON.stringify(await ler(await admin(m.env, metodo, caminho))));
    textos.push(JSON.stringify(await (await puxar(m.env)).json()));
    textos.push(logs.join("\n"));
    for (const t of textos) {
      assert.ok(!t.includes(TOKEN_RENOVADO), "vazou o renovado");
      assert.ok(!t.includes(TOKEN_DO_SEGREDO), "vazou o segredo");
      assert.ok(!t.includes("IGAA"), "vazou algo com cara de token");
    }
  });

  it("o token guardado só abre com o mesmo ADMIN_SECRET; com outro, volta a valer o segredo IG_TOKEN", async () => {
    const sql = montarEnvDeRegras().sql;
    const antes = montarEnvDeRegras({}, { sql });
    await admin(antes.env, "PUT", "/token", { token: TOKEN_RENOVADO });
    const trocado = montarEnvDeRegras({ ADMIN_SECRET: "outro-admin-secret-0123456789abcdef" }, { sql });
    await criar(antes.env, regraDePostback()); // a regra mora no mesmo banco
    await postar(trocado.env, webhook(itemDeAgora("postback", "PRECO", "a")));
    assert.equal(trocado.graph.chamadas[0]!.autorizacao, `Bearer ${TOKEN_DO_SEGREDO}`);
    const estado = await ler(await admin(trocado.env, "GET", "/estado", undefined, { segredo: "outro-admin-secret-0123456789abcdef" }));
    assert.equal(estado.token.origem, "segredo");
    assert.equal(estado.token.renovado_ilegivel, true);
  });

  it("GET /estado: de onde vem o token e quando foi gravado, sem o valor", async () => {
    const m = montarEnvDeRegras();
    const e1 = await ler(await admin(m.env, "GET", "/estado"));
    assert.deepEqual(e1.token, { presente: true, origem: "segredo", gravado_em: null });
    await admin(m.env, "PUT", "/token", { token: TOKEN_RENOVADO });
    const e2 = await ler(await admin(m.env, "GET", "/estado"));
    assert.deepEqual(e2.token, { presente: true, origem: "renovado", gravado_em: new Date(AGORA).toISOString() });
    assert.equal(e2.admin_secret_configurado, true);
    assert.equal(e2.graph_version, "v27.0");
    assert.deepEqual(e2.regras, { total: 0, ligadas: 0 });
    const nenhum = montarEnvDeRegras({ IG_TOKEN: undefined });
    assert.deepEqual((await ler(await admin(nenhum.env, "GET", "/estado"))).token, { presente: false, origem: null, gravado_em: null });
  });

  it("PUT /token valida o que recebe", async () => {
    const m = montarEnvDeRegras();
    for (const corpo of [{}, { token: 5 }, { token: "curto" }, { token: "tem espaço no meio 0123456789" }, { token: "x".repeat(5000) }, "isto não é json"]) {
      assert.equal((await admin(m.env, "PUT", "/token", corpo)).status, 400, JSON.stringify(corpo).slice(0, 40));
    }
    assert.equal(m.sql.exec("SELECT valor FROM config WHERE chave = 'token_cifrado'").toArray().length, 0);
  });

  it("sem nenhum token: a regra que responderia fica como erro sem_token (sem chamar a Graph) e o motivo aparece no estado", async () => {
    const m = montarEnvDeRegras({ IG_TOKEN: undefined });
    await criar(m.env, regraDePostback());
    await postar(m.env, webhook(itemDeAgora("postback", "PRECO", "a")));
    assert.equal(m.graph.chamadas.length, 0);
    const d = (await ler(await admin(m.env, "GET", "/disparos"))).disparos[0];
    assert.equal(d.resultado, "erro");
    assert.equal(d.codigo, "sem_token");
    assert.equal((await ler(await admin(m.env, "GET", "/estado"))).ultimo_problema.motivo, "sem_token");
    // Quando o token chega, a mesma pessoa ainda pode receber (sem_token não gasta a vez dela nem o limite).
    await admin(m.env, "PUT", "/token", { token: TOKEN_RENOVADO });
    await postar(m.env, webhook(itemDeAgora("postback", "PRECO", "b")));
    assert.equal(m.graph.chamadas.length, 1);
  });
});

describe("privacidade do log com regras disparando", () => {
  let logs: string[] = [];
  beforeEach(() => {
    logs = [];
    mock.method(console, "log", (...a: unknown[]) => void logs.push(a.join(" ")));
  });
  afterEach(() => mock.restoreAll());

  it("só contagens e códigos: nunca texto da DM, texto da regra, id de pessoa, id de regra nem token", async () => {
    const graph = graphFalsa({ responder: (c) => (c.corpo.recipient.id === OUTRA ? Response.json({ error: { code: 10, message: "texto da meta com meu cpf" } }, { status: 400 }) : Response.json({ ok: true })) });
    const m = montarEnvDeRegras({}, { graph });
    const regra = await criar(m.env, regraDePalavra(["cpf"], { acao: { texto: "RESPOSTA-SECRETA-DA-REGRA" }, travas: { uma_vez_por_pessoa: false } }));
    await postar(m.env, webhook(itemDeAgora("texto", "meu cpf é 123.456.789-00", "mid.privado"), itemDeAgora("texto", "outro cpf", "mid.privado2", { sender: OUTRA })));
    const tudo = logs.join("\n");
    assert.match(tudo, /1 enviada\(s\), 1 erro\(s\)/);
    for (const proibido of ["123.456.789-00", "RESPOSTA-SECRETA", PESSOA, OUTRA, "mid.privado", regra.id, TOKEN_DO_SEGREDO, "texto da meta"]) assert.ok(!tudo.includes(proibido), `vazou: ${proibido}`);
  });
});

describe("compatibilidade com a fila de antes", () => {
  it("/pull continua com o mesmo formato (sem os campos novos) para quem não tem regra", async () => {
    const m = montarEnvDeRegras();
    await postar(m.env, webhook(itemDeAgora("postback", "PRECO", "a")));
    const { eventos } = (await (await puxar(m.env)).json()) as { eventos: Corpo[] };
    assert.deepEqual(Object.keys(eventos[0]!).sort(), ["id", "payload", "recipient_id", "referral", "sender_id", "texto", "timestamp", "tipo", "titulo"].sort());
  });

  it("os segredos de antes ainda são os mesmos três", () => {
    assert.deepEqual(Object.keys(SEGREDOS), ["VERIFY_TOKEN", "APP_SECRET", "RELAY_TOKEN"]);
    assert.equal(ADMIN.length > 16, true);
  });
});
