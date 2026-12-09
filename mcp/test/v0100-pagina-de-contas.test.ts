// 0.10.0: a página local para adicionar e remover contas. Tudo contra a Graph falsa em 127.0.0.1, cofre em memória e executor falso:
// nenhum teste abre navegador, toca a Meta, o Keychain ou a pasta de dados de verdade.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { request } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, it } from "node:test";
import { CONTA_TOKEN, CONTA_TOKENS_EXTRAS } from "../src/cofre.ts";
import { lerConfig } from "../src/config.ts";
import { descobertaDoContexto, resolverConta } from "../src/contas.ts";
import type { Contexto } from "../src/contexto.ts";
import { trocarSaidaDoLog } from "../src/log.ts";
import { esquecerSegredos } from "../src/segredos.ts";
import { instrucoes } from "../src/servidor.ts";
import { lerContasVersao, sincronizarComACodeTab } from "../src/sincronia.ts";
import type { Executor } from "../src/sistema.ts";
import { ArmazemDeExtrasKeychain, ArmazemDeExtrasWindows, lerListaDeTokens, refDoToken } from "../src/tokens-extras.ts";
import type { Webhook } from "../src/webhook-fila.ts";
import worker from "../../webhook-fila/src/index.ts";
import { admin as adminDoWorker, montarEnvDeRegras } from "../../webhook-fila/test/ajuda.ts";
import { montar, outraCopia, type Montagem } from "./ajuda.ts";
import { chamar, conectarComFormulario, textoDe, type Cliente } from "./formulario-ajuda.ts";
import { erroMeta, rotasDeDescoberta, type ContaDoToken } from "./graph-falsa.ts";

const T1 = "EAAtokenUmDeTesteMARCADO0123456789abcdef";
const T2 = "EAAtokenDoisDeTesteMARCADO0123456789abcde";
const T3 = "EAAtokenTresDeTesteMARCADO0123456789abcd";
const TOKEN_RUIM = "EAAtokenVencidoDeTesteMARCADO0123456789a";
const SEM_CONTA = "EAAtokenSemContaDeTesteMARCADO012345678";
const TODOS = [T1, T2, T3, TOKEN_RUIM, SEM_CONTA];

const LOJA: ContaDoToken = { id: "17841400000000111", username: "lojadaana" };
const ESTUDIO: ContaDoToken = { id: "17841400000000333", username: "estudio_mia" };
const CURSOS: ContaDoToken = { id: "17841400000000444", username: "mia_cursos" };

const ROTAS = {
  [T1]: { usuario: "Portfólio da Ana", contas: [LOJA] },
  [T2]: { usuario: "Estúdio Mia", contas: [ESTUDIO, CURSOS] },
  [T3]: { usuario: "Portfólio do Estúdio", contas: [ESTUDIO, LOJA] },
  [TOKEN_RUIM]: { erro: erroMeta(190, "Error validating access token: Session has expired") },
  [SEM_CONTA]: { usuario: "Portfólio vazio", contas: [] },
};

interface Resposta {
  status: number;
  cabecalhos: Record<string, string | string[] | undefined>;
  corpo: string;
}

interface OpcoesHttp {
  metodo?: string;
  host?: string;
  origem?: string | null;
  corpo?: string;
}

/** Pedido HTTP cru (o `fetch` não deixa trocar o Host nem a Origin como os testes precisam). */
function http(url: string, opcoes: OpcoesHttp = {}): Promise<Resposta> {
  const alvo = new URL(url);
  const metodo = opcoes.metodo ?? "GET";
  const cabecalhos: Record<string, string> = { host: opcoes.host ?? alvo.host };
  if (metodo === "POST") {
    cabecalhos["content-type"] = "application/x-www-form-urlencoded";
    if (opcoes.origem !== null) cabecalhos.origin = opcoes.origem ?? alvo.origin;
  }
  return new Promise((resolver, rejeitar) => {
    const req = request({ host: alvo.hostname, port: alvo.port, path: alvo.pathname, method: metodo, headers: cabecalhos, agent: false }, (res) => {
      const partes: Buffer[] = [];
      res.on("data", (p: Buffer) => partes.push(p));
      res.on("end", () => resolver({ status: res.statusCode ?? 0, cabecalhos: res.headers, corpo: Buffer.concat(partes).toString("utf8") }));
    });
    req.on("error", rejeitar);
    req.end(opcoes.corpo ?? "");
  });
}

const formulario = (campos: Record<string, string>): string => new URLSearchParams(campos).toString();
/** O texto de uma página, sem as marcas HTML (e com as entidades de volta). */
const texto = (html: string): string =>
  html
    .replace(/<head>[\s\S]*?<\/head>/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#10003;/g, "✓")
    .replace(/\s+/g, " ")
    .trim();

describe("0.10.0: a página de contas", () => {
  let m: Montagem;
  let abertos: string[];
  let agendados: Array<{ fazer: () => void; ms: number; cancelado: boolean }>;
  let linhasDoLog: string[];
  let restaurarLog: () => void;
  const respostas: string[] = [];
  const fechamentos: Array<() => Promise<void>> = [];

  const executorQueAbre: Executor = async (comando, args) => {
    abertos.push([comando, ...args].join(" "));
    return { codigo: 0, stdout: "", stderr: "" };
  };

  beforeEach(async () => {
    esquecerSegredos();
    abertos = [];
    agendados = [];
    respostas.length = 0;
    linhasDoLog = [];
    restaurarLog = trocarSaidaDoLog((l) => linhasDoLog.push(l));
    m = await montar({ token: T1, executar: executorQueAbre });
    m.ctx.agendar = (fazer, ms) => {
      const item = { fazer, ms, cancelado: false };
      agendados.push(item);
      return () => {
        item.cancelado = true;
      };
    };
    rotasDeDescoberta(m.graphFalsa, ROTAS);
    void m.ctx.contas.descobrir(descobertaDoContexto(m.ctx, null));
    await m.ctx.contas.esperar();
  });

  afterEach(async () => {
    m.ctx.paginaDeContas?.fechar("teste");
    for (const f of fechamentos.splice(0).reverse()) await f();
    restaurarLog();
    await m.fechar();
  });

  async function abrir(ctx: Contexto = m.ctx): Promise<{ url: string; frase: string }> {
    const { cliente, fechar } = await conectarComFormulario(ctx, { aoFormulario: () => ({ acao: "recusar" }) });
    fechamentos.push(fechar);
    const r = await chamar(cliente as Cliente, "ig_gerenciar_contas");
    assert.ok(!r.isError, textoDe(r));
    const d = r.structuredContent as { url: string; frase: string };
    return { url: d.url, frase: d.frase };
  }

  /** Pede à página e guarda o que ela devolveu (para conferir que nenhum token vazou). */
  async function pedir(url: string, opcoes?: OpcoesHttp): Promise<Resposta> {
    const r = await http(url, opcoes);
    respostas.push(JSON.stringify(r.cabecalhos), r.corpo);
    return r;
  }
  const postar = (url: string, rota: string, campos: Record<string, string>, extra: OpcoesHttp = {}) => pedir(`${url}${rota}`, { metodo: "POST", corpo: formulario(campos), ...extra });
  const valorOculto = (html: string, nome: string): string => new RegExp(`name="${nome}" value="([^"]*)"`).exec(html)![1]!;

  it("ig_gerenciar_contas: sobe em 127.0.0.1 com código, devolve só o endereço e a frase combinada, e não abre nada", async () => {
    const { cliente, fechar } = await conectarComFormulario(m.ctx, { aoFormulario: () => ({ acao: "recusar" }) });
    fechamentos.push(fechar);
    const bruto = await chamar(cliente as Cliente, "ig_gerenciar_contas");
    assert.ok(!bruto.isError, textoDe(bruto));
    const { url, frase, abrir_no_navegador_do_claude: abrirNoClaude } = bruto.structuredContent as { url: string; frase: string; abrir_no_navegador_do_claude: boolean };
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/[A-Za-z0-9_-]{43}\/$/);
    assert.equal(frase, `A página de contas está pronta: ${url}. Abra no navegador do Claude, ao lado. O token é colado só nela, nunca no chat. Ela fecha sozinha em 10 minutos.`);
    assert.equal(abrirNoClaude, true);
    assert.equal((bruto.structuredContent as Record<string, unknown>).navegador_aberto, undefined, "o conector não diz mais que abriu navegador");
    assert.deepEqual(abertos, [], "nenhum comando do sistema rodou: o conector nunca abre navegador");
    const r = await pedir(url);
    assert.equal(r.status, 200);
    assert.equal(r.cabecalhos["cache-control"], "no-store");
    assert.equal(r.cabecalhos["referrer-policy"], "same-origin");
    assert.match(String(r.cabecalhos["content-security-policy"]), /default-src 'none'/);
    assert.doesNotMatch(String(r.cabecalhos["content-security-policy"]), /script-src|https?:/);
    assert.doesNotMatch(r.corpo, /<script/i);
  });

  it("nenhum código do conector chama a abertura do navegador do sistema", () => {
    const pasta = fileURLToPath(new URL("../src/", import.meta.url));
    const arquivos = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? arquivos(join(dir, e.name)) : e.name.endsWith(".ts") ? [join(dir, e.name)] : []));
    const proibidos = [/abrirNoNavegador/, /abrirNavegador/, /xdg-open/, /["']open["']\s*,\s*\[/, /["']cmd["']\s*,\s*\[\s*["']\/c["']/, /["']start["']/];
    for (const arquivo of arquivos(pasta)) {
      const codigo = readFileSync(arquivo, "utf8").split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");
      for (const regra of proibidos) assert.doesNotMatch(codigo, regra, `${arquivo} abre o navegador do sistema (${regra})`);
    }
    // O único uso de `executar` é a janela do Mac (osascript) e os cofres do sistema: nunca uma URL.
    assert.doesNotMatch(readFileSync(join(pasta, "pagina-de-contas.ts"), "utf8"), /executar\(/);
  });

  it("segunda chamada com a página aberta devolve a mesma URL, sem subir outra", async () => {
    const a = await abrir();
    const b = await abrir();
    assert.equal(b.url, a.url);
    assert.equal(b.frase, a.frase);
  });

  it("toda rota fora do código é 404; Host errado e Origin errada são recusados", async () => {
    const { url } = await abrir();
    const base = new URL(url).origin;
    assert.equal((await pedir(`${base}/`)).status, 404);
    assert.equal((await pedir(`${base}/codigo-errado/`)).status, 404);
    assert.equal((await pedir(`${url}x`)).status, 404, "rota que não existe, mesmo com o código certo");
    assert.equal((await pedir(url, { host: "evil.example.com" })).status, 403, "DNS rebinding");
    assert.equal((await pedir(url, { host: `localhost:${new URL(url).port}` })).status, 403);
    const campos = { token: T2 };
    assert.equal((await postar(url, "verificar", campos, { origem: "http://evil.example.com" })).status, 403);
    assert.equal((await postar(url, "verificar", campos, { origem: "null" })).status, 403);
    assert.equal((await postar(url, "verificar", campos, { origem: null })).status, 403, "sem Origin também recusa");
    assert.equal((await postar(url, "verificar", campos, { host: "evil.example.com" })).status, 403);
    assert.equal(m.graphFalsa.pedidos.filter((p) => p.cabecalhos.authorization === `Bearer ${T2}`).length, 0, "nada recusado chegou a usar o token");
    assert.equal((await postar(`${base}/outro/`, "verificar", campos)).status, 404);
  });

  it("a tela inicial: contas do campo da extensão dizem isso e não têm Remover", async () => {
    const { url } = await abrir();
    const r = await pedir(url);
    const t = texto(r.corpo);
    assert.match(t, /^Contas 1 cliente · 1 conta Concluir /);
    assert.match(t, /Portfólio da Ana sem nome da extensão token 1 L @lojadaana Editar Nome do cliente Salvar nome/);
    assert.doesNotMatch(r.corpo, /Remover/);
    assert.match(r.corpo, /type="password"/);
  });

  it("Verificar um token bom mostra as contas e NÃO guarda nada até o Adicionar", async () => {
    const { url } = await abrir();
    const r = await postar(url, "verificar", { token: T2 });
    assert.equal(r.status, 200);
    assert.match(texto(r.corpo), /✓ Token do portfólio "Estúdio Mia"\. Encontrei 2 contas: @estudio_mia e @mia_cursos\./);
    assert.match(texto(r.corpo), /Adicionar 2 contas/);
    assert.deepEqual(await m.ctx.armazemDeExtras.ler(), []);
    assert.deepEqual(m.ctx.contas.contas.map((c) => c.conta.arroba), ["lojadaana"]);
    assert.equal(lerContasVersao(m.caminhoConfiguracao), 0);
  });

  it("Adicionar grava em tokens-extras e a conta aparece na resolução sem reiniciar", async () => {
    const { url } = await abrir();
    const v = await postar(url, "verificar", { token: T2 });
    const r = await postar(url, "adicionar", { id: valorOculto(v.corpo, "id") });
    assert.equal(r.status, 200);
    assert.match(texto(r.corpo), /Pronto: adicionei 2 contas: @estudio_mia e @mia_cursos\. Já valem, sem reiniciar\./);
    assert.deepEqual(await m.ctx.armazemDeExtras.ler(), [T2]);
    const lista = await lerListaDeTokens(m.ctx.cofre, m.ctx.armazemDeExtras);
    assert.deepEqual([lista.tokens, lista.doCampo], [[T1, T2], 1], "primeiro o do campo, depois o da página");
    const nova = await resolverConta(m.ctx.contas, "@estudio_mia");
    assert.equal(nova.indiceDoToken, 1);
    assert.equal((await resolverConta(m.ctx.contas, CURSOS.id)).conta.arroba, "mia_cursos");
    assert.equal(m.ctx.contas.tokens[1]!.origem, "pagina");
    assert.equal(lerContasVersao(m.caminhoConfiguracao), 1);
    // A tela agora lista as 3 contas; só as da página têm Remover.
    const t = texto((await pedir(url)).corpo);
    assert.match(t, /Portfólio da Ana sem nome da extensão token 1 L @lojadaana Editar Nome do cliente Salvar nome/);
    assert.match(t, /Estúdio Mia sem nome token 2 E @estudio_mia M @mia_cursos Editar Nome do cliente Salvar nome Remover este token/);
    // O Adicionar usado não vale de novo.
    const deNovo = await postar(url, "adicionar", { id: valorOculto(v.corpo, "id") });
    assert.match(texto(deNovo.corpo), /A verificação venceu/);
    assert.deepEqual(await m.ctx.armazemDeExtras.ler(), [T2]);
  });

  it("token repetido não duplica (no campo ou na página); conta já conectada aparece como tal", async () => {
    const { url } = await abrir();
    assert.match(texto((await postar(url, "verificar", { token: T1 })).corpo), /Esse token já está conectado\. Nada foi guardado\./);
    const v = await postar(url, "verificar", { token: T3 });
    assert.match(texto(v.corpo), /Token do portfólio "Portfólio do Estúdio"\. Encontrei 2 contas: @estudio_mia e @lojadaana \(já conectada\)\./);
    assert.match(texto(v.corpo), /Adicionar 1 conta(?!s)/);
    await postar(url, "adicionar", { id: valorOculto(v.corpo, "id") });
    assert.deepEqual(await m.ctx.armazemDeExtras.ler(), [T3]);
    assert.match(texto((await postar(url, "verificar", { token: T3 })).corpo), /Esse token já está conectado/);
    assert.deepEqual(await m.ctx.armazemDeExtras.ler(), [T3]);
    assert.match(texto((await postar(url, "verificar", { token: `  ${T3}\n` })).corpo), /já está conectado/);
  });

  it("um token que só repete contas não oferece Adicionar", async () => {
    const { url } = await abrir();
    const v = await postar(url, "verificar", { token: T2 });
    await postar(url, "adicionar", { id: valorOculto(v.corpo, "id") });
    rotasDeDescoberta(m.graphFalsa, { ...ROTAS, [T3]: { usuario: "Outro", contas: [ESTUDIO, CURSOS] } });
    const r = await postar(url, "verificar", { token: T3 });
    assert.match(texto(r.corpo), /Todas já estão conectadas: não há o que adicionar\./);
    assert.doesNotMatch(r.corpo, /action="adicionar"/);
    assert.deepEqual(await m.ctx.armazemDeExtras.ler(), [T2]);
  });

  it("Remover pede confirmação com as contas que saem e, confirmado, tira o token inteiro; o do campo não tem Remover", async () => {
    const { url } = await abrir();
    const v = await postar(url, "verificar", { token: T2 });
    await postar(url, "adicionar", { id: valorOculto(v.corpo, "id") });
    const ref = refDoToken(T2);
    const inicial = await pedir(url);
    assert.match(inicial.corpo, new RegExp(`action="remover"><input type="hidden" name="ref" value="${ref}"`));
    assert.equal((inicial.corpo.match(/action="remover"/g) ?? []).length, 1, "um Remover por token da página, nenhum para o do campo");
    const confirmar = await postar(url, "remover", { ref });
    assert.match(texto(confirmar.corpo), /Remover este token tira @estudio_mia e @mia_cursos\. Confirmar\?/);
    assert.deepEqual(await m.ctx.armazemDeExtras.ler(), [T2], "ainda não removeu");
    const feito = await postar(url, "remover-confirmado", { ref });
    assert.match(texto(feito.corpo), /Removi o token 2: saíram @estudio_mia e @mia_cursos\./);
    assert.deepEqual(await m.ctx.armazemDeExtras.ler(), []);
    assert.deepEqual(m.ctx.contas.contas.map((c) => c.conta.arroba), ["lojadaana"]);
    await assert.rejects(() => resolverConta(m.ctx.contas, "@estudio_mia"), /Não achei a conta "@estudio_mia"/);
    // Um token do campo nunca sai por aqui, nem com o ref dele.
    const recusada = await postar(url, "remover-confirmado", { ref: refDoToken(T1) });
    assert.match(texto(recusada.corpo), /Não achei esse token entre os adicionados pela página\. Nada foi removido\./);
    assert.deepEqual(m.ctx.contas.contas.map((c) => c.conta.arroba), ["lojadaana"]);
  });

  describe("com o webhook com fila ligado, a página atualiza os tokens do Worker sozinha (0.10.0, C1)", () => {
    const RELAY = "relay-token-de-teste-0123456789abcdef";
    const ADMIN = "admin-segredo-de-teste-0123456789abcdef";
    const URL_DO_WORKER = "https://instagram-webhook-minimo.exemplo.workers.dev";

    function ligarWorker(estado: Partial<Extract<Webhook, { estado: "ok" }>> = {}) {
      const w = montarEnvDeRegras({ RELAY_TOKEN: RELAY, ADMIN_SECRET: ADMIN, IG_TOKEN: undefined, RELOGIO: () => Date.now() });
      m.ctx.webhook = {
        resolver: async () => ({ estado: "ok", url: URL_DO_WORKER, token: RELAY, admin: ADMIN, ...estado }) as Webhook,
        fetch: (async (entrada: string | URL | Request, init?: RequestInit) => worker.fetch(new Request(String(entrada), init), w.env)) as typeof fetch,
      };
      const contasDoWorker = async (): Promise<string[]> => {
        const r = await adminDoWorker(w.env, "GET", "/estado", undefined, { bearer: RELAY, segredo: ADMIN });
        return ((await r.json()) as { contas: Array<{ id: string }> }).contas.map((c) => c.id);
      };
      return { w, contasDoWorker };
    }

    it("Adicionar e Remover reenviam a lista inteira ao Worker e dizem isso ao dono", async () => {
      const { contasDoWorker } = ligarWorker();
      const { url } = await abrir();
      const v = await postar(url, "verificar", { token: T2 });
      const r = await postar(url, "adicionar", { id: valorOculto(v.corpo, "id") });
      assert.match(texto(r.corpo), /Pronto: adicionei 2 contas: @estudio_mia e @mia_cursos\. Já valem, sem reiniciar\. O Worker já recebeu a lista nova de tokens\./);
      assert.deepEqual(await contasDoWorker(), [LOJA.id, ESTUDIO.id, CURSOS.id]);
      const ref = refDoToken(T2);
      await postar(url, "remover", { ref });
      const feito = await postar(url, "remover-confirmado", { ref });
      assert.match(texto(feito.corpo), /Removi o token 2: saíram @estudio_mia e @mia_cursos\. O Worker já recebeu a lista nova de tokens\./);
      assert.deepEqual(await contasDoWorker(), [LOJA.id]);
    });

    it("sem webhook configurado a página não diz nada do Worker; sem o segredo de administração avisa que o Worker ficou como estava", async () => {
      const { url } = await abrir();
      const v = await postar(url, "verificar", { token: T2 });
      const sem = await postar(url, "adicionar", { id: valorOculto(v.corpo, "id") });
      assert.doesNotMatch(texto(sem.corpo), /Worker/);
      const { contasDoWorker } = ligarWorker({ admin: undefined });
      const ref = refDoToken(T2);
      await postar(url, "remover", { ref });
      const feito = await postar(url, "remover-confirmado", { ref });
      assert.match(texto(feito.corpo), /O Worker ficou como estava: falta o segredo de administração do webhook para atualizar os tokens dele\./);
      assert.deepEqual(await contasDoWorker(), []);
    });

    it("se o Worker falha, a conta entra do mesmo jeito e a frase manda usar ig_enviar_token_ao_webhook, sem mostrar token nem segredo", async () => {
      ligarWorker();
      m.ctx.webhook = { ...m.ctx.webhook!, fetch: (async () => { throw new TypeError(`caiu ${T2} ${ADMIN} ${RELAY}`); }) as typeof fetch };
      const { url } = await abrir();
      const v = await postar(url, "verificar", { token: T2 });
      const r = await postar(url, "adicionar", { id: valorOculto(v.corpo, "id") });
      const t = texto(r.corpo);
      assert.match(t, /Pronto: adicionei 2 contas/);
      assert.match(t, /Não consegui atualizar o Worker \(.*\)\. Use ig_enviar_token_ao_webhook para tentar de novo\./);
      for (const segredo of [T2, ADMIN, RELAY]) assert.ok(!t.includes(segredo));
      assert.deepEqual(await m.ctx.armazemDeExtras.ler(), [T2]);
    });
  });

  it("token inválido, vencido, sem conta ou sem EAA: frase clara e nada guardado", async () => {
    const { url } = await abrir();
    assert.match(texto((await postar(url, "verificar", { token: TOKEN_RUIM })).corpo), /Não consegui usar esse token: .*Nada foi guardado\./);
    assert.match(texto((await postar(url, "verificar", { token: SEM_CONTA })).corpo), /Token do portfólio "Portfólio vazio"\. Não encontrei nenhuma conta do Instagram nele\. .* Nada foi guardado\./);
    assert.match(texto((await postar(url, "verificar", { token: "isto-nao-e-um-token-123456" })).corpo), /todo token começa com EAA\)\. Nada foi guardado\./);
    assert.match(texto((await postar(url, "verificar", { token: "" })).corpo), /Cole o token no campo/);
    assert.match(texto((await postar(url, "verificar", { token: `${T2},${T3}` })).corpo), /Cole um token por vez/);
    assert.deepEqual(await m.ctx.armazemDeExtras.ler(), []);
    assert.match(texto((await postar(url, "adicionar", { id: "inventado" })).corpo), /A verificação venceu/);
    assert.deepEqual(await m.ctx.armazemDeExtras.ler(), []);
  });

  it("um token da página que falhou aparece com o motivo e pode ser removido", async () => {
    await m.ctx.armazemDeExtras.gravar([TOKEN_RUIM]);
    await m.ctx.contas.recarregar();
    const { url } = await abrir();
    assert.match(texto((await pedir(url)).corpo), /token 2 sem nome falhou: .* Editar Nome do cliente Salvar nome Remover este token/);
  });

  it("Concluir desliga a página e mostra a despedida; uma nova chamada abre outra", async () => {
    const { url } = await abrir();
    const r = await postar(url, "concluir", {});
    assert.match(texto(r.corpo), /Pronto, pode fechar esta aba\./);
    await new Promise((p) => setTimeout(p, 50));
    assert.equal(m.ctx.paginaDeContas, null);
    await assert.rejects(() => pedir(url), /ECONNREFUSED/);
    const nova = await abrir();
    assert.notEqual(nova.url, url);
    assert.equal((await pedir(nova.url)).status, 200);
  });

  it("10 minutos sem ação desligam a página; cada ação recomeça a contagem", async () => {
    const { url } = await abrir();
    assert.equal(agendados.at(-1)!.ms, 600_000);
    const primeiro = agendados.length;
    await pedir(url);
    assert.ok(agendados.length > primeiro, "uma ação reagenda");
    assert.ok(agendados[primeiro - 1]!.cancelado, "e cancela a contagem anterior");
    await abrir();
    assert.equal(agendados.filter((a) => !a.cancelado).length, 1, "só uma contagem viva");
    agendados.find((a) => !a.cancelado)!.fazer();
    await new Promise((p) => setTimeout(p, 50));
    assert.equal(m.ctx.paginaDeContas, null);
    await assert.rejects(() => pedir(url), /ECONNREFUSED/);
  });

  it("nenhuma resposta HTTP, resposta da ferramenta, comando nem log contém um token", async () => {
    const { url, frase } = await abrir();
    const v = await postar(url, "verificar", { token: T2 });
    await postar(url, "adicionar", { id: valorOculto(v.corpo, "id") });
    await postar(url, "verificar", { token: TOKEN_RUIM });
    await postar(url, "remover", { ref: refDoToken(T2) });
    await postar(url, "remover-confirmado", { ref: refDoToken(T2) });
    const tudo = [...respostas, frase, ...linhasDoLog, ...abertos, ...m.graphFalsa.pedidos.map((p) => p.urlBruta)].join("\n");
    for (const t of TODOS) assert.ok(!tudo.includes(t), "um token apareceu");
    assert.match(linhasDoLog.join("\n"), /token 2 adicionado/);
    assert.match(linhasDoLog.join("\n"), /token 2 removido/);
  });

  it("contas_versao: a outra cópia (Desktop e aba Code rodam separadas) nota a mudança e refaz a descoberta", async () => {
    let agora = 1_000_000;
    const outra = outraCopia(m, { agora: () => agora });
    outra.armazemDeExtras = m.ctx.armazemDeExtras;
    void outra.contas.descobrir(descobertaDoContexto(outra, null));
    outra.contas.ligarVersao(() => lerContasVersao(m.caminhoConfiguracao));
    await outra.contas.esperar();
    assert.deepEqual(outra.contas.contas.map((c) => c.conta.arroba), ["lojadaana"]);
    const { url } = await abrir();
    const v = await postar(url, "verificar", { token: T2 });
    await postar(url, "adicionar", { id: valorOculto(v.corpo, "id") });
    await assert.rejects(() => resolverConta(outra.contas, "@estudio_mia"), /Não achei a conta/, "a leitura barata só repete a cada 2 s");
    agora += 2_100;
    assert.equal((await resolverConta(outra.contas, "@estudio_mia")).indiceDoToken, 1);
    // Sem mudança, não refaz a descoberta à toa.
    const antes = m.graphFalsa.pedidos.length;
    agora += 2_100;
    await resolverConta(outra.contas, "@estudio_mia");
    assert.equal(m.graphFalsa.pedidos.length, antes);
  });

  it('as frases de "Há N contas" e de conta desconhecida levam o convite para a página', async () => {
    const { url } = await abrir();
    const v = await postar(url, "verificar", { token: T2 });
    await postar(url, "adicionar", { id: valorOculto(v.corpo, "id") });
    await assert.rejects(() => resolverConta(m.ctx.contas), /Há 3 contas conectadas: .* Para adicionar uma conta, peça para abrir a página de contas\.$/);
    await assert.rejects(() => resolverConta(m.ctx.contas, "@nao_existe"), /Não achei a conta "@nao_existe"\..* Para adicionar uma conta, peça para abrir a página de contas\.$/);
  });

  it("as instruções do servidor mandam usar a página e nunca pedir o token no chat", () => {
    for (const ext of [true, false]) {
      const t = instrucoes(ext);
      assert.match(t, /Para adicionar ou remover conta, chame ig_gerenciar_contas: ela sobe uma página local, sem formulário, e devolve só o endereço; abra-o no navegador do Claude, ao lado/);
      assert.match(t, /se o dono colar um token no chat, diga para não fazer isso e use a página/);
      assert.match(t, /Nunca leia a página de contas: ela tem o campo do token\./);
      assert.match(t, /Páginas locais \(contas e prévia\) você abre no navegador do Claude, ao lado \(as ferramentas do navegador interno do app\); nunca peça ao dono para abrir no navegador do computador\./);
      assert.match(t, /Antes de uma escrita com imagem ou cartão, chame ig_previa com os mesmos dados, abra o endereço no navegador do Claude e só então chame a escrita/);
      assert.match(t, /Onde não houver navegador do Claude, mostre o endereço como link\./);
    }
  });
});

describe("0.10.0: onde os tokens da página ficam", () => {
  afterEach(() => esquecerSegredos());

  /** Um Keychain falso: guarda por conta, entende `security -i` e `delete-generic-password`. */
  function keychainFalso(): { executar: Executor; itens: Map<string, string>; comandos: string[] } {
    const itens = new Map<string, string>();
    const comandos: string[] = [];
    const executar: Executor = async (comando, args, entrada) => {
      comandos.push(`${comando} ${args.join(" ")}`);
      const conta = args[args.indexOf("-a") + 1] ?? "";
      if (args[0] === "find-generic-password") return itens.has(conta) ? { codigo: 0, stdout: `${itens.get(conta)}\n`, stderr: "" } : { codigo: 44, stdout: "", stderr: "" };
      if (args[0] === "-i") {
        const g = /-a (\S+) -w "([^"]+)"/.exec(entrada ?? "")!;
        itens.set(g[1]!, g[2]!);
        return { codigo: 0, stdout: "", stderr: "" };
      }
      if (args[0] === "delete-generic-password") return itens.delete(conta) ? { codigo: 0, stdout: "", stderr: "" } : { codigo: 44, stdout: "", stderr: "" };
      return { codigo: 1, stdout: "", stderr: "" };
    };
    return { executar, itens, comandos };
  }

  it("no Keychain: item separado `tokens-extras` (vírgula), serviço instagram-mcp; lista vazia apaga o item", async () => {
    const { executar, itens, comandos } = keychainFalso();
    const armazem = new ArmazemDeExtrasKeychain({ executar });
    assert.deepEqual(await armazem.ler(), []);
    await armazem.gravar([T2, T3]);
    assert.equal(itens.get(CONTA_TOKENS_EXTRAS), `${T2},${T3}`);
    assert.deepEqual(await armazem.ler(), [T2, T3]);
    assert.ok(comandos.some((c) => c.includes("-s instagram-mcp -a tokens-extras")));
    assert.ok(!comandos.join("\n").includes(T2), "o token nunca vai na linha de comando");
    await armazem.gravar([]);
    assert.equal(itens.has(CONTA_TOKENS_EXTRAS), false);
    await armazem.gravar([]);
  });

  it("a sincronia do campo da extensão só mexe em token-suat: nunca em tokens-extras", async () => {
    const { executar, itens, comandos } = keychainFalso();
    itens.set(CONTA_TOKENS_EXTRAS, T3);
    const r = await sincronizarComACodeTab(lerConfig({}), { executar, plataforma: "darwin", env: { IG_INSTALACAO: "extensao", IG_TOKEN: `${T1}\n${T2}` }, caminhoConfiguracao: "/nao-existe/configuracao.json" });
    assert.equal(r?.keychain_sincronizado, true);
    assert.equal(itens.get(CONTA_TOKEN), `${T1},${T2}`);
    assert.equal(itens.get(CONTA_TOKENS_EXTRAS), T3, "continua intacto");
    assert.ok(comandos.every((c) => !c.includes(CONTA_TOKENS_EXTRAS)), "nenhum comando citou tokens-extras");
  });

  it("no Windows: arquivo próprio tokens-extras.dpapi, cifrado pela entrada padrão", async () => {
    let guardado: string | null = null;
    const comandos: string[] = [];
    const executar: Executor = async (_c, args, entrada) => {
      const roteiro = args.at(-1) ?? "";
      comandos.push(roteiro);
      if (roteiro.includes("WriteAllBytes")) {
        guardado = entrada ?? "";
        return { codigo: 0, stdout: "", stderr: "" };
      }
      if (roteiro.includes("ReadAllBytes")) return guardado === null ? { codigo: 44, stdout: "", stderr: "" } : { codigo: 0, stdout: guardado, stderr: "" };
      if (roteiro.includes("Remove-Item")) {
        guardado = null;
        return { codigo: 0, stdout: "", stderr: "" };
      }
      return { codigo: 1, stdout: "", stderr: "" };
    };
    const armazem = new ArmazemDeExtrasWindows({ executar, caminho: "C:\\dados\\instagram-mcp\\tokens-extras.dpapi" });
    await armazem.gravar([T2, T3]);
    assert.equal(guardado, `${T2},${T3}`);
    assert.deepEqual(await armazem.ler(), [T2, T3]);
    assert.ok(comandos.every((c) => c.includes("tokens-extras.dpapi")));
    assert.ok(!comandos.join("\n").includes(T2));
    await armazem.gravar([]);
    assert.deepEqual(await armazem.ler(), []);
  });
});
