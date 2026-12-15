// Autoteste do build (modelo "Verify your server" do guia do SDK v2).
// Sobe mcpb/server/index.mjs por stdio como um cliente MCP faria, lista as ferramentas,
// confere as anotações e chama ig_conta contra a Graph falsa. Sai com erro se algo falhar.
//
// Token: o servidor recebe um token FALSO por IG_TESTE_TOKEN, que ele só aceita quando
// IG_GRAPH_BASE aponta para 127.0.0.1. Nada aqui fala com a Meta.
//
// Rodar: npm run build && npm run autoteste

import { strict as assert } from "node:assert";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { CONTA_TESTE, GraphFalsa, rotasDeDescoberta } from "../test/graph-falsa.ts";

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), "..");
const BUILD = join(RAIZ, "mcpb/server/index.mjs");
const TOKEN = "token-do-autoteste-NAO-E-REAL";
const TOKEN_2 = "segundo-token-do-autoteste-NAO-E-REAL";
const SEGUNDA = { id: "17841400000000456", username: "segunda_de_teste" };
const TERCEIRA = { id: "17841400000000789", username: "terceira_de_teste" };
// Serviço do Keychain que NÃO existe: o autoteste nunca lê o `instagram-mcp` de verdade.
// (IG_KEYCHAIN_SERVICO só vale com a Graph falsa em 127.0.0.1.)
const SERVICO_INEXISTENTE = `instagram-mcp-autoteste-inexistente-${randomBytes(6).toString("hex")}`;

if (!existsSync(BUILD)) {
  console.error(`Autoteste: ${BUILD} não existe. Rode npm run build antes.`);
  process.exit(1);
}

// Pasta de dados isolada: HOME (Mac e Linux), USERPROFILE e APPDATA (Windows) apontam para uma pasta temporária, apagada no fim.
// Assim nenhum passo que sobe o servidor lê (nem grava) a pasta de dados real do dono (configuracao.json, autorizacao.json...).
const CASA_TEMPORARIA = mkdtempSync(join(tmpdir(), "instagram-mcp-autoteste-casa-"));
const ISOLADO = { HOME: CASA_TEMPORARIA, USERPROFILE: CASA_TEMPORARIA, APPDATA: join(CASA_TEMPORARIA, "AppData", "Roaming") };
const PASTA_DE_DADOS = process.platform === "darwin" ? join(CASA_TEMPORARIA, "Library", "Application Support", "instagram-mcp") : process.platform === "win32" ? join(ISOLADO.APPDATA, "instagram-mcp") : join(CASA_TEMPORARIA, ".config", "instagram-mcp");

const graphFalsa = new GraphFalsa();
const base = await graphFalsa.iniciar();
graphFalsa.rota("GET", `/${CONTA_TESTE.id}`, { corpo: CONTA_TESTE });
graphFalsa.rota("GET", `/${SEGUNDA.id}`, { corpo: { ...SEGUNDA, followers_count: 11, media_count: 3 } });
graphFalsa.rota("GET", `/${TERCEIRA.id}`, { corpo: { ...TERCEIRA, followers_count: 22, media_count: 4 } });
// 0.10.0: na partida o servidor descobre as contas de cada token (/me e /me/assigned_instagram_accounts).
rotasDeDescoberta(graphFalsa, {
  [TOKEN]: { usuario: "Usuário do sistema 1", contas: [{ id: CONTA_TESTE.id, username: CONTA_TESTE.username }] },
  [TOKEN_2]: { usuario: "Usuário do sistema 2", contas: [SEGUNDA, TERCEIRA] },
});

/** Conecta ao build por stdio. `stderr` junta tudo o que o servidor escreve no stderr. */
async function conectar(envExtra, capacidades) {
  const cliente = new Client({ name: "autoteste-instagram-mcp", version: "1.0.0" }, capacidades ? { capabilities: capacidades } : {});
  const transporte = new StdioClientTransport({
    command: process.execPath,
    args: [BUILD],
    env: { ...getDefaultEnvironment(), ...ISOLADO, IG_ACCOUNT_ID: CONTA_TESTE.id, IG_GRAPH_BASE: base, IG_KEYCHAIN_SERVICO: SERVICO_INEXISTENTE, ...envExtra },
    stderr: "pipe",
  });
  cliente.stderrTexto = "";
  await cliente.connect(transporte);
  transporte.stderr?.on("data", (parte) => (cliente.stderrTexto += parte));
  return cliente;
}

/** Sobe o build e espera ele sair sozinho; devolve o código de saída e o stderr. */
function rodarAteSair(env) {
  return new Promise((pronto) => {
    const filho = spawn(process.execPath, [BUILD], { env: { ...getDefaultEnvironment(), ...ISOLADO, ...env }, stdio: ["pipe", "pipe", "pipe"] });
    let erro = "";
    filho.stderr.on("data", (parte) => (erro += parte));
    const relogio = setTimeout(() => filho.kill(), 5_000);
    filho.on("exit", (codigo) => {
      clearTimeout(relogio);
      pronto({ codigo, erro });
    });
  });
}

const passos = [];
const passo = (nome) => passos.push(nome);

try {
  // 1. Servidor com token de teste: lista, anotações e ig_conta.
  const cliente = await conectar({ IG_TESTE_TOKEN: TOKEN });
  try {
    assert.match(cliente.getInstructions() ?? "", /conteúdo de terceiros/i, "instruções do servidor ausentes");
    passo("instruções do servidor presentes");

    const { tools } = await cliente.listTools();
    // 0.5.0: este cliente não declara formulário (nem tela): as onze ações de confirmação NÃO aparecem na lista; o resto sim.
    // (Nunca chame uma delas aqui: o processo de verdade, num cliente sem formulário, só responderia "Bloqueado", mas a janela do Mac é real.)
    const ONZE = ["ig_responder_dm", "ig_enviar_midia_dm", "ig_comentar_midia", "ig_responder_comentario", "ig_responder_no_privado", "ig_apagar_comentario", "ig_publicar_post", "ig_publicar_carrossel", "ig_publicar_reels", "ig_publicar_story", "ig_responder_lote", "ig_autorizar_respostas", "ig_responder_dms_autorizado", "ig_responder_comentarios_autorizado", "ig_responder_privado_autorizado"];
    for (const nome of ["ig_conta", "ig_listar_midias", "ig_ver_midia", "ig_listar_stories", "ig_listar_marcacoes", "ig_perfil_publico", "ig_insights_conta", "ig_insights_midia", "ig_listar_conversas", "ig_ler_conversa", "ig_ver_mensagem", "ig_perfil_contato", "ig_listar_comentarios", "ig_ver_comentario", "ig_listar_respostas", "ig_esconder_comentario", "ig_ligar_comentarios", "ig_reagir_dm", "ig_estado_do_token", "ig_limite_publicacao", "ig_status_publicacao", "ig_parar_autorizacao", "ig_estado_da_autorizacao"]) assert.ok(tools.some((t) => t.name === nome), `falta ${nome}`);
    for (const nome of ONZE) assert.ok(!tools.some((t) => t.name === nome), `${nome} não deveria aparecer num app sem formulário`);
    for (const nome of ["ig_confirmar", "ig_confirmar_tela", "ig_cancelar", "ig_cancelar_pedido"]) assert.ok(tools.some((t) => t.name === nome), `falta ${nome}`);
    passo("sem formulário: a lista curta (leitura, ações diretas e estado), sem as onze ações de confirmação e sem as três da autorização em massa");

    const estadoSemFormulario = await cliente.callTool({ name: "ig_estado_do_token", arguments: {} });
    assert.ok(!estadoSemFormulario.isError, JSON.stringify(estadoSemFormulario.content));
    assert.deepEqual(estadoSemFormulario.structuredContent.este_app, { formulario: false, cartao: false });
    assert.match(estadoSemFormulario.structuredContent.para_o_claude, /aba Code[\s\S]*\/plugin install instagram@instagram-claude/);
    passo("ig_estado_do_token sem formulário: este_app {formulario: false, cartao: false} e a frase com os comandos do plugin");
    for (const ferramenta of tools) {
      assert.ok(ferramenta.name.startsWith("ig_"), `${ferramenta.name} sem prefixo ig_`);
      assert.ok(ferramenta.title || ferramenta.annotations?.title, `${ferramenta.name} sem título`);
      assert.ok(ferramenta.description, `${ferramenta.name} sem descrição`);
      const a = ferramenta.annotations ?? {};
      for (const chave of ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"]) {
        assert.equal(typeof a[chave], "boolean", `${ferramenta.name}: anotação ${chave} ausente`);
      }
      assert.equal(a.openWorldHint, true, `${ferramenta.name}: openWorldHint deve ser true`);
    }
    const conta = tools.find((t) => t.name === "ig_conta");
    assert.equal(conta.annotations.readOnlyHint, true);
    assert.equal(conta.annotations.destructiveHint, false);
    assert.equal(conta.outputSchema?.type, "object", "ig_conta sem outputSchema");
    passo("ferramentas listadas com anotações e outputSchema");

    const { prompts } = await cliente.listPrompts();
    for (const nome of ["ig_relatorio_semanal", "ig_caixa_de_dms", "ig_pesquisa_concorrentes"]) assert.ok(prompts.some((p) => p.name === nome), `falta o roteiro ${nome}`);
    passo("roteiros prontos listados");

    // Confirmação (ficha 03): só a tela chama ig_confirmar_tela, ig_cancelar_pedido e ig_estado_pedido_tela; a tela é servida pelo build.
    for (const nome of ["ig_confirmar_tela", "ig_cancelar_pedido", "ig_estado_pedido_tela"]) {
      assert.deepEqual(tools.find((t) => t.name === nome)._meta?.ui?.visibility, ["app"], `${nome} deveria ser só da tela`);
    }
    const tela = await cliente.readResource({ uri: `ui://instagram/confirmar-v${JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version.replaceAll(".", "-")}.html` });
    assert.equal(tela.contents[0].mimeType, "text/html;profile=mcp-app");
    assert.match(tela.contents[0].text, /ig_confirmar_tela/);
    const recusa = await cliente.callTool({ name: "ig_confirmar", arguments: { id: "naoexiste", codigo: "x" } });
    assert.equal(recusa.isError, true, "ig_confirmar sem pedido deveria recusar");
    passo("tela de confirmação servida; ferramentas da tela escondidas do modelo; ig_confirmar recusa pedido inexistente");

    // Espera a partida (/me e /me/assigned_instagram_accounts) para não misturar com o pedido do ig_conta.
    for (let i = 0; i < 50 && !graphFalsa.pedidos.some((p) => p.caminho === "/me/assigned_instagram_accounts"); i++) await new Promise((r) => setTimeout(r, 20));
    assert.ok(graphFalsa.pedidos.some((p) => p.caminho === "/me"), "a partida não leu /me");
    assert.equal(graphFalsa.pedidos.find((p) => p.caminho === "/me/assigned_instagram_accounts")?.query.fields, "id,username", "a partida não descobriu as contas");
    passo("partida descobriu as contas do token (/me e /me/assigned_instagram_accounts)");
    await new Promise((r) => setTimeout(r, 100));
    graphFalsa.limparPedidos();

    const resultado = await cliente.callTool({ name: "ig_conta", arguments: {} });
    assert.ok(!resultado.isError, `ig_conta falhou: ${JSON.stringify(resultado.content)}`);
    assert.deepEqual(resultado.structuredContent, CONTA_TESTE);
    assert.deepEqual(JSON.parse(resultado.content[0].text), resultado.structuredContent, "texto diferente do structuredContent");
    passo("ig_conta devolveu structuredContent + mesmo JSON em texto");

    const [pedido] = graphFalsa.pedidos;
    assert.equal(pedido.versao, "v27.0");
    assert.equal(pedido.cabecalhos.authorization, `Bearer ${TOKEN}`);
    assert.ok(!pedido.urlBruta.includes(TOKEN), "token na URL");
    passo("pedido em v27.0 com o token só no cabeçalho");

    const contas = await cliente.callTool({ name: "ig_contas", arguments: {} });
    assert.ok(!contas.isError, JSON.stringify(contas.content));
    assert.deepEqual(contas.structuredContent.contas.map((c) => [c.arroba, c.id, c.token]), [[CONTA_TESTE.username, CONTA_TESTE.id, "token 1"]]);
    assert.ok(!JSON.stringify(contas).includes(TOKEN), "ig_contas trouxe o token");
    passo("ig_contas lista a conta e o token só como \"token 1\"");
    const comConta = await cliente.callTool({ name: "ig_conta", arguments: { conta: `@${CONTA_TESTE.username}` } });
    assert.ok(!comConta.isError, JSON.stringify(comConta.content));
    const foraDaLista = await cliente.callTool({ name: "ig_conta", arguments: { conta: "@nao_existe" } });
    assert.equal(foraDaLista.isError, true);
    assert.match(foraDaLista.content[0].text, /Não achei a conta/);
    passo("parâmetro conta: @ da conta vale, conta desconhecida é recusada");

    const invalido = await cliente.callTool({ name: "ig_conta", arguments: { extra: 1 } });
    assert.equal(invalido.isError, true, "argumento desconhecido deveria ser recusado");
    passo("argumento inválido recusado");

    assert.ok(!cliente.stderrTexto.includes(TOKEN), "token apareceu no stderr");
    assert.match(cliente.stderrTexto, /conta conferida: @conta_de_teste/);
    passo("stderr do servidor sem o token");
  } finally {
    await cliente.close();
  }

  // 1b. Cliente que declara formulário (a aba Code): as onze ações aparecem e o estado diz isso.
  const comFormulario = await conectar({ IG_TESTE_TOKEN: TOKEN }, { elicitation: { form: {} } });
  try {
    const { tools } = await comFormulario.listTools();
    for (const nome of ["ig_responder_dm", "ig_enviar_midia_dm", "ig_comentar_midia", "ig_responder_comentario", "ig_responder_no_privado", "ig_apagar_comentario", "ig_publicar_post", "ig_publicar_carrossel", "ig_publicar_reels", "ig_publicar_story", "ig_responder_lote", "ig_autorizar_respostas", "ig_responder_dms_autorizado", "ig_responder_comentarios_autorizado", "ig_responder_privado_autorizado", "ig_parar_autorizacao", "ig_estado_da_autorizacao", "ig_conta", "ig_confirmar"]) assert.ok(tools.some((t) => t.name === nome), `com formulário falta ${nome}`);
    const estado = await comFormulario.callTool({ name: "ig_estado_do_token", arguments: {} });
    assert.ok(!estado.isError, JSON.stringify(estado.content));
    assert.deepEqual(estado.structuredContent.este_app, { formulario: true, cartao: false });
    assert.equal(estado.structuredContent.para_o_claude, undefined);
    passo("com formulário: a lista inteira, as onze ações incluídas, e este_app {formulario: true, cartao: false} sem frase");
  } finally {
    await comFormulario.close();
  }

  // 2. Sem token: o servidor sobe e a ferramenta explica o que fazer.
  const semToken = await conectar({});
  try {
    const resultado = await semToken.callTool({ name: "ig_conta", arguments: {} });
    assert.equal(resultado.isError, true);
    assert.match(resultado.content[0].text, /Token não cadastrado: cole o token no campo da extensão Instagram no Claude Desktop e reinicie o Claude Desktop/);
    passo("sem token (Keychain real, serviço inexistente): 'Token não cadastrado'");
  } finally {
    await semToken.close();
  }

  // 2b. Dois tokens (IG_TESTE_TOKEN aceita uma lista) e três contas, sem IG_ACCOUNT_ID: as ferramentas pedem `conta`.
  const duas = await conectar({ IG_TESTE_TOKEN: `${TOKEN},${TOKEN_2}`, IG_ACCOUNT_ID: "" });
  try {
    const lista = await duas.callTool({ name: "ig_contas", arguments: {} });
    assert.ok(!lista.isError, JSON.stringify(lista.content));
    assert.deepEqual(lista.structuredContent.contas.map((c) => [c.arroba, c.token]), [[CONTA_TESTE.username, "token 1"], [SEGUNDA.username, "token 2"], [TERCEIRA.username, "token 2"]]);
    assert.ok(!JSON.stringify(lista).includes(TOKEN) && !JSON.stringify(lista).includes(TOKEN_2), "ig_contas trouxe um token");
    passo("dois tokens, três contas: ig_contas lista todas, sem nenhum token");
    const semConta = await duas.callTool({ name: "ig_conta", arguments: {} });
    assert.equal(semConta.isError, true);
    assert.match(semConta.content[0].text, /Há 3 contas conectadas: @conta_de_teste, @segunda_de_teste e @terceira_de_teste/);
    graphFalsa.limparPedidos();
    const daSegunda = await duas.callTool({ name: "ig_conta", arguments: { conta: "segunda_de_teste" } });
    assert.ok(!daSegunda.isError, JSON.stringify(daSegunda.content));
    const leitura = graphFalsa.pedidos.find((p) => p.caminho === `/${SEGUNDA.id}`);
    assert.equal(leitura?.cabecalhos.authorization, `Bearer ${TOKEN_2}`, "a conta do token 2 deveria usar o token 2");
    passo("com várias contas, `conta` é obrigatório e cada conta usa o token dela");
    assert.ok(!duas.stderrTexto.includes(TOKEN) && !duas.stderrTexto.includes(TOKEN_2), "um token apareceu no stderr");
  } finally {
    await duas.close();
  }

  // 3. IG_TESTE_TOKEN com a Graph de verdade: o servidor recusa subir.
  const recusa = await rodarAteSair({ IG_ACCOUNT_ID: CONTA_TESTE.id, IG_TESTE_TOKEN: TOKEN });
  assert.equal(recusa.codigo, 1, "deveria sair com código 1");
  assert.match(recusa.erro, /IG_TESTE_TOKEN só vale nos testes/);
  assert.ok(!recusa.erro.includes(TOKEN), "token apareceu no stderr");
  passo("IG_TESTE_TOKEN recusado sem IG_GRAPH_BASE local");

  // 4. Sem IG_ACCOUNT_ID (opcional desde a 0.10.0) e sem token: o servidor sobe e a ferramenta explica.
  const semConta = await conectar({ IG_ACCOUNT_ID: "" });
  try {
    const resultado = await semConta.callTool({ name: "ig_contas", arguments: {} });
    assert.equal(resultado.isError, true);
    assert.match(resultado.content[0].text, /Token não cadastrado/);
    passo("sem IG_ACCOUNT_ID e sem token: o servidor sobe e diz que falta o token");
  } finally {
    await semConta.close();
  }

  // 5. Com configuracao.json (o IG ID que a extensão guarda) na pasta de dados isolada, o servidor sem IG_ACCOUNT_ID passa da
  // configuração e usa esse ID. O token de teste com a Graph de verdade o faz parar logo depois, sem rede e sem tocar no Keychain.
  mkdirSync(PASTA_DE_DADOS, { recursive: true });
  writeFileSync(join(PASTA_DE_DADOS, "configuracao.json"), JSON.stringify({ conta_id: CONTA_TESTE.id }));
  const comSalva = await rodarAteSair({ IG_TESTE_TOKEN: TOKEN });
  assert.equal(comSalva.codigo, 1);
  assert.match(comSalva.erro, /IG_TESTE_TOKEN só vale nos testes/, "deveria ter passado da configuração");
  passo("sem IG_ACCOUNT_ID, com configuracao.json salva: lê o IG ID dela sem erro");

  for (const nome of passos) console.error(`  ok  ${nome}`);
  console.error(`Autoteste passou (${passos.length} verificações).`);
} catch (erro) {
  for (const nome of passos) console.error(`  ok  ${nome}`);
  console.error(`Autoteste FALHOU: ${erro instanceof Error ? erro.message : String(erro)}`);
  process.exitCode = 1;
} finally {
  await graphFalsa.parar();
  rmSync(CASA_TEMPORARIA, { recursive: true, force: true });
}
