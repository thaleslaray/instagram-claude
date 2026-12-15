// 0.12.0: regras de resposta automática no Worker do webhook com fila, geridas pelo conector. (1) conferência da regra antes do
// formulário (e o acordo com a do Worker); (2) cliente das rotas de administração (assinatura, erros, segredos); (3) configuração
// do segredo de administração; (4) as sete ferramentas, com o Worker de verdade da pasta webhook-fila/ sobre SQLite em memória
// e a Graph do Instagram falsa; (5) o contrato ponta a ponta. Nada sai da máquina.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { FERRAMENTAS_COM_FORMULARIO_SO_AO_RETOMAR, FERRAMENTAS_DE_REGRAS_SO_COM_FORMULARIO } from "../src/escrita.ts";
import {
  assinarAdmin,
  blocosDaRegra,
  chamarAdmin,
  conferirEdicao,
  conferirRegra,
  enviarTokenAoWebhook,
  fraseDoGatilho,
  linhasDaAcao,
  linhasDasTravas,
  reenviarTokenAposRenovar,
  type DadosDaRegra,
} from "../src/regras.ts";
import { esquecerSegredos } from "../src/segredos.ts";
import { INSTRUCOES } from "../src/servidor.ts";
import type { Executor } from "../src/sistema.ts";
import { conferirSegredoDeAdminDoWebhook, resolverWebhook, sincronizarWebhookComACodeTab, type Webhook } from "../src/webhook-fila.ts";
import { montar, type Montagem } from "./ajuda.ts";
import { aceitar, chamar, conectarComFormulario, formularioDe, recusar, textoDe, voltar, type Cliente, type Resultado } from "./formulario-ajuda.ts";
import { CONTA_TESTE, TOKEN_TESTE } from "./graph-falsa.ts";
import { validarNovaRegra } from "../../webhook-fila/src/regra.ts";
import worker from "../../webhook-fila/src/index.ts";
import { itemDeAgora, montarEnvDeRegras, postar, puxar, webhook as corpoDoWebhook } from "../../webhook-fila/test/ajuda.ts";

const URL_DO_WORKER = "https://instagram-webhook-minimo.exemplo.workers.dev";
const TOKEN = "relay-token-de-teste-0123456789abcdef";
const ADMIN = "admin-segredo-de-teste-0123456789abcdef";
const PESSOA = "17841400000000111";
const URL_LOJA = "https://exemplo.com.br/loja";

const regraDePreco = (extra: Record<string, unknown> = {}) => ({
  nome: "Preço",
  gatilho: { tipo: "palavra_chave_dm", palavras: ["preço", "valor"] },
  acao: { texto: "O curso custa R$ 297.", botoes: [{ titulo: "Comprar", url: URL_LOJA }] },
  ...extra,
});

// ================================================================================================
// (1) Conferência da regra
// ================================================================================================

describe("0.12.0: conferir a regra antes de abrir o formulário", () => {
  const agora = Date.UTC(2026, 11, 8);

  it("regra válida: padrões das travas, nome sem espaços, palavras limpas", () => {
    const r = conferirRegra({ nome: "  Preço ", gatilho: { tipo: "palavra_chave_dm", palavras: [" preço "] }, acao: { texto: "Oi" } }, agora);
    assert.deepEqual(r, { nome: "Preço", ligada: true, gatilho: { tipo: "palavra_chave_dm", palavras: ["preço"], modo: "contem" }, acao: { texto: "Oi" }, travas: { uma_vez_por_pessoa: false, por_hora: 30, ate: null, so_para: null } });
    assert.equal(conferirRegra({ nome: "x", ligada: false, gatilho: { tipo: "postback", payload: "A" }, acao: { so_marcar: true } }, agora).ligada, false);
  });

  it("recusa em português, antes de qualquer formulário", () => {
    const base = { nome: "x", gatilho: { tipo: "postback", payload: "A" }, acao: { texto: "Oi" } };
    const ruins: Array<[Record<string, unknown>, RegExp]> = [
      [{ ...base, nome: "" }, /Falta o `nome`/],
      [{ ...base, gatilho: { tipo: "comentario" } }, /`tipo` precisa ser/],
      [{ ...base, gatilho: { tipo: "postback" } }, /falta o `payload`/],
      [{ ...base, gatilho: { tipo: "palavra_chave_dm", palavras: [] } }, /lista de 1 a 20 palavras/],
      [{ ...base, gatilho: { tipo: "palavra_chave_dm", palavras: ["Preço", "preco"] } }, /aparece duas vezes/],
      [{ ...base, gatilho: { tipo: "palavra_chave_dm", palavras: ["a"], modo: "parecido" } }, /`modo` é `contem`/],
      [{ ...base, acao: {} }, /falta o `texto`/],
      [{ ...base, acao: { texto: "Oi {nome}" } }, /{nome} e {usuario} não funcionam/],
      [{ ...base, acao: { texto: "x".repeat(1001) } }, /1001 bytes/],
      [{ ...base, acao: { texto: "x", botoes: [{ titulo: "a", url: "http://a.com" }] } }, /https/],
      [{ ...base, acao: { texto: "x", cartao: { titulo: "t", subtitulo: "s" } } }, /cartão não tem texto/],
      [{ ...base, acao: { so_marcar: true, texto: "x" } }, /não responde/],
      [{ ...base, travas: { por_hora: 201 } }, /de 1 a 200/],
      [{ ...base, travas: { ate: "2026-01-01T00:00:00Z" } }, /já passou/],
      [{ ...base, travas: { ate: "amanhã" } }, /com fuso/],
      [{ ...base, travas: { so_para: ["abc"] } }, /IGSID só com dígitos/],
      [{ ...base, travas: { maximo: 1 } }, /campo desconhecido/],
      [{ ...base, ligada: "sim" }, /`ligada` é verdadeiro ou falso/],
    ];
    for (const [entrada, procurado] of ruins) assert.throws(() => conferirRegra(entrada as never, agora), procurado, JSON.stringify(entrada));
  });

  it("o conector e o Worker aceitam e recusam as mesmas regras (nenhum 'sim' do dono vira recusa do Worker)", () => {
    const base = { nome: "x", gatilho: { tipo: "postback", payload: "A" }, acao: { texto: "Oi" } };
    const casos: Array<Record<string, unknown>> = [
      base,
      { ...base, nome: "a".repeat(80) },
      { ...base, nome: "a".repeat(81) },
      { ...base, gatilho: { tipo: "quick_reply", payload: "x".repeat(1000) } },
      { ...base, gatilho: { tipo: "quick_reply", payload: "x".repeat(1001) } },
      { ...base, gatilho: { tipo: "palavra_chave_dm", palavras: ["a", "b"], modo: "igual" } },
      { ...base, gatilho: { tipo: "palavra_chave_dm", palavras: Array.from({ length: 20 }, (_, i) => `p${i}`) } },
      { ...base, gatilho: { tipo: "palavra_chave_dm", palavras: Array.from({ length: 21 }, (_, i) => `p${i}`) } },
      { ...base, gatilho: { tipo: "palavra_chave_dm", palavras: ["?!"] } },
      { ...base, acao: { texto: "é".repeat(500) } },
      { ...base, acao: { texto: "é".repeat(501) } },
      { ...base, acao: { texto: "x".repeat(640), botoes: [{ titulo: "a".repeat(20), url: URL_LOJA }] } },
      { ...base, acao: { texto: "x".repeat(641), botoes: [{ titulo: "a", url: URL_LOJA }] } },
      { ...base, acao: { cartao: [{ titulo: "t", subtitulo: "s" }] } },
      { ...base, acao: { cartao: { titulo: "só" } } },
      { ...base, acao: { texto: "x", respostas_rapidas: [{ titulo: "Sim" }, { titulo: "Não", payload: "N" }] } },
      { ...base, acao: { texto: "x", respostas_rapidas: [{ titulo: "Sim" }, { titulo: "sim" }] } },
      { ...base, acao: { texto: "x", respostas_rapidas: [{ titulo: "a" }], botoes: [{ titulo: "a", url: URL_LOJA }] } },
      { ...base, acao: { so_marcar: true } },
      { ...base, acao: { so_marcar: false, texto: "Oi" } },
      { ...base, acao: { texto: "Oi {usuario}" } },
      { ...base, travas: { por_hora: 200, uma_vez_por_pessoa: false, ate: "2099-01-01T00:00:00-03:00", so_para: [PESSOA] } },
      { ...base, travas: { por_hora: 0 } },
      { ...base, travas: { so_para: Array.from({ length: 50 }, (_, i) => String(10000 + i)) } },
      { ...base, travas: { so_para: Array.from({ length: 51 }, (_, i) => String(10000 + i)) } },
    ];
    for (const c of casos) {
      let conector = true;
      let worker = true;
      try {
        conferirRegra(c as never, Date.now());
      } catch {
        conector = false;
      }
      try {
        validarNovaRegra(c, Date.now());
      } catch {
        worker = false;
      }
      assert.equal(conector, worker, `desacordo para ${JSON.stringify(c).slice(0, 120)}: conector=${conector} worker=${worker}`);
    }
  });

  it("edição: troca só o que veio, junta as travas às de antes, e diz como a regra fica", () => {
    const atual: DadosDaRegra = conferirRegra(regraDePreco({ travas: { por_hora: 5, so_para: [PESSOA] } }) as never, agora);
    const { mudancas, depois } = conferirEdicao(atual, { nome: "Novo", travas: { por_hora: 7 } }, agora);
    assert.deepEqual(Object.keys(mudancas).sort(), ["nome", "travas"]);
    assert.deepEqual(mudancas.travas, { por_hora: 7 }, "só o que o dono mandou vai ao Worker");
    assert.deepEqual(depois.travas, { uma_vez_por_pessoa: false, por_hora: 7, ate: null, so_para: [PESSOA] });
    assert.equal(depois.nome, "Novo");
    assert.deepEqual(depois.acao, atual.acao);
    assert.equal(conferirEdicao(atual, { travas: { so_para: null } }, agora).depois.travas.so_para, null);
    assert.deepEqual(conferirEdicao(atual, { travas: { so_para: null } }, agora).mudancas.travas, { so_para: null });
    assert.equal(conferirEdicao(atual, { ligada: false }, agora).depois.ligada, false);
    assert.throws(() => conferirEdicao(atual, {}, agora), /Nada para mudar/);
    assert.throws(() => conferirEdicao(atual, { acao: { texto: "" } }, agora), /falta o `texto`/);
    assert.throws(() => conferirEdicao(atual, { ligada: "sim" }, agora), /verdadeiro ou falso/);
  });

  it("o formulário mostra o gatilho, a mensagem exata, os botões com a URL inteira e as travas, sem número interno", () => {
    const r = conferirRegra(regraDePreco({ travas: { uma_vez_por_pessoa: true, so_para: [PESSOA, "17841400000000222"], ate: "2099-01-01T12:00:00-03:00" } }) as never, agora);
    const tudo = blocosDaRegra(r).flat().join("\n");
    assert.match(tudo, /Quando alguém manda uma DM com uma destas palavras "preço", "valor" \(palavra inteira, sem acento e sem maiúsculas\)/);
    assert.match(tudo, /Responde com esta mensagem, exatamente:\n─────\nO curso custa R\$ 297\.\n─────/);
    assert.ok(tudo.includes(`"Comprar" → ${URL_LOJA}`), "título e URL inteira do botão");
    assert.match(tudo, /Uma resposta por pessoa/);
    assert.match(tudo, /No máximo 30 por hora nesta regra/);
    assert.match(tudo, /Vale até 01\/01\/2099/);
    assert.match(tudo, /Modo teste: só 2 pessoas recebem/);
    assert.ok(!tudo.includes(PESSOA), "o IGSID não aparece");
    assert.match(linhasDaAcao({ so_marcar: true }).join(" "), /Não responde: só marca/);
    assert.match(fraseDoGatilho({ tipo: "postback", payload: "PRECO" }), /ice breaker ou item de menu com o payload "PRECO"/);
    assert.match(fraseDoGatilho({ tipo: "quick_reply", payload: "SIM" }), /resposta rápida com o payload "SIM"/);
    assert.match(fraseDoGatilho({ tipo: "palavra_chave_dm", palavras: ["sim"], modo: "igual" }), /DM que é só "sim"/);
    const desligada = linhasDasTravas({ uma_vez_por_pessoa: false, por_hora: 3, ate: null, so_para: null }).join(" ");
    assert.doesNotMatch(desligada, /pessoa/, "a trava desligada não aparece");
    assert.match(desligada, /No máximo 3 por hora/);
    assert.match(linhasDasTravas({ uma_vez_por_pessoa: true, por_hora: 3, ate: null, so_para: null }).join(" "), /^Uma resposta por pessoa\./);
  });
});

// ================================================================================================
// (2) O cliente das rotas de administração
// ================================================================================================

describe("0.12.0: cliente das rotas de administração", () => {
  afterEach(() => esquecerSegredos());
  const web = { estado: "ok", url: URL_DO_WORKER, token: TOKEN, admin: ADMIN } as const;

  function falso(responder: (url: string, init: RequestInit) => Response | Promise<Response>) {
    const chamadas: Array<{ url: string; init: RequestInit }> = [];
    const fetchFalso = (async (entrada: string | URL | Request, init?: RequestInit) => {
      chamadas.push({ url: String(entrada), init: init ?? {} });
      return responder(String(entrada), init ?? {});
    }) as typeof fetch;
    return { fetchFalso, chamadas };
  }

  it("a assinatura é HMAC-SHA256(segredo, MÉTODO, CAMINHO, CORPO, CARIMBO) e os cabeçalhos vão certos; o corpo vai como JSON", async () => {
    const f = falso(() => Response.json({ ok: true }));
    await chamarAdmin(web, { metodo: "POST", caminho: "/regras", corpo: { nome: "x" } }, { fetch: f.fetchFalso, agora: () => 1_800_000_000_000 });
    const c = f.chamadas[0]!;
    const h = new Headers(c.init.headers);
    assert.equal(c.url, `${URL_DO_WORKER}/regras`);
    assert.equal(c.init.method, "POST");
    assert.equal(c.init.redirect, "error");
    assert.equal(h.get("authorization"), `Bearer ${TOKEN}`);
    assert.equal(h.get("x-timestamp"), "1800000000000");
    assert.equal(h.get("x-assinatura-admin"), assinarAdmin(ADMIN, "POST", "/regras", '{"nome":"x"}', "1800000000000"));
    assert.equal(c.init.body, '{"nome":"x"}');
    assert.match(h.get("x-assinatura-admin")!, /^[0-9a-f]{64}$/);
    // O caminho assinado leva a query, como o Worker confere.
    await chamarAdmin(web, { metodo: "GET", caminho: "/disparos?after=3&limite=10" }, { fetch: f.fetchFalso, agora: () => 1_800_000_000_000 });
    assert.equal(new Headers(f.chamadas[1]!.init.headers).get("x-assinatura-admin"), assinarAdmin(ADMIN, "GET", "/disparos?after=3&limite=10", "", String(Number(new Headers(f.chamadas[1]!.init.headers).get("x-timestamp")))));
    assert.equal(f.chamadas[1]!.init.body, undefined);
  });

  it("cada pedido leva um carimbo maior que o anterior, mesmo no mesmo milissegundo (o Worker não aceita a mesma assinatura duas vezes)", async () => {
    const f = falso(() => Response.json({}));
    for (let i = 0; i < 3; i++) await chamarAdmin(web, { metodo: "GET", caminho: "/regras" }, { fetch: f.fetchFalso, agora: () => 1_900_000_000_000 });
    const carimbos = f.chamadas.map((c) => Number(new Headers(c.init.headers).get("x-timestamp")));
    assert.ok(carimbos[1]! > carimbos[0]! && carimbos[2]! > carimbos[1]!, carimbos.join(","));
  });

  it("escrita sem o segredo de administração nem chega a sair; leitura sai só com o Bearer", async () => {
    const f = falso(() => Response.json({ regras: [] }));
    const semAdmin = { estado: "ok", url: URL_DO_WORKER, token: TOKEN } as const;
    await assert.rejects(chamarAdmin(semAdmin, { metodo: "POST", caminho: "/pausa", corpo: { pausado: true } }, { fetch: f.fetchFalso }), /Falta a senha de administração do Worker nas configurações da extensão/);
    assert.equal(f.chamadas.length, 0);
    await chamarAdmin(semAdmin, { metodo: "GET", caminho: "/regras" }, { fetch: f.fetchFalso });
    const h = new Headers(f.chamadas[0]!.init.headers);
    assert.equal(h.get("authorization"), `Bearer ${TOKEN}`);
    assert.equal(h.get("x-assinatura-admin"), null);
  });

  it("traduz os erros do Worker em frases e nunca mostra o token nem o segredo", async () => {
    const casos: Array<[Response, RegExp]> = [
      [Response.json({ erro: "A assinatura de administração não confere." }, { status: 401 }), /recusou a senha de administração\. Confira.*mesma que o Worker guarda/],
      [Response.json({ erro: "nao autorizado" }, { status: 401 }), /recusou o token\. Confira.*mesmo que o Worker guarda/],
      [Response.json({ erro: "ADMIN_SECRET nao configurado no Worker: configure" }, { status: 503 }), /ainda não tem a senha de administração\./],
      [new Response("RELAY_TOKEN nao configurado no Worker", { status: 503 }), /ainda não tem o token\./],
      [new Response("nao encontrado", { status: 404 }), /não tem as rotas das regras/],
      [Response.json({ erro: "Não existe regra com esse id." }, { status: 404 }), /^Não existe regra com esse id\.$/],
      [Response.json({ erro: "O texto tem 1001 bytes; o limite do Instagram é 1000." }, { status: 400 }), /1001 bytes/],
      [new Response("caiu", { status: 502 }), /respondeu 502/],
    ];
    for (const [resposta] of casos) {
      const f = falso(() => resposta.clone());
      await assert.rejects(chamarAdmin(web, { metodo: "GET", caminho: "/regras" }, { fetch: f.fetchFalso }), (erro: Error) => {
        assert.doesNotMatch(erro.message, /RELAY_TOKEN|ADMIN_SECRET|wrangler|variável/i, "frase do Worker sem nome de variável");
        return true;
      });
    }
    for (const [resposta, procurado] of casos) {
      const f = falso(() => resposta.clone());
      await assert.rejects(chamarAdmin(web, { metodo: "GET", caminho: "/regras" }, { fetch: f.fetchFalso }), (erro: Error) => {
        assert.match(erro.message, procurado);
        assert.ok(!erro.message.includes(TOKEN) && !erro.message.includes(ADMIN));
        return true;
      });
    }
    const rede = falso(() => Promise.reject(new TypeError(`fetch failed: ${TOKEN} ${ADMIN}`)));
    await assert.rejects(chamarAdmin(web, { metodo: "GET", caminho: "/regras" }, { fetch: rede.fetchFalso }), (erro: Error) => {
      assert.match(erro.message, /Não consegui falar com o webhook com fila/);
      assert.ok(!erro.message.includes(TOKEN) && !erro.message.includes(ADMIN), "nem o erro de rede mostra os segredos");
      return true;
    });
    const naoJson = falso(() => new Response("<html>", { status: 200 }));
    await assert.rejects(chamarAdmin(web, { metodo: "GET", caminho: "/regras" }, { fetch: naoJson.fetchFalso }), /não é JSON/);
  });

  it("a assinatura que o conector faz é a que o Worker de verdade aceita (e a de outro segredo, não)", async () => {
    const m = montarEnvDeRegras({ RELAY_TOKEN: TOKEN, ADMIN_SECRET: ADMIN, RELOGIO: () => Date.now() });
    const doWorker = (async (e: string | URL | Request, init?: RequestInit) => worker.fetch(new Request(String(e), init), m.env)) as typeof fetch;
    const r = await chamarAdmin<{ regras: unknown[] }>(web, { metodo: "GET", caminho: "/regras" }, { fetch: doWorker });
    assert.deepEqual(r.regras, []);
    const criada = await chamarAdmin<{ regra: { id: string } }>(web, { metodo: "POST", caminho: "/regras", corpo: regraDePreco() }, { fetch: doWorker });
    assert.match(criada.regra.id, /^[0-9a-f]{8}$/);
    await assert.rejects(chamarAdmin({ ...web, admin: "outro-segredo-0123456789abcdef" }, { metodo: "GET", caminho: "/regras" }, { fetch: doWorker }), /recusou a senha de administração/);
    const semSegredoNoWorker = montarEnvDeRegras({ RELAY_TOKEN: TOKEN, ADMIN_SECRET: undefined, RELOGIO: () => Date.now() });
    const outro = (async (e: string | URL | Request, init?: RequestInit) => worker.fetch(new Request(String(e), init), semSegredoNoWorker.env)) as typeof fetch;
    await assert.rejects(chamarAdmin(web, { metodo: "POST", caminho: "/pausa", corpo: { pausado: true } }, { fetch: outro }), /ainda não tem a senha de administração/);
    assert.equal((await chamarAdmin<{ regras: unknown[] }>(web, { metodo: "GET", caminho: "/regras" }, { fetch: outro })).regras.length, 0);
  });
});

// ================================================================================================
// (3) O segredo de administração na configuração
// ================================================================================================

function cofresFalsos(inicial: Record<string, string> = {}) {
  const keychain = new Map(Object.entries(inicial));
  const arquivos = new Map<string, string>();
  const chamadas: Array<{ comando: string; args: readonly string[]; entrada?: string | undefined }> = [];
  const executar: Executor = async (comando, args, entrada) => {
    chamadas.push({ comando, args, entrada });
    if (comando === "security" && args[0] === "find-generic-password") {
      const valor = keychain.get(args[args.indexOf("-a") + 1]!);
      return valor === undefined ? { codigo: 44, stdout: "", stderr: "" } : { codigo: 0, stdout: `${valor}\n`, stderr: "" };
    }
    if (comando === "security" && args[0] === "-i") {
      const achado = /-a (\S+) -w "([^"]+)"/.exec(entrada ?? "")!;
      keychain.set(achado[1]!, achado[2]!);
      return { codigo: 0, stdout: "", stderr: "" };
    }
    if (comando === "powershell.exe") {
      const roteiro = String(args[args.length - 1]);
      const qual = roteiro.includes("webhook-admin-secret") ? "admin" : roteiro.includes("webhook-token") ? "token" : "instagram";
      if (roteiro.includes("ReadToEnd")) {
        arquivos.set(qual, (entrada ?? "").trim());
        return { codigo: 0, stdout: "", stderr: "" };
      }
      const v = arquivos.get(qual);
      return v === undefined ? { codigo: 44, stdout: "", stderr: "" } : { codigo: 0, stdout: v, stderr: "" };
    }
    return { codigo: 127, stdout: "", stderr: "" };
  };
  return { executar, keychain, arquivos, chamadas };
}

const pasta = (): string => mkdtempSync(join(tmpdir(), "ig-mcp-v0120-"));

describe("0.12.0: o segredo de administração na configuração", () => {
  afterEach(() => esquecerSegredos());
  const ENV = { IG_WEBHOOK_URL: URL_DO_WORKER, IG_WEBHOOK_TOKEN: TOKEN, IG_WEBHOOK_ADMIN_SECRET: ADMIN };

  it("formato: de 16 a 200 caracteres, só letras, números, ponto, hífen e sublinhado", () => {
    assert.equal(conferirSegredoDeAdminDoWebhook(ADMIN), null);
    for (const ruim of ["curto", "com espaço no meio aaaaaaaa", 'aspas"aaaaaaaaaaaaaaaa', "a".repeat(201)]) assert.match(conferirSegredoDeAdminDoWebhook(ruim) ?? "", /16 a 200/, ruim);
  });

  it("campo da extensão: vem junto, e o cofre nem é consultado (como o token)", async () => {
    const c = cofresFalsos();
    const r = await resolverWebhook({ executar: c.executar, env: ENV, plataforma: "darwin", caminhoConfiguracao: join(pasta(), "c.json") });
    assert.deepEqual(r, { estado: "ok", url: URL_DO_WORKER, token: TOKEN, admin: ADMIN });
    assert.equal(c.chamadas.length, 0);
  });

  it("sem o campo, o resto segue como antes (sem `admin`)", async () => {
    const c = cofresFalsos();
    const r = await resolverWebhook({ executar: c.executar, env: { IG_WEBHOOK_URL: URL_DO_WORKER, IG_WEBHOOK_TOKEN: TOKEN }, plataforma: "darwin", caminhoConfiguracao: join(pasta(), "c.json") });
    assert.deepEqual(r, { estado: "ok", url: URL_DO_WORKER, token: TOKEN });
  });

  it("valor que não serve: o webhook segue valendo (leitura de eventos), sem `admin` e com o motivo", async () => {
    const c = cofresFalsos();
    const r = await resolverWebhook({ executar: c.executar, env: { ...ENV, IG_WEBHOOK_ADMIN_SECRET: "curto" }, plataforma: "darwin", caminhoConfiguracao: join(pasta(), "c.json") });
    assert.equal(r.estado, "ok");
    if (r.estado === "ok") {
      assert.equal(r.admin, undefined);
      assert.match(r.adminProblema ?? "", /16 a 200/);
    }
  });

  it("aba Code: o segredo vem da conta `webhook-admin-secret` do Keychain, ao lado do token (e o do Instagram nunca é lido)", async () => {
    const caminhoConfiguracao = join(pasta(), "c.json");
    writeFileSync(caminhoConfiguracao, JSON.stringify({ webhook_url: URL_DO_WORKER }));
    const c = cofresFalsos({ "webhook-token": TOKEN, "webhook-admin-secret": ADMIN, "token-suat": "EAAoutrotokenqualquer1234567890" });
    assert.deepEqual(await resolverWebhook({ executar: c.executar, env: {}, plataforma: "darwin", caminhoConfiguracao }), { estado: "ok", url: URL_DO_WORKER, token: TOKEN, admin: ADMIN });
    const contas = c.chamadas.map((x) => x.args[x.args.indexOf("-a") + 1]);
    assert.deepEqual(contas.sort(), ["webhook-admin-secret", "webhook-token"]);
  });

  it("endereço no campo e os dois segredos só no Keychain: cada um vem do seu campo e, vazio, do cofre", async () => {
    const c = cofresFalsos({ "webhook-token": TOKEN, "webhook-admin-secret": ADMIN });
    const r = await resolverWebhook({ executar: c.executar, env: { IG_WEBHOOK_URL: URL_DO_WORKER }, plataforma: "darwin", caminhoConfiguracao: join(pasta(), "c.json") });
    assert.deepEqual(r, { estado: "ok", url: URL_DO_WORKER, token: TOKEN, admin: ADMIN });
    // O campo de um segredo manda sobre o cofre do mesmo segredo, sem afetar o outro.
    const c2 = cofresFalsos({ "webhook-token": "token-do-cofre-que-nao-vale-0123456789", "webhook-admin-secret": ADMIN });
    const r2 = await resolverWebhook({ executar: c2.executar, env: { IG_WEBHOOK_URL: URL_DO_WORKER, IG_WEBHOOK_TOKEN: TOKEN }, plataforma: "darwin", caminhoConfiguracao: join(pasta(), "c.json") });
    assert.deepEqual(r2, { estado: "ok", url: URL_DO_WORKER, token: TOKEN, admin: ADMIN });
    assert.deepEqual(c2.chamadas.map((x) => x.args[x.args.indexOf("-a") + 1]), ["webhook-admin-secret"]);
  });

  it("aba Code no Windows: arquivo próprio do segredo (webhook-admin-secret.dpapi)", async () => {
    const caminhoConfiguracao = join(pasta(), "c.json");
    writeFileSync(caminhoConfiguracao, JSON.stringify({ webhook_url: URL_DO_WORKER }));
    const c = cofresFalsos();
    c.arquivos.set("token", TOKEN);
    c.arquivos.set("admin", ADMIN);
    const r = await resolverWebhook({ executar: c.executar, env: {}, plataforma: "win32", caminhoConfiguracao, caminhoTokenWindows: "C:\\x\\webhook-token.dpapi", caminhoAdminWindows: "C:\\x\\webhook-admin-secret.dpapi" });
    assert.deepEqual(r, { estado: "ok", url: URL_DO_WORKER, token: TOKEN, admin: ADMIN });
  });

  it("a extensão guarda o segredo no Keychain na partida, só quando mudou, e a aba Code o lê", async () => {
    const extensao = { IG_INSTALACAO: "extensao", ...ENV };
    const config = { contaId: CONTA_TESTE.id, graphVersao: "v27.0", graphBase: "https://graph.facebook.com" };
    const caminhoConfiguracao = join(pasta(), "c.json");
    const c = cofresFalsos();
    const log: string[] = [];
    const r = await sincronizarWebhookComACodeTab(config, { executar: c.executar, env: extensao, plataforma: "darwin", caminhoConfiguracao, log: (l) => log.push(l) });
    assert.deepEqual(r, { sincronizado: true });
    assert.equal(c.keychain.get("webhook-admin-secret"), ADMIN);
    assert.equal(c.keychain.get("webhook-token"), TOKEN);
    const gravacoes = c.chamadas.filter((x) => x.args[0] === "-i").length;
    await sincronizarWebhookComACodeTab(config, { executar: c.executar, env: extensao, plataforma: "darwin", caminhoConfiguracao, log: (l) => log.push(l) });
    assert.equal(c.chamadas.filter((x) => x.args[0] === "-i").length, gravacoes, "não regrava o que já está igual");
    assert.deepEqual(await resolverWebhook({ executar: c.executar, env: {}, plataforma: "darwin", caminhoConfiguracao }), { estado: "ok", url: URL_DO_WORKER, token: TOKEN, admin: ADMIN });
    assert.ok(!log.join("\n").includes(ADMIN));
  });

  it("sem o campo na extensão, nada é gravado a mais (as chamadas de antes não mudam); no Windows vai para o arquivo próprio", async () => {
    const config = { contaId: CONTA_TESTE.id, graphVersao: "v27.0", graphBase: "https://graph.facebook.com" };
    const c = cofresFalsos();
    await sincronizarWebhookComACodeTab(config, { executar: c.executar, env: { IG_INSTALACAO: "extensao", IG_WEBHOOK_URL: URL_DO_WORKER, IG_WEBHOOK_TOKEN: TOKEN }, plataforma: "darwin", caminhoConfiguracao: join(pasta(), "c.json") });
    assert.equal(c.keychain.has("webhook-admin-secret"), false);
    const w = cofresFalsos();
    await sincronizarWebhookComACodeTab(config, { executar: w.executar, env: { IG_INSTALACAO: "extensao", ...ENV }, plataforma: "win32", caminhoConfiguracao: join(pasta(), "c.json"), caminhoTokenWindows: "C:\\x\\webhook-token.dpapi", caminhoAdminWindows: "C:\\x\\webhook-admin-secret.dpapi" });
    assert.equal(w.arquivos.get("admin"), ADMIN);
    assert.equal(w.arquivos.get("token"), TOKEN);
  });

  it("falha ao gravar o segredo avisa sem mostrar o valor", async () => {
    const config = { contaId: CONTA_TESTE.id, graphVersao: "v27.0", graphBase: "https://graph.facebook.com" };
    const log: string[] = [];
    const executar: Executor = async (comando, args, entrada) => {
      if (comando === "security" && args[0] === "-i") return { codigo: 1, stdout: "", stderr: `erro ${entrada}` };
      return { codigo: 44, stdout: "", stderr: "" };
    };
    const r = await sincronizarWebhookComACodeTab(config, { executar, env: { IG_INSTALACAO: "extensao", ...ENV }, plataforma: "darwin", caminhoConfiguracao: join(pasta(), "c.json"), log: (l) => log.push(l) });
    assert.equal(r?.sincronizado, false);
    assert.ok(!log.join("\n").includes(ADMIN) && !log.join("\n").includes(TOKEN));
  });

  it("a extensão traz o campo do segredo: opcional, sensível, ligado ao ambiente", () => {
    const manifesto = JSON.parse(readFileSync(new URL("../mcpb/manifest.json", import.meta.url), "utf8"));
    const campo = manifesto.user_config.IG_WEBHOOK_ADMIN_SECRET;
    assert.equal(campo.sensitive, true);
    assert.equal(campo.required, false);
    assert.equal(manifesto.server.mcp_config.env.IG_WEBHOOK_ADMIN_SECRET, "${user_config.IG_WEBHOOK_ADMIN_SECRET}");
    for (const nome of ["ig_listar_regras", "ig_criar_regra", "ig_editar_regra", "ig_apagar_regra", "ig_pausar_regras", "ig_disparos_das_regras", "ig_enviar_token_ao_webhook"]) assert.ok(manifesto.tools.some((t: { name: string }) => t.name === nome), nome);
  });
});

// ================================================================================================
// (4) As ferramentas, com o Worker de verdade
// ================================================================================================

type Mundo = ReturnType<typeof montarEnvDeRegras> & { chamadasAoWorker: Array<{ metodo: string; caminho: string }> };

describe("0.12.0: as ferramentas das regras (Worker de verdade em memória)", () => {
  let m: Montagem;
  let w: Mundo;
  const fechamentos: Array<() => Promise<void>> = [];
  const ambienteAntes = process.env.IG_INSTALACAO;

  beforeEach(async () => {
    delete process.env.IG_INSTALACAO;
    esquecerSegredos();
    m = await montar();
    m.ctx.conta.arroba = CONTA_TESTE.username;
    ligarWorker();
  });
  afterEach(async () => {
    for (const f of fechamentos.splice(0).reverse()) await f();
    if (ambienteAntes === undefined) delete process.env.IG_INSTALACAO;
    else process.env.IG_INSTALACAO = ambienteAntes;
    await m.fechar();
  });

  function ligarWorker(estado: Partial<Extract<Webhook, { estado: "ok" }>> = {}, sobrescrever: Parameters<typeof montarEnvDeRegras>[0] = {}): void {
    const base = montarEnvDeRegras({ RELAY_TOKEN: TOKEN, ADMIN_SECRET: ADMIN, IG_TOKEN: undefined, RELOGIO: () => Date.now(), ...sobrescrever });
    const chamadasAoWorker: Mundo["chamadasAoWorker"] = [];
    const fetchDoWorker = (async (entrada: string | URL | Request, init?: RequestInit) => {
      const u = new URL(String(entrada));
      chamadasAoWorker.push({ metodo: init?.method ?? "GET", caminho: u.pathname });
      return worker.fetch(new Request(String(entrada), init), base.env);
    }) as typeof fetch;
    w = { ...base, chamadasAoWorker };
    m.ctx.webhook = { resolver: async () => ({ estado: "ok", url: URL_DO_WORKER, token: TOKEN, admin: ADMIN, ...estado }) as Webhook, fetch: fetchDoWorker };
  }

  async function cliente(opcoes: Parameters<typeof conectarComFormulario>[1] = {}): Promise<Cliente> {
    const { cliente: c, fechar } = await conectarComFormulario(m.ctx, opcoes);
    fechamentos.push(fechar);
    return c;
  }
  const resultadoDe = (r: Resultado) => r.structuredContent as Record<string, any>;
  const escritasAoWorker = () => w.chamadasAoWorker.filter((c) => c.metodo !== "GET");
  const registro = (): Array<Record<string, any>> => {
    try {
      return readFileSync(m.caminhoRegistro, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, any>);
    } catch {
      return [];
    }
  };
  async function abrir(c: Cliente, nome: string, args: Record<string, unknown>): Promise<Resultado> {
    const aberto = await chamar(c, nome, args);
    assert.equal(aberto.resultType, "input_required", textoDe(aberto));
    return aberto;
  }
  async function dizerSim(c: Cliente, nome: string, args: Record<string, unknown>): Promise<Resultado> {
    const aberto = await abrir(c, nome, args);
    return voltar(c, nome, args, aberto, aceitar({ confirmo: true }));
  }
  async function criarRegra(c: Cliente, extra: Record<string, unknown> = {}): Promise<string> {
    const r = await dizerSim(c, "ig_criar_regra", regraDePreco(extra));
    assert.equal(r.isError, undefined, textoDe(r));
    return resultadoDe(r).resultado.regra_id as string;
  }
  const agoraMenos = (ms: number) => Date.now() - ms;
  const evento = (tipo: "postback" | "quick_reply" | "texto", conteudo: string, mid: string, sender = PESSOA) => itemDeAgora(tipo, conteudo, mid, { timestamp: agoraMenos(2_000), sender, recipient: CONTA_TESTE.id });
  const mandarEvento = (...itens: Array<Record<string, unknown>>) => postar(w.env, corpoDoWebhook(...itens));

  describe("quem aparece onde", () => {
    it("criar, editar, apagar e mandar o token só existem com formulário; listar, histórico e pausar aparecem em qualquer app", async () => {
      assert.equal(FERRAMENTAS_DE_REGRAS_SO_COM_FORMULARIO.size, 4);
      assert.deepEqual([...FERRAMENTAS_COM_FORMULARIO_SO_AO_RETOMAR], ["ig_pausar_regras"]);
      const sem = await cliente({ comFormulario: false });
      const nomes = (await sem.listTools()).tools.map((t) => t.name);
      for (const n of FERRAMENTAS_DE_REGRAS_SO_COM_FORMULARIO) assert.ok(!nomes.includes(n), `${n} não aparece sem formulário`);
      for (const n of ["ig_listar_regras", "ig_disparos_das_regras", "ig_pausar_regras"]) assert.ok(nomes.includes(n), `${n} aparece sem formulário`);
      for (const n of FERRAMENTAS_DE_REGRAS_SO_COM_FORMULARIO) {
        const r = await chamar(sem, n, n === "ig_criar_regra" ? regraDePreco() : n === "ig_enviar_token_ao_webhook" ? {} : { regra_id: "abc" });
        assert.equal(r.isError, true, n);
        assert.match(textoDe(r), new RegExp(`^Bloqueado: ${n} precisa do formulário do app`), n);
      }
      assert.deepEqual(w.chamadasAoWorker, [], "nem leitura nem escrita no Worker");
      const com = await cliente();
      const nomesCom = (await com.listTools()).tools.map((t) => t.name);
      for (const n of [...FERRAMENTAS_DE_REGRAS_SO_COM_FORMULARIO, "ig_listar_regras", "ig_disparos_das_regras", "ig_pausar_regras"]) assert.ok(nomesCom.includes(n), n);
    });

    it("as de leitura são de leitura, e as instruções do servidor falam das regras e do 'para o robô'", async () => {
      const c = await cliente();
      const { tools } = await c.listTools();
      for (const n of ["ig_listar_regras", "ig_disparos_das_regras"]) {
        const t = tools.find((x) => x.name === n)!;
        assert.equal(t.annotations?.readOnlyHint, true, n);
        assert.equal(t.outputSchema?.type, "object", n);
      }
      for (const n of ["ig_criar_regra", "ig_editar_regra", "ig_apagar_regra", "ig_pausar_regras", "ig_enviar_token_ao_webhook"]) assert.equal(tools.find((x) => x.name === n)!.annotations?.readOnlyHint, false, n);
      assert.equal(tools.find((x) => x.name === "ig_apagar_regra")!.annotations?.destructiveHint, true);
      assert.match(INSTRUCOES, /RESPOSTAS AUTOMÁTICAS:/);
      assert.match(INSTRUCOES, /"para o robô".*ig_pausar_regras com pausar true NA HORA/);
      assert.match(INSTRUCOES, /respondido_por_regra/);
    });
  });

  describe("sem o webhook ou sem o segredo", () => {
    it("sem webhook configurado: a leitura responde com a frase de como ligar, e a escrita nem abre formulário", async () => {
      m.ctx.webhook = { resolver: async () => ({ estado: "nao_configurado" }) };
      const c = await cliente();
      for (const n of ["ig_listar_regras", "ig_disparos_das_regras"]) {
        const r = await chamar(c, n);
        assert.equal(resultadoDe(r).configurado, false, n);
        assert.match(resultadoDe(r).aviso, /O Worker ainda não está ligado\. A skill instagram-app-meta/);
      }
      for (const [n, args] of [["ig_criar_regra", regraDePreco()], ["ig_pausar_regras", { pausar: true }], ["ig_enviar_token_ao_webhook", {}]] as const) {
        const r = await chamar(c, n, args);
        assert.equal(r.isError, true, n);
        assert.match(textoDe(r), /O Worker ainda não está ligado.*Nada foi alterado/s, n);
      }
    });

    it("sem o segredo de administração: a escrita responde com frase clara, sem formulário e sem sair; a leitura segue", async () => {
      ligarWorker({ admin: undefined });
      const c = await cliente();
      for (const [n, args] of [["ig_criar_regra", regraDePreco()], ["ig_apagar_regra", { regra_id: "abc" }], ["ig_pausar_regras", { pausar: true }], ["ig_pausar_regras", { pausar: false }], ["ig_enviar_token_ao_webhook", {}]] as const) {
        const r = await chamar(c, n, args);
        assert.equal(r.isError, true, `${n} ${JSON.stringify(args)}`);
        assert.equal(r.resultType, undefined, `${n}: sem formulário`);
        assert.match(textoDe(r), /Falta a senha de administração do Worker nas configurações da extensão \(ou nas opções do plugin instagram\)\. A skill instagram-app-meta.*Nada foi alterado/s, n);
      }
      assert.deepEqual(escritasAoWorker(), []);
      assert.equal(w.chamadasAoWorker.length, 0, "nem leitura antes de recusar");
    });

    it("segredo mal formado: a frase diz o motivo", async () => {
      ligarWorker({ admin: undefined, adminProblema: "O segredo de administração do webhook deve ter de 16 a 200 caracteres." });
      const r = await chamar(await cliente(), "ig_pausar_regras", { pausar: true });
      assert.match(textoDe(r), /deve ter de 16 a 200 caracteres.*Nada foi alterado/s);
    });
  });

  describe("ig_criar_regra", () => {
    it("o formulário mostra o gatilho, a mensagem exata, o botão com a URL inteira e as travas; nada vai ao Worker antes do sim", async () => {
      const c = await cliente();
      const aberto = await abrir(c, "ig_criar_regra", regraDePreco({ travas: { por_hora: 10, so_para: [PESSOA] } }));
      const f = formularioDe(aberto);
      assert.match(f.message, /Criar a regra "Preço" para @conta_de_teste\./);
      assert.match(f.message, /Quando alguém manda uma DM com uma destas palavras "preço", "valor"/);
      assert.match(f.message, /O curso custa R\$ 297\./);
      assert.ok(f.message.includes(`"Comprar" → ${URL_LOJA}`));
      assert.match(f.message, /No máximo 10 por hora/);
      assert.match(f.message, /Modo teste: só 1 pessoa recebe/);
      assert.match(f.message, /responde sozinha, a qualquer hora, mesmo com o seu computador desligado/);
      assert.ok(!f.message.includes(PESSOA), "nenhum número interno");
      assert.equal(f.requestedSchema.properties.confirmo!.title, "Criar regra");
      assert.deepEqual(escritasAoWorker(), []);
      assert.ok(w.chamadasAoWorker.every((c) => c.metodo === "GET"), "antes do sim o Worker só é consultado (o estado dele), nunca escrito");
    });

    it("com o sim: cria no Worker (assinado), devolve o id, e a regra aparece em ig_listar_regras", async () => {
      const c = await cliente();
      const r = await dizerSim(c, "ig_criar_regra", regraDePreco());
      assert.equal(r.isError, undefined, textoDe(r));
      assert.match(textoDe(r), /confirmado pelo dono da conta no formulário: Criar a regra "Preço" em nome de @conta_de_teste/);
      assert.deepEqual(w.chamadasAoWorker.filter((x) => x.metodo === "POST"), [{ metodo: "POST", caminho: "/regras" }]);
      const lista = resultadoDe(await chamar(c, "ig_listar_regras"));
      assert.equal(lista.total, 1);
      assert.equal(lista.regras[0].nome, "Preço");
      assert.deepEqual(lista.regras[0].gatilho, { tipo: "palavra_chave_dm", palavras: ["preço", "valor"], modo: "contem" });
      assert.equal(lista.regras[0].acao.texto, "O curso custa R$ 297.");
      assert.deepEqual(lista.regras[0].travas, { uma_vez_por_pessoa: false, por_hora: 30, ate: null, so_para: null });
      assert.equal(lista.regras[0].id, resultadoDe(r).resultado.regra_id);
      assert.equal(registro().some((l) => l.ferramenta === "ig_criar_regra" && l.evento === "enviado" && l.confirmacao === "formulario"), true);
    });

    it("regra inválida: recusa na hora, sem formulário nem Worker; recusar ou fechar o formulário não cria nada", async () => {
      const c = await cliente();
      const ruim = await chamar(c, "ig_criar_regra", regraDePreco({ acao: { texto: "Oi {nome}" } }));
      assert.equal(ruim.isError, true);
      assert.equal(ruim.resultType, undefined);
      assert.match(textoDe(ruim), /{nome} e {usuario} não funcionam/);
      const aberto = await abrir(c, "ig_criar_regra", regraDePreco());
      const recusado = await voltar(c, "ig_criar_regra", regraDePreco(), aberto, recusar());
      assert.match(textoDe(recusado), /recusou o formulário\. Nada foi enviado\. Não chame de novo/);
      assert.deepEqual(escritasAoWorker(), []);
      assert.equal(resultadoDe(await chamar(c, "ig_listar_regras")).total, 0);
    });

    it("regra desligada nasce desligada e o formulário avisa", async () => {
      const c = await cliente();
      const aberto = await abrir(c, "ig_criar_regra", regraDePreco({ ligada: false }));
      assert.match(formularioDe(aberto).message, /nasce DESLIGADA/);
      assert.doesNotMatch(formularioDe(aberto).message, /responde sozinha, a qualquer hora/);
    });

    it("o Worker recusa depois do sim (limite de 50): o erro dele chega ao Claude", async () => {
      const c = await cliente();
      const web = { estado: "ok", url: URL_DO_WORKER, token: TOKEN, admin: ADMIN } as const;
      for (let i = 0; i < 50; i++) await chamarAdmin(web, { metodo: "POST", caminho: "/regras", corpo: regraDePreco({ nome: `R${i}` }) }, { fetch: m.ctx.webhook!.fetch! });
      const r = await dizerSim(c, "ig_criar_regra", regraDePreco());
      assert.equal(r.isError, true);
      assert.match(textoDe(r), /Já existem 50 regras/);
    });
  });

  describe("ig_editar_regra e ig_apagar_regra", () => {
    it("editar: o formulário mostra como a regra fica; com o sim, muda no Worker; id inexistente não abre formulário", async () => {
      const c = await cliente();
      const id = await criarRegra(c);
      const args = { regra_id: id, ligada: false, acao: { texto: "Agora custa R$ 197." } };
      const aberto = await abrir(c, "ig_editar_regra", args);
      const f = formularioDe(aberto);
      assert.match(f.message, /Mudar a regra "Preço".*muda: ligar ou desligar, mensagem\).*DESLIGADA/s);
      assert.match(f.message, /Agora custa R\$ 197\./);
      assert.equal(resultadoDe(await chamar(c, "ig_listar_regras")).regras[0].ligada, true, "ainda não mudou");
      const r = await voltar(c, "ig_editar_regra", args, aberto, aceitar({ confirmo: true }));
      assert.equal(r.isError, undefined, textoDe(r));
      const depois = resultadoDe(await chamar(c, "ig_listar_regras")).regras[0];
      assert.equal(depois.ligada, false);
      assert.equal(depois.acao.texto, "Agora custa R$ 197.");
      assert.equal(depois.nome, "Preço");

      const inexistente = await chamar(c, "ig_editar_regra", { regra_id: "naoexiste", nome: "x" });
      assert.equal(inexistente.isError, true);
      assert.equal(inexistente.resultType, undefined);
      assert.match(textoDe(inexistente), /Não existe regra com o id naoexiste.*ig_listar_regras.*Nada foi alterado/s);
      const vazio = await chamar(c, "ig_editar_regra", { regra_id: id });
      assert.match(textoDe(vazio), /Nada para mudar/);
    });

    it("0.10.1 (N7): regra que só marca não fala em responder, nem em uma resposta por pessoa, nem em 30 por hora (criar, editar e apagar)", async () => {
      const c = await cliente();
      const marcar = { nome: "Falar com gente", gatilho: { tipo: "palavra_chave_dm", palavras: ["humano"] }, acao: { so_marcar: true } };
      // criar: o formulário diz o que ela faz (marca), sem as travas de resposta
      const abertoCriar = await abrir(c, "ig_criar_regra", regraDePreco(marcar));
      const criar = formularioDe(abertoCriar).message;
      assert.match(criar, /Não responde: só marca a conversa para o Claude olhar\./);
      assert.match(criar, /A regra marca o evento sozinha/);
      assert.doesNotMatch(criar, /Uma resposta por pessoa|por hora|A regra responde sozinha/);
      const feito = await voltar(c, "ig_criar_regra", regraDePreco(marcar), abertoCriar, aceitar({ confirmo: true }));
      const id = resultadoDe(feito).resultado.regra_id as string;
      // editar mantendo ligada: diz LIGADA; a regra que só marca continua sem as travas de resposta
      const editar = formularioDe(await abrir(c, "ig_editar_regra", { regra_id: id, ligada: true, nome: "Falar com a equipe" })).message;
      assert.match(editar, /Fica assim, LIGADA:/);
      assert.doesNotMatch(editar, /Uma resposta por pessoa|por hora/);
      const desligar = formularioDe(await abrir(c, "ig_editar_regra", { regra_id: id, ligada: false })).message;
      assert.match(desligar, /Fica assim, DESLIGADA:/);
      // apagar: "Ela marca o evento quando...", nunca "Ela responde"
      const apagar = formularioDe(await abrir(c, "ig_apagar_regra", { regra_id: id })).message;
      assert.match(apagar, /Ela marca o evento quando alguém manda uma DM com a palavra "humano"/);
      assert.doesNotMatch(apagar, /Ela responde/);
      // travas que ainda valem (validade e modo teste) continuam aparecendo
      const comLimite = formularioDe(await abrir(c, "ig_criar_regra", regraDePreco({ ...marcar, nome: "Outra", travas: { ate: "2099-01-01T12:00:00-03:00" } }))).message;
      assert.match(comLimite, /Vale até 01\/01\/2099/);
      assert.doesNotMatch(comLimite, /Uma resposta por pessoa|por hora/);
    });

    it("0.10.1 (N7): a regra que responde continua com as travas de resposta e o apagar diz \"Ela responde\"", async () => {
      const c = await cliente();
      const id = await criarRegra(c);
      const padrao = formularioDe(await abrir(c, "ig_criar_regra", regraDePreco({ nome: "Outra" }))).message;
      assert.doesNotMatch(padrao, /Uma resposta por pessoa/, "0.10.4: a trava vem desligada");
      assert.match(padrao, /No máximo 30 por hora/);
      assert.match(formularioDe(await abrir(c, "ig_criar_regra", regraDePreco({ nome: "Outra", travas: { uma_vez_por_pessoa: true } }))).message, /Uma resposta por pessoa\.[\s\S]*No máximo 30 por hora/);
      assert.match(formularioDe(await abrir(c, "ig_apagar_regra", { regra_id: id })).message, /Ela responde quando alguém manda uma DM/);
      assert.match(formularioDe(await abrir(c, "ig_editar_regra", { regra_id: id, nome: "Novo" })).message, /Fica assim, LIGADA:/);
    });

    it("0.10.4: com a descoberta das contas ainda correndo, criar, editar, apagar e religar mostram o @ e nunca o ID numérico", async () => {
      const c = await cliente();
      const id = await criarRegra(c);
      const reais = m.ctx.contas.contas;
      const idNumerico = String(reais[0]!.id);
      const esperarReal = m.ctx.contas.esperar.bind(m.ctx.contas);
      const descobertaCorrendo = (): void => {
        m.ctx.contas.contas = [];
        m.ctx.contas.esperar = async () => {
          m.ctx.contas.contas = reais;
          await esperarReal();
        };
      };
      for (const [ferramenta, args] of [["ig_criar_regra", regraDePreco({ nome: "Outra" })], ["ig_editar_regra", { regra_id: id, nome: "Novo" }], ["ig_apagar_regra", { regra_id: id }], ["ig_pausar_regras", { pausar: false }]] as const) {
        descobertaCorrendo();
        const f = formularioDe(await abrir(c, ferramenta, args as Record<string, unknown>));
        assert.match(f.message, new RegExp(`@${CONTA_TESTE.username}`), ferramenta);
        assert.doesNotMatch(f.message, new RegExp(idNumerico), `${ferramenta} não mostra o ID numérico`);
      }
    });

    it("apagar: a caixa começa desmarcada; sem marcar nada some; com o sim a regra some", async () => {
      const c = await cliente();
      const id = await criarRegra(c);
      const aberto = await abrir(c, "ig_apagar_regra", { regra_id: id });
      assert.equal(formularioDe(aberto).requestedSchema.properties.confirmo!.default, false);
      assert.match(formularioDe(aberto).message, /Apagar a regra "Preço".*Apagar não tem volta/s);
      const sem = await voltar(c, "ig_apagar_regra", { regra_id: id }, aberto, aceitar({ confirmo: false }));
      assert.match(textoDe(sem), /sem marcar a caixa/);
      assert.equal(resultadoDe(await chamar(c, "ig_listar_regras")).total, 1);
      const r = await dizerSim(c, "ig_apagar_regra", { regra_id: id });
      assert.equal(r.isError, undefined, textoDe(r));
      assert.equal(resultadoDe(await chamar(c, "ig_listar_regras")).total, 0);
      assert.match(textoDe(await chamar(c, "ig_apagar_regra", { regra_id: id })), /Não existe regra com o id/);
    });
  });

  describe("ig_pausar_regras: parar age na hora, religar pede o formulário", () => {
    it("pausar: true para tudo sem formulário, em qualquer app, e fica no registro", async () => {
      for (const comFormulario of [true, false]) {
        ligarWorker();
        const c = await cliente({ comFormulario });
        const r = await chamar(c, "ig_pausar_regras", { pausar: true });
        assert.equal(r.isError, undefined, textoDe(r));
        assert.equal(r.resultType, undefined, "sem formulário");
        assert.equal(resultadoDe(r).pausado, true);
        assert.match(resultadoDe(r).aviso, /PAUSADAS/);
        assert.equal(resultadoDe(await chamar(c, "ig_listar_regras")).pausado, true);
      }
      assert.equal(registro().filter((l) => l.ferramenta === "ig_pausar_regras" && l.evento === "enviado" && l.confirmacao === "nao-exigida").length, 2);
    });

    it("pausar: false abre o formulário; recusar não religa; com o sim religa; sem formulário responde Bloqueado", async () => {
      const c = await cliente();
      await criarRegra(c);
      await chamar(c, "ig_pausar_regras", { pausar: true });
      const aberto = await abrir(c, "ig_pausar_regras", { pausar: false });
      assert.match(formularioDe(aberto).message, /Religar as respostas automáticas de @conta_de_teste\.\n1 regra volta a responder sozinha\./);
      const nao = await voltar(c, "ig_pausar_regras", { pausar: false }, aberto, recusar());
      assert.match(textoDe(nao), /recusou o formulário/);
      assert.equal(resultadoDe(await chamar(c, "ig_listar_regras")).pausado, true);
      const sim = await dizerSim(c, "ig_pausar_regras", { pausar: false });
      assert.equal(sim.isError, undefined, textoDe(sim));
      assert.equal(resultadoDe(await chamar(c, "ig_listar_regras")).pausado, false);

      const sem = await cliente({ comFormulario: false });
      const bloqueado = await chamar(sem, "ig_pausar_regras", { pausar: false });
      assert.equal(bloqueado.isError, true);
      assert.match(textoDe(bloqueado), /^Bloqueado: ig_pausar_regras precisa do formulário do app/);
    });

    it("com as regras pausadas, nenhuma dispara; religando, volta", async () => {
      const c = await cliente();
      await dizerSim(c, "ig_enviar_token_ao_webhook", {});
      await criarRegra(c, { travas: { uma_vez_por_pessoa: false } });
      await chamar(c, "ig_pausar_regras", { pausar: true });
      await mandarEvento(evento("texto", "qual o preço?", "mid.1"));
      assert.equal(w.graph.chamadas.length, 0);
      await dizerSim(c, "ig_pausar_regras", { pausar: false });
      await mandarEvento(evento("texto", "qual o preço?", "mid.2"));
      assert.equal(w.graph.chamadas.length, 1);
    });
  });

  describe("ig_enviar_token_ao_webhook", () => {
    it("o formulário avisa do 2FA e não mostra o token; com o sim, o Worker recebe o token do cofre e passa a usá-lo; o token nunca volta", async () => {
      const c = await cliente();
      const aberto = await abrir(c, "ig_enviar_token_ao_webhook", {});
      const f = formularioDe(aberto);
      assert.match(f.message, /Enviar o token do Instagram de @conta_de_teste ao webhook com fila\./);
      assert.match(f.message, /verificação em duas etapas \(2FA\) na conta da Cloudflare/);
      assert.ok(!f.message.includes(TOKEN_TESTE));
      assert.deepEqual(escritasAoWorker(), []);
      const r = await voltar(c, "ig_enviar_token_ao_webhook", {}, aberto, aceitar({ confirmo: true }));
      assert.equal(r.isError, undefined, textoDe(r));
      assert.equal(resultadoDe(r).resultado.origem, "contas");
      assert.deepEqual([resultadoDe(r).resultado.tokens, resultadoDe(r).resultado.contas], [1, 1]);
      assert.ok(!JSON.stringify(r).includes(TOKEN_TESTE), "o token não volta na resposta");
      const lista = resultadoDe(await chamar(c, "ig_listar_regras"));
      assert.equal(lista.worker.token_do_instagram.presente, true);
      assert.equal(lista.worker.token_do_instagram.origem, "contas");
      assert.ok(!JSON.stringify(lista).includes(TOKEN_TESTE));
      // O Worker passa a mandar com ele.
      await criarRegra(c);
      await mandarEvento(evento("texto", "preço", "mid.t"));
      assert.equal(w.graph.chamadas[0]!.autorizacao, `Bearer ${TOKEN_TESTE}`);
    });

    it("sem token no cofre: recusa com a frase de sempre e não abre formulário", async () => {
      const m2 = await montar({ token: null });
      try {
        m2.ctx.webhook = m.ctx.webhook!;
        const { cliente: c, fechar } = await conectarComFormulario(m2.ctx);
        try {
          const r = await chamar(c, "ig_enviar_token_ao_webhook", {});
          assert.equal(r.isError, true);
          assert.match(textoDe(r), /Token não cadastrado/);
        } finally {
          await fechar();
        }
      } finally {
        await m2.fechar();
      }
    });

    it("enviarTokenAoWebhook devolve só quando foi gravado e o erro do Worker não mostra o token", async () => {
      const r = await enviarTokenAoWebhook(m.ctx, { fetch: m.ctx.webhook!.fetch! });
      assert.match(r.gravado_em, /^\d{4}-\d{2}-\d{2}T/);
      ligarWorker({ token: TOKEN }, { ADMIN_SECRET: "outro-admin-0123456789abcdef-xyz" });
      await assert.rejects(enviarTokenAoWebhook(m.ctx, { fetch: m.ctx.webhook!.fetch! }), (erro: Error) => {
        assert.match(erro.message, /recusou a senha de administração/);
        assert.ok(!erro.message.includes(TOKEN_TESTE) && !erro.message.includes(ADMIN));
        return true;
      });
    });
  });

  describe("depois de renovar o token: reenviarTokenAposRenovar", () => {
    it("com o webhook e o segredo: manda o token novo ao Worker, que passa a usá-lo", async () => {
      const avisos: string[] = [];
      assert.equal(await reenviarTokenAposRenovar(m.ctx, (l) => avisos.push(l)), true);
      assert.equal(avisos.length, 0);
      const estado = resultadoDe(await chamar(await cliente(), "ig_listar_regras")).worker.token_do_instagram;
      assert.equal(estado.origem, "contas");
    });

    it("sem webhook configurado não faz nada nem avisa; sem o segredo avisa; falha do Worker NUNCA quebra (só um aviso sem segredos)", async () => {
      const avisos: string[] = [];
      m.ctx.webhook = { resolver: async () => ({ estado: "nao_configurado" }) };
      assert.equal(await reenviarTokenAposRenovar(m.ctx, (l) => avisos.push(l)), false);
      assert.equal(avisos.length, 0);

      ligarWorker({ admin: undefined });
      assert.equal(await reenviarTokenAposRenovar(m.ctx, (l) => avisos.push(l)), false);
      assert.match(avisos.join("\n"), /token renovado, mas não enviei ao webhook: falta o segredo de administração/);

      avisos.length = 0;
      ligarWorker();
      m.ctx.webhook = { resolver: m.ctx.webhook!.resolver, fetch: (async () => { throw new TypeError(`caiu ${TOKEN_TESTE} ${ADMIN}`); }) as typeof fetch };
      assert.equal(await reenviarTokenAposRenovar(m.ctx, (l) => avisos.push(l)), false);
      assert.match(avisos.join("\n"), /token renovado, mas não consegui enviar ao webhook/);
      assert.ok(!avisos.join("\n").includes(TOKEN_TESTE) && !avisos.join("\n").includes(ADMIN) && !avisos.join("\n").includes(TOKEN));
    });
  });

  describe("ig_listar_regras e ig_disparos_das_regras", () => {
    it("a lista traz os avisos que importam: sem regra, sem token no Worker, pausado, sem segredo de administração", async () => {
      const c = await cliente();
      const vazia = resultadoDe(await chamar(c, "ig_listar_regras"));
      assert.equal(vazia.configurado, true);
      assert.equal(vazia.administracao_configurada, true);
      assert.match(vazia.aviso, /Nenhuma regra criada ainda/);
      assert.match(vazia.aviso, /ainda não tem os tokens do Instagram.*manda os tokens para o Worker.*ig_enviar_token_ao_webhook/);
      assert.doesNotMatch(vazia.aviso, /IG_TOKEN|secret|variável/i, "o aviso não cita nome de variável");
      assert.deepEqual(vazia.worker.token_do_instagram, { presente: false, origem: null, gravado_em: null });
      assert.equal(vazia.worker.limite_global_por_hora, 100);
      await chamar(c, "ig_pausar_regras", { pausar: true });
      assert.match(resultadoDe(await chamar(c, "ig_listar_regras")).aviso, /PAUSADAS/);
      ligarWorker({ admin: undefined }, { ADMIN_SECRET: undefined });
      const semAdmin = resultadoDe(await chamar(c, "ig_listar_regras"));
      assert.equal(semAdmin.administracao_configurada, false);
      assert.match(semAdmin.aviso, /Falta a senha de administração do Worker/);
    });

    it("com o segredo no Worker e o conector sem ele, a leitura responde com a frase da assinatura", async () => {
      ligarWorker({ admin: undefined });
      const r = await chamar(await cliente(), "ig_listar_regras");
      assert.equal(r.isError, true);
      assert.match(textoDe(r), /recusou a senha de administração/);
    });

    it("o histórico mostra regra, quem, quando e resultado, com cursor, e nunca o texto da DM", async () => {
      const c = await cliente();
      const id = await criarRegra(c, { travas: { uma_vez_por_pessoa: false } });
      await dizerSim(c, "ig_enviar_token_ao_webhook", {});
      for (const n of [1, 2, 3]) await mandarEvento(evento("texto", `meu cpf 123.456.789-00 qual o preço ${n}`, `mid.${n}`));
      const h = resultadoDe(await chamar(c, "ig_disparos_das_regras"));
      assert.equal(h.total, 3);
      assert.deepEqual(Object.keys(h.disparos[0]).sort(), ["frase", "id", "quando", "quando_local", "quem", "regra", "regra_id", "resultado"]);
      assert.equal(h.disparos[0].regra_id, id);
      assert.equal(h.disparos[0].regra, "Preço");
      assert.equal(h.disparos[0].quem, PESSOA);
      assert.equal(h.disparos[0].resultado, "ok");
      assert.ok(!JSON.stringify(h).includes("cpf"));
      const p1 = resultadoDe(await chamar(c, "ig_disparos_das_regras", { limite: 2 }));
      assert.equal(p1.total, 2);
      assert.equal(p1.tem_mais, true);
      const p2 = resultadoDe(await chamar(c, "ig_disparos_das_regras", { depois_de: p1.proximo }));
      assert.equal(p2.total, 1);
      assert.equal(p2.tem_mais, false);
      assert.equal(resultadoDe(await chamar(c, "ig_listar_regras")).regras[0].disparos, 3);
      const vazio = resultadoDe(await chamar(c, "ig_disparos_das_regras", { depois_de: 999 }));
      assert.match(vazio.aviso, /Nenhum disparo novo/);
    });

    it("erro da Meta e sem token aparecem no histórico com o código", async () => {
      const c = await cliente();
      await criarRegra(c, { travas: { uma_vez_por_pessoa: false } });
      await mandarEvento(evento("texto", "preço", "mid.sem-token")); // o Worker ainda não tem token
      const h = resultadoDe(await chamar(c, "ig_disparos_das_regras"));
      assert.equal(h.disparos[0].resultado, "erro");
      assert.equal(h.disparos[0].codigo, "sem_token");
      assert.equal(resultadoDe(await chamar(c, "ig_listar_regras")).worker.ultimo_problema.motivo, "sem_token");
    });
  });

  describe("ponta a ponta com o Worker de verdade", () => {
    it("criar pelo formulário, o Worker responde sozinho, ig_eventos_recebidos mostra respondido_por_regra, e parar corta", async () => {
      const c = await cliente();
      await dizerSim(c, "ig_enviar_token_ao_webhook", {});
      const id = await criarRegra(c);
      await criarRegra(c, { nome: "Falar com gente", gatilho: { tipo: "palavra_chave_dm", palavras: ["humano"] }, acao: { so_marcar: true } });

      await mandarEvento(evento("texto", "Qual o PREÇO?", "mid.a"), evento("texto", "quero falar com um humano", "mid.b", "17841400000000222"), evento("texto", "bom dia", "mid.c", "17841400000000333"));
      assert.equal(w.graph.chamadas.length, 1);
      const envio = w.graph.chamadas[0]!;
      assert.equal(envio.url, `https://graph.facebook.com/v27.0/${CONTA_TESTE.id}/messages`, "pela rota da conta que recebeu");
      assert.equal(envio.autorizacao, `Bearer ${TOKEN_TESTE}`);
      assert.deepEqual(envio.corpo, {
        recipient: { id: PESSOA },
        message: { attachment: { type: "template", payload: { template_type: "button", text: "O curso custa R$ 297.", buttons: [{ type: "web_url", url: URL_LOJA, title: "Comprar" }] } } },
      });

      // O conector lê os eventos: o que a regra respondeu e o que só foi marcado para o Claude.
      m.graphFalsa.rota("GET", "/17841400000000111", { corpo: { id: "17841400000000111", username: "fulano" } });
      m.graphFalsa.rota("GET", "/17841400000000222", { corpo: { id: "17841400000000222", username: "ciclano" } });
      m.graphFalsa.rota("GET", "/17841400000000333", { corpo: { id: "17841400000000333", username: "beltrano" } });
      const eventos = resultadoDe(await chamar(c, "ig_eventos_recebidos")).eventos as Array<Record<string, any>>;
      assert.equal(eventos.length, 3);
      assert.equal(eventos[0]!.respondido_por_regra, id);
      assert.equal(eventos[0]!.para_o_claude, undefined);
      assert.equal(eventos[1]!.para_o_claude, true);
      assert.equal(eventos[1]!.respondido_por_regra, undefined);
      assert.equal(eventos[2]!.respondido_por_regra, undefined);
      assert.equal(eventos[2]!.para_o_claude, undefined);

      // "Para o robô": pausa na hora, sem formulário.
      const parar = await chamar(c, "ig_pausar_regras", { pausar: true });
      assert.equal(resultadoDe(parar).pausado, true);
      await mandarEvento(evento("texto", "qual o preço?", "mid.d", "17841400000000444"));
      assert.equal(w.graph.chamadas.length, 1, "pausado: nada novo saiu");
      assert.equal(((await (await puxar(w.env, "", TOKEN)).json()) as { eventos: unknown[] }).eventos.length, 4, "o evento continua na fila");
    });

    it("toque em botão (postback) e em resposta rápida disparam regras de payload", async () => {
      const c = await cliente();
      await dizerSim(c, "ig_enviar_token_ao_webhook", {});
      await dizerSim(c, "ig_criar_regra", { nome: "Ice", gatilho: { tipo: "postback", payload: "PRECO" }, acao: { texto: "Custa R$ 10", respostas_rapidas: [{ titulo: "Quero", payload: "QUERO" }] } });
      await dizerSim(c, "ig_criar_regra", { nome: "Quero", gatilho: { tipo: "quick_reply", payload: "QUERO" }, acao: { cartao: { titulo: "Curso", subtitulo: "Entre agora", botoes: [{ titulo: "Comprar", url: URL_LOJA }] } } });
      await mandarEvento(evento("postback", "PRECO", "mid.p"));
      await mandarEvento(evento("quick_reply", "QUERO", "mid.q"));
      assert.deepEqual(w.graph.chamadas[0]!.corpo.message, { text: "Custa R$ 10", quick_replies: [{ content_type: "text", title: "Quero", payload: "QUERO" }] });
      assert.equal(w.graph.chamadas[1]!.corpo.message.attachment.payload.template_type, "generic");
    });

    it("o token do Instagram, o RELAY_TOKEN e o segredo de administração nunca aparecem em nenhuma resposta das ferramentas nem no registro", async () => {
      const c = await cliente();
      const saidas: string[] = [];
      saidas.push(JSON.stringify(await dizerSim(c, "ig_enviar_token_ao_webhook", {})));
      const id = await criarRegra(c);
      for (const [n, args] of [["ig_listar_regras", {}], ["ig_disparos_das_regras", {}], ["ig_pausar_regras", { pausar: true }]] as const) saidas.push(JSON.stringify(await chamar(c, n, args)));
      saidas.push(JSON.stringify(await abrir(c, "ig_editar_regra", { regra_id: id, nome: "Outro" })));
      saidas.push(JSON.stringify(await chamar(c, "ig_criar_regra", regraDePreco({ acao: { texto: "x".repeat(2000) } }))));
      saidas.push(readFileSync(m.caminhoRegistro, "utf8"));
      for (const s of saidas) {
        for (const segredo of [TOKEN_TESTE, TOKEN, ADMIN]) assert.ok(!s.includes(segredo), `vazou ${segredo.slice(0, 8)}…`);
      }
    });
  });
});

describe("0.12.0: ig_eventos_recebidos mostra o que as regras fizeram (Worker falso)", () => {
  let m: Montagem;
  beforeEach(async () => {
    m = await montar();
  });
  afterEach(async () => {
    esquecerSegredos();
    await m.fechar();
  });

  it("respondido_por_regra e para_o_claude vêm no evento, e só quando existem", async () => {
    const eventos = [
      { id: 1, tipo: "postback", sender_id: PESSOA, recipient_id: CONTA_TESTE.id, timestamp: 1_700_000_000_001, titulo: "T", payload: "P", texto: null, referral: null, respondido_por_regra: "ab12cd34" },
      { id: 2, tipo: "mensagem", sender_id: PESSOA, recipient_id: CONTA_TESTE.id, timestamp: 1_700_000_000_002, titulo: null, payload: null, texto: "quero um humano", referral: null, para_o_claude: true },
      { id: 3, tipo: "mensagem", sender_id: PESSOA, recipient_id: CONTA_TESTE.id, timestamp: 1_700_000_000_003, titulo: null, payload: null, texto: "oi", referral: null },
    ];
    m.ctx.webhook = { resolver: async () => ({ estado: "ok", url: URL_DO_WORKER, token: TOKEN }), fetch: (async () => Response.json({ eventos, cursor: 3, tem_mais: false })) as typeof fetch };
    m.graphFalsa.rota("GET", `/${PESSOA}`, { corpo: { id: PESSOA, username: "fulano" } });
    const { cliente, fechar } = await conectarComFormulario(m.ctx);
    try {
      const r = (await chamar(cliente, "ig_eventos_recebidos", {})) as Resultado;
      const lista = r.structuredContent!.eventos as Array<Record<string, any>>;
      assert.equal(lista[0]!.respondido_por_regra, "ab12cd34");
      assert.equal("para_o_claude" in lista[0]!, false);
      assert.equal(lista[1]!.para_o_claude, true);
      assert.equal("respondido_por_regra" in lista[1]!, false);
      assert.equal("respondido_por_regra" in lista[2]! || "para_o_claude" in lista[2]!, false);
    } finally {
      await fechar();
    }
  });
});
