// Várias contas no mesmo Worker: os tokens de todos os clientes (cifrados, um por token), o evento respondido com o token da conta que
// recebeu, regras por conta, 50 regras e teto por hora por conta, pausa por conta, migração das regras sem dono e a convivência com o
// Worker de token único. Sem rede: a Graph é falsa e os tokens abaixo não são reais.

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import { resolverTokenDaConta } from "../src/motor.ts";
import { admin, AGORA, graphFalsa, itemDeAgora, montarEnvDeRegras, postar, puxar, TOKEN_DO_SEGREDO, TOKEN_RENOVADO, webhook, ADMIN } from "./ajuda.ts";

type Corpo = Record<string, any>;
const ler = async (r: Response): Promise<Corpo> => (await r.json()) as Corpo;

// Contas e tokens de teste (nada disto é real).
const LOJA = "17841400000000111";
const FILIAL = "17841400000000222";
const ESTUDIO = "17841400000000333";
const SEM_TOKEN = "17841400000000444";
const TOKEN_1 = "EAAtokenUmDeTesteMARCADO0123456789abcdef"; // cobre LOJA e FILIAL
const TOKEN_2 = "EAAtokenDoisDeTesteMARCADO0123456789abcde"; // cobre ESTUDIO
const PESSOA_A = "17841400000001111";
const PESSOA_B = "17841400000002222";
const H = 60 * 60 * 1000;

const TOKENS = {
  tokens: [
    { token: TOKEN_1, contas: [{ id: LOJA, arroba: "lojadaana" }, { id: FILIAL, arroba: "filial_sul" }] },
    { token: TOKEN_2, contas: [{ id: ESTUDIO, arroba: "estudio_mia" }] },
  ],
};

type Montagem = ReturnType<typeof montarEnvDeRegras>;
const ligar = async (m: Montagem, corpo: Corpo = TOKENS): Promise<Corpo> => {
  const r = await admin(m.env, "PUT", "/tokens", corpo);
  assert.equal(r.status, 200, JSON.stringify(await r.clone().json()));
  return ler(r);
};
const regra = (extra: Corpo = {}): Corpo => ({ nome: "Preço", gatilho: { tipo: "postback", payload: "PRECO" }, acao: { texto: "O preço é R$ 10." }, ...extra });
async function criar(m: Montagem, dados: Corpo): Promise<Corpo> {
  const r = await admin(m.env, "POST", "/regras", dados);
  assert.equal(r.status, 201, JSON.stringify(await r.clone().json()));
  return ((await ler(r)) as { regra: Corpo }).regra;
}
const evento = (conta: string, mid: string, extra: { sender?: string; payload?: string } = {}) => itemDeAgora("postback", extra.payload ?? "PRECO", mid, { recipient: conta, sender: extra.sender ?? PESSOA_A });
const semToken = (valor: unknown): void => {
  const t = typeof valor === "string" ? valor : JSON.stringify(valor);
  for (const token of [TOKEN_1, TOKEN_2, TOKEN_DO_SEGREDO, TOKEN_RENOVADO]) assert.ok(!t.includes(token), "um token apareceu");
};

describe("PUT /tokens: todos os tokens de uma vez, cifrados", () => {
  let m: Montagem;
  beforeEach(() => {
    m = montarEnvDeRegras({ IG_TOKEN: undefined });
  });

  it("guarda os dois tokens e as três contas; devolve só quantos e quando, nunca token", async () => {
    const r = await ligar(m);
    assert.deepEqual(r, { ok: true, tokens: 2, contas: 3, regras_migradas: 0, gravado_em: new Date(AGORA).toISOString() });
    semToken(r);
    const e = await ler(await admin(m.env, "GET", "/estado"));
    semToken(e);
    assert.equal(e.multicontas, true);
    assert.deepEqual(e.contas.map((c: Corpo) => [c.id, c.arroba, c.token]), [[LOJA, "lojadaana", 1], [FILIAL, "filial_sul", 1], [ESTUDIO, "estudio_mia", 2]]);
    assert.deepEqual(e.token, { presente: true, origem: "contas", gravado_em: new Date(AGORA).toISOString() });
    assert.deepEqual(e.tokens, { total: 2, ilegiveis: 0 });
  });

  it("no armazenamento cada token é um texto cifrado próprio (AES-GCM), nunca em texto puro nem em base64, e muda a cada gravação", async () => {
    await ligar(m);
    const antes = m.sql.exec("SELECT blob FROM tokens ORDER BY posicao").toArray().map((l) => l.blob as string);
    assert.equal(antes.length, 2);
    assert.notEqual(antes[0], antes[1]);
    await ligar(m);
    const depois = m.sql.exec("SELECT blob FROM tokens ORDER BY posicao").toArray().map((l) => l.blob as string);
    assert.notDeepEqual(antes, depois, "IV novo a cada gravação");
    for (const tabela of ["tokens", "contas_do_token", "config", "regras", "disparos", "eventos"]) {
      const tudo = JSON.stringify(m.sql.exec(`SELECT * FROM ${tabela}`).toArray());
      for (const t of [TOKEN_1, TOKEN_2]) {
        assert.ok(!tudo.includes(t), `token em texto puro em ${tabela}`);
        assert.ok(!tudo.includes(Buffer.from(t).toString("base64")), `token em base64 em ${tabela}`);
      }
    }
  });

  it("substitui tudo: o que não veio sai; lista vazia apaga os tokens", async () => {
    await ligar(m);
    await ligar(m, { tokens: [{ token: TOKEN_2, contas: [{ id: ESTUDIO, arroba: "estudio_mia" }] }] });
    assert.deepEqual((await ler(await admin(m.env, "GET", "/estado"))).contas.map((c: Corpo) => c.id), [ESTUDIO]);
    const vazio = await ligar(m, { tokens: [] });
    assert.equal(vazio.contas, 0);
    const e = await ler(await admin(m.env, "GET", "/estado"));
    assert.deepEqual(e.contas, []);
    assert.deepEqual(e.token, { presente: false, origem: null, gravado_em: null });
  });

  it("valida o que recebe: corpo ruim, token curto, conta sem ID, conta repetida, token sem conta, primeira que não existe", async () => {
    const ruins: Array<[unknown, RegExp]> = [
      ["isto não é json", /não é um JSON válido/],
      [{}, /Mande \{"tokens"/],
      [{ tokens: "x" }, /Mande \{"tokens"/],
      [{ tokens: [{ token: "curto", contas: [{ id: LOJA }] }] }, /token 1 não serve/],
      [{ tokens: [{ token: TOKEN_1, contas: [{ id: "abc" }] }] }, /sem ID numérico/],
      [{ tokens: [{ token: TOKEN_1, contas: [] }] }, /não alcança nenhuma conta/],
      [{ tokens: [{ token: TOKEN_1, contas: [{ id: LOJA }] }, { token: TOKEN_2, contas: [{ id: LOJA }] }] }, /aparece em mais de um token/],
      [{ tokens: [{ token: TOKEN_1, contas: [{ id: LOJA }] }], primeira: FILIAL }, /não está entre as contas/],
      [{ tokens: [{ token: TOKEN_1, contas: [{ id: LOJA }], extra: 1 }] }, /Mande \{"tokens"/],
    ];
    for (const [corpo, frase] of ruins) {
      const r = await admin(m.env, "PUT", "/tokens", corpo);
      assert.equal(r.status, 400, JSON.stringify(corpo));
      assert.match((await ler(r)).erro, frase);
    }
    assert.equal(m.sql.exec("SELECT COUNT(*) AS n FROM tokens").toArray()[0]!.n, 0, "nada foi gravado");
  });

  it("precisa do ADMIN_SECRET e da assinatura, como as outras escritas", async () => {
    const sem = montarEnvDeRegras({ ADMIN_SECRET: undefined });
    assert.equal((await admin(sem.env, "PUT", "/tokens", TOKENS, { segredo: null })).status, 503);
    assert.equal((await admin(m.env, "PUT", "/tokens", TOKENS, { assinatura: "0".repeat(64) })).status, 401);
    assert.equal((await admin(m.env, "PUT", "/tokens", TOKENS, { bearer: "errado" })).status, 401);
  });

  it("o token único de antes (PUT /token) vira recusa clara depois que o Worker conhece contas, e o de antes segue valendo antes", async () => {
    const antes = await admin(m.env, "PUT", "/token", { token: TOKEN_RENOVADO });
    assert.equal(antes.status, 200);
    await ligar(m);
    const depois = await admin(m.env, "PUT", "/token", { token: TOKEN_RENOVADO });
    assert.equal(depois.status, 409);
    assert.match((await ler(depois)).erro, /guarda os tokens de várias contas/);
  });
});

describe("um evento de cada conta é respondido com o token certo", () => {
  let m: Montagem;
  beforeEach(async () => {
    m = montarEnvDeRegras({ IG_TOKEN: undefined });
    await ligar(m);
  });

  it("LOJA e FILIAL respondem com o token 1, ESTUDIO com o token 2, cada uma pela rota da própria conta", async () => {
    await criar(m, regra({ contas: [LOJA, FILIAL, ESTUDIO], travas: { uma_vez_por_pessoa: false } }));
    assert.equal((await postar(m.env, webhook(evento(LOJA, "e1"), evento(FILIAL, "e2"), evento(ESTUDIO, "e3")))).status, 200);
    assert.deepEqual(
      m.graph.chamadas.map((c) => [c.url, c.autorizacao, c.corpo.recipient.id]),
      [
        [`https://graph.facebook.com/v27.0/${LOJA}/messages`, `Bearer ${TOKEN_1}`, PESSOA_A],
        [`https://graph.facebook.com/v27.0/${FILIAL}/messages`, `Bearer ${TOKEN_1}`, PESSOA_A],
        [`https://graph.facebook.com/v27.0/${ESTUDIO}/messages`, `Bearer ${TOKEN_2}`, PESSOA_A],
      ],
    );
    const { disparos } = await ler(await admin(m.env, "GET", "/disparos"));
    assert.deepEqual(disparos.map((d: Corpo) => [d.conta, d.resultado]), [[LOJA, "ok"], [FILIAL, "ok"], [ESTUDIO, "ok"]]);
  });

  it("GRAPH_VERSION vale na rota da conta", async () => {
    const outro = montarEnvDeRegras({ IG_TOKEN: undefined, GRAPH_VERSION: "v29.0" });
    await ligar(outro);
    await criar(outro, regra({ contas: [ESTUDIO] }));
    await postar(outro.env, webhook(evento(ESTUDIO, "e1")));
    assert.equal(outro.graph.chamadas[0]!.url, `https://graph.facebook.com/v29.0/${ESTUDIO}/messages`);
  });

  it("o evento de uma conta sem token fica sem resposta (sem_token, sem chamar a Graph), mesmo com o segredo IG_TOKEN no Worker", async () => {
    const comSegredo = montarEnvDeRegras({ IG_TOKEN: TOKEN_DO_SEGREDO });
    await ligar(comSegredo, { tokens: [{ token: TOKEN_1, contas: [{ id: LOJA, arroba: "lojadaana" }] }, { token: TOKEN_2, contas: [{ id: SEM_TOKEN, arroba: "outra" }] }] });
    // O token 2 só abre com o mesmo ADMIN_SECRET: com outro segredo, ele não abre e a conta fica sem token.
    comSegredo.sql.exec("UPDATE tokens SET blob = 'v1.AAAA.BBBB' WHERE posicao = 2");
    await criar(comSegredo, regra({ contas: [LOJA, SEM_TOKEN], travas: { uma_vez_por_pessoa: false } }));
    await postar(comSegredo.env, webhook(evento(SEM_TOKEN, "e1"), evento(LOJA, "e2")));
    assert.equal(comSegredo.graph.chamadas.length, 1);
    assert.equal(comSegredo.graph.chamadas[0]!.autorizacao, `Bearer ${TOKEN_1}`);
    const { disparos } = await ler(await admin(comSegredo.env, "GET", "/disparos"));
    assert.deepEqual(disparos.map((d: Corpo) => [d.conta, d.resultado, d.codigo]), [[SEM_TOKEN, "erro", "sem_token"], [LOJA, "ok", null]]);
    const e = await ler(await admin(comSegredo.env, "GET", "/estado"));
    assert.deepEqual(e.tokens, { total: 2, ilegiveis: 1 });
    assert.equal(e.token.renovado_ilegivel, true);
  });

  it("o token por ID é o mesmo caminho que o agendamento vai usar: resolverTokenDaConta", async () => {
    const fila = m.env.FILA.get(m.env.FILA.idFromName("principal"));
    assert.deepEqual(await resolverTokenDaConta(m.env, fila, FILIAL), { token: TOKEN_1, origem: "conta" });
    assert.deepEqual(await resolverTokenDaConta(m.env, fila, ESTUDIO), { token: TOKEN_2, origem: "conta" });
    assert.equal(await resolverTokenDaConta(m.env, fila, SEM_TOKEN), null);
  });
});

describe("regras por conta", () => {
  let m: Montagem;
  beforeEach(async () => {
    m = montarEnvDeRegras({ IG_TOKEN: undefined });
    await ligar(m);
  });

  it("a regra de uma conta só dispara para os eventos dela", async () => {
    await criar(m, regra({ contas: [LOJA] }));
    await postar(m.env, webhook(evento(FILIAL, "e1"), evento(ESTUDIO, "e2")));
    assert.equal(m.graph.chamadas.length, 0);
    await postar(m.env, webhook(evento(LOJA, "e3")));
    assert.deepEqual(m.graph.chamadas.map((c) => c.url), [`https://graph.facebook.com/v27.0/${LOJA}/messages`]);
  });

  it("a mesma pessoa pode ser respondida por duas contas (uma vez por pessoa vale por regra, e a regra é uma só)", async () => {
    await criar(m, regra({ contas: [LOJA, FILIAL], travas: { uma_vez_por_pessoa: true } }));
    await postar(m.env, webhook(evento(LOJA, "e1"), evento(FILIAL, "e2")));
    assert.equal(m.graph.chamadas.length, 1, "uma vez por pessoa, na regra");
  });

  it("sem `contas`, a regra nova vai para a primeira conta; `contas` aparece na regra e na lista", async () => {
    const r = await criar(m, regra());
    assert.deepEqual(r.contas, [LOJA]);
    const lista = await ler(await admin(m.env, "GET", "/regras"));
    assert.deepEqual(lista.regras[0].contas, [LOJA]);
    await postar(m.env, webhook(evento(FILIAL, "e1")));
    assert.equal(m.graph.chamadas.length, 0);
  });

  it("valida `contas`: lista, vazia, ID ruim, conta que o Worker não conhece", async () => {
    const casos: Array<[unknown, RegExp]> = [
      ["x", /lista de IDs/],
      [[], /ao menos uma conta/],
      [[5], /ID numérico/],
      [[SEM_TOKEN], /não está no Worker/],
    ];
    for (const [contas, frase] of casos) {
      const r = await admin(m.env, "POST", "/regras", regra({ contas }));
      assert.equal(r.status, 400, JSON.stringify(contas));
      assert.match((await ler(r)).erro, frase);
    }
  });

  it("antes de receber os tokens, `contas` é recusado com a frase de enviar os tokens", async () => {
    const novo = montarEnvDeRegras({ IG_TOKEN: undefined });
    const r = await admin(novo.env, "POST", "/regras", regra({ contas: [LOJA] }));
    assert.equal(r.status, 400);
    assert.match((await ler(r)).erro, /envie os tokens ao Worker \(ig_enviar_token_ao_webhook\)/);
  });

  it("editar `contas` troca a lista; conta que não existe é recusada e a regra fica como estava", async () => {
    const r = await criar(m, regra({ contas: [LOJA] }));
    const ok = await admin(m.env, "PUT", `/regras/${r.id}`, { contas: [FILIAL, ESTUDIO] });
    assert.equal(ok.status, 200);
    assert.deepEqual((await ler(ok)).regra.contas, [FILIAL, ESTUDIO]);
    const ruim = await admin(m.env, "PUT", `/regras/${r.id}`, { contas: [SEM_TOKEN] });
    assert.equal(ruim.status, 400);
    assert.deepEqual((await ler(await admin(m.env, "GET", "/regras"))).regras[0].contas, [FILIAL, ESTUDIO]);
  });

  it("50 regras POR CONTA: a conta cheia recusa, as outras seguem, e a regra de várias contas conta em cada uma", async () => {
    for (let i = 0; i < 50; i++) await criar(m, regra({ nome: `R${i}`, contas: [LOJA] }));
    const cheia = await admin(m.env, "POST", "/regras", regra({ contas: [LOJA] }));
    assert.equal(cheia.status, 409);
    assert.match((await ler(cheia)).erro, /A conta @lojadaana já tem 50 regras/);
    const dupla = await admin(m.env, "POST", "/regras", regra({ contas: [FILIAL, LOJA] }));
    assert.equal(dupla.status, 409, "a conta cheia segura a regra de duas");
    assert.equal((await admin(m.env, "POST", "/regras", regra({ contas: [FILIAL] }))).status, 201);
    assert.equal((await admin(m.env, "POST", "/regras", regra({ contas: [ESTUDIO, FILIAL] }))).status, 201);
    // Editar para incluir a conta cheia também é recusado.
    const outra = ((await ler(await admin(m.env, "GET", "/regras"))).regras as Corpo[]).find((r) => r.contas.length === 1 && r.contas[0] === FILIAL)!;
    assert.equal((await admin(m.env, "PUT", `/regras/${outra.id}`, { contas: [FILIAL, LOJA] })).status, 409);
    // Editar a regra da própria conta cheia (sem mudar as contas) continua valendo.
    const daLoja = ((await ler(await admin(m.env, "GET", "/regras"))).regras as Corpo[]).find((r) => r.contas[0] === LOJA)!;
    assert.equal((await admin(m.env, "PUT", `/regras/${daLoja.id}`, { nome: "Novo nome" })).status, 200);
  });

  it("teto por hora POR CONTA: a conta que bateu no teto segura, a outra segue; a hora passa e volta", async () => {
    const baixo = montarEnvDeRegras({ IG_TOKEN: undefined, LIMITE_GLOBAL_POR_HORA: "2" });
    await ligar(baixo);
    await criar(baixo, regra({ contas: [LOJA, FILIAL], travas: { uma_vez_por_pessoa: false } }));
    const dois = (conta: string, base: string) => webhook(evento(conta, `${base}1`), evento(conta, `${base}2`, { sender: PESSOA_B }), evento(conta, `${base}3`, { sender: "17841400000003333" }));
    await postar(baixo.env, dois(LOJA, "l"));
    assert.equal(baixo.graph.chamadas.length, 2, "a LOJA parou no teto de 2");
    await postar(baixo.env, dois(FILIAL, "f"));
    assert.equal(baixo.graph.chamadas.length, 4, "a FILIAL tem o teto dela");
    const e = await ler(await admin(baixo.env, "GET", "/estado"));
    assert.deepEqual(e.contas.map((c: Corpo) => [c.id, c.usados_na_ultima_hora]), [[LOJA, 2], [FILIAL, 2], [ESTUDIO, 0]]);
    baixo.relogio.agora += H + 1000;
    await postar(baixo.env, webhook(itemDeAgora("postback", "PRECO", "l9", { recipient: LOJA, sender: PESSOA_A, timestamp: baixo.relogio.agora - 1000 })));
    assert.equal(baixo.graph.chamadas.length, 5);
  });

  it("o histórico e a fila filtram por conta (e os eventos de cada conta não aparecem na outra)", async () => {
    await criar(m, regra({ contas: [LOJA, FILIAL], travas: { uma_vez_por_pessoa: false } }));
    await postar(m.env, webhook(evento(LOJA, "e1"), evento(FILIAL, "e2"), evento(LOJA, "e3")));
    const daLoja = await ler(await admin(m.env, "GET", `/disparos?conta=${LOJA}`));
    assert.deepEqual(daLoja.disparos.map((d: Corpo) => d.conta), [LOJA, LOJA]);
    assert.equal((await admin(m.env, "GET", "/disparos?conta=abc")).status, 400);
    const fila = await ler(await puxar(m.env, `?conta=${FILIAL}`));
    assert.deepEqual(fila.eventos.map((e: Corpo) => e.recipient_id), [FILIAL]);
    assert.equal(fila.cursor, fila.eventos[0].id);
    assert.equal((await puxar(m.env, "?conta=xx")).status, 400);
    const todos = await ler(await puxar(m.env));
    assert.equal(todos.eventos.length, 3);
  });
});

describe("pausa por conta", () => {
  let m: Montagem;
  beforeEach(async () => {
    m = montarEnvDeRegras({ IG_TOKEN: undefined });
    await ligar(m);
    await criar(m, regra({ contas: [LOJA, FILIAL, ESTUDIO], travas: { uma_vez_por_pessoa: false } }));
  });
  const mandarTodas = async (base: string) => {
    m.graph.chamadas.length = 0;
    await postar(m.env, webhook(evento(LOJA, `${base}1`), evento(FILIAL, `${base}2`), evento(ESTUDIO, `${base}3`)));
    return m.graph.chamadas.map((c) => c.url.split("/")[4]);
  };

  it("sem conta pausa todas; com conta pausa só ela", async () => {
    assert.deepEqual(await ler(await admin(m.env, "POST", "/pausa", { pausado: true, conta: FILIAL })), { pausado: false, pausadas: [FILIAL], conta: FILIAL, conta_pausada: true });
    assert.deepEqual(await mandarTodas("a"), [LOJA, ESTUDIO]);
    assert.deepEqual(await ler(await admin(m.env, "POST", "/pausa", { pausado: true })), { pausado: true });
    assert.deepEqual(await mandarTodas("b"), []);
  });

  it("religar uma conta com a pausa geral ligada deixa as outras pausadas; religar todas zera tudo", async () => {
    await admin(m.env, "POST", "/pausa", { pausado: true });
    const r = await ler(await admin(m.env, "POST", "/pausa", { pausado: false, conta: ESTUDIO }));
    assert.equal(r.pausado, false);
    assert.deepEqual(r.pausadas.sort(), [LOJA, FILIAL].sort());
    assert.deepEqual(await mandarTodas("a"), [ESTUDIO]);
    assert.deepEqual(await ler(await admin(m.env, "POST", "/pausa", { pausado: false })), { pausado: false });
    assert.deepEqual(await mandarTodas("b"), [LOJA, FILIAL, ESTUDIO]);
    assert.deepEqual((await ler(await admin(m.env, "GET", "/regras"))).pausadas, []);
  });

  it("pausar conta desconhecida, ou antes de o Worker conhecer contas, é recusado com frase clara", async () => {
    const r = await admin(m.env, "POST", "/pausa", { pausado: true, conta: SEM_TOKEN });
    assert.equal(r.status, 400);
    assert.match((await ler(r)).erro, /não está no Worker/);
    const novo = montarEnvDeRegras({ IG_TOKEN: undefined });
    const s = await admin(novo.env, "POST", "/pausa", { pausado: true, conta: LOJA });
    assert.equal(s.status, 400);
    assert.match((await ler(s)).erro, /ainda não conhece nenhuma conta/);
    assert.equal((await admin(m.env, "POST", "/pausa", { pausado: true, outra: 1 })).status, 400);
  });

  it("o estado diz quais contas estão pausadas", async () => {
    await admin(m.env, "POST", "/pausa", { pausado: true, conta: LOJA });
    const e = await ler(await admin(m.env, "GET", "/estado"));
    assert.deepEqual(e.pausadas, [LOJA]);
    assert.deepEqual(e.contas.map((c: Corpo) => c.pausada), [true, false, false]);
  });
});

describe("migração: regras sem dono vão para a conta configurada (a primeira)", () => {
  it("as regras de antes ganham `contas: [primeira]` na hora em que os tokens chegam", async () => {
    const m = montarEnvDeRegras({ IG_TOKEN: TOKEN_DO_SEGREDO });
    const a = await criar(m, regra({ nome: "Antiga 1" }));
    const b = await criar(m, regra({ nome: "Antiga 2", gatilho: { tipo: "postback", payload: "OUTRA" } }));
    assert.equal(a.contas, undefined);
    // Antes dos tokens, a regra sem dono ainda vale para qualquer conta (o Worker de token único).
    await postar(m.env, webhook(evento(ESTUDIO, "e0")));
    assert.equal(m.graph.chamadas.length, 1);
    assert.equal(m.graph.chamadas[0]!.autorizacao, `Bearer ${TOKEN_DO_SEGREDO}`);
    assert.equal(m.graph.chamadas[0]!.url, "https://graph.instagram.com/v27.0/me/messages", "o token de antes é do login do Instagram: rota de antes");

    const r = await ligar(m, { ...TOKENS, primeira: ESTUDIO });
    assert.equal(r.regras_migradas, 2);
    const lista = (await ler(await admin(m.env, "GET", "/regras"))).regras as Corpo[];
    assert.deepEqual(lista.map((x) => [x.id, x.contas]), [[a.id, [ESTUDIO]], [b.id, [ESTUDIO]]]);
    // Os dados da regra (nome, gatilho, ação, travas) ficam como estavam.
    assert.equal(lista[0]!.nome, "Antiga 1");
    assert.equal(lista[0]!.acao.texto, "O preço é R$ 10.");
    // Gravar de novo não migra nada (já têm dono) nem muda a dona.
    assert.equal((await ligar(m)).regras_migradas, 0);
    assert.deepEqual(((await ler(await admin(m.env, "GET", "/regras"))).regras as Corpo[]).map((x) => x.contas), [[ESTUDIO], [ESTUDIO]]);
  });

  it("sem `primeira`, vale a primeira conta do primeiro token; a conta configurada vai na frente da lista de contas", async () => {
    const m = montarEnvDeRegras({ IG_TOKEN: undefined });
    await criar(m, regra());
    await ligar(m);
    assert.deepEqual(((await ler(await admin(m.env, "GET", "/regras"))).regras as Corpo[])[0]!.contas, [LOJA]);
    const n = montarEnvDeRegras({ IG_TOKEN: undefined });
    await ligar(n, { ...TOKENS, primeira: FILIAL });
    assert.deepEqual((await ler(await admin(n.env, "GET", "/estado"))).contas.map((c: Corpo) => c.id), [FILIAL, LOJA, ESTUDIO]);
    const r = await criar(n, regra());
    assert.deepEqual(r.contas, [FILIAL]);
  });

  it("os disparos de antes (sem conta) continuam no histórico, sem conta", async () => {
    const m = montarEnvDeRegras({ IG_TOKEN: TOKEN_DO_SEGREDO });
    await criar(m, regra());
    await postar(m.env, webhook(evento(LOJA, "e0")));
    m.sql.exec("UPDATE disparos SET conta_id = NULL");
    const { disparos } = await ler(await admin(m.env, "GET", "/disparos"));
    assert.equal(disparos[0].conta, null);
    assert.equal(disparos[0].resultado, "ok");
  });
});

describe("compatibilidade com o Worker de token único", () => {
  it("sem nenhuma conta no Worker: o segredo IG_TOKEN e o token renovado funcionam como sempre, e a regra sem dono vale para qualquer conta", async () => {
    const m = montarEnvDeRegras({ IG_TOKEN: TOKEN_DO_SEGREDO });
    await criar(m, regra({ travas: { uma_vez_por_pessoa: false } }));
    await postar(m.env, webhook(evento(LOJA, "e1")));
    assert.equal(m.graph.chamadas[0]!.autorizacao, `Bearer ${TOKEN_DO_SEGREDO}`);
    await admin(m.env, "PUT", "/token", { token: TOKEN_RENOVADO });
    await postar(m.env, webhook(evento(LOJA, "e2")));
    assert.equal(m.graph.chamadas[1]!.autorizacao, `Bearer ${TOKEN_RENOVADO}`);
    const e = await ler(await admin(m.env, "GET", "/estado"));
    assert.equal(e.token.origem, "renovado");
    assert.deepEqual(e.contas, []);
  });

  it("o token do login do Instagram (IGAA) do Worker de antes segue pela rota de antes (graph.instagram.com/me)", async () => {
    const m = montarEnvDeRegras({ IG_TOKEN: "IGAAdoLoginDoInstagram0123456789abcdef" });
    await criar(m, regra());
    await postar(m.env, webhook(evento(LOJA, "e1")));
    assert.equal(m.graph.chamadas[0]!.url, "https://graph.instagram.com/v27.0/me/messages");
  });

  it("um conector de antes (sem `contas`) cria regra e o Worker põe na primeira conta; o `/estado` e a lista seguem com os campos de antes", async () => {
    const m = montarEnvDeRegras({ IG_TOKEN: undefined });
    await ligar(m);
    const r = await admin(m.env, "POST", "/regras", regra());
    assert.equal(r.status, 201);
    const e = await ler(await admin(m.env, "GET", "/estado"));
    for (const campo of ["pausado", "regras", "token", "admin_secret_configurado", "limite_global_por_hora", "usados_na_ultima_hora", "graph_version", "ultimo_problema"]) assert.ok(campo in e, campo);
  });
});

describe("privacidade do log com várias contas", () => {
  let logs: string[] = [];
  beforeEach(() => {
    logs = [];
    mock.method(console, "log", (...a: unknown[]) => void logs.push(a.join(" ")));
  });
  afterEach(() => mock.restoreAll());

  it("nem token, nem ID de conta, nem @, nem pessoa, nem regra vão para o log", async () => {
    const m = montarEnvDeRegras({ IG_TOKEN: undefined });
    await ligar(m);
    const r = await criar(m, regra({ contas: [LOJA, ESTUDIO] }));
    await postar(m.env, webhook(evento(LOJA, "mid.privado"), evento(ESTUDIO, "mid.outro", { sender: PESSOA_B }), evento(SEM_TOKEN, "mid.sem")));
    const tudo = logs.join("\n");
    assert.match(tudo, /2 enviada\(s\)/);
    for (const proibido of [TOKEN_1, TOKEN_2, LOJA, FILIAL, ESTUDIO, SEM_TOKEN, "lojadaana", "estudio_mia", PESSOA_A, PESSOA_B, r.id, "mid.privado", ADMIN]) assert.ok(!tudo.includes(proibido), `vazou: ${proibido}`);
  });
});
